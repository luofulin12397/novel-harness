import fs from 'node:fs/promises';
import path from 'node:path';
import {
  type ChapterOutline,
  type CommittedSceneDelta,
  type CriticIssue,
  type CriticReport,
  type EventOutline,
  type FactRef,
  type ForeshadowEvent,
  type GateRecord,
  type GatesLedger,
  type GateTargetType,
  type SceneDelta,
  type StaleConflictReason,
  type StaleConflictSummary,
  type StateMutation,
} from '../schemas/index.js';
import {
  pathExists,
  resolveWithinBookRoot,
  sha256File,
  toBookRelativePath,
} from '../storage/index.js';
import {
  compareOrderKey,
  extractMutationFactKeys,
  formatFactRefKey,
} from './continuity.js';
import {
  compareChapterOrder,
  replayForeshadowing,
} from './foreshadow.js';
import { loadAndValidateOutline } from './outline.js';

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
  conflict?: StaleConflictSummary;
}

export interface StaleImpactRecord {
  chapterId: string;
  conflict: StaleConflictSummary;
}

export interface GateDriftInspectionResult {
  dirty: DirtyEntry[];
  stale: StaleEntry[];
  effectiveGates: Record<string, GateRecord>;
}

/**
 * Recursively collects all Markdown files under `canon/` as sorted book-relative POSIX paths.
 */
export async function collectCanonMarkdownFiles(bookRootInput: string): Promise<string[]> {
  const bookRoot = path.resolve(bookRootInput);
  const canonAbsDir = resolveWithinBookRoot(bookRoot, 'canon');
  if (!(await pathExists(canonAbsDir))) {
    return [];
  }

  const results: string[] = [];

  async function walk(absDir: string): Promise<void> {
    const entries = await fs.readdir(absDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const absPath = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        await walk(absPath);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        results.push(toBookRelativePath(bookRoot, absPath));
      }
    }
  }

  await walk(canonAbsDir);
  results.sort((a, b) => a.localeCompare(b));
  return results;
}

/**
 * Computes SHA-256 hashes for tracked Markdown files, optionally including all `canon/**\/*.md` files.
 */
export async function computeTrackedSourceHashes(
  bookRootInput: string,
  relFiles: readonly string[],
  options: { includeCanon?: boolean } = {},
): Promise<Record<string, string>> {
  const bookRoot = path.resolve(bookRootInput);
  const allFiles = [...relFiles];
  if (options.includeCanon) {
    const canonFiles = await collectCanonMarkdownFiles(bookRoot);
    allFiles.push(...canonFiles);
  }

  const uniqueSorted = [...new Set(allFiles)].sort((a, b) => a.localeCompare(b));
  const hashes: Record<string, string> = {};
  for (const relFile of uniqueSorted) {
    const absFile = resolveWithinBookRoot(bookRoot, relFile);
    if (await pathExists(absFile)) {
      hashes[relFile] = await sha256File(absFile);
    }
  }
  return hashes;
}

/**
 * Returns true if any tracked source file on a GateRecord is missing or has a SHA-256 hash mismatch.
 */
export async function isGateRecordDrifted(
  bookRootInput: string,
  record: GateRecord,
): Promise<boolean> {
  const bookRoot = path.resolve(bookRootInput);
  for (const [relFile, expectedHash] of Object.entries(record.sourceHashes)) {
    const absFile = resolveWithinBookRoot(bookRoot, relFile);
    if (!(await pathExists(absFile))) {
      return true;
    }
    const actualHash = await sha256File(absFile);
    if (actualHash !== expectedHash) {
      return true;
    }
  }
  return false;
}

/**
 * Inspects all GateRecords in `.novel/gates.json` for direct human Markdown edits (hash drift)
 * across tracked Chapter, Outline, and Canon files. Any hash drift revokes `approved` status
 * in the returned effective view and records a `DirtyEntry`.
 */
export async function inspectGateDrift(
  bookRootInput: string,
  gatesLedger: GatesLedger,
): Promise<GateDriftInspectionResult> {
  const bookRoot = path.resolve(bookRootInput);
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
        ...(record.note !== undefined ? { note: record.note } : {}),
        ...(record.staleConflict !== undefined ? { conflict: record.staleConflict } : {}),
      });
    }

    effectiveGates[gateKey] = {
      ...record,
      status: effectiveStatus,
    };
  }

  return {
    dirty,
    stale,
    effectiveGates,
  };
}

