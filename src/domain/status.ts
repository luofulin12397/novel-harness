import type { PrewriteStatus } from './prewrite-state.js';
import { migration } from './migration.js';
import path from 'node:path';
import { ForeshadowEventSchema, GatesLedgerSchema, type GateRecord, type GatesLedger } from '../schemas/index.js';
import {
  assertValidWorkspace,
  loadGenreProfile,
  readJsonFile,
  readJsonl,
  resolveWithinBookRoot,
  WORKSPACE_PATHS,
} from '../storage/index.js';
import { replayForeshadowing } from './foreshadow.js';
import { inspectGateDrift, type DirtyEntry, type StaleEntry } from './impact.js';

export type { DirtyEntry, StaleEntry };

export interface UnscheduledForeshadowEntry {
  foreshadowId: string;
  chapterId: string;
  description: string;
}

export interface WorkspaceStatusResult {
  migration?: Awaited<ReturnType<typeof migration>>;
  bookPath: string;
  bookId: string;
  title: string;
  profile: string;
  dirty: DirtyEntry[];
  stale: StaleEntry[];
  unscheduledForeshadow: UnscheduledForeshadowEntry[];
  prewrite?: PrewriteStatus;
  baselines?: GatesLedger['baselines'];
  gates: Record<string, GateRecord>;
}

export async function getWorkspaceStatus(
  bookRootInput: string,
  snapshot?: { file: string; contentHash: string },
): Promise<WorkspaceStatusResult> {
  const bookRoot = path.resolve(bookRootInput);
  const bookConfig = await assertValidWorkspace(bookRoot);
  const genreProfile = await loadGenreProfile(bookRoot, bookConfig.profile);

  const gatesPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.gates);
  const gatesLedger = await readJsonFile(gatesPath, GatesLedgerSchema);

  const foreshadowPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.foreshadowEvents);
  const foreshadowEvents = await readJsonl(foreshadowPath, ForeshadowEventSchema);

  const { dirty, stale, effectiveGates, prewrite } = await inspectGateDrift(bookRoot, gatesLedger, snapshot);

  const replayedThreads = replayForeshadowing(foreshadowEvents, { strict: false });
  const unscheduledForeshadow: UnscheduledForeshadowEntry[] = replayedThreads
    .filter((thread) => thread.status === 'unscheduled')
    .map((thread) => ({
      foreshadowId: thread.foreshadowId,
      chapterId: thread.plantedInChapter ?? thread.lastChapterId,
      description: thread.description,
    }));

  return {
    migration: await migration(bookRoot),
    bookPath: bookRoot,
    bookId: bookConfig.id,
    title: bookConfig.title,
    profile: genreProfile.name,
    dirty,
    stale,
    unscheduledForeshadow,
    baselines: gatesLedger.baselines,
    prewrite,
    gates: effectiveGates,
  };
}
