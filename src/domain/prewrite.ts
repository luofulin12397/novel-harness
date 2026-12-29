import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { AuditEntrySchema, GatesLedgerSchema, type GateRecord } from '../schemas/index.js';
import {
  appendJsonl,
  assertValidWorkspace,
  atomicWriteJson,
  readJsonFile,
  resolveWithinBookRoot as at,
  sha256String,
  toBookRelativePath,
  withWorkspaceLock,
  WORKSPACE_PATHS as paths,
} from '../storage/index.js';
import { CommitTransaction } from '../storage/transaction.js';
import { loadAndValidateOutline } from './outline.js';
import { checkPinnedBudget } from './pinned-budget.js';
import {
  type Progress,
  gateDigest,
  handoff,
  inspectPrewrite,
  key,
  levels,
  partStage,
  reject,
  structure,
} from './prewrite-state.js';

type Action = 'init' | 'status' | 'approve' | 'record-stage' | 'next-part';
interface Options {
  stage?: string;
  file?: string[];
  actor?: string;
  reason?: string;
  override?: boolean;
  verdict?: string;
  activate?: boolean;
}

async function sources(root: string, files: string[]) {
  const hashes: Record<string, string> = {};
  for (const file of files) {
    const abs = at(root, file);
    const rel = toBookRelativePath(root, abs);
    if (rel.startsWith('.novel/') || !(await fs.stat(abs).catch(() => undefined))?.isFile())
      reject('PREWRITE_SOURCE', 'Expected an existing book artifact: ' + rel);
    const bytes = await fs.readFile(abs);
    if (!bytes.toString().trim()) reject('PREWRITE_SOURCE', 'Empty artifact: ' + rel);
    hashes[rel] = sha256String(bytes);
  }
  return hashes;
}