/**
 * Filters Workspace `DirtyEntry[]` down to entries that block `context build` or `lint`
 * for a target Chapter (any dirty Canon file, dirty Book/Part/Event ancestor, or dirty
 * upstream Chapter in delivery order).
 */
export function filterBlockingDirtyEntries(
  dirty: readonly DirtyEntry[],
  context: {
    chapterId: string;
    chapterOrder: ReadonlyArray<string>;
    chapterEventIds: ReadonlySet<string>;
    chapterPartIds: ReadonlySet<string>;
  },
): DirtyEntry[] {
  const blocking: DirtyEntry[] = [];

  for (const entry of dirty) {
    // Any Canon file hash mismatch or missing Canon file always blocks assembly.
    if (entry.file !== undefined && entry.file.startsWith('canon/')) {
      blocking.push(entry);
      continue;
    }

    if (entry.targetType === 'book') {
      blocking.push(entry);
      continue;
    }

    if (entry.targetType === 'part') {
      if (context.chapterPartIds.size === 0 || context.chapterPartIds.has(entry.targetId)) {
        blocking.push(entry);
      }
      continue;
    }

    if (entry.targetType === 'event') {
      if (context.chapterEventIds.has(entry.targetId)) {
        blocking.push(entry);
      }
      continue;
    }

    if (entry.targetType === 'chapter' && entry.targetId !== context.chapterId) {
      // Upstream chapter (strictly earlier in delivery order) blocks downstream context build.
      if (compareChapterOrder(entry.targetId, context.chapterId, context.chapterOrder) < 0) {
        blocking.push(entry);
      }
    }
  }

  return blocking;
}

/**
 * Canonicalizes a StateMutation excluding `evidenceQuote` so prose rewordings that keep
 * identical state transitions do not trigger spurious downstream stale invalidations.
 */
function canonicalMutationSignature(mutation: StateMutation): string {
  const { evidenceQuote: _ignored, ...rest } = mutation;
  return JSON.stringify(rest);
}

function buildFactKeySignatureMap(scenes: readonly SceneDelta[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const scene of scenes) {
    for (const mutation of scene.mutations) {
      const sig = canonicalMutationSignature(mutation);
      const keys = extractMutationFactKeys(mutation);
      for (const key of keys) {
        const list = map.get(key) ?? [];
        list.push(sig);
        map.set(key, list);
      }
    }
  }

  for (const [key, list] of map.entries()) {
    list.sort((a, b) => a.localeCompare(b));
    map.set(key, list);
  }
  return map;
}

/**
 * Diffs old vs new SceneDelta mutations for a Chapter and returns the minimal set of
 * `FactRef` keys whose committed state transitions changed.
 */
export function diffSceneDeltaMutations(
  previousScenes: readonly SceneDelta[],
  nextScenes: readonly SceneDelta[],
): Set<string> {
  const beforeMap = buildFactKeySignatureMap(previousScenes);
  const afterMap = buildFactKeySignatureMap(nextScenes);
  const allKeys = new Set<string>([...beforeMap.keys(), ...afterMap.keys()]);
  const changed = new Set<string>();

  for (const key of allKeys) {
    const beforeList = beforeMap.get(key) ?? [];
    const afterList = afterMap.get(key) ?? [];
    if (
      beforeList.length !== afterList.length ||
      beforeList.some((sig, idx) => sig !== afterList[idx])
    ) {
      changed.add(key);
    }
  }

  return changed;
}

/**
 * Extracts canonical `FactRef` keys from a Scene's Read-Set entry (with field alias normalization).
 */
export function extractReadSetFactKeys(ref: Pick<FactRef, 'kind' | 'entityId' | 'field'>): string[] {
  const keys = new Set<string>([formatFactRefKey(ref)]);

  if (ref.kind === 'character') {
    if (ref.field === 'has') {
      keys.add(`character:${ref.entityId}:possessions`);
    } else if (ref.field === 'injured') {
      keys.add(`character:${ref.entityId}:injuries`);
    }
  }

  return [...keys];
}

/**
 * Extracts canonical `FactRef` keys referenced by an Event precondition expression
 * (matching the condition grammar in `continuity.ts`).
 */
