import fs from 'node:fs/promises';
import path from 'node:path';
import { stringify } from 'yaml';
import { z } from 'zod';
import { isNovelError, NovelError, EXIT_GATE_BLOCK } from '../errors.js';
import { GatesLedgerSchema, InkosBaselineSchema } from '../schemas/index.js';
import {
  atomicWriteFile,
  atomicWriteJson,
  readJsonFile,
  loadBookConfig,
  sha256File,
  WORKSPACE_PATHS,
  assertValidWorkspace,
  resolveWithinBookRoot,
  withWorkspaceLock,
  pathExists,
} from '../storage/index.js';
import { initBookWorkspace } from './workspace-init.js';
import { destination, invalid, locate, snapshot, type Source } from './inkos-source.js';
import { convertPlanning, Index, text } from './inkos-planning.js';
import { baselineFile, Report, reportFile, migration, baselineDrift } from './migration.js';
import { checkPinnedBudget } from './pinned-budget.js';
import { loadAndValidateOutline } from './outline.js';
import { materializeWorkspaceContinuityState, writeMaterializedSnapshot } from './continuity.js';

async function build(root: string, source: Source) {
  function json(rel: string): unknown {
    try {
      return JSON.parse(text(source, rel));
    } catch {
      return invalid('INVALID_SOURCE_JSON', rel);
    }
  }
  const book = z
    .object({
      title: z.string().trim().min(1),
      targetChapters: z.number().int().positive().optional(),
      chapterWordCount: z.number().int().positive().optional(),
    })
    .parse(json('book.json'));
  const index = Index.parse(json('chapters/index.json')).sort((a, b) => a.number - b.number);
  const files = new Map<number, string>();
  for (const file of source.files.keys()) {
    const match = /^chapters\/(\d+)_(.+)\.md$/.exec(file);
    if (!match) continue;
    const n = Number(match[1]);
    if (files.has(n)) invalid('DUPLICATE_CHAPTER', file);
    if (index[n - 1]?.number !== n || index[n - 1]?.title !== match[2]) invalid('INDEX_MISMATCH', file);
    files.set(n, file);
  }
  if (files.size !== index.length || index.some((r, i) => r.number !== i + 1 || !files.has(i + 1))) {
    invalid('CHAPTER_GAP', 'Chapter files must match chapters/index.json one-to-one from 1');
  }

  await initBookWorkspace({ bookRoot: root, title: book.title });
  const config = await loadBookConfig(root);
  await atomicWriteFile(
    path.join(root, WORKSPACE_PATHS.bookConfig),
    stringify({
      ...config,
      targetChapters: book.targetChapters,
      targetWordCount: book.chapterWordCount,
      importedFrom: 'inkos',
    }),
  );
  for (const [file, data] of source.files) {
    await atomicWriteFile(path.join(root, '.novel/inkos/source', file), data);
  }
  const chapters = [];
  for (const row of index) {
    const file = files.get(row.number)!;
    const chapterId = 'ch-' + String(row.number).padStart(3, '0');
    const target = 'chapters/' + chapterId + '.md';
    await atomicWriteFile(path.join(root, target), source.files.get(file)!);
    const targetHash = await sha256File(path.join(root, target));
    if (targetHash !== source.sources[file]) invalid('RECEIPT_MISMATCH', file);
    chapters.push({ chapterId, source: file, target, sourceHash: source.sources[file], targetHash });
  }

  const planning = await convertPlanning(root, source, book.title);
  const gatesPath = path.join(root, WORKSPACE_PATHS.gates);
  const gates = await readJsonFile(gatesPath, GatesLedgerSchema);
  gates.gates.book!.sourceHashes[WORKSPACE_PATHS.bookOutline] = await sha256File(
    path.join(root, WORKSPACE_PATHS.bookOutline),
  );
  await atomicWriteJson(gatesPath, gates);
  const stateFile = 'story/state/current_state.json';
  const manifestFile = 'story/state/manifest.json';
  const hooksFile = 'story/state/hooks.json';
  const rowsFile = 'story/state/chapter_summaries.json';
  const watermark = z.number().int().nonnegative();
  const state = z.object({ chapter: watermark, facts: z.array(z.unknown()) }).parse(json(stateFile));
  const manifest = source.files.has(manifestFile)
    ? z.object({ lastAppliedChapter: watermark }).parse(json(manifestFile)).lastAppliedChapter
    : null;
  const hooks = source.files.has(hooksFile)
    ? z.object({ hooks: z.array(z.unknown()) }).parse(json(hooksFile)).hooks
    : [];
  const rows = source.files.has(rowsFile)
    ? z.object({ rows: z.array(z.object({ chapter: watermark }).passthrough()) }).parse(json(rowsFile)).rows
    : [];
  const baseline = InkosBaselineSchema.parse({ ...state, hooks, summaries: rows });
  if (new Set(baseline.hooks.map((h) => h.hookId)).size !== hooks.length)
    invalid('DUPLICATE_HOOK', hooksFile);
  const prose = index.length;
  const pending = index.filter((row) => row.pendingStateProjection);
  const watermarks = {
    prose,
    index: pending.at(-1)?.pendingStateProjection?.lastAppliedChapter ?? prose,
    manifest,
    state: state.chapter,
    summaries: rows.reduce((n, r) => Math.max(n, r.chapter), 0),
  };
  const conflicts: string[] = [];
  for (const r of pending)
    conflicts.push('chapters/index.json #' + r.number + ' ' + JSON.stringify(r.pendingStateProjection));
  if (manifest !== prose || pending.length) conflicts.push(manifestFile + ' lastAppliedChapter=' + manifest);
  if (state.chapter !== prose || pending.length) conflicts.push(stateFile + ' chapter=' + state.chapter);
  if (rows.length !== prose || rows.some((r, i) => r.chapter !== i + 1))
    conflicts.push(rowsFile + ' incomplete coverage');
  if (!source.files.has(hooksFile)) conflicts.push(hooksFile + ' missing');
  if (
    baseline.facts.some((f) => (f.sourceChapter ?? 0) > prose || (f.validFromChapter ?? 0) > prose) ||
    baseline.hooks.some((h) => h.startChapter > prose) ||
    rows.some((r) => r.chapter > prose)
  ) {
    invalid('FUTURE_PROJECTION', 'Projection extends past the last preserved chapter');
  }
  await atomicWriteJson(path.join(root, baselineFile), baseline);
  const baselineHash = await sha256File(path.join(root, baselineFile));
  let budgetOverages: unknown[] = [];
  try {
    await checkPinnedBudget(root, config.contextBudget);
  } catch (e) {
    if (!isNovelError(e) || e.code !== 'PINNED_BUDGET_EXCEEDED') throw e;
    budgetOverages = e.details as unknown[];
  }
  const report = Report.parse({
    status:
      conflicts.length || budgetOverages.length ? 'preserved_pending_reconciliation' : 'ready_to_continue',
    sources: source.sources,
    chapters,
    baselineHash,
    conflicts,
    watermarks,
    budgetOverages,
    facts: baseline.facts.length,
    hooks: hooks.length,
    unanchoredHooks: baseline.hooks.filter((h) => !h.startChapter).length,
    planning,
    coverageGaps: prose
      ? ['Scene', 'evidence_quote', 'Read-Set', 'Story Time', 'hook advancement history']
      : [],
    historicalOnly: ['chapters/index.json#observations', 'story/prewriting/state.json'],
    reconcile: 'novel reconcile-inkos --adopt current --reason <reason> --through-order-key <story-time>',
  });
  await atomicWriteJson(path.join(root, reportFile), report);
  const { result } = await loadAndValidateOutline(root);
  if (!result.ok) invalid('INVALID_OUTLINE', JSON.stringify(result.errors));
  if (report.status === 'ready_to_continue') {
    await writeMaterializedSnapshot(root, await materializeWorkspaceContinuityState(root));
  }
  return report;
}

