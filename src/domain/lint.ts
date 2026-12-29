import { chapterSnapshot } from './candidate.js';
import { requireContinuation } from './migration.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  isNovelError,
} from '../errors.js';
import {
  StateDeltaSchema,
  type ChapterOutline,
  type EventOutline,
  type StateDelta,
} from '../schemas/index.js';
import {
  assertSafeId,
  assertValidWorkspace,
  loadGenreProfile,
  pathExists,
  resolveWithinBookRoot,
  sha256File,
  WORKSPACE_PATHS,
} from '../storage/index.js';
import { checkPinnedBudget } from './pinned-budget.js';
import { buildEntityTermRegex } from './canon.js';
import {
  chapterHistory,
  compareOrderKey,
  eventWindow,
  loadCommittedSceneDeltas,
  resolveEventChapterSpan,
  validateChapterEventConditions,
} from './continuity.js';
import { filterBlockingDirtyEntries } from './impact.js';
import {
  compareChapterOrder,
  loadForeshadowEvents,
  planChapterForeshadowCommit,
  replayForeshadowing,
} from './foreshadow.js';
import { formatZodPath, loadAndValidateOutline } from './outline.js';
import { getStagingDeltaRelPath, verifyDeltaEvidenceQuotes } from './staging.js';
import { getWorkspaceStatus } from './status.js';

const CJK_WORD_CHAR_REGEX =
  /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u3040-\u309F\u30A0-\u30FF\uAC00-\uD7AF]/g;
const LATIN_WORD_REGEX = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g;

/**
 * Counts prose length in mixed CJK/Latin text:
 * - Each CJK character (Han / Hiragana / Katakana / Hangul) counts as 1 word.
 * - Each contiguous Latin/numeric word counts as 1 word.
 */
export function countProseWords(text: string): number {
  const cjkMatches = text.match(CJK_WORD_CHAR_REGEX);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const withoutCjk = text.replace(CJK_WORD_CHAR_REGEX, ' ');
  const latinMatches = withoutCjk.match(LATIN_WORD_REGEX);
  const latinCount = latinMatches ? latinMatches.length : 0;
  return cjkCount + latinCount;
}

function countPhraseOccurrences(text: string, phrase: string): number {
  const trimmed = phrase.trim();
  if (trimmed.length === 0) return 0;
  const baseRegex = buildEntityTermRegex(trimmed);
  const globalRegex = new RegExp(baseRegex.source, 'gi');
  const matches = text.match(globalRegex);
  return matches ? matches.length : 0;
}

export interface LintIssue {
  code: string;
  path?: string;
  message: string;
  details?: unknown;
}

export interface LintChapterOptions {
  chapterId: string;
  /**
   * When true (used by `stageCommit`), retracting a `plant` in an upstream rewrite that
   * orphans a downstream already-committed `pay_off` is emitted as a warning instead of a
   * blocking error so the upstream rewrite can commit and mark the downstream chapter `stale`.
   */
  allowUpstreamOrphanRetraction?: boolean;
}

export interface LintChapterResult {
  ok: boolean;
  chapterId: string;
  wordCount: number;
  targetWords: [number, number];
  errors: LintIssue[];
  warnings: LintIssue[];
}

/**
 * Deterministic L1 Lint Gate for a Chapter:
 * 1. Chapter prose existence & word-count bounds from GenreProfile (CJK chars + Latin words).
 * 2. Taboo words (`forbiddenWords`) and AI cliché density rules from GenreProfile.
 * 3. Staging State Delta schema & verbatim `evidenceQuote` presence in `chapters/<chapterId>.md`.
 * 4. Event entry/exit preconditions/postconditions (respecting M:N chapter spans).
 * 5. Foreshadowing Event/Part-anchor deadlines and `orphaned` detection (previewing staged ops).
 * 6. SHA-256 hash freshness of chapter prose & required upstream artifacts.
 */