export function extractPreconditionFactKeys(condition: string): string[] {
  let expr = condition.trim();
  if (expr.length === 0) return [];
  if (expr.startsWith('!')) {
    expr = expr.slice(1).trim();
  }
  if (expr.length === 0) return [];

  if (expr.startsWith('reader_knows:')) {
    const propId = expr.slice('reader_knows:'.length).trim();
    return propId.length > 0 ? [`epistemic:reader:${propId}`] : [];
  }

  if (expr.startsWith('epistemic:')) {
    const rest = expr.slice('epistemic:'.length);
    const eqIdx = rest.indexOf('=');
    const lhs = (eqIdx > 0 ? rest.slice(0, eqIdx) : rest).trim();
    const dotIdx = lhs.indexOf('.');
    if (dotIdx > 0) {
      const holderId = lhs.slice(0, dotIdx);
      const propPart = lhs.slice(dotIdx + 1);
      if (holderId.length > 0 && propPart.length > 0) {
        return [`epistemic:${holderId}:${propPart}`];
      }
    }
    return [];
  }

  if (expr.startsWith('character:')) {
    const rest = expr.slice('character:'.length);
    const eqIdx = rest.indexOf('=');
    if (eqIdx > 0) {
      const lhs = rest.slice(0, eqIdx).trim();
      const expected = rest.slice(eqIdx + 1).trim();
      const dotIdx = lhs.lastIndexOf('.');
      if (dotIdx > 0) {
        const charId = lhs.slice(0, dotIdx);
        const field = lhs.slice(dotIdx + 1);
        if (field === 'has' || field === 'possessions') {
          const keys = [`character:${charId}:possessions`];
          if (expected.length > 0) {
            keys.push(`item:${expected}:holder`);
          }
          return keys;
        }
        if (field === 'injured' || field === 'injuries') {
          return [`character:${charId}:injuries`];
        }
        return [`character:${charId}:${field}`];
      }
    }
    return [];
  }

  const worldExpr = expr.startsWith('world:') ? expr.slice('world:'.length) : expr;
  const eqIdx = worldExpr.indexOf('=');
  const key = (eqIdx > 0 ? worldExpr.slice(0, eqIdx) : worldExpr).trim();
  return key.length > 0 ? [`world:global:${key}`] : [];
}

export interface ForeshadowChangeSummary {
  foreshadowId: string;
  changeKind: 'retracted' | 'modified';
  retractedOp?: 'plant' | 'advance' | 'pay_off';
  detail: string;
}

function canonicalForeshadowEventSignature(ev: ForeshadowEvent): string {
  return JSON.stringify({
    op: ev.op,
    origin: ev.origin,
    revealMode: ev.revealMode,
    targetAnchor: ev.targetAnchor ?? null,
    description: ev.description,
    storyTime: ev.storyTime.orderKey,
  });
}

/**
 * Detects Foreshadowing threads retracted or modified when a Chapter is committed/recommitted.
 */
export function detectChangedForeshadowThreads(params: {
  chapterId: string;
  previousEvents: readonly ForeshadowEvent[];
  appendedEvents: readonly ForeshadowEvent[];
}): Map<string, ForeshadowChangeSummary> {
  const { chapterId, previousEvents, appendedEvents } = params;
  const changes = new Map<string, ForeshadowChangeSummary>();

  // Index the latest prior non-retract event per (foreshadowId, op) for this chapter.
  const priorByKey = new Map<string, ForeshadowEvent>();
  for (const ev of previousEvents) {
    if (ev.chapterId !== chapterId) continue;
    if (ev.op === 'retract' && ev.retractedOp) {
      priorByKey.delete(`${ev.foreshadowId}::${ev.retractedOp}`);
    } else {
      priorByKey.set(`${ev.foreshadowId}::${ev.op}`, ev);
    }
  }

  for (const ev of appendedEvents) {
    if (ev.chapterId !== chapterId) continue;

    if (ev.op === 'retract') {
      changes.set(ev.foreshadowId, {
        foreshadowId: ev.foreshadowId,
        changeKind: 'retracted',
        ...(ev.retractedOp !== undefined ? { retractedOp: ev.retractedOp } : {}),
        detail: `retracted ${ev.retractedOp ?? 'operation'} in ${chapterId}`,
      });
      continue;
    }

    const prior = priorByKey.get(`${ev.foreshadowId}::${ev.op}`);
    if (
      prior &&
      canonicalForeshadowEventSignature(prior) !== canonicalForeshadowEventSignature(ev)
    ) {
      if (!changes.has(ev.foreshadowId)) {
        changes.set(ev.foreshadowId, {
          foreshadowId: ev.foreshadowId,
          changeKind: 'modified',
          detail: `modified ${ev.op} in ${chapterId}`,
        });
      }
    }
  }

  return changes;
}

