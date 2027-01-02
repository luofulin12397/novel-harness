import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AuditEntrySchema, GatesLedgerSchema, type GatesLedger } from '../schemas/index.js';
import {
  appendJsonl,
  assertSafeId,
  assertValidWorkspace,
  atomicWriteFile,
  atomicWriteJson,
  pathExists,
  readJsonFile,
  readJsonl,
  resolveWithinBookRoot as at,
  sha256String,
  withWorkspaceLock,
  WORKSPACE_PATHS as paths,
} from '../storage/index.js';
import { CommitTransaction } from '../storage/transaction.js';
import {
  denyEdit,
  isStrictSubset,
  rangesSchema,
  reconstruct,
  replacementsSchema,
  validateRanges,
} from './edit-ranges.js';
import { requireContinuation } from './migration.js';

const permissionSchema = z.object({
  chapterId: z.string(),
  baselineHash: z.string().regex(/^[a-f0-9]{64}$/),
  permissionId: z.string().uuid(),
  ranges: rangesSchema,
  replacements: replacementsSchema,
  sourceDraftHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  actor: z.string(),
  reason: z.string(),
  createdAt: z.string(),
});
type Permission = z.infer<typeof permissionSchema>;
const published = (id: string) => 'chapters/' + id + '.md';
const permissionFile = (id: string) => '.novel/edit-permissions/' + id + '.json';
const baselineFile = (id: string, hash: string) => '.novel/baselines/' + id + '/' + hash + '.md';
const candidateFile = (p: Permission) =>
  '.novel/edit-candidates/' + p.chapterId + '/' + p.permissionId + '.md';
const required = () =>
  denyEdit('An active author permission is required for this chapter', 'EDIT_PERMISSION_REQUIRED');

async function readBaseline(root: string, id: string, hash: string) {
  const file = at(root, baselineFile(id, hash));
  if (!(await pathExists(file))) denyEdit('Missing committed baseline', 'BASELINE_DRIFT');
  const base = await fs.readFile(file);
  if (sha256String(base) !== hash) denyEdit('Committed baseline hash mismatch', 'BASELINE_DRIFT');
  return base;
}
async function checkPublished(root: string, id: string, hash: string) {
  const file = at(root, published(id));
  if (!(await pathExists(file)) || sha256String(await fs.readFile(file)) !== hash)
    denyEdit('Restore the committed chapter before authorizing or submitting a revision', 'BASELINE_DRIFT');
}
async function preserve(root: string, id: string, bytes: Buffer, tx: CommitTransaction) {
  const hash = sha256String(bytes);
  const file = at(root, baselineFile(id, hash));
  if (await pathExists(file)) await readBaseline(root, id, hash);
  else {
    await tx.snapshot(file);
    await atomicWriteFile(file, bytes);
  }
  return hash;
}

async function active(root: string, id: string, ledger: GatesLedger) {
  const head = ledger.baselines?.[id];
  const file = at(root, permissionFile(id));
  if (!head?.permissionHash) {
    if (await pathExists(file)) required();
    return;
  }
  if (!(await pathExists(file))) return required();
  const raw = await fs.readFile(file);
  if (sha256String(raw) !== head.permissionHash)
    denyEdit('Permission record changed', 'EDIT_PERMISSION_DRIFT');
  const permission = permissionSchema.parse(JSON.parse(raw.toString('utf8')));
  if (permission.chapterId !== id || permission.baselineHash !== head.hash)
    denyEdit('Wrong permission binding');
  return permission;
}

async function verifyBytes(root: string, p: Permission) {
  const base = await readBaseline(root, p.chapterId, p.baselineHash);
  await checkPublished(root, p.chapterId, p.baselineHash);
  const file = candidateFile(p);
  const abs = at(root, file);
  if (!(await pathExists(abs))) denyEdit('Missing edit candidate');
  const bytes = await fs.readFile(abs);
  if (!reconstruct(base, p.ranges, p.replacements).equals(bytes))
    denyEdit('Candidate differs from the authorized reconstruction');
  return { file, bytes, edit: { permission: p, base } };
}

// Reading a committed chapter is allowed. Staging it again always needs a new authorization.
export async function chapterBytes(root: string, id: string, forSubmission = false) {
  const ledger = await readJsonFile(at(root, paths.gates), GatesLedgerSchema);
  const permission = await active(root, id, ledger);
  if (permission) return verifyBytes(root, permission);
  if (forSubmission && (ledger.baselines?.[id] || ledger.gates[id]?.committedDeltaHash)) return required();
  const file = published(id);
  if (!(await pathExists(at(root, file)))) denyEdit('Missing chapter ' + file, 'CHAPTER_PROSE_NOT_FOUND');
  return { file, bytes: await fs.readFile(at(root, file)), edit: undefined };
}

