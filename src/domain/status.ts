import path from 'node:path';
import {
  ForeshadowEventSchema,
  GatesLedgerSchema,
  type ForeshadowEvent,
  type GateRecord,
  type GateTargetType,
} from '../schemas/index.js';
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

function findUnscheduledForeshadowing(events: ForeshadowEvent[]): UnscheduledForeshadowEntry[] {
  const ordered = [...events].sort((a, b) => a.seq - b.seq);
  const state = new Map<
    string,
    { status: 'unscheduled' | 'scheduled' | 'closed'; chapterId: string; description: string }
  >();

  for (const ev of ordered) {
    switch (ev.op) {
      case 'plant': {
        if (ev.origin === 'prose') {
          state.set(ev.foreshadowId, {
            status: 'unscheduled',
            chapterId: ev.chapterId,
            description: ev.description,
          });
        } else {
          state.set(ev.foreshadowId, {
            status: 'scheduled',
            chapterId: ev.chapterId,
            description: ev.description,
          });
        }
        break;
      }
      case 'plan':
      case 'schedule': {
        const existing = state.get(ev.foreshadowId);
        state.set(ev.foreshadowId, {
          status: 'scheduled',
          chapterId: existing?.chapterId ?? ev.chapterId,
          description: ev.description || existing?.description || '',
        });
        break;
      }
      case 'pay_off':
      case 'retire':
      case 'demote_callback': {
        const existing = state.get(ev.foreshadowId);
        state.set(ev.foreshadowId, {
          status: 'closed',
          chapterId: existing?.chapterId ?? ev.chapterId,
          description: existing?.description ?? ev.description,
        });
        break;
      }
      case 'advance':
        break;
    }
  }

  const unscheduled: UnscheduledForeshadowEntry[] = [];
  for (const [foreshadowId, info] of state.entries()) {
    if (info.status === 'unscheduled') {
      unscheduled.push({
        foreshadowId,
        chapterId: info.chapterId,
        description: info.description,
      });
    }
  }
  return unscheduled;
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

  const unscheduledForeshadow = findUnscheduledForeshadowing(foreshadowEvents);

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