function getEarliestOrderKey(scenes: readonly SceneDelta[]): string | undefined {
  let earliest: string | undefined;
  for (const s of scenes) {
    if (earliest === undefined || compareOrderKey(s.storyTime.orderKey, earliest) < 0) {
      earliest = s.storyTime.orderKey;
    }
  }
  return earliest;
}

function buildConflictSummaryText(
  sourceChapterId: string,
  reasons: readonly StaleConflictReason[],
): string {
  const parts: string[] = [];
  const readSetKeys = [
    ...new Set(reasons.filter((r) => r.kind === 'read_set' && r.factKey).map((r) => r.factKey!)),
  ];
  const precondEvents = [
    ...new Set(
      reasons.filter((r) => r.kind === 'event_precondition' && r.eventId).map((r) => r.eventId!),
    ),
  ];
  const fsIds = [
    ...new Set(
      reasons.filter((r) => r.kind === 'foreshadow' && r.foreshadowId).map((r) => r.foreshadowId!),
    ),
  ];

  if (readSetKeys.length > 0) {
    parts.push(`Read-Set dependency on changed fact(s): ${readSetKeys.join(', ')}`);
  }
  if (precondEvents.length > 0) {
    parts.push(`Event precondition dependency in ${precondEvents.join(', ')}`);
  }
  if (fsIds.length > 0) {
    parts.push(`Foreshadowing dependency on ${fsIds.join(', ')}`);
  }

  return `Upstream revision in ${sourceChapterId}: ${parts.join('; ')}`;
}

/**
 * Computes the minimal set of downstream committed Chapters that become `stale` when an
 * upstream Chapter is committed/recommitted. A downstream Chapter is marked `stale` ONLY if:
 *   1. Its `Read-Set` references any changed `FactRef`, OR
 *   2. Its Event `preconditions` depend on any changed `FactRef`, OR
 *   3. Its Foreshadowing operations depend on a retracted/modified upstream Foreshadowing thread.
 */
