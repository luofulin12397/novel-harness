import { z } from 'zod';
import { EXIT_GATE_BLOCK, NovelError } from '../errors.js';
import { InkosBaselineSchema } from '../schemas/state.js';
import { pathExists, readJsonFile, resolveWithinBookRoot, sha256File } from '../storage/index.js';

export const reportFile = '.novel/inkos/manifest.json';
export const baselineFile = '.novel/inkos/baseline.json';
const receipt = z.object({
  chapterId: z.string(),
  source: z.string(),
  target: z.string(),
  sourceHash: z.string(),
  targetHash: z.string(),
});
export const Report = z
  .object({
    status: z.enum(['ready_to_continue', 'preserved_pending_reconciliation']),
    sources: z.record(z.string()),
    chapters: z.array(receipt),
    baselineHash: z.string(),
    watermarks: z.record(z.number().nullable()),
    facts: z.number(),
    hooks: z.number(),
    unanchoredHooks: z.number(),
    conflicts: z.array(z.string()),
    budgetOverages: z.array(
      z.object({
        paths: z.array(z.string()),
        measured: z.number(),
        limit: z.number(),
        overage: z.number(),
      }),
    ),
    planning: z.object({
      parts: z.number(),
      events: z.number(),
      roles: z.number(),
      eventHashes: z.record(z.string()),
    }),
    reconcile: z.string(),
    coverageGaps: z.array(z.string()),
    adoption: z
      .object({
        baseline: z.literal('current'),
        reason: z.string().trim().min(1),
        throughOrderKey: z.string().trim().min(1),
        recordedAt: z.string(),
        baselineHash: z.string(),
        pinnedHashes: z.record(z.string()),
      })
      .optional(),
  })
  .passthrough();

export async function migration(root: string) {
  const file = resolveWithinBookRoot(root, reportFile);
  if (!(await pathExists(file))) {
    if (await pathExists(resolveWithinBookRoot(root, '.novel/inkos'))) {
      throw new NovelError('MISSING_MIGRATION_REPORT', EXIT_GATE_BLOCK, reportFile);
    }
    return undefined;
  }
  return readJsonFile(file, Report);
}

export async function baselineDrift(root: string, report: z.infer<typeof Report>) {
  const expected = [
    ...report.chapters.map((c) => [c.target, c.targetHash] as const),
    [baselineFile, report.baselineHash] as const,
  ];
  const dirty = [];
  for (const [file, expectedHash] of expected) {
    const abs = resolveWithinBookRoot(root, file);
    const actual = (await pathExists(abs)) ? await sha256File(abs) : undefined;
    if (actual !== expectedHash)
      dirty.push({
        targetType: 'book' as const,
        targetId: 'book',
        file,
        expectedHash,
        ...(actual
          ? { reason: 'hash_mismatch' as const, actualHash: actual }
          : { reason: 'missing' as const }),
      });
  }
  return dirty;
}

export async function requireContinuation(root: string, chapterId?: string) {
  const report = await migration(root);
  if (!report) return;
  if (
    report.status !== 'ready_to_continue' ||
    ((report.conflicts.length || report.budgetOverages.length) && !report.adoption)
  ) {
    throw new NovelError(
      'MIGRATION_PENDING',
      EXIT_GATE_BLOCK,
      'Reconcile the InkOS projection and pinned budgets before continuing. See novel status.',
      report.conflicts,
    );
  }
  if (chapterId && /^ch-\d+$/.test(chapterId) && Number(chapterId.slice(3)) <= report.chapters.length) {
    throw new NovelError(
      'IMPORTED_CHAPTER',
      EXIT_GATE_BLOCK,
      'Imported history already contains ' + chapterId,
    );
  }
  const dirty = await baselineDrift(root, report);
  if (dirty.length)
    throw new NovelError('BASELINE_DRIFT', EXIT_GATE_BLOCK, 'Imported history changed', dirty);
}

export async function visibleBaseline(root: string, orderKey?: string, inclusive = true) {
  const report = await migration(root);
  if (!report || report.status !== 'ready_to_continue') return;
  const boundary = report.adoption?.throughOrderKey;
  // Chapter numbers cannot establish Story Time. Unknown snapshots are latest-only.
  if (orderKey !== undefined && (!boundary || orderKey < boundary || (!inclusive && orderKey === boundary)))
    return;
  const file = resolveWithinBookRoot(root, baselineFile);
  if ((await sha256File(file)) !== report.baselineHash) {
    throw new NovelError('BASELINE_DRIFT', EXIT_GATE_BLOCK, baselineFile);
  }
  return readJsonFile(file, InkosBaselineSchema);
}
