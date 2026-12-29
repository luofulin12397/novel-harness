import { requireContinuation } from './migration.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  EXIT_GATE_BLOCK,
  EXIT_VALIDATION_ERROR,
  NovelError,
} from '../errors.js';
import {
  AuditEntrySchema,
  CallbacksLedgerSchema,
  CommittedSceneDeltaSchema,
  CriticReportSchema,
  GatesLedgerSchema,
  StateDeltaSchema,
  SummariesLedgerSchema,
  type CallbackItem,
  type CommittedSceneDelta,
  type CriticReport,
  type GateRecord,
  type GateStatus,
  type StateDelta,
} from '../schemas/index.js';
import {
  appendJsonl,
  assertSafeId,
  assertValidWorkspace,
  atomicWriteFile,
  atomicWriteJson,
  parseMarkdownWithFrontmatter,
  pathExists,
  readJsonFile,
  resolveWithinBookRoot,
  sha256File,
  sha256String,
  withWorkspaceLock,
  WORKSPACE_PATHS,
} from '../storage/index.js';
import { checkPinnedBudget } from './pinned-budget.js';
import {
  loadCommittedSceneDeltas,
  materializeWorkspaceContinuityState,
  writeMaterializedSnapshot,
} from './continuity.js';
import {
  applyChapterForeshadowCommit,
  loadForeshadowEvents,
  planChapterForeshadowCommit,
} from './foreshadow.js';
import {
  computeDownstreamStaleImpact,
  computeTrackedSourceHashes,
  evaluateCriticFailure,
  type StaleImpactRecord,
} from './impact.js';
import { lintChapter } from './lint.js';

export interface EvidenceQuoteError {
  code: 'EVIDENCE_QUOTE_NOT_FOUND';
  path: string;
  quote: string;
  message: string;
}

export function verifyDeltaEvidenceQuotes(
  delta: StateDelta,
  proseBody: string,
  chapterFileRelPath: string,
): EvidenceQuoteError[] {
  const errors: EvidenceQuoteError[] = [];

  const checkQuote = (quote: string, fieldPath: string): void => {
    if (!proseBody.includes(quote)) {
      errors.push({
        code: 'EVIDENCE_QUOTE_NOT_FOUND',
        path: fieldPath,
        quote,
        message: `evidenceQuote "${quote}" was not found verbatim in "${chapterFileRelPath}"`,
      });
    }
  };

  for (let i = 0; i < delta.sceneDeltas.length; i += 1) {
    const scene = delta.sceneDeltas[i];
    if (!scene) continue;

    for (let j = 0; j < scene.mutations.length; j += 1) {
      const mutation = scene.mutations[j];
      if (!mutation) continue;
      checkQuote(mutation.evidenceQuote, `sceneDeltas[${i}].mutations[${j}].evidenceQuote`);
    }

    for (let j = 0; j < scene.readSet.length; j += 1) {
      const ref = scene.readSet[j];
      if (!ref) continue;
      checkQuote(ref.evidenceQuote, `sceneDeltas[${i}].readSet[${j}].evidenceQuote`);
    }
  }

  for (let i = 0; i < delta.foreshadowOps.length; i += 1) {
    const op = delta.foreshadowOps[i];
    if (!op) continue;
    checkQuote(op.evidenceQuote, `foreshadowOps[${i}].evidenceQuote`);
  }

  for (let i = 0; i < delta.callbackAdds.length; i += 1) {
    const cb = delta.callbackAdds[i];
    if (!cb || cb.evidenceQuote === undefined) continue;
    checkQuote(cb.evidenceQuote, `callbackAdds[${i}].evidenceQuote`);
  }

  return errors;
}

export function getStagingDeltaRelPath(chapterId: string): string {
  return path.posix.join(WORKSPACE_PATHS.stagingDir, `${chapterId}.delta.json`);
}

export interface StageSubmitOptions {
  bookRoot: string;
  chapterId: string;
  deltaFilePath: string;
  actor?: string;
}

export interface StageSubmitResult {
  staged: true;
  chapterId: string;
  stagingPath: string;
  sourceHashes: Record<string, string>;
  sceneCount: number;
  mutationCount: number;
  readSetCount: number;
  warnings: string[];
}