export async function computeDownstreamStaleImpact(params: {
  bookRoot: string;
  chapterId: string;
  previousSceneDeltas: readonly CommittedSceneDelta[];
  nextSceneDeltas: readonly CommittedSceneDelta[];
  allAfterScenes: readonly CommittedSceneDelta[];
  previousForeshadowEvents: readonly ForeshadowEvent[];
  appendedForeshadowEvents: readonly ForeshadowEvent[];
  gatesLedger: GatesLedger;
  now: string;
}): Promise<StaleImpactRecord[]> {
  const {
    bookRoot,
    chapterId,
    previousSceneDeltas,
    nextSceneDeltas,
    allAfterScenes,
    previousForeshadowEvents,
    appendedForeshadowEvents,
    gatesLedger,
    now,
  } = params;

  const changedFactKeys = diffSceneDeltaMutations(previousSceneDeltas, nextSceneDeltas);
  const changedForeshadows = detectChangedForeshadowThreads({
    chapterId,
    previousEvents: previousForeshadowEvents,
    appendedEvents: appendedForeshadowEvents,
  });

  if (changedFactKeys.size === 0 && changedForeshadows.size === 0) {
    return [];
  }

  // Load outline chapters & events best-effort (minimal workspaces may omit outline files).
  let chapterOrder: string[] = [];
  const chapterOutlineMap = new Map<string, ChapterOutline>();
  const eventOutlineMap = new Map<string, EventOutline>();
  try {
    const { loaded } = await loadAndValidateOutline(bookRoot, 'all');
    for (const [id, doc] of loaded.chapters.entries()) {
      chapterOutlineMap.set(id, doc.data);
    }
    for (const [id, doc] of loaded.events.entries()) {
      eventOutlineMap.set(id, doc.data);
    }
    chapterOrder = [...chapterOutlineMap.keys()].sort((a, b) => compareChapterOrder(a, b));
  } catch {
    // Graceful fallback when outline is absent or incomplete.
  }

  // Group committed scenes by chapterId.
  const scenesByChapter = new Map<string, CommittedSceneDelta[]>();
  for (const scene of allAfterScenes) {
    const list = scenesByChapter.get(scene.chapterId) ?? [];
    list.push(scene);
    scenesByChapter.set(scene.chapterId, list);
  }

  // Replay foreshadowing after commit to inspect orphaned threads & per-chapter foreshadowing ops.
  const allForeshadowAfter = [...previousForeshadowEvents, ...appendedForeshadowEvents];
  const replayedAfter = replayForeshadowing(allForeshadowAfter, {
    strict: false,
    includeRetracted: true,
  });
  const threadById = new Map(replayedAfter.map((t) => [t.foreshadowId, t]));

  // Active (non-retracted) foreshadowing ops per downstream chapter.
  const foreshadowOpsByChapter = new Map<string, Map<string, Set<string>>>();
  for (const ev of allForeshadowAfter) {
    if (ev.chapterId === 'outline') continue;
    const byFs = foreshadowOpsByChapter.get(ev.chapterId) ?? new Map<string, Set<string>>();
    const ops = byFs.get(ev.foreshadowId) ?? new Set<string>();
    if (ev.op === 'retract' && ev.retractedOp) {
      ops.delete(ev.retractedOp);
    } else if (ev.op !== 'retract') {
      ops.add(ev.op);
    }
    if (ops.size > 0) {
      byFs.set(ev.foreshadowId, ops);
    } else {
      byFs.delete(ev.foreshadowId);
    }
    foreshadowOpsByChapter.set(ev.chapterId, byFs);
  }

  // Collect all committed candidate chapters.
  const candidateChapters = new Set<string>();
  for (const chId of scenesByChapter.keys()) {
    candidateChapters.add(chId);
  }
  for (const [id, gate] of Object.entries(gatesLedger.gates)) {
    if (gate.targetType === 'chapter' && gate.committedDeltaHash !== undefined) {
      candidateChapters.add(id);
    }
  }
  for (const chId of foreshadowOpsByChapter.keys()) {
    candidateChapters.add(chId);
  }
  candidateChapters.delete(chapterId);

  const sourceEarliestOrderKey =
    getEarliestOrderKey(nextSceneDeltas) ?? getEarliestOrderKey(previousSceneDeltas);

  // Filter strictly to downstream chapters (later in delivery order OR later in StoryTime).
  const downstreamChapters = [...candidateChapters]
    .filter((candidateId) => {
      if (compareChapterOrder(chapterId, candidateId, chapterOrder) < 0) {
        return true;
      }
      if (sourceEarliestOrderKey !== undefined) {
        const candidateScenes = scenesByChapter.get(candidateId) ?? [];
        return candidateScenes.some(
          (s) => compareOrderKey(s.storyTime.orderKey, sourceEarliestOrderKey) > 0,
        );
      }
      return false;
    })
    .sort((a, b) => compareChapterOrder(a, b, chapterOrder));

  const impacted: StaleImpactRecord[] = [];

  for (const downstreamId of downstreamChapters) {
    const reasons: StaleConflictReason[] = [];
    const seenReasonKeys = new Set<string>();

    const addReason = (reason: StaleConflictReason): void => {
      const dedupeKey = [
        reason.kind,
        reason.factKey ?? '',
        reason.eventId ?? '',
        reason.condition ?? '',
        reason.foreshadowId ?? '',
        reason.sceneId ?? '',
      ].join('|');
      if (!seenReasonKeys.has(dedupeKey)) {
        seenReasonKeys.add(dedupeKey);
        reasons.push(reason);
      }
    };

    // (a) Read-Set dependency check
    const downstreamScenes = scenesByChapter.get(downstreamId) ?? [];
    for (const scene of downstreamScenes) {
      for (const ref of scene.readSet) {
        const refKeys = extractReadSetFactKeys(ref);
        for (const factKey of refKeys) {
          if (changedFactKeys.has(factKey)) {
            addReason({
              kind: 'read_set',
              sourceChapterId: chapterId,
              factKey,
              sceneId: scene.sceneId,
              message: `Scene "${scene.sceneId}" Read-Set depends on "${factKey}" modified in "${chapterId}"`,
            });
            break;
          }
        }
      }
    }

    // (b) Event preconditions dependency check
    const downstreamOutline = chapterOutlineMap.get(downstreamId);
    if (downstreamOutline) {
      for (const eventId of downstreamOutline.eventIds) {
        const eventOutline = eventOutlineMap.get(eventId);
        if (!eventOutline) continue;
        for (const condition of eventOutline.preconditions) {
          const precondKeys = extractPreconditionFactKeys(condition);
          for (const factKey of precondKeys) {
            if (changedFactKeys.has(factKey)) {
              addReason({
                kind: 'event_precondition',
                sourceChapterId: chapterId,
                factKey,
                eventId,
                condition,
                message: `Event "${eventId}" precondition "${condition}" depends on "${factKey}" modified in "${chapterId}"`,
              });
              break;
            }
          }
        }
      }
    }

    // (c) Foreshadowing dependency check
    const chapterFsOps = foreshadowOpsByChapter.get(downstreamId);
    for (const [foreshadowId, change] of changedForeshadows.entries()) {
      const ops = chapterFsOps?.get(foreshadowId);
      const thread = threadById.get(foreshadowId);
      const hasDownstreamOp = ops !== undefined && ops.size > 0;
      const isOrphanedPayoffHere =
        thread?.status === 'orphaned' && thread.paidOffInChapter === downstreamId;

      if (hasDownstreamOp || isOrphanedPayoffHere) {
        const opList = ops ? [...ops].sort().join(', ') : 'pay_off';
        const orphanTag = thread?.status === 'orphaned' ? ' (thread is now orphaned)' : '';
        addReason({
          kind: 'foreshadow',
          sourceChapterId: chapterId,
          foreshadowId,
          message: `Foreshadowing "${foreshadowId}" (${opList}) depends on upstream ${change.detail}${orphanTag}`,
        });
      }
    }

    if (reasons.length > 0) {
      const conflict: StaleConflictSummary = {
        sourceChapterId: chapterId,
        detectedAt: now,
        summary: buildConflictSummaryText(chapterId, reasons),
        reasons,
      };
      impacted.push({
        chapterId: downstreamId,
        conflict,
      });
    }
  }

  return impacted;
}