export async function publishChapter(
  root: string,
  id: string,
  snapshot: Awaited<ReturnType<typeof chapterBytes>>,
  ledger: GatesLedger,
  tx: CommitTransaction,
) {
  const { bytes, edit } = snapshot;
  const hash = await preserve(root, id, bytes, tx);
  if (edit) {
    const original = at(root, published(id));
    const candidate = at(root, snapshot.file);
    const permission = at(root, permissionFile(id));
    await checkPublished(root, id, edit.permission.baselineHash);
    await tx.snapshot(original, edit.base);
    await tx.snapshot(candidate, bytes);
    await tx.snapshot(permission);
    await atomicWriteFile(original, bytes);
    await fs.unlink(candidate);
    await fs.unlink(permission);
  }
  ledger.baselines = { ...ledger.baselines, [id]: { hash } };
  return hash;
}

export interface EditOptions {
  sourceDraftHash?: string;
  chapter: string;
  permissionId?: string;
  candidateHash?: string;
  ranges?: unknown;
  replacements?: unknown;
  baselineHash?: string;
  actor?: string;
  reason?: string;
  reauthorize?: string;
}
export async function editPermission(
  root: string,
  action: 'lock' | 'verify' | 'narrow' | 'clear' | 'write',
  input: EditOptions | (() => Promise<EditOptions>),
) {
  await assertValidWorkspace(root);
  return withWorkspaceLock(root, async () => {
    // 来自批注的授权可能在排队时被撤回，必须与建立修订权限共用一次加锁。
    const options = typeof input === 'function' ? await input() : input;
    const id = assertSafeId(options.chapter, 'chapterId');
    const gates = at(root, paths.gates);
    const audit = at(root, paths.audit);
    const record = at(root, permissionFile(id));
    const stage = at(root, paths.stagingDir + '/' + id + '.delta.json');
    const ledger = await readJsonFile(gates, GatesLedgerSchema);
    const gate = ledger.gates[id];
    const head = ledger.baselines?.[id];
    const current = await active(root, id, ledger);
    const actor = options.actor?.trim(),
      reason = options.reason?.trim();
    if ((action === 'lock' || action === 'clear') && (!actor || !reason))
      denyEdit('Author and reason required');
    const tx = new CommitTransaction();
    const timestamp = new Date().toISOString();
    let p: Permission;
    try {
      if (action === 'lock') {
        await requireContinuation(root, id);
        if (current || gate?.submission || (await pathExists(stage)))
          denyEdit('Cancel the current candidate or discard staging first', 'EDIT_ALREADY_ACTIVE');
        if (!gate?.committedDeltaHash) denyEdit('Only committed chapters can be locked', 'NOT_COMMITTED');
        if (head?.cancelled !== options.reauthorize)
          denyEdit('A new grant must acknowledge the cancelled permission ID', 'REAUTHORIZATION_REQUIRED');
        // Older books have a publication receipt but no content-addressed snapshot.
        let hash = head?.hash;
        if (!hash) {
          const history = await readJsonl(audit, AuditEntrySchema);
          const receipt = history
            .reverse()
            .find(
              (e) =>
                e.action === 'stage.commit' &&
                e.target === id &&
                e.details?.committedDeltaHash === gate.committedDeltaHash,
            );
          const prior = (receipt?.details?.sourceHashes as Record<string, string> | undefined)?.[
            published(id)
          ];
          if (!prior) denyEdit('No trustworthy publication receipt', 'BASELINE_DRIFT');
          hash = prior;
        }
        if (hash !== options.baselineHash) denyEdit('Expected current committed hash', 'BASELINE_DRIFT');
        await checkPublished(root, id, hash);
        if (!head) {
          const legacy = await fs.readFile(at(root, published(id)));
          if (sha256String(legacy) !== hash) denyEdit('Changed legacy chapter', 'BASELINE_DRIFT');
          await preserve(root, id, legacy, tx);
        }
        const base = await readBaseline(root, id, hash);
        const ranges = validateRanges(base, options.ranges);
        p = permissionSchema.parse({
          chapterId: id,
          baselineHash: hash,
          permissionId: randomUUID(),
          ranges,
          replacements: typeof input === 'function' ? options.replacements ?? [] : [],
          sourceDraftHash: typeof input === 'function' ? options.sourceDraftHash : undefined,
          actor,
          reason,
          createdAt: timestamp,
        });
        const target = at(root, candidateFile(p));
        await tx.snapshot(target);
        // 恢复历史版本时，授权、候选和审计必须一同成功或回滚。
        const candidate = p.replacements.length ? reconstruct(base, ranges, p.replacements) : base;
        if (p.replacements.length && sha256String(candidate) !== options.candidateHash)
          denyEdit('Restored candidate differs from the selected version', 'EDIT_VERSION_CONFLICT');
        await atomicWriteFile(target, candidate);
      } else {
        if (!current) return required();
        p = current;
        // 在同一个工作区锁内比较版本并执行写入，避免旧页面或旧会话操作新授权。
        if (action === 'write' && (!options.permissionId || !options.candidateHash || !options.baselineHash))
          denyEdit('Expected permission and both hashes', 'EDIT_VERSION_REQUIRED');
        if ((options.permissionId !== undefined && p.permissionId !== options.permissionId) ||
            (options.baselineHash !== undefined && p.baselineHash !== options.baselineHash) ||
            (options.candidateHash !== undefined &&
              sha256String(await fs.readFile(at(root, candidateFile(p)))) !== options.candidateHash))
          denyEdit('Revision changed. Reload the candidate.', 'EDIT_VERSION_CONFLICT');
        if (action === 'write') {
          if (gate?.submission || await pathExists(stage))
            denyEdit('Discard staging before writing', 'EDIT_ALREADY_STAGED');
          const { edit } = await verifyBytes(root, p);
          const bytes = reconstruct(edit.base, p.ranges, options.replacements);
          const file = at(root, candidateFile(p));
          await tx.snapshot(file);
          await atomicWriteFile(file, bytes);
        }
        if (action === 'narrow') {
          const base = await readBaseline(root, id, p.baselineHash);
          const ranges = validateRanges(base, options.ranges);
          if (!isStrictSubset(ranges, p.ranges))
            denyEdit('Expected a strict subset of the previous byte ranges', 'EDIT_NOT_NARROWER');
          p = { ...p, ranges };
        }
        if (options.replacements !== undefined) {
          const edits = replacementsSchema.safeParse(options.replacements);
          if (!edits.success) denyEdit('Expected an array of {start,end,text}');
          p = { ...p, replacements: edits.data };
        }
      }
      const target = at(root, candidateFile(p));
      const details = {
        permissionId: p.permissionId,
        baselineHash: p.baselineHash,
        ranges: p.ranges,
        reason,
        reauthorize: options.reauthorize,
      };
      let contentHash: string | undefined;
      if (action === 'clear') {
        await tx.snapshot(record);
        await tx.snapshot(target);
        await tx.snapshot(stage);
        await fs.rm(target, { force: true });
        await fs.rm(stage, { force: true });
        await fs.unlink(record);
        ledger.baselines![id] = { hash: p.baselineHash, cancelled: p.permissionId };
        if (gate) {
          delete gate.sourceHashes[candidateFile(p)];
          if (gate.submission) {
            delete gate.approval;
            delete gate.submission;
            if (gate.status !== 'escalated') gate.status = 'draft';
            gate.updatedAt = timestamp;
          }
        }
      } else {
        const verified = await verifyBytes(root, p);
        contentHash = sha256String(verified.bytes);
        const raw = JSON.stringify(p, null, 2) + '\n';
        const permissionHash = sha256String(raw);
        if (head?.permissionHash !== permissionHash) {
          if (gate?.submission)
            denyEdit('Discard staging before changing the authorized edits', 'EDIT_ALREADY_STAGED');
          await tx.snapshot(record);
          await atomicWriteFile(record, raw);
          ledger.baselines = { ...ledger.baselines, [id]: { hash: p.baselineHash, permissionHash } };
        }
      }
      const result = {
        ...details,
        action,
        contentHash,
        verified: action === 'verify' || action === 'write',
        candidatePath: action === 'clear' ? undefined : target,
        baselinePath: at(root, baselineFile(id, p.baselineHash)),
      };
      if (action === 'verify' && ledger.baselines?.[id]?.permissionHash === head?.permissionHash)
        return result;
      await tx.snapshot(gates);
      await tx.snapshot(audit);
      await atomicWriteJson(gates, ledger);
      await appendJsonl(
        audit,
        {
          actor: actor ?? 'cli',
          timestamp,
          action: 'edit-permission.' + action,
          target: id,
          details: { ...details, contentHash, permissionHash: ledger.baselines?.[id]?.permissionHash },
        },
        AuditEntrySchema,
      );
      return result;
    } catch (error) {
      await tx.rollback();
      throw error;
    }
  });
}

export async function revisionStatus(root: string, chapter: string) {
  const id = assertSafeId(chapter, 'chapterId');
  const ledger = await readJsonFile(at(root, paths.gates), GatesLedgerSchema);
  const p = await active(root, id, ledger);
  if (!p) return null;
  const base = await readBaseline(root, id, p.baselineHash);
  const bytes = await fs.readFile(at(root, candidateFile(p)));
  const valid = reconstruct(base, p.ranges, p.replacements).equals(bytes) &&
    sha256String(await fs.readFile(at(root, published(id)))) === p.baselineHash;
  return {
    chapterId: id, permissionId: p.permissionId, baselineHash: p.baselineHash,
    sourceDraftHash: p.sourceDraftHash,
    candidateHash: sha256String(bytes), ranges: p.ranges, valid,
    baseline: base.toString('utf8'), candidate: bytes.toString('utf8'),
    changes: p.replacements.map(({ start, end, text }) => ({
      start, end, before: base.subarray(start, end).toString('utf8'), after: text,
    })),
  };
}