export async function stageSubmit(options: StageSubmitOptions): Promise<StageSubmitResult> {
  const bookRoot = path.resolve(options.bookRoot);
  const chapterId = assertSafeId(options.chapterId, 'chapterId');
  const actor = options.actor ?? 'archivist';

  await assertValidWorkspace(bookRoot);

  const absDeltaInput = path.resolve(options.deltaFilePath);
  const parsedDelta = await readJsonFile(absDeltaInput, StateDeltaSchema);

  if (parsedDelta.chapterId !== chapterId) {
    throw new NovelError(
      'CHAPTER_ID_MISMATCH',
      EXIT_VALIDATION_ERROR,
      `StateDelta chapterId "${parsedDelta.chapterId}" does not match --chapter "${chapterId}"`,
      { expected: chapterId, actual: parsedDelta.chapterId },
    );
  }

  for (const scene of parsedDelta.sceneDeltas) {
    assertSafeId(scene.sceneId, 'sceneId');
  }

  const chapterRelPath = path.posix.join(WORKSPACE_PATHS.chaptersDir, `${chapterId}.md`);
  const chapterAbsPath = resolveWithinBookRoot(bookRoot, chapterRelPath);
  if (!(await pathExists(chapterAbsPath))) {
    throw new NovelError(
      'CHAPTER_PROSE_NOT_FOUND',
      EXIT_VALIDATION_ERROR,
      `Chapter prose file "${chapterRelPath}" does not exist`,
      { chapterId, chapterFile: chapterRelPath },
    );
  }

  const rawChapter = await fs.readFile(chapterAbsPath, 'utf8');
  const parsedChapter = parseMarkdownWithFrontmatter(rawChapter, undefined, chapterRelPath);

  const quoteErrors = verifyDeltaEvidenceQuotes(parsedDelta, parsedChapter.body, chapterRelPath);
  if (quoteErrors.length > 0) {
    throw new NovelError(
      'EVIDENCE_QUOTE_NOT_FOUND',
      EXIT_VALIDATION_ERROR,
      `StateDelta failed evidenceQuote verification with ${quoteErrors.length} missing quote(s)`,
      { chapterId, errors: quoteErrors },
    );
  }

  // Record authoritative SHA-256 hashes of chapter prose, chapter outline (if present), and tracked Canon.
  const chapterOutlineRelPath = path.posix.join(
    WORKSPACE_PATHS.chaptersOutlineDir,
    `${chapterId}.md`,
  );
  const sourceHashes = await computeTrackedSourceHashes(
    bookRoot,
    [chapterRelPath, chapterOutlineRelPath],
    { includeCanon: true },
  );

  const warnings: string[] = [];
  if (parsedDelta.summary.trim().length === 0) {
    warnings.push('StateDelta summary is empty');
  }

  const stagedDelta: StateDelta = {
    ...parsedDelta,
    sourceHashes,
  };

  const stagingRelPath = getStagingDeltaRelPath(chapterId);
  const stagingAbsPath = resolveWithinBookRoot(bookRoot, stagingRelPath);

  await withWorkspaceLock(bookRoot, async () => {
    const now = new Date().toISOString();
    await requireContinuation(bookRoot, chapterId);
    await atomicWriteJson(stagingAbsPath, stagedDelta);

    const gatesPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.gates);
    const gatesLedger = await readJsonFile(gatesPath, GatesLedgerSchema);
    const existing = gatesLedger.gates[chapterId];

    const updatedGate: GateRecord = {
      targetId: chapterId,
      targetType: 'chapter',
      status: existing?.status === 'escalated' ? 'escalated' : 'staged',
      retryCount: existing?.retryCount ?? 0,
      sourceHashes,
      ...(existing?.committedDeltaHash !== undefined
        ? { committedDeltaHash: existing.committedDeltaHash }
        : {}),
      ...(existing?.status === 'escalated' && existing.note !== undefined
        ? { note: existing.note }
        : {}),
      updatedAt: now,
    };

    const nextGates = GatesLedgerSchema.parse({
      ...gatesLedger,
      gates: {
        ...gatesLedger.gates,
        [chapterId]: updatedGate,
      },
    });
    await atomicWriteJson(gatesPath, nextGates);

    const auditPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.audit);
    await appendJsonl(
      auditPath,
      {
        timestamp: now,
        actor,
        action: 'stage.submit',
        target: chapterId,
        details: {
          stagingPath: stagingRelPath,
          sceneIds: stagedDelta.sceneDeltas.map((s) => s.sceneId),
          sourceHashes,
        },
      },
      AuditEntrySchema,
    );
  });

  const mutationCount = stagedDelta.sceneDeltas.reduce((acc, s) => acc + s.mutations.length, 0);
  const readSetCount = stagedDelta.sceneDeltas.reduce((acc, s) => acc + s.readSet.length, 0);

  return {
    staged: true,
    chapterId,
    stagingPath: stagingRelPath,
    sourceHashes,
    sceneCount: stagedDelta.sceneDeltas.length,
    mutationCount,
    readSetCount,
    warnings,
  };
}