export async function importInkos(input: string, output?: string) {
  const { work, root } = await locate(input);
  const out = await destination(work, output);
  const source = await snapshot(root, work);
  const temp = await fs.mkdtemp(path.join(path.dirname(out), '.' + path.basename(out) + '.tmp-'));
  try {
    const report = await build(temp, source);
    if ((await baselineDrift(temp, report)).length) invalid('RECEIPT_MISMATCH', temp);
    const verified = await locate(input);
    if (
      verified.root !== root ||
      verified.work !== work ||
      JSON.stringify((await snapshot(root, work)).sources) !== JSON.stringify(source.sources)
    ) {
      invalid('SOURCE_CHANGED', 'InkOS source changed during import');
    }
    if ((await destination(work, output)) !== out) invalid('TARGET_CHANGED', out);
    await fs.rename(temp, out);
    return { ...report, bookPath: out };
  } catch (error) {
    await fs.rm(temp, { recursive: true, force: true });
    throw error;
  }
}

export async function reconcile(
  root: string,
  options: { adopt: string; reason: string; throughOrderKey: string },
) {
  await assertValidWorkspace(root);
  return withWorkspaceLock(root, async () => {
    const report = await migration(root);
    if (
      !report ||
      options.adopt !== 'current' ||
      report.adoption ||
      !options.reason.trim() ||
      !options.throughOrderKey.trim()
    ) {
      throw new NovelError(
        'INVALID_ADOPTION',
        EXIT_GATE_BLOCK,
        'Select the current projection once with a reason and Story Time boundary.',
      );
    }
    if (report.watermarks.state !== report.watermarks.prose || (await baselineDrift(root, report)).length) {
      throw new NovelError(
        'BASELINE_DRIFT',
        EXIT_GATE_BLOCK,
        'Restore the verified full projection before adoption.',
      );
    }
    for (const [file, hash] of Object.entries(report.sources)) {
      if ((await sha256File(resolveWithinBookRoot(root, '.novel/inkos/source/' + file))) !== hash) {
        throw new NovelError('SOURCE_DRIFT', EXIT_GATE_BLOCK, file);
      }
    }
    const config = await loadBookConfig(root);
    const limits = config.contextBudget;
    await checkPinnedBudget(root, {
      ...limits,
      maxPinnedAxiomsChars: Math.min(1500, limits.maxPinnedAxiomsChars),
      maxStyleGuideChars: Math.min(1200, limits.maxStyleGuideChars),
    });
    const { result } = await loadAndValidateOutline(root);
    if (!result.ok)
      throw new NovelError('INVALID_OUTLINE', EXIT_GATE_BLOCK, 'Fix outline errors', result.errors);
    const pinnedHashes: Record<string, string> = {};
    for (const rel of ['canon/axioms/core.md', WORKSPACE_PATHS.styleGuide]) {
      const file = resolveWithinBookRoot(root, rel);
      if (await pathExists(file)) pinnedHashes[rel] = await sha256File(file);
    }
    for (const violation of report.budgetOverages) {
      for (const rel of violation.paths) {
        if (!pinnedHashes[rel])
          throw new NovelError(
            'MISSING_REVISION',
            EXIT_GATE_BLOCK,
            'Provide the revised pinned document: ' + rel,
          );
      }
    }
    const updated = Report.parse({
      ...report,
      status: 'ready_to_continue',
      adoption: {
        baseline: options.adopt,
        reason: options.reason,
        throughOrderKey: options.throughOrderKey,
        recordedAt: new Date().toISOString(),
        baselineHash: report.baselineHash,
        pinnedHashes,
      },
    });
    await atomicWriteJson(resolveWithinBookRoot(root, reportFile), updated);
    try {
      await writeMaterializedSnapshot(root, await materializeWorkspaceContinuityState(root));
    } catch (e) {
      await atomicWriteJson(resolveWithinBookRoot(root, reportFile), report);
      throw e;
    }
    return updated;
  });
}