export async function lintChapter(
  bookRootInput: string,
  options: LintChapterOptions,
  snapshot?: import('./candidate.js').Candidate,
): Promise<LintChapterResult> {
  const bookRoot = path.resolve(bookRootInput);
  const chapterId = assertSafeId(options.chapterId, 'chapterId');

  const bookConfig = await assertValidWorkspace(bookRoot);
  const genreProfile = await loadGenreProfile(bookRoot, bookConfig.profile);

  const errors: LintIssue[] = [];
  const warnings: LintIssue[] = [];

  const targetWords: [number, number] = [...genreProfile.pacing.targetWords] as [number, number];
  const [minWords, maxWords] = targetWords;

  // --- 1. Chapter prose existence & word-count bounds ---
  const chapterRelPath = path.posix.join(WORKSPACE_PATHS.chaptersDir, `${chapterId}.md`);
  const chapterAbsPath = resolveWithinBookRoot(bookRoot, chapterRelPath);
  let proseBody: string | undefined;
  let wordCount = 0;

  if (!(await pathExists(chapterAbsPath))) {
    errors.push({
      code: 'CHAPTER_PROSE_NOT_FOUND',
      path: chapterRelPath,
      message: `Chapter prose file "${chapterRelPath}" does not exist`,
    });
  } else {
    proseBody = (snapshot ?? await chapterSnapshot(bookRoot, chapterId)).body;
    wordCount = countProseWords(proseBody);

    if (wordCount < minWords) {
      errors.push({
        code: 'WORD_COUNT_TOO_LOW',
        path: chapterRelPath,
        message: `Chapter "${chapterId}" word count (${wordCount}) is below GenreProfile minimum (${minWords})`,
        details: { wordCount, minWords, maxWords },
      });
    } else if (wordCount > maxWords) {
      errors.push({
        code: 'WORD_COUNT_TOO_HIGH',
        path: chapterRelPath,
        message: `Chapter "${chapterId}" word count (${wordCount}) exceeds GenreProfile maximum (${maxWords})`,
        details: { wordCount, minWords, maxWords },
      });
    }

    // --- 2. Taboo words & AI cliché density rules ---
    for (const forbidden of genreProfile.style.forbiddenWords) {
      const count = countPhraseOccurrences(proseBody, forbidden);
      if (count > 0) {
        errors.push({
          code: 'FORBIDDEN_WORD_FOUND',
          path: chapterRelPath,
          message: `Forbidden word "${forbidden}" found ${count} time(s) in "${chapterRelPath}"`,
          details: { word: forbidden, count },
        });
      }
    }

    const maxClicheDensity = genreProfile.style.aiClicheMaxDensity;
    for (const cliche of genreProfile.style.aiCliches) {
      const count = countPhraseOccurrences(proseBody, cliche);
      if (count > maxClicheDensity) {
        errors.push({
          code: 'AI_CLICHE_DENSITY',
          path: chapterRelPath,
          message: `AI cliché "${cliche}" appeared ${count} time(s), exceeding max density ${maxClicheDensity}`,
          details: { cliche, count, maxDensity: maxClicheDensity },
        });
      } else if (count > 0) {
        warnings.push({
          code: 'AI_CLICHE_DETECTED',
          path: chapterRelPath,
          message: `AI cliché "${cliche}" appeared ${count} time(s) (within max density ${maxClicheDensity})`,
          details: { cliche, count, maxDensity: maxClicheDensity },
        });
      }
    }

    const backtickMatches = proseBody.match(/`[^`\r\n]+`/g);
    if (backtickMatches && backtickMatches.length > 0) {
      warnings.push({
        code: 'PROSE_CODE_BACKTICKS',
        path: chapterRelPath,
        message: `Inline Markdown code backticks (${backtickMatches.slice(0, 3).join(', ')}) found ${backtickMatches.length} time(s) in prose`,
        details: { count: backtickMatches.length, samples: backtickMatches.slice(0, 5) },
      });
    }
  }

  // --- 3. Staging State Delta schema & verbatim evidenceQuote presence ---
  const stagingRelPath = getStagingDeltaRelPath(chapterId);
  const stagingAbsPath = resolveWithinBookRoot(bookRoot, stagingRelPath);
  let stagedDelta: StateDelta | undefined;

  if (!(await pathExists(stagingAbsPath))) {
    errors.push({
      code: 'STAGING_DELTA_NOT_FOUND',
      path: stagingRelPath,
      message: `Staging State Delta "${stagingRelPath}" does not exist; run "novel stage submit" first`,
    });
  } else {
    let rawJson: unknown;
    try {
      rawJson = snapshot?.delta ?? JSON.parse(await fs.readFile(stagingAbsPath, 'utf8'));
    } catch (err) {
      errors.push({
        code: 'STAGING_DELTA_INVALID_JSON',
        path: stagingRelPath,
        message: `Staging State Delta "${stagingRelPath}" contains invalid JSON: ${(err as Error).message}`,
      });
    }

    if (rawJson !== undefined) {
      const parsed = StateDeltaSchema.safeParse(rawJson);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          errors.push({
            code: 'STAGING_DELTA_INVALID_SCHEMA',
            path: formatZodPath(issue.path) || stagingRelPath,
            message: `Staging State Delta schema error: ${issue.message}`,
          });
        }
      } else {
        stagedDelta = parsed.data;
        if (stagedDelta.chapterId !== chapterId) {
          errors.push({
            code: 'STAGING_CHAPTER_ID_MISMATCH',
            path: 'chapterId',
            message: `Staging State Delta chapterId "${stagedDelta.chapterId}" does not match "${chapterId}"`,
          });
        }

        if (proseBody !== undefined) {
          const quoteErrors = verifyDeltaEvidenceQuotes(stagedDelta, proseBody, chapterRelPath);
          for (const qe of quoteErrors) {
            errors.push({
              code: qe.code,
              path: qe.path,
              message: qe.message,
              details: { quote: qe.quote },
            });
          }
        }
      }
    }
  }

  // Load outline for Event condition checks, Foreshadowing deadline checks, and upstream dirty filtering.
  const { loaded } = await loadAndValidateOutline(bookRoot, 'chapter');
  const chapterDoc = loaded.chapters.get(chapterId);
  const allChapters: ChapterOutline[] = Array.from(loaded.chapters.values()).map((d) => d.data);
  const eventsMap = new Map<string, EventOutline>(
    Array.from(loaded.events.entries()).map(([id, doc]) => [id, doc.data]),
  );
  const chapterOrder = Array.from(loaded.chapters.keys()).sort((a, b) => compareChapterOrder(a, b));
  const chapterEventIds = new Set<string>(chapterDoc?.data.eventIds ?? []);
  const chapterPartIds = new Set<string>();
  for (const evId of chapterEventIds) {
    const ev = eventsMap.get(evId);
    if (ev) chapterPartIds.add(ev.partId);
  }

  // --- 4. Event entry/exit preconditions/postconditions (respecting M:N chapter spans) ---
  const status = await getWorkspaceStatus(bookRoot, snapshot);
  const committedScenes = await loadCommittedSceneDeltas(bookRoot);
  const history = chapterHistory(chapterId, committedScenes, loaded);
  const completing = new Set(stagedDelta?.completedEventIds);
  const referenced = new Set([...chapterEventIds, ...completing]);
  for (const scene of stagedDelta?.sceneDeltas ?? []) {
    if (scene.eventId) referenced.add(scene.eventId);
  }
  for (const id of referenced) {
    const event = eventsMap.get(id);
    if (!event) continue;
    const window = eventWindow(chapterId, event, history);
    if (window.tooEarly || (completing.has(id) && !window.completionEligible)) {
      // Preserve historical InkOS plans on continuation, never on explicit completion.
      const file = loaded.events.get(id)!.file;
      const importedHash = status.migration?.planning.eventHashes[file];
      const historical = !status.prewrite && !completing.has(id) && importedHash &&
        importedHash === await sha256File(resolveWithinBookRoot(bookRoot, file));
      const issues = historical ? warnings : errors;
      issues.push({
        code: 'EVENT_WINDOW_VIOLATION',
        path: `events.${id}.suggestedChapters`,
        message: window.tooEarly
          ? `${chapterId} precedes the planned window ${event.suggestedChapters} for ${id}`
          : `${id} spans ${event.suggestedChapters} and cannot finish in its first chapter (${chapterId})`,
      });
    }
  }

  if (history.latestMainline) {
    const latest = history.latestMainline;
    const scenes = chapterDoc?.data.scenes ?? [];
    const flashbacks = new Set(scenes.filter(s => s.isFlashback).map(s => s.id));
    // Legacy outline-free books can identify a retroactive setup by its reverse-reveal operation.
    const legacySetups = new Set(!chapterDoc ? stagedDelta?.foreshadowOps
      .filter(op => op.revealMode === 'reverse_reveal' && op.op === 'plant')
      .map(op => op.storyTime.orderKey) : []);
    const violations = new Set<string>();
    function checkTime(id: string, key: string, path: string) {
      if (flashbacks.has(id) || violations.has(id) || compareOrderKey(key, latest.storyTime.orderKey) >= 0) return;
      violations.add(id);
      errors.push({
        code: 'STORY_TIME_REGRESSION',
        path,
        message: `${chapterId}/${id} (${key}) precedes ${latest.chapterId}/${latest.sceneId} (${latest.storyTime.orderKey}). Mark intentional flashbacks with isFlashback: true.`,
      });
    }
    scenes.forEach((s, i) => checkTime(s.id, s.storyTime.orderKey, `scenes[${i}].storyTime.orderKey`));
    stagedDelta?.sceneDeltas.forEach((s, i) => {
      if (!legacySetups.has(s.storyTime.orderKey)) {
        checkTime(s.sceneId, s.storyTime.orderKey, `sceneDeltas[${i}].storyTime.orderKey`);
      }
    });
  }

  if (chapterDoc && stagedDelta) {
    const condResult = validateChapterEventConditions({
      chapterOutline: chapterDoc.data,
      chapterScenes: stagedDelta.sceneDeltas,
      completedEventIds: stagedDelta.completedEventIds,
      allChapters,
      events: eventsMap,
      committedScenes,
    });
    for (const condErr of condResult.errors) {
      errors.push({
        code: condErr.code,
        path: `events.${condErr.eventId}`,
        message: condErr.message,
        details: condErr,
      });
    }
  }

  // --- 5. Foreshadowing Event/Part-anchor deadlines & orphaned detection (previewing staged ops) ---
  const existingForeshadowEvents = await loadForeshadowEvents(bookRoot);
  let previewEvents = existingForeshadowEvents;
  let stagedPlanRetractedIds = new Set<string>();

  if (stagedDelta) {
    try {
      const plan = await planChapterForeshadowCommit({
        bookRoot,
        chapterId,
        delta: stagedDelta,
        now: new Date().toISOString(),
      });
      previewEvents = [...existingForeshadowEvents, ...plan.eventsToAppend];
      stagedPlanRetractedIds = new Set(
        plan.eventsToAppend.filter((ev) => ev.op === 'retract').map((ev) => ev.foreshadowId),
      );
    } catch (err) {
      if (isNovelError(err) && err.code === 'ILLEGAL_FORESHADOW_TRANSITION') {
        const details = err.details as { foreshadowId?: string; op?: string } | undefined;
        const fid = details?.foreshadowId;
        const hadRetractedPlant =
          fid !== undefined &&
          existingForeshadowEvents.some(
            (ev) => ev.foreshadowId === fid && ev.op === 'retract' && ev.retractedOp === 'plant',
          );
        const opIdx =
          fid !== undefined ? stagedDelta.foreshadowOps.findIndex((op) => op.foreshadowId === fid) : -1;
        const issuePath = opIdx >= 0 ? `foreshadowOps[${opIdx}]` : 'foreshadowOps';

        errors.push({
          code: hadRetractedPlant ? 'FORESHADOW_ORPHANED' : 'ILLEGAL_FORESHADOW_TRANSITION',
          path: issuePath,
          message: hadRetractedPlant
            ? `Foreshadowing "${fid}" cannot be paid off because its planted setup was removed in an upstream rewrite`
            : err.message,
          details: err.details,
        });
      } else {
        throw err;
      }
    }
  }

  const previewThreads = replayForeshadowing(previewEvents, {
    strict: false,
    includeRetracted: false,
  });

  const stagedForeshadowIds = new Set<string>(stagedDelta?.foreshadowOps.map((op) => op.foreshadowId) ?? []);

  for (const thread of previewThreads) {
    // 5a. Orphaned thread detection
    if (thread.status === 'orphaned') {
      const isDownstreamOrphanCausedByUpstreamRewrite =
        Boolean(options.allowUpstreamOrphanRetraction) &&
        stagedPlanRetractedIds.has(thread.foreshadowId) &&
        thread.paidOffInChapter !== chapterId &&
        !stagedForeshadowIds.has(thread.foreshadowId);

      const relevantToChapter =
        thread.paidOffInChapter === chapterId ||
        thread.lastChapterId === chapterId ||
        stagedForeshadowIds.has(thread.foreshadowId) ||
        stagedPlanRetractedIds.has(thread.foreshadowId);

      if (isDownstreamOrphanCausedByUpstreamRewrite) {
        warnings.push({
          code: 'FORESHADOW_ORPHANED',
          path: `foreshadow.${thread.foreshadowId}`,
          message:
            thread.orphanedReason ??
            `Retracting "${thread.foreshadowId}" in "${chapterId}" orphans downstream payoff in "${thread.paidOffInChapter ?? 'unknown'}" (will be marked stale)`,
          details: {
            foreshadowId: thread.foreshadowId,
            paidOffInChapter: thread.paidOffInChapter,
          },
        });
      } else if (relevantToChapter) {
        errors.push({
          code: 'FORESHADOW_ORPHANED',
          path: `foreshadow.${thread.foreshadowId}`,
          message:
            thread.orphanedReason ??
            `Foreshadowing "${thread.foreshadowId}" is orphaned: its planted setup was removed while payoff remains`,
          details: {
            foreshadowId: thread.foreshadowId,
            paidOffInChapter: thread.paidOffInChapter,
          },
        });
      }
      continue;
    }

    // 5b. Unscheduled prose discovery warning
    if (thread.status === 'unscheduled' && stagedForeshadowIds.has(thread.foreshadowId)) {
      warnings.push({
        code: 'FORESHADOW_UNSCHEDULED',
        path: `foreshadow.${thread.foreshadowId}`,
        message: `Foreshadowing "${thread.foreshadowId}" was discovered in prose as "unscheduled"; schedule it to an Event/Part or demote it to a Callback at the next planning Gate`,
        details: { foreshadowId: thread.foreshadowId },
      });
    }

    // 5c. Event-anchor and Part-anchor deadline checks for still-active threads
    if (!thread.isActive || !thread.targetAnchor) {
      continue;
    }

    if (thread.targetAnchor.eventId !== undefined) {
      const anchorEventId = thread.targetAnchor.eventId;
      const span = resolveEventChapterSpan(anchorEventId, allChapters);
      const deadlineChapter = span[span.length - 1]?.id;
      if (
        deadlineChapter !== undefined &&
        compareChapterOrder(deadlineChapter, chapterId, chapterOrder) <= 0
      ) {
        errors.push({
          code: 'FORESHADOW_DEADLINE_MISSED',
          path: `foreshadow.${thread.foreshadowId}`,
          message: `Foreshadowing "${thread.foreshadowId}" anchored to Event "${anchorEventId}" missed its payoff deadline at Chapter "${deadlineChapter}" (status="${thread.status}")`,
          details: {
            foreshadowId: thread.foreshadowId,
            eventId: anchorEventId,
            deadlineChapter,
            status: thread.status,
          },
        });
      }
    } else if (thread.targetAnchor.partId !== undefined) {
      const anchorPartId = thread.targetAnchor.partId;
      const partEventIds = new Set<string>(
        Array.from(eventsMap.values())
          .filter((ev) => ev.partId === anchorPartId)
          .map((ev) => ev.id),
      );
      const partChapters = allChapters
        .filter((ch) => ch.eventIds.some((eid) => partEventIds.has(eid)))
        .map((ch) => ch.id)
        .sort((a, b) => compareChapterOrder(a, b, chapterOrder));
      const deadlineChapter = partChapters[partChapters.length - 1];
      if (
        deadlineChapter !== undefined &&
        compareChapterOrder(deadlineChapter, chapterId, chapterOrder) <= 0
      ) {
        errors.push({
          code: 'FORESHADOW_DEADLINE_MISSED',
          path: `foreshadow.${thread.foreshadowId}`,
          message: `Foreshadowing "${thread.foreshadowId}" anchored to Part "${anchorPartId}" missed its payoff deadline at Chapter "${deadlineChapter}" (status="${thread.status}")`,
          details: {
            foreshadowId: thread.foreshadowId,
            partId: anchorPartId,
            deadlineChapter,
            status: thread.status,
          },
        });
      }
    }
  }

  // --- 6. SHA-256 hash freshness of chapter prose & upstream artifacts ---
  if (stagedDelta) {
    if (!stagedDelta.sourceHashes[chapterRelPath]) {
      errors.push({
        code: 'SOURCE_HASH_MISSING',
        path: chapterRelPath,
        message: `Staging State Delta is missing SHA-256 source hash for "${chapterRelPath}"`,
      });
    }

    for (const [relFile, expectedHash] of Object.entries(stagedDelta.sourceHashes)) {
      const absFile = resolveWithinBookRoot(bookRoot, relFile);
      if (!(await pathExists(absFile))) {
        errors.push({
          code: 'SOURCE_HASH_STALE',
          path: relFile,
          message: `Source file "${relFile}" recorded in Staging State Delta no longer exists`,
          details: { file: relFile, expectedHash },
        });
        continue;
      }

      const actualHash = snapshot?.file === relFile ? snapshot.contentHash : await sha256File(absFile);
      if (actualHash !== expectedHash) {
        errors.push({
          code: 'SOURCE_HASH_STALE',
          path: relFile,
          message: `Source file "${relFile}" was modified after Staging State Delta was submitted (SHA-256 mismatch)`,
          details: { file: relFile, expectedHash, actualHash },
        });
      }
    }
  }

  const blockingDirty = filterBlockingDirtyEntries(status.dirty, {
    chapterId,
    chapterOrder,
    chapterEventIds,
    chapterPartIds,
  });

  for (const dirtyEntry of blockingDirty) {
    errors.push({
      code: 'UPSTREAM_HASH_DIRTY',
      path: dirtyEntry.file ?? dirtyEntry.targetId,
      message: dirtyEntry.file
        ? `Upstream artifact "${dirtyEntry.targetId}" (${dirtyEntry.file}) is dirty (${dirtyEntry.reason})`
        : `Upstream artifact "${dirtyEntry.targetId}" is dirty (${dirtyEntry.reason})`,
      details: dirtyEntry,
    });
  }

  return {
    ok: errors.length === 0,
    chapterId,
    wordCount,
    targetWords,
    errors,
    warnings,
  };
}

export async function lintBook(bookRoot: string) {
  const errors: LintIssue[] = [];
  const warnings: LintIssue[] = [];
  try {
    const config = await assertValidWorkspace(bookRoot);
    const { result, loaded } = await loadAndValidateOutline(bookRoot);
    for (const issue of result.errors) {
      errors.push({ ...issue, path: issue.file });
    }

    const target = config.targetChapters;
    const parts = [...loaded.parts.values()].map(doc => doc.data);
    if (target !== undefined && parts.length > 0) {
      const min = parts.reduce((n, part) => n + (part.minChapters ?? 0), 0);
      const max = parts.reduce((n, part) => n + (part.maxChapters ?? Infinity), 0);
      if (target < min || target > max) {
        warnings.push({
          code: 'IMPLAUSIBLE_PART_BUDGET',
          path: WORKSPACE_PATHS.bookConfig,
          message: `targetChapters=${target} falls outside the combined Part range ${min}..${max}.`,
        });
      }
    }
    await checkPinnedBudget(bookRoot, config.contextBudget);
    await requireContinuation(bookRoot);
  } catch (err) {
    if (!isNovelError(err)) throw err;
    errors.push({ code: err.code, message: err.message, details: err.details });
  }
  return { ok: errors.length === 0, scope: 'book', errors, warnings };
}