export interface StageDiscardOptions {
  bookRoot: string;
  chapterId: string;
  actor?: string;
}

export interface StageDiscardResult {
  discarded: true;
  chapterId: string;
  existed: boolean;
}

export async function stageDiscard(options: StageDiscardOptions): Promise<StageDiscardResult> {
  const bookRoot = path.resolve(options.bookRoot);
  const chapterId = assertSafeId(options.chapterId, 'chapterId');
  const actor = options.actor ?? 'cli';

  await assertValidWorkspace(bookRoot);

  const stagingRelPath = getStagingDeltaRelPath(chapterId);
  const stagingAbsPath = resolveWithinBookRoot(bookRoot, stagingRelPath);

  const existed = await withWorkspaceLock(bookRoot, async () => {
    const hadFile = await pathExists(stagingAbsPath);
    if (hadFile) {
      await fs.unlink(stagingAbsPath);
    }

    const gatesPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.gates);
    const gatesLedger = await readJsonFile(gatesPath, GatesLedgerSchema);
    const existing = gatesLedger.gates[chapterId];
    const now = new Date().toISOString();

    if (existing && existing.status === 'staged') {
      const nextGatesMap = { ...gatesLedger.gates };
      if (!existing.committedDeltaHash && existing.retryCount === 0) {
        delete nextGatesMap[chapterId];
      } else {
        nextGatesMap[chapterId] = {
          ...existing,
          status: 'draft',
          updatedAt: now,
        };
      }
      const nextLedger = GatesLedgerSchema.parse({
        ...gatesLedger,
        gates: nextGatesMap,
      });
      await atomicWriteJson(gatesPath, nextLedger);
    }

    const auditPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.audit);
    await appendJsonl(
      auditPath,
      {
        timestamp: now,
        actor,
        action: 'stage.discard',
        target: chapterId,
        details: {
          stagingPath: stagingRelPath,
          existed: hadFile,
        },
      },
      AuditEntrySchema,
    );

    return hadFile;
  });

  return {
    discarded: true,
    chapterId,
    existed,
  };
}

interface FileBackup {
  existed: boolean;
  bytes?: Buffer;
}

class CommitTransaction {
  private readonly backups = new Map<string, FileBackup>();

  async snapshot(absPath: string): Promise<void> {
    if (this.backups.has(absPath)) return;
    try {
      const bytes = await fs.readFile(absPath);
      this.backups.set(absPath, { existed: true, bytes });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        this.backups.set(absPath, { existed: false });
        return;
      }
      throw err;
    }
  }

  async rollback(): Promise<void> {
    const entries = Array.from(this.backups.entries()).reverse();
    for (const [absPath, backup] of entries) {
      try {
        if (backup.existed && backup.bytes !== undefined) {
          await atomicWriteFile(absPath, backup.bytes);
        } else {
          await fs.unlink(absPath).catch((err: NodeJS.ErrnoException) => {
            if (err.code !== 'ENOENT') throw err;
          });
        }
      } catch {
        // Best-effort restore for remaining files so one failure does not abort rollback.
      }
    }
  }
}

export interface StageCommitOptions {
  bookRoot: string;
  chapterId: string;
  criticReportPath: string;
  actor?: string;
}