type Plan = NonNullable<GateRecord['prewrite']>;
async function recordStructure(
  root: string,
  state: Progress,
  targetChapters: number | undefined,
  meta: Plan,
  files: string[],
  warnings: string[],
) {
  const index = state.parts.findIndex((p) => p.id === state.activePartId);

  const { loaded, result } = await loadAndValidateOutline(root, 'part');
  const ids = loaded.book?.data.parts;
  if (!result.ok || !ids?.length || !targetChapters)
    reject('PART_BUDGET', 'L3 requires targetChapters and valid Part outlines');
  const parts = ids.map((id) => {
    const p = loaded.parts.get(id)?.data;
    if (!p?.minChapters || !p.maxChapters || levels.includes(id))
      reject('PART_BUDGET', 'Provide minChapters and maxChapters for ' + id);
    return { id, minChapters: p.minChapters, maxChapters: p.maxChapters };
  });
  if (index >= 0 && state.parts.slice(0, index + 1).some((p, i) => parts[i]?.id !== p.id))
    reject('PART_ORDER', 'Cannot reorder published Parts');
  state.parts = parts;
  if (
    targetChapters < parts.reduce((n, p) => n + p.minChapters, 0) ||
    targetChapters > parts.reduce((n, p) => n + p.maxChapters, 0)
  )
    warnings.push('IMPLAUSIBLE_PART_BUDGET');
  meta.structureHash = structure(loaded);
  files.push(paths.bookConfig, paths.bookOutline);
}
async function recordEvents(root: string, id: string, meta: Plan, files: string[]) {
  const { loaded, result } = await loadAndValidateOutline(root, 'event');

  const part = loaded.parts.get(id);
  const events = part?.data.events;
  if (
    !part ||
    !events?.length ||
    new Set(events).size !== events.length ||
    result.errors.some((e) => e.file === part.file)
  )
    reject('PART_PLAN', 'Expected ordered, unique Part events');
  files.push(part.file);
  for (const event of events) {
    const doc = loaded.events.get(event);
    if (!doc || doc.data.partId !== id || result.errors.some((e) => e.file === doc.file))
      reject('PART_PLAN', 'Missing or invalid event ' + event);
    files.push(doc.file);
  }
  meta.partId = id;
  meta.events = events;
}
export async function prewrite(root: string, action: Action, options: Options) {
  return withWorkspaceLock(root, async () => {
    const config = await assertValidWorkspace(root);
    const file = at(root, paths.gates),
      audit = at(root, paths.audit);
    const ledger = await readJsonFile(file, GatesLedgerSchema);
    const view = await inspectPrewrite(root, ledger);
    const timestamp = new Date().toISOString();
    const actor = options.actor?.trim() ?? 'cli';
    if (!actor) reject('INVALID_ACTOR', 'Actor must be nonempty');
    const warnings: string[] = [];
    let target = 'prewrite';
    if (action === 'init') {
      if (ledger.prewrite) reject('PREWRITE_EXISTS', 'Already initialized');
      ledger.prewrite = { parts: [], chapters: {} };
      for (const stage of levels) {
        const targetId = key(stage);
        if (ledger.gates[targetId])
          reject('GATE_TARGET_CONFLICT', 'Reserved prewriting target already exists');
        ledger.gates[targetId] = {
          targetId,
          targetType: 'prewrite',
          status: 'draft',
          sourceHashes: {},
          retryCount: 0,
          updatedAt: timestamp,
        };
      }
    } else {
      const state = ledger.prewrite;
      if (!state || !view) reject('PREWRITE_REQUIRED', 'Run prewrite init first');
      if (action === 'status') return view;
      const index = state.parts.findIndex((p) => p.id === state.activePartId);
      let stage = options.stage?.replace(/^prewrite:/, '') ?? '';
      if (action === 'next-part') {
        if (!view.ready || index < 0) reject('PREWRITE_REQUIRED', 'Active Part must be approved and fresh');
        const next = state.parts[index + 1];
        if (!next) reject('FINAL_PART', 'No Part follows the active Part');
        stage = next.id;
      }
      target = key(stage);
      const existing = view.gates[target];
      const plan = existing?.prewrite;
      if (action === 'approve') {
        if (!existing || !plan || existing.status !== 'staged')
          reject('PREWRITE_REQUIRED', 'Record a fresh stage before approval');
        const reason = options.reason?.trim();
        if (plan.verdict === 'revise' && (!options.override || !reason || !options.actor?.trim()))
          reject('PREWRITE_OVERRIDE_REQUIRED', 'A revise verdict requires --override, --actor and --reason');
        if (options.override && plan.verdict !== 'revise')
          reject('INVALID_OVERRIDE', 'Only a revise verdict can be overridden');
        await checkPinnedBudget(root, config.contextBudget);
        ledger.gates[target] = {
          ...existing,
          status: 'approved',
          updatedAt: timestamp,
          prewrite: { ...plan, actor, reason, approvedAt: timestamp },
        };
        // The initial draft book Gate still tracks the empty scaffold created by init.
        const book = ledger.gates.book;
        if (stage === 'L3' && book?.targetType === 'book' && book.status === 'draft') {
          book.sourceHashes[paths.bookOutline] = existing.sourceHashes[paths.bookOutline]!;
          book.updatedAt = timestamp;
        }
        if (stage === 'L4' && !state.activePartId) state.activePartId = plan.partId;
      } else if (action === 'next-part' && options.activate) {
        if (existing?.status !== 'approved' || plan?.partId !== stage)
          reject('PREWRITE_REQUIRED', 'Approve a fresh next Part before activation');
        if (!plan.handoffHash || plan.handoffHash !== (await handoff(root, ledger)))
          reject('HANDOFF_STALE', 'Rebuild the candidate from fresh committed chapter summaries');
        state.activePartId = stage;
      } else {
        const level = levels.indexOf(stage);
        const partIndex = state.parts.findIndex((p) => p.id === stage);
        if (level < 0 && (partIndex <= 0 || (action !== 'next-part' && partIndex > index)))
          reject('INVALID_STAGE', 'Use L0..L4 or prepare the next Part via next-part');
        const prior =
          level > 0
            ? levels[level - 1]
            : level < 0
              ? partStage(state, state.parts[partIndex - 1]!.id)
              : undefined;
        const parent = prior ? view.gates[key(prior)] : undefined;
        if (prior && parent?.status !== 'approved')
          reject('PREWRITE_REQUIRED', 'Approve a fresh ' + prior + ' first');
        const files = [...(options.file ?? [])];
        if (level >= 0 && level < 3 && !files.length)
          reject('PREWRITE_SOURCE', 'Supply --file for L0 through L2');
        const verdict = options.verdict ?? 'pass';
        if (verdict !== 'pass' && verdict !== 'revise') reject('INVALID_VERDICT', 'Expected pass or revise');
        const meta: NonNullable<GateRecord['prewrite']> = {
          version: randomUUID(),
          upstream: parent?.targetId,
          dependencyDigest: parent && gateDigest(parent),
          verdict,
        };
        if (level === 3) await recordStructure(root, state, config.targetChapters, meta, files, warnings);
        if (level === 4 || level < 0) {
          await recordEvents(root, level === 4 ? state.parts[0]!.id : stage, meta, files);
          if (action === 'next-part') meta.handoffHash = await handoff(root, ledger);
        }
        const sourceHashes = await sources(root, files);
        if (ledger.gates[target] && ledger.gates[target]?.targetType !== 'prewrite')
          reject('GATE_TARGET_CONFLICT', 'Target belongs to another Gate');
        if (
          existing?.status === 'staged' &&
          plan?.verdict === 'revise' &&
          verdict === 'pass' &&
          meta.structureHash === plan.structureHash &&
          Object.keys(sourceHashes).length === Object.keys(existing.sourceHashes).length &&
          Object.entries(sourceHashes).every(([path, hash]) => existing.sourceHashes[path] === hash)
        )
          reject('PREWRITE_OVERRIDE_REQUIRED', 'Revise the artifacts or explicitly override this verdict');
        ledger.gates[target] = {
          targetId: target,
          targetType: 'prewrite',
          status: 'staged',
          retryCount: 0,
          sourceHashes,
          updatedAt: timestamp,
          prewrite: meta,
        };
      }
    }
    const next = GatesLedgerSchema.parse(ledger);
    const result = await inspectPrewrite(root, next);
    if (result?.gates[target]?.status === 'stale')
      reject('PREWRITE_STALE', 'Artifacts changed while processing the stage');
    const tx = new CommitTransaction();
    await tx.snapshot(file);
    await tx.snapshot(audit);
    try {
      await atomicWriteJson(file, next);
      await appendJsonl(
        audit,
        {
          action: 'prewrite.' + action,
          actor,
          target,
          timestamp,
          details: {
            ...next.gates[target]?.prewrite,
            activePartId: next.prewrite?.activePartId,
            activate: options.activate,
          },
        },
        AuditEntrySchema,
      );
    } catch (err) {
      await tx.rollback();
      throw err;
    }
    return { ...result, warnings };
  });
}