export interface CriticFailureEvaluation {
  nextRetryCount: number;
  maxCriticRetries: number;
  escalated: boolean;
  updatedGate: GateRecord;
  note: string;
  failedCritics: Array<{ critic: string; issues: CriticIssue[] }>;
}

/**
 * Evaluates a failing L2 Critic report against `maxCriticRetries`, computing the updated
 * GateRecord and automatically transitioning the Chapter to `escalated` once retries exceed the cap.
 */
export function evaluateCriticFailure(params: {
  chapterId: string;
  existingGate?: GateRecord;
  criticReport: CriticReport;
  maxCriticRetries: number;
  sourceHashes: Record<string, string>;
  now: string;
}): CriticFailureEvaluation {
  const { chapterId, existingGate, criticReport, maxCriticRetries, sourceHashes, now } = params;

  const nextRetryCount = Math.max(
    (existingGate?.retryCount ?? 0) + 1,
    criticReport.retryCount ?? 0,
  );
  const escalated = nextRetryCount > maxCriticRetries;

  const failedCritics = criticReport.critics
    .filter((c) => !c.passed)
    .map((c) => ({ critic: c.critic, issues: c.issues }));

  const failedNames =
    failedCritics.length > 0
      ? failedCritics.map((c) => c.critic).join(', ')
      : criticReport.deltaAuditPassed === false
        ? 'delta_audit'
        : 'critic';

  const note = escalated
    ? `Critic oscillation escalation: "${chapterId}" failed L2 Critics ${nextRetryCount} time(s) (exceeds maxCriticRetries=${maxCriticRetries}; failed: ${failedNames})`
    : `L2 Critic failure #${nextRetryCount}/${maxCriticRetries} (${failedNames})`;

  const updatedGate: GateRecord = {
    targetId: chapterId,
    targetType: 'chapter',
    status: escalated ? 'escalated' : (existingGate?.status ?? 'staged'),
    retryCount: nextRetryCount,
    sourceHashes,
    ...(existingGate?.committedDeltaHash !== undefined
      ? { committedDeltaHash: existingGate.committedDeltaHash }
      : {}),
    note,
    ...(existingGate?.staleConflict !== undefined
      ? { staleConflict: existingGate.staleConflict }
      : {}),
    updatedAt: now,
  };

  return {
    nextRetryCount,
    maxCriticRetries,
    escalated,
    updatedGate,
    note,
    failedCritics,
  };
}
