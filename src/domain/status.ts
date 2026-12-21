import path from 'node:path';
import {
  ForeshadowEventSchema,
  GatesLedgerSchema,
  type GateRecord,
  type GateTargetType,
} from '../schemas/index.js';
import { replayForeshadowing } from './foreshadow.js';
import {
  assertValidWorkspace,
  loadGenreProfile,
  pathExists,
  readJsonFile,
  readJsonl,
  resolveWithinBookRoot,
  sha256File,
  WORKSPACE_PATHS,
} from '../storage/index.js';

export interface DirtyEntry {
  targetId: string;
  targetType: GateTargetType;
  file?: string;
  reason: 'hash_mismatch' | 'missing' | 'marked_dirty';
  expectedHash?: string;
  actualHash?: string;
}

export interface StaleEntry {
  targetId: string;
  targetType: GateTargetType;
  note?: string;
}

export interface UnscheduledForeshadowEntry {
  foreshadowId: string;
  chapterId: string;
  description: string;
}

export interface WorkspaceStatusResult {
  bookPath: string;
  bookId: string;
  title: string;
  profile: string;
  dirty: DirtyEntry[];
  stale: StaleEntry[];
  unscheduledForeshadow: UnscheduledForeshadowEntry[];
  gates: Record<string, GateRecord>;
}

export async function getWorkspaceStatus(bookRootInput: string): Promise<WorkspaceStatusResult> {
  const bookRoot = path.resolve(bookRootInput);
  const bookConfig = await assertValidWorkspace(bookRoot);
  const genreProfile = await loadGenreProfile(bookRoot, bookConfig.profile);

  const gatesPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.gates);
  const gatesLedger = await readJsonFile(gatesPath, GatesLedgerSchema);

  const foreshadowPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.foreshadowEvents);
  const foreshadowEvents = await readJsonl(foreshadowPath, ForeshadowEventSchema);

  const dirty: DirtyEntry[] = [];
  const stale: StaleEntry[] = [];
  const effectiveGates: Record<string, GateRecord> = {};

  for (const [gateKey, record] of Object.entries(gatesLedger.gates)) {
    let hashMismatchDetected = false;

    for (const [relFile, expectedHash] of Object.entries(record.sourceHashes)) {
      const absFile = resolveWithinBookRoot(bookRoot, relFile);
      if (!(await pathExists(absFile))) {
        hashMismatchDetected = true;
        dirty.push({
          targetId: record.targetId,
          targetType: record.targetType,
          file: relFile,
          reason: 'missing',
          expectedHash,
        });
        continue;
      }

      const actualHash = await sha256File(absFile);
      if (actualHash !== expectedHash) {
        hashMismatchDetected = true;
        dirty.push({
          targetId: record.targetId,
          targetType: record.targetType,
          file: relFile,
          reason: 'hash_mismatch',
          expectedHash,
          actualHash,
        });
      }
    }

    const effectiveStatus = hashMismatchDetected ? 'dirty' : record.status;

    if (!hashMismatchDetected && record.status === 'dirty') {
      dirty.push({
        targetId: record.targetId,
        targetType: record.targetType,
        reason: 'marked_dirty',
      });
    }

    if (effectiveStatus === 'stale') {
      stale.push({
        targetId: record.targetId,
        targetType: record.targetType,
        ...(record.note ? { note: record.note } : {}),
      });
    }

    effectiveGates[gateKey] = {
      ...record,
      status: effectiveStatus,
    };
  }

  const replayedThreads = replayForeshadowing(foreshadowEvents, { strict: false });
  const unscheduledForeshadow: UnscheduledForeshadowEntry[] = replayedThreads
    .filter((thread) => thread.status === 'unscheduled')
    .map((thread) => ({
      foreshadowId: thread.foreshadowId,
      chapterId: thread.plantedInChapter ?? thread.lastChapterId,
      description: thread.description,
    }));

  return {
    bookPath: bookRoot,
    bookId: bookConfig.id,
    title: bookConfig.title,
    profile: genreProfile.name,
    dirty,
    stale,
    unscheduledForeshadow,
    gates: effectiveGates,
  };
}