export interface StageCommitResult {
  committed: true;
  chapterId: string;
  committedScenes: string[];
  committedDeltaHash: string;
  status: GateStatus;
  staleImpacted: string[];
  staleConflicts: StaleImpactRecord[];
  updatedAt: string;
}

function isCriticReportPassing(report: CriticReport): boolean {
  if (!report.passed) return false;
  if (report.deltaAuditPassed === false) return false;
  return report.critics.every((c) => c.passed);
}

export async function stageCommit(options: StageCommitOptions): Promise<StageCommitResult> {
  const bookRoot = path.resolve(options.bookRoot);
  const chapterId = assertSafeId(options.chapterId, 'chapterId');
  const actor = options.actor ?? 'cli';

  if (!options.criticReportPath || options.criticReportPath.trim().length === 0) {
    throw new NovelError(
      'CRITIC_REPORT_REQUIRED',
      EXIT_GATE_BLOCK,
      `Cannot commit Chapter "${chapterId}": L2 Critic report (--critic-report) is required`,
      { chapterId },
    );
  }

  const absReportPath = path.resolve(options.criticReportPath);
  const criticReport = await readJsonFile(absReportPath, CriticReportSchema);

  return withWorkspaceLock(bookRoot, async () => {
    const bookConfig = await assertValidWorkspace(bookRoot);
    await requireContinuation(bookRoot, chapterId);
    await checkPinnedBudget(bookRoot, bookConfig.contextBudget);
    const stagingRelPath = getStagingDeltaRelPath(chapterId);
    const stagingAbsPath = resolveWithinBookRoot(bookRoot, stagingRelPath);
    if (!(await pathExists(stagingAbsPath))) {
      throw new NovelError(
        'STAGING_DELTA_NOT_FOUND',
        EXIT_GATE_BLOCK,
        `Cannot commit Chapter "${chapterId}": no Staging State Delta found at "${stagingRelPath}"`,
        { chapterId, stagingPath: stagingRelPath },
      );
    }

    const stagedDelta = await readJsonFile(stagingAbsPath, StateDeltaSchema);
    if (stagedDelta.chapterId !== chapterId) {
      throw new NovelError(
        'CHAPTER_ID_MISMATCH',
        EXIT_GATE_BLOCK,
        `Staged delta chapterId "${stagedDelta.chapterId}" does not match "${chapterId}"`,
        { expected: chapterId, actual: stagedDelta.chapterId },
      );
    }

    const gatesPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.gates);
    const gatesLedger = await readJsonFile(gatesPath, GatesLedgerSchema);
    const existingGate = gatesLedger.gates[chapterId];

    if (existingGate?.status === 'escalated') {
      throw new NovelError(
        'GATE_ESCALATED',
        EXIT_GATE_BLOCK,
        `Cannot commit Chapter "${chapterId}": Gate is escalated and requires human resolution`,
        { chapterId, status: existingGate.status },
      );
    }

    if (existingGate?.status === 'dirty') {
      throw new NovelError(
        'GATE_DIRTY',
        EXIT_GATE_BLOCK,
        `Cannot commit Chapter "${chapterId}": Gate is marked dirty; re-stage before committing`,
        { chapterId, status: existingGate.status },
      );
    }

    // Verify SHA-256 source hash freshness (including chapter prose).
    const chapterRelPath = path.posix.join(WORKSPACE_PATHS.chaptersDir, `${chapterId}.md`);
    if (!stagedDelta.sourceHashes[chapterRelPath]) {
      throw new NovelError(
        'SOURCE_HASH_MISSING',
        EXIT_GATE_BLOCK,
        `Cannot commit Chapter "${chapterId}": Staging Delta is missing source hash for "${chapterRelPath}"`,
        { chapterId, file: chapterRelPath },
      );
    }

    const driftedFiles: Array<{ file: string; expectedHash: string; actualHash?: string }> = [];
    for (const [relFile, expectedHash] of Object.entries(stagedDelta.sourceHashes)) {
      const absFile = resolveWithinBookRoot(bookRoot, relFile);
      if (!(await pathExists(absFile))) {
        driftedFiles.push({ file: relFile, expectedHash });
        continue;
      }
      const actualHash = await sha256File(absFile);
      if (actualHash !== expectedHash) {
        driftedFiles.push({ file: relFile, expectedHash, actualHash });
      }
    }

    if (driftedFiles.length > 0) {
      throw new NovelError(
        'SOURCE_HASH_DRIFT',
        EXIT_GATE_BLOCK,
        `Cannot commit Chapter "${chapterId}": source file(s) changed since staging (${driftedFiles.map((d) => d.file).join(', ')})`,
        { chapterId, driftedFiles },
      );
    }

    // Enforce deterministic L1 Lint Gate before any ledger writes or L2 Critic commit.
    const lintResult = await lintChapter(bookRoot, {
      chapterId,
      allowUpstreamOrphanRetraction: true,
    });
    if (!lintResult.ok) {
      throw new NovelError(
        'L1_LINT_FAILED',
        EXIT_GATE_BLOCK,
        `Cannot commit Chapter "${chapterId}": L1 lint failed with ${lintResult.errors.length} error(s) (${lintResult.errors.map((e) => e.code).join(', ')})`,
        {
          chapterId,
          errors: lintResult.errors,
          warnings: lintResult.warnings,
        },
      );
    }

    // Verify required L2 critic report, tracking retry counts & forced Escalation Gate.
    if (criticReport.chapterId !== chapterId) {
      throw new NovelError(
        'CRITIC_REPORT_CHAPTER_MISMATCH',
        EXIT_GATE_BLOCK,
        `Critic report chapterId "${criticReport.chapterId}" does not match "${chapterId}"`,
        { expected: chapterId, actual: criticReport.chapterId },
      );
    }

    if (!isCriticReportPassing(criticReport)) {
      const failNow = new Date().toISOString();
      const evaluation = evaluateCriticFailure({
        chapterId,
        existingGate,
        criticReport,
        maxCriticRetries: bookConfig.gates.maxCriticRetries,
        sourceHashes: stagedDelta.sourceHashes,
        now: failNow,
      });

      const nextGatesOnFail = GatesLedgerSchema.parse({
        ...gatesLedger,
        gates: {
          ...gatesLedger.gates,
          [chapterId]: evaluation.updatedGate,
        },
      });
      await atomicWriteJson(gatesPath, nextGatesOnFail);

      const auditPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.audit);
      await appendJsonl(
        auditPath,
        {
          timestamp: failNow,
          actor,
          action: evaluation.escalated ? 'gate.escalate' : 'critic.retry',
          target: chapterId,
          details: {
            retryCount: evaluation.nextRetryCount,
            maxCriticRetries: evaluation.maxCriticRetries,
            escalated: evaluation.escalated,
            status: evaluation.updatedGate.status,
            note: evaluation.note,
            deltaAuditPassed: criticReport.deltaAuditPassed,
            failedCritics: evaluation.failedCritics,
          },
        },
        AuditEntrySchema,
      );

      throw new NovelError(
        evaluation.escalated ? 'CRITIC_ESCALATED' : 'CRITIC_CHECK_FAILED',
        EXIT_GATE_BLOCK,
        evaluation.escalated
          ? `Cannot commit Chapter "${chapterId}": ${evaluation.note}`
          : `Cannot commit Chapter "${chapterId}": L2 Critic report did not pass (attempt ${evaluation.nextRetryCount}/${evaluation.maxCriticRetries})`,
        {
          chapterId,
          passed: criticReport.passed,
          deltaAuditPassed: criticReport.deltaAuditPassed,
          retryCount: evaluation.nextRetryCount,
          maxCriticRetries: evaluation.maxCriticRetries,
          escalated: evaluation.escalated,
          failedCritics: evaluation.failedCritics,
        },
      );
    }

    const now = new Date().toISOString();

    // Capture Foreshadowing events before commit for downstream stale impact diffing.
    const previousForeshadowEvents = await loadForeshadowEvents(bookRoot);

    // Validate Foreshadowing state machine transitions before mutating any ledgers.
    const plannedForeshadow = await planChapterForeshadowCommit({
      bookRoot,
      chapterId,
      delta: stagedDelta,
      now,
    });

    // Capture previous committed scenes for this chapter (for replacement + impact diffing).
    const allBeforeScenes = await loadCommittedSceneDeltas(bookRoot);
    const previousChapterScenes = allBeforeScenes.filter((s) => s.chapterId === chapterId);

    // Prepare all scene targets and paths before beginning multi-file writes.
    const nextChapterScenes: CommittedSceneDelta[] = [];
    const nextSceneIdSet = new Set<string>();
    const sceneWriteTargets: Array<{ absPath: string; scene: CommittedSceneDelta }> = [];

    for (const scene of stagedDelta.sceneDeltas) {
      assertSafeId(scene.sceneId, 'sceneId');
      const committedScene: CommittedSceneDelta = CommittedSceneDeltaSchema.parse({
        ...scene,
        chapterId,
        committedAt: now,
      });
      const sceneRelPath = path.posix.join(
        WORKSPACE_PATHS.scenesStateDir,
        `${committedScene.sceneId}.json`,
      );
      const sceneAbsPath = resolveWithinBookRoot(bookRoot, sceneRelPath);
      sceneWriteTargets.push({ absPath: sceneAbsPath, scene: committedScene });
      nextChapterScenes.push(committedScene);
      nextSceneIdSet.add(committedScene.sceneId);
    }

    const staleSceneAbsPaths: string[] = [];
    for (const prevScene of previousChapterScenes) {
      if (!nextSceneIdSet.has(prevScene.sceneId)) {
        const staleSceneRelPath = path.posix.join(
          WORKSPACE_PATHS.scenesStateDir,
          `${prevScene.sceneId}.json`,
        );
        staleSceneAbsPaths.push(resolveWithinBookRoot(bookRoot, staleSceneRelPath));
      }
    }

    const materializedLatestAbsPath = resolveWithinBookRoot(
      bookRoot,
      path.posix.join(WORKSPACE_PATHS.materializedStateDir, 'latest.json'),
    );
    const summariesPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.summaries);
    const callbacksPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.callbacks);
    const foreshadowPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.foreshadowEvents);
    const auditPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.audit);

    // Snapshot all files that will be touched so any mid-commit I/O error rolls back cleanly.
    const tx = new CommitTransaction();
    for (const { absPath } of sceneWriteTargets) {
      await tx.snapshot(absPath);
    }
    for (const absPath of staleSceneAbsPaths) {
      await tx.snapshot(absPath);
    }
    await tx.snapshot(materializedLatestAbsPath);
    await tx.snapshot(summariesPath);
    if (stagedDelta.callbackAdds.length > 0) {
      await tx.snapshot(callbacksPath);
    }
    if (plannedForeshadow.eventsToAppend.length > 0) {
      await tx.snapshot(foreshadowPath);
    }
    await tx.snapshot(gatesPath);
    await tx.snapshot(auditPath);
    await tx.snapshot(stagingAbsPath);

    try {
      // Write each committed SceneDelta atomically.
      for (const { absPath, scene } of sceneWriteTargets) {
        await atomicWriteJson(absPath, scene);
      }

      // Clean up any removed scene files from an earlier commit of this same chapter.
      for (const staleSceneAbsPath of staleSceneAbsPaths) {
        if (await pathExists(staleSceneAbsPath)) {
          await fs.unlink(staleSceneAbsPath);
        }
      }

      // Re-materialize latest ContinuityState snapshot cache.
      const allAfterScenes = [
        ...allBeforeScenes.filter((s) => s.chapterId !== chapterId),
        ...nextChapterScenes,
      ];
      const latestState = await materializeWorkspaceContinuityState(bookRoot, {}, allAfterScenes);
      await writeMaterializedSnapshot(bookRoot, latestState, 'latest');

      // Update `.novel/summaries.json`.
      const summariesLedger = await readJsonFile(summariesPath, SummariesLedgerSchema);
      const nextSummaries = SummariesLedgerSchema.parse({
        ...summariesLedger,
        chapters: {
          ...summariesLedger.chapters,
          ...(stagedDelta.summary.trim().length > 0 ? { [chapterId]: stagedDelta.summary } : {}),
        },
      });
      await atomicWriteJson(summariesPath, nextSummaries);

      // Update `.novel/callbacks.json`.
      if (stagedDelta.callbackAdds.length > 0) {
        const callbacksLedger = await readJsonFile(callbacksPath, CallbacksLedgerSchema);
        const byId = new Map<string, CallbackItem>(
          callbacksLedger.items.map((item) => [item.id, item]),
        );
        for (const add of stagedDelta.callbackAdds) {
          byId.set(add.id, {
            id: add.id,
            chapterId,
            description: add.description,
            ...(add.motif !== undefined ? { motif: add.motif } : {}),
            ...(add.evidenceQuote !== undefined ? { evidenceQuote: add.evidenceQuote } : {}),
            createdAt: now,
          });
        }
        const nextCallbacks = CallbacksLedgerSchema.parse({
          ...callbacksLedger,
          items: [...byId.values()],
        });
        await atomicWriteJson(callbacksPath, nextCallbacks);
      }

      // Commit Foreshadowing events into `.novel/foreshadow/events.jsonl`.
      await applyChapterForeshadowCommit({
        bookRoot,
        plan: plannedForeshadow,
      });

      // Compute minimal downstream `stale` impact via Read-Set, Event preconditions, and Foreshadowing.
      const staleConflicts = await computeDownstreamStaleImpact({
        bookRoot,
        chapterId,
        previousSceneDeltas: previousChapterScenes,
        nextSceneDeltas: nextChapterScenes,
        allAfterScenes,
        previousForeshadowEvents,
        appendedForeshadowEvents: plannedForeshadow.eventsToAppend,
        gatesLedger,
        now,
      });
      const staleImpacted = staleConflicts.map((item) => item.chapterId);

      // Update `.novel/gates.json` (committed chapter + any impacted downstream stale chapters).
      const committedDeltaHash = sha256String(JSON.stringify(stagedDelta));
      const isAutoPilot =
        bookConfig.gates.chapterDraft === 'auto' ||
        bookConfig.gates.chapterDraft === 'escalate_only';
      const nextStatus: GateStatus =
        existingGate?.status === 'approved'
          ? 'approved'
          : isAutoPilot
            ? 'approved'
            : 'critic_passed';

      const updatedGate: GateRecord = {
        targetId: chapterId,
        targetType: 'chapter',
        status: nextStatus,
        retryCount: 0,
        sourceHashes: stagedDelta.sourceHashes,
        committedDeltaHash,
        updatedAt: now,
      };

      const nextGatesMap: Record<string, GateRecord> = {
        ...gatesLedger.gates,
        [chapterId]: updatedGate,
      };

      for (const impact of staleConflicts) {
        const priorDownstream = nextGatesMap[impact.chapterId];
        nextGatesMap[impact.chapterId] = {
          targetId: impact.chapterId,
          targetType: 'chapter',
          status: 'stale',
          retryCount: priorDownstream?.retryCount ?? 0,
          sourceHashes: priorDownstream?.sourceHashes ?? {},
          ...(priorDownstream?.committedDeltaHash !== undefined
            ? { committedDeltaHash: priorDownstream.committedDeltaHash }
            : {}),
          note: impact.conflict.summary,
          staleConflict: impact.conflict,
          updatedAt: now,
        };
      }

      const nextGates = GatesLedgerSchema.parse({
        ...gatesLedger,
        gates: nextGatesMap,
      });
      await atomicWriteJson(gatesPath, nextGates);

      // Append audit log.
      await appendJsonl(
        auditPath,
        {
          timestamp: now,
          actor,
          action: 'stage.commit',
          target: chapterId,
          details: {
            committedScenes: nextChapterScenes.map((s) => s.sceneId),
            committedDeltaHash,
            status: nextStatus,
            staleImpacted,
            ...(staleConflicts.length > 0 ? { staleConflicts } : {}),
            sourceHashes: stagedDelta.sourceHashes,
          },
        },
        AuditEntrySchema,
      );

      // Remove staging file after all ledgers have been atomically updated.
      await fs.unlink(stagingAbsPath);

      return {
        committed: true,
        chapterId,
        committedScenes: nextChapterScenes.map((s) => s.sceneId),
        committedDeltaHash,
        status: nextStatus,
        staleImpacted,
        staleConflicts,
        updatedAt: now,
      };
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  });
}
