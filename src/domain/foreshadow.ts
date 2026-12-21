import path from 'node:path';
import {
  EXIT_CLI_ARG_ERROR,
  EXIT_VALIDATION_ERROR,
  NovelError,
} from '../errors.js';
import {
  AuditEntrySchema,
  CallbacksLedgerSchema,
  ForeshadowEventSchema,
  type CallbackItem,
  type ForeshadowAnchor,
  type ForeshadowEvent,
  type ForeshadowStatus,
  type StateDelta,
  type StoryTime,
} from '../schemas/index.js';
import {
  appendJsonl,
  assertValidWorkspace,
  atomicWriteJson,
  readJsonFile,
  readJsonl,
  resolveWithinBookRoot,
  withWorkspaceLock,
  WORKSPACE_PATHS,
} from '../storage/index.js';

const PRE_CHAPTER_IDS = new Set(['outline', 'book', 'plan']);

const ACTIVE_STATUSES = new Set<ForeshadowStatus>([
  'planned',
  'unscheduled',
  'planted',
  'advanced',
  'reverse_revealed',
  'orphaned',
]);

export function hasTargetAnchor(anchor?: ForeshadowAnchor): boolean {
  return Boolean(anchor && (anchor.partId || anchor.eventId));
}

function assertSafeForeshadowId(id: string, label: string): string {
  const trimmed = id.trim();
  if (
    trimmed.length === 0 ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    trimmed.includes('\0')
  ) {
    throw new NovelError(
      'INVALID_ID',
      EXIT_CLI_ARG_ERROR,
      `Invalid ${label} "${id}": must be a non-empty identifier without path separators`,
      { [label]: id },
    );
  }
  return trimmed;
}

/**
 * Deterministic ordering comparator for Chapter IDs that supports M:N chapter splits
 * (e.g. ch-001 < ch-002 < ch-002a < ch-002b < ch-003 < ch-010) and optional explicit
 * outline delivery order without relying on fragile integer chapter numbers.
 */
export function compareChapterOrder(
  a: string,
  b: string,
  chapterOrder?: ReadonlyArray<string>,
): number {
  if (a === b) return 0;

  const aPre = PRE_CHAPTER_IDS.has(a);
  const bPre = PRE_CHAPTER_IDS.has(b);
  if (aPre && !bPre) return -1;
  if (!aPre && bPre) return 1;

  if (chapterOrder && chapterOrder.length > 0) {
    const idxA = chapterOrder.indexOf(a);
    const idxB = chapterOrder.indexOf(b);
    if (idxA !== -1 && idxB !== -1) {
      return idxA - idxB;
    }
  }

  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

export function isEventIncludedAsOf(
  event: ForeshadowEvent,
  asOfChapterId: string,
  chapterOrder?: ReadonlyArray<string>,
): boolean {
  return compareChapterOrder(event.chapterId, asOfChapterId, chapterOrder) <= 0;
}

export interface ForeshadowThread {
  foreshadowId: string;
  status: ForeshadowStatus;
  isActive: boolean;
  origin: 'outline' | 'prose';
  revealMode: 'forward' | 'reverse_reveal';
  targetAnchor?: ForeshadowAnchor;
  description: string;
  plantedInChapter?: string;
  paidOffInChapter?: string;
  advancedInChapters: string[];
  lastChapterId: string;
  lastStoryTime: StoryTime;
  lastSeq: number;
  evidenceQuote?: string;
  orphanedReason?: string;
  eventCount: number;
}

export interface ReplayForeshadowOptions {
  asOfChapterId?: string;
  chapterOrder?: ReadonlyArray<string>;
  strict?: boolean;
  includeRetracted?: boolean;
}

interface InternalThreadState {
  foreshadowId: string;
  status: ForeshadowStatus;
  wasPlanned: boolean;
  origin: 'outline' | 'prose';
  revealMode: 'forward' | 'reverse_reveal';
  targetAnchor?: ForeshadowAnchor;
  description: string;
  plantedInChapter?: string;
  paidOffInChapter?: string;
  advancedInChapters: Set<string>;
  lastChapterId: string;
  lastStoryTime: StoryTime;
  lastSeq: number;
  evidenceQuote?: string;
  orphanedReason?: string;
  eventCount: number;
}

function illegalTransition(
  event: ForeshadowEvent,
  currentStatus: ForeshadowStatus | 'none',
  reason: string,
): never {
  throw new NovelError(
    'ILLEGAL_FORESHADOW_TRANSITION',
    EXIT_VALIDATION_ERROR,
    `Illegal Foreshadowing transition for "${event.foreshadowId}": cannot apply "${event.op}" from status "${currentStatus}" (${reason})`,
    {
      foreshadowId: event.foreshadowId,
      op: event.op,
      currentStatus,
      chapterId: event.chapterId,
      seq: event.seq,
      reason,
    },
  );
}

function resolvePlantedStatus(
  origin: 'outline' | 'prose',
  targetAnchor: ForeshadowAnchor | undefined,
  wasPlanned: boolean,
  hasAdvances: boolean,
): ForeshadowStatus {
  const isAnchored = hasTargetAnchor(targetAnchor) || origin === 'outline' || wasPlanned;
  if (!isAnchored) {
    return 'unscheduled';
  }
  return hasAdvances ? 'advanced' : 'planted';
}

function applyForeshadowEvent(
  threads: Map<string, InternalThreadState>,
  event: ForeshadowEvent,
  strict: boolean,
): void {
  const existing = threads.get(event.foreshadowId);

  const fail = (reason: string): void => {
    if (strict) {
      illegalTransition(event, existing?.status ?? 'none', reason);
    }
  };

  switch (event.op) {
    case 'plan': {
      if (!existing) {
        threads.set(event.foreshadowId, {
          foreshadowId: event.foreshadowId,
          status: 'planned',
          wasPlanned: true,
          origin: event.origin,
          revealMode: event.revealMode,
          ...(hasTargetAnchor(event.targetAnchor) ? { targetAnchor: event.targetAnchor } : {}),
          description: event.description,
          advancedInChapters: new Set<string>(),
          lastChapterId: event.chapterId,
          lastStoryTime: event.storyTime,
          lastSeq: event.seq,
          ...(event.evidenceQuote !== undefined ? { evidenceQuote: event.evidenceQuote } : {}),
          eventCount: 1,
        });
        return;
      }

      if (existing.status === 'planned' || existing.status === 'retracted') {
        existing.status = 'planned';
        existing.wasPlanned = true;
        existing.revealMode = event.revealMode;
        if (hasTargetAnchor(event.targetAnchor)) {
          existing.targetAnchor = event.targetAnchor;
        }
        if (event.description.length > 0) {
          existing.description = event.description;
        }
        existing.lastChapterId = event.chapterId;
        existing.lastStoryTime = event.storyTime;
        existing.lastSeq = event.seq;
        existing.eventCount += 1;
        return;
      }

      fail('cannot plan a thread that is already planted or closed');
      return;
    }

    case 'plant': {
      if (!existing) {
        const targetAnchor = hasTargetAnchor(event.targetAnchor) ? event.targetAnchor : undefined;
        const status = resolvePlantedStatus(event.origin, targetAnchor, false, false);
        threads.set(event.foreshadowId, {
          foreshadowId: event.foreshadowId,
          status,
          wasPlanned: false,
          origin: event.origin,
          revealMode: event.revealMode,
          ...(targetAnchor ? { targetAnchor } : {}),
          description: event.description,
          plantedInChapter: event.chapterId,
          advancedInChapters: new Set<string>(),
          lastChapterId: event.chapterId,
          lastStoryTime: event.storyTime,
          lastSeq: event.seq,
          ...(event.evidenceQuote !== undefined ? { evidenceQuote: event.evidenceQuote } : {}),
          eventCount: 1,
        });
        return;
      }

      // Idempotent recommit from the same planting chapter.
      if (
        existing.plantedInChapter === event.chapterId &&
        (existing.status === 'unscheduled' ||
          existing.status === 'planted' ||
          existing.status === 'advanced' ||
          existing.status === 'paid_off')
      ) {
        if (hasTargetAnchor(event.targetAnchor)) {
          existing.targetAnchor = event.targetAnchor;
        }
        if (event.description.length > 0) {
          existing.description = event.description;
        }
        if (event.evidenceQuote !== undefined) {
          existing.evidenceQuote = event.evidenceQuote;
        }
        existing.lastChapterId = event.chapterId;
        existing.lastStoryTime = event.storyTime;
        existing.lastSeq = event.seq;
        existing.eventCount += 1;
        return;
      }

      // Reverse-reveal completion: setup explanation arrives after mystery/payoff.
      if (existing.status === 'reverse_revealed') {
        existing.plantedInChapter = event.chapterId;
        if (hasTargetAnchor(event.targetAnchor)) {
          existing.targetAnchor = event.targetAnchor;
        }
        if (event.description.length > 0) {
          existing.description = event.description;
        }
        if (event.evidenceQuote !== undefined) {
          existing.evidenceQuote = event.evidenceQuote;
        }
        existing.status = 'paid_off';
        existing.orphanedReason = undefined;
        existing.lastChapterId = event.chapterId;
        existing.lastStoryTime = event.storyTime;
        existing.lastSeq = event.seq;
        existing.eventCount += 1;
        return;
      }

      // Re-planting an orphaned thread heals it back to paid_off.
      if (existing.status === 'orphaned') {
        existing.plantedInChapter = event.chapterId;
        if (hasTargetAnchor(event.targetAnchor)) {
          existing.targetAnchor = event.targetAnchor;
        }
        if (event.description.length > 0) {
          existing.description = event.description;
        }
        if (event.evidenceQuote !== undefined) {
          existing.evidenceQuote = event.evidenceQuote;
        }
        existing.status = 'paid_off';
        existing.orphanedReason = undefined;
        existing.lastChapterId = event.chapterId;
        existing.lastStoryTime = event.storyTime;
        existing.lastSeq = event.seq;
        existing.eventCount += 1;
        return;
      }

      // Planting a planned or retracted thread.
      if (existing.status === 'planned' || existing.status === 'retracted') {
        const mergedAnchor = hasTargetAnchor(event.targetAnchor)
          ? event.targetAnchor
          : existing.targetAnchor;
        existing.plantedInChapter = event.chapterId;
        if (mergedAnchor) {
          existing.targetAnchor = mergedAnchor;
        }
        existing.origin = existing.wasPlanned ? 'outline' : event.origin;
        if (event.description.length > 0) {
          existing.description = event.description;
        }
        if (event.evidenceQuote !== undefined) {
          existing.evidenceQuote = event.evidenceQuote;
        }
        existing.status = resolvePlantedStatus(
          existing.origin,
          existing.targetAnchor,
          existing.wasPlanned,
          existing.advancedInChapters.size > 0,
        );
        existing.orphanedReason = undefined;
        existing.lastChapterId = event.chapterId;
        existing.lastStoryTime = event.storyTime;
        existing.lastSeq = event.seq;
        existing.eventCount += 1;
        return;
      }

      fail(`already planted in "${existing.plantedInChapter ?? 'unknown'}" or closed`);
      return;
    }

    case 'advance': {
      if (!existing) {
        fail('cannot advance a thread that does not exist');
        return;
      }

      if (
        existing.status === 'unscheduled' ||
        existing.status === 'planted' ||
        existing.status === 'advanced' ||
        existing.status === 'reverse_revealed'
      ) {
        existing.advancedInChapters.add(event.chapterId);
        if (existing.status === 'planted') {
          existing.status = 'advanced';
        }
        if (event.description.length > 0) {
          existing.description = event.description;
        }
        if (event.evidenceQuote !== undefined) {
          existing.evidenceQuote = event.evidenceQuote;
        }
        existing.lastChapterId = event.chapterId;
        existing.lastStoryTime = event.storyTime;
        existing.lastSeq = event.seq;
        existing.eventCount += 1;
        return;
      }

      fail('can only advance an active planted, unscheduled, or reverse_revealed thread');
      return;
    }

    case 'pay_off': {
      const isReverse = event.revealMode === 'reverse_reveal' || existing?.revealMode === 'reverse_reveal';

      if (!existing) {
        if (!isReverse) {
          fail('forward pay_off requires an active planted setup');
          return;
        }

        const targetAnchor = hasTargetAnchor(event.targetAnchor) ? event.targetAnchor : undefined;
        threads.set(event.foreshadowId, {
          foreshadowId: event.foreshadowId,
          status: 'reverse_revealed',
          wasPlanned: false,
          origin: event.origin,
          revealMode: 'reverse_reveal',
          ...(targetAnchor ? { targetAnchor } : {}),
          description: event.description,
          paidOffInChapter: event.chapterId,
          advancedInChapters: new Set<string>(),
          lastChapterId: event.chapterId,
          lastStoryTime: event.storyTime,
          lastSeq: event.seq,
          ...(event.evidenceQuote !== undefined ? { evidenceQuote: event.evidenceQuote } : {}),
          eventCount: 1,
        });
        return;
      }

      // Idempotent recommit from the same payoff chapter.
      if (
        existing.paidOffInChapter === event.chapterId &&
        (existing.status === 'paid_off' || existing.status === 'reverse_revealed')
      ) {
        if (event.description.length > 0) {
          existing.description = event.description;
        }
        if (event.evidenceQuote !== undefined) {
          existing.evidenceQuote = event.evidenceQuote;
        }
        existing.lastChapterId = event.chapterId;
        existing.lastStoryTime = event.storyTime;
        existing.lastSeq = event.seq;
        existing.eventCount += 1;
        return;
      }

      // Reverse-reveal mystery presented from planned or retracted state.
      if ((existing.status === 'planned' || existing.status === 'retracted') && isReverse) {
        existing.revealMode = 'reverse_reveal';
        existing.status = 'reverse_revealed';
        existing.paidOffInChapter = event.chapterId;
        if (hasTargetAnchor(event.targetAnchor)) {
          existing.targetAnchor = event.targetAnchor;
        }
        if (event.description.length > 0) {
          existing.description = event.description;
        }
        if (event.evidenceQuote !== undefined) {
          existing.evidenceQuote = event.evidenceQuote;
        }
        existing.lastChapterId = event.chapterId;
        existing.lastStoryTime = event.storyTime;
        existing.lastSeq = event.seq;
        existing.eventCount += 1;
        return;
      }

      // Forward payoff from planted / advanced / unscheduled.
      if (
        existing.status === 'planted' ||
        existing.status === 'advanced' ||
        existing.status === 'unscheduled'
      ) {
        existing.status = 'paid_off';
        existing.paidOffInChapter = event.chapterId;
        if (hasTargetAnchor(event.targetAnchor)) {
          existing.targetAnchor = event.targetAnchor;
        }
        if (event.description.length > 0) {
          existing.description = event.description;
        }
        if (event.evidenceQuote !== undefined) {
          existing.evidenceQuote = event.evidenceQuote;
        }
        existing.lastChapterId = event.chapterId;
        existing.lastStoryTime = event.storyTime;
        existing.lastSeq = event.seq;
        existing.eventCount += 1;
        return;
      }

      fail('requires a planted setup (or revealMode="reverse_reveal") and cannot pay off twice');
      return;
    }

    case 'schedule': {
      if (!existing) {
        fail('cannot schedule a thread that does not exist');
        return;
      }

      if (!hasTargetAnchor(event.targetAnchor)) {
        fail('schedule requires a Part or Event targetAnchor');
        return;
      }

      if (
        existing.status === 'planned' ||
        existing.status === 'unscheduled' ||
        existing.status === 'planted' ||
        existing.status === 'advanced' ||
        existing.status === 'reverse_revealed'
      ) {
        existing.targetAnchor = event.targetAnchor;
        if (existing.status === 'unscheduled') {
          existing.status = existing.advancedInChapters.size > 0 ? 'advanced' : 'planted';
        }
        if (event.description.length > 0) {
          existing.description = event.description;
        }
        existing.lastChapterId = event.chapterId;
        existing.lastStoryTime = event.storyTime;
        existing.lastSeq = event.seq;
        existing.eventCount += 1;
        return;
      }

      fail('cannot schedule a closed, demoted, retired, or orphaned thread');
      return;
    }

    case 'demote_callback': {
      if (!existing) {
        fail('cannot demote a thread that does not exist');
        return;
      }

      if (
        existing.status === 'planned' ||
        existing.status === 'unscheduled' ||
        existing.status === 'planted' ||
        existing.status === 'advanced' ||
        existing.status === 'reverse_revealed' ||
        existing.status === 'orphaned'
      ) {
        existing.status = 'demoted';
        existing.orphanedReason = undefined;
        existing.lastChapterId = event.chapterId;
        existing.lastStoryTime = event.storyTime;
        existing.lastSeq = event.seq;
        existing.eventCount += 1;
        return;
      }

      fail('cannot demote a paid_off, retired, retracted, or already demoted thread');
      return;
    }

    case 'retire': {
      if (!existing) {
        fail('cannot retire a thread that does not exist');
        return;
      }

      if (
        existing.status === 'planned' ||
        existing.status === 'unscheduled' ||
        existing.status === 'planted' ||
        existing.status === 'advanced' ||
        existing.status === 'reverse_revealed' ||
        existing.status === 'orphaned'
      ) {
        existing.status = 'retired';
        existing.orphanedReason = undefined;
        existing.lastChapterId = event.chapterId;
        existing.lastStoryTime = event.storyTime;
        existing.lastSeq = event.seq;
        existing.eventCount += 1;
        return;
      }

      fail('cannot retire a paid_off, demoted, retracted, or already retired thread');
      return;
    }

    case 'retract': {
      if (!existing) {
        return;
      }

      const retractedOp = event.retractedOp ?? 'plant';
      existing.lastSeq = event.seq;
      existing.eventCount += 1;

      if (retractedOp === 'plant' && existing.plantedInChapter === event.chapterId) {
        existing.plantedInChapter = undefined;
        if (existing.paidOffInChapter !== undefined) {
          if (existing.revealMode === 'reverse_reveal') {
            existing.status = 'reverse_revealed';
          } else {
            existing.status = 'orphaned';
            existing.orphanedReason = `Setup planted in "${event.chapterId}" was removed while payoff in "${existing.paidOffInChapter}" remains`;
          }
        } else if (existing.status !== 'demoted' && existing.status !== 'retired') {
          existing.status = existing.wasPlanned ? 'planned' : 'retracted';
        }
        return;
      }

      if (retractedOp === 'pay_off' && existing.paidOffInChapter === event.chapterId) {
        existing.paidOffInChapter = undefined;
        existing.orphanedReason = undefined;
        if (existing.plantedInChapter !== undefined) {
          existing.status = resolvePlantedStatus(
            existing.origin,
            existing.targetAnchor,
            existing.wasPlanned,
            existing.advancedInChapters.size > 0,
          );
        } else if (existing.status !== 'demoted' && existing.status !== 'retired') {
          existing.status = existing.wasPlanned ? 'planned' : 'retracted';
        }
        return;
      }

      if (retractedOp === 'advance') {
        existing.advancedInChapters.delete(event.chapterId);
        if (existing.status === 'advanced' && existing.advancedInChapters.size === 0) {
          existing.status = resolvePlantedStatus(
            existing.origin,
            existing.targetAnchor,
            existing.wasPlanned,
            false,
          );
        }
      }
    }
  }
}

function toThreadView(state: InternalThreadState): ForeshadowThread {
  return {
    foreshadowId: state.foreshadowId,
    status: state.status,
    isActive: ACTIVE_STATUSES.has(state.status),
    origin: state.origin,
    revealMode: state.revealMode,
    ...(state.targetAnchor ? { targetAnchor: state.targetAnchor } : {}),
    description: state.description,
    ...(state.plantedInChapter !== undefined ? { plantedInChapter: state.plantedInChapter } : {}),
    ...(state.paidOffInChapter !== undefined ? { paidOffInChapter: state.paidOffInChapter } : {}),
    advancedInChapters: [...state.advancedInChapters].sort((a, b) => compareChapterOrder(a, b)),
    lastChapterId: state.lastChapterId,
    lastStoryTime: state.lastStoryTime,
    lastSeq: state.lastSeq,
    ...(state.evidenceQuote !== undefined ? { evidenceQuote: state.evidenceQuote } : {}),
    ...(state.orphanedReason !== undefined ? { orphanedReason: state.orphanedReason } : {}),
    eventCount: state.eventCount,
  };
}

/**
 * Pure event-sourced replay over `.novel/foreshadow/events.jsonl`.
 * When `asOfChapterId` is specified, replays only events at or before `asOfChapterId`
 * in chapter delivery order (plus pre-chapter outline/plan events), preventing future leaks
 * and preserving historically active threads paid off in later chapters.
 */
export function replayForeshadowing(
  events: ReadonlyArray<ForeshadowEvent>,
  options: ReplayForeshadowOptions = {},
): ForeshadowThread[] {
  const strict = options.strict ?? true;
  const includeRetracted = options.includeRetracted ?? false;

  const ordered = [...events].sort((a, b) => a.seq - b.seq);
  const filtered =
    options.asOfChapterId !== undefined
      ? ordered.filter((ev) =>
          isEventIncludedAsOf(ev, options.asOfChapterId!, options.chapterOrder),
        )
      : ordered;

  const threads = new Map<string, InternalThreadState>();
  for (const event of filtered) {
    applyForeshadowEvent(threads, event, strict);
  }

  const result: ForeshadowThread[] = [];
  for (const state of threads.values()) {
    if (!includeRetracted && state.status === 'retracted') {
      continue;
    }
    result.push(toThreadView(state));
  }

  result.sort((a, b) => a.foreshadowId.localeCompare(b.foreshadowId, undefined, { numeric: true }));
  return result;
}

export async function loadForeshadowEvents(bookRoot: string): Promise<ForeshadowEvent[]> {
  const foreshadowPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.foreshadowEvents);
  return readJsonl(foreshadowPath, ForeshadowEventSchema);
}

function getNextSeq(events: ReadonlyArray<ForeshadowEvent>): number {
  let maxSeq = 0;
  for (const ev of events) {
    if (ev.seq > maxSeq) {
      maxSeq = ev.seq;
    }
  }
  return maxSeq + 1;
}

export interface ListForeshadowOptions {
  bookRoot: string;
  asOfChapterId?: string;
  chapterOrder?: ReadonlyArray<string>;
  includeRetracted?: boolean;
}

export interface ListForeshadowResult {
  asOf?: string;
  items: ForeshadowThread[];
  counts: {
    total: number;
    active: number;
    unscheduled: number;
    orphaned: number;
    paidOff: number;
    demoted: number;
    retired: number;
  };
}

export async function listForeshadowing(
  options: ListForeshadowOptions,
): Promise<ListForeshadowResult> {
  const bookRoot = path.resolve(options.bookRoot);
  await assertValidWorkspace(bookRoot);

  const asOfChapterId =
    options.asOfChapterId !== undefined
      ? assertSafeForeshadowId(options.asOfChapterId, 'asOfChapterId')
      : undefined;

  const events = await loadForeshadowEvents(bookRoot);
  const items = replayForeshadowing(events, {
    ...(asOfChapterId !== undefined ? { asOfChapterId } : {}),
    ...(options.chapterOrder !== undefined ? { chapterOrder: options.chapterOrder } : {}),
    includeRetracted: options.includeRetracted ?? false,
    strict: true,
  });

  const counts = {
    total: items.length,
    active: items.filter((t) => t.isActive).length,
    unscheduled: items.filter((t) => t.status === 'unscheduled').length,
    orphaned: items.filter((t) => t.status === 'orphaned').length,
    paidOff: items.filter((t) => t.status === 'paid_off').length,
    demoted: items.filter((t) => t.status === 'demoted').length,
    retired: items.filter((t) => t.status === 'retired').length,
  };

  return {
    ...(asOfChapterId !== undefined ? { asOf: asOfChapterId } : {}),
    items,
    counts,
  };
}

export interface ScheduleForeshadowOptions {
  bookRoot: string;
  foreshadowId: string;
  partId?: string;
  eventId?: string;
  actor?: string;
}

export interface ScheduleForeshadowResult {
  updated: ForeshadowThread;
  seq: number;
}

export async function scheduleForeshadow(
  options: ScheduleForeshadowOptions,
): Promise<ScheduleForeshadowResult> {
  const bookRoot = path.resolve(options.bookRoot);
  const foreshadowId = assertSafeForeshadowId(options.foreshadowId, 'foreshadowId');
  const partId =
    options.partId !== undefined ? assertSafeForeshadowId(options.partId, 'partId') : undefined;
  const eventId =
    options.eventId !== undefined ? assertSafeForeshadowId(options.eventId, 'eventId') : undefined;
  const actor = options.actor ?? 'cli';

  if (!partId && !eventId) {
    throw new NovelError(
      'MISSING_ANCHOR',
      EXIT_CLI_ARG_ERROR,
      'Foreshadowing schedule requires at least one of --part <partId> or --event <eventId>',
      { foreshadowId },
    );
  }

  await assertValidWorkspace(bookRoot);

  const targetAnchor: ForeshadowAnchor = {
    ...(partId !== undefined ? { partId } : {}),
    ...(eventId !== undefined ? { eventId } : {}),
  };

  return withWorkspaceLock(bookRoot, async () => {
    const events = await loadForeshadowEvents(bookRoot);
    const threads = replayForeshadowing(events, { strict: true, includeRetracted: true });
    const current = threads.find((t) => t.foreshadowId === foreshadowId);

    if (!current) {
      throw new NovelError(
        'FORESHADOW_NOT_FOUND',
        EXIT_VALIDATION_ERROR,
        `Foreshadowing thread "${foreshadowId}" does not exist`,
        { foreshadowId },
      );
    }

    const nextSeq = getNextSeq(events);
    const scheduleEvent: ForeshadowEvent = ForeshadowEventSchema.parse({
      seq: nextSeq,
      foreshadowId,
      op: 'schedule',
      chapterId: current.plantedInChapter ?? current.lastChapterId,
      storyTime: current.lastStoryTime,
      origin: current.origin,
      revealMode: current.revealMode,
      targetAnchor,
      description: current.description,
      ...(current.evidenceQuote !== undefined ? { evidenceQuote: current.evidenceQuote } : {}),
    });

    // Dry-run state machine validation before writing anything to disk.
    const nextThreads = replayForeshadowing([...events, scheduleEvent], {
      strict: true,
      includeRetracted: true,
    });
    const updated = nextThreads.find((t) => t.foreshadowId === foreshadowId)!;

    const foreshadowPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.foreshadowEvents);
    await appendJsonl(foreshadowPath, scheduleEvent, ForeshadowEventSchema);

    const now = new Date().toISOString();
    const auditPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.audit);
    await appendJsonl(
      auditPath,
      {
        timestamp: now,
        actor,
        action: 'foreshadow.schedule',
        target: foreshadowId,
        details: {
          seq: nextSeq,
          previousStatus: current.status,
          status: updated.status,
          targetAnchor,
        },
      },
      AuditEntrySchema,
    );

    return {
      updated,
      seq: nextSeq,
    };
  });
}

export interface DemoteForeshadowOptions {
  bookRoot: string;
  foreshadowId: string;
  motif?: string;
  actor?: string;
}

export interface DemoteForeshadowResult {
  updated: ForeshadowThread;
  callback: CallbackItem;
  seq: number;
}

export async function demoteForeshadow(
  options: DemoteForeshadowOptions,
): Promise<DemoteForeshadowResult> {
  const bookRoot = path.resolve(options.bookRoot);
  const foreshadowId = assertSafeForeshadowId(options.foreshadowId, 'foreshadowId');
  const actor = options.actor ?? 'cli';

  await assertValidWorkspace(bookRoot);

  return withWorkspaceLock(bookRoot, async () => {
    const events = await loadForeshadowEvents(bookRoot);
    const threads = replayForeshadowing(events, { strict: true, includeRetracted: true });
    const current = threads.find((t) => t.foreshadowId === foreshadowId);

    if (!current) {
      throw new NovelError(
        'FORESHADOW_NOT_FOUND',
        EXIT_VALIDATION_ERROR,
        `Foreshadowing thread "${foreshadowId}" does not exist`,
        { foreshadowId },
      );
    }

    const nextSeq = getNextSeq(events);
    const demoteEvent: ForeshadowEvent = ForeshadowEventSchema.parse({
      seq: nextSeq,
      foreshadowId,
      op: 'demote_callback',
      chapterId: current.plantedInChapter ?? current.lastChapterId,
      storyTime: current.lastStoryTime,
      origin: current.origin,
      revealMode: current.revealMode,
      ...(current.targetAnchor ? { targetAnchor: current.targetAnchor } : {}),
      description: current.description,
      ...(current.evidenceQuote !== undefined ? { evidenceQuote: current.evidenceQuote } : {}),
    });

    // Dry-run state machine validation before writing anything to disk.
    const nextThreads = replayForeshadowing([...events, demoteEvent], {
      strict: true,
      includeRetracted: true,
    });
    const updated = nextThreads.find((t) => t.foreshadowId === foreshadowId)!;

    const now = new Date().toISOString();
    const callbackItem: CallbackItem = {
      id: `cb:${foreshadowId}`,
      chapterId: current.plantedInChapter ?? current.lastChapterId,
      description: current.description.length > 0 ? current.description : foreshadowId,
      ...(options.motif !== undefined && options.motif.trim().length > 0
        ? { motif: options.motif.trim() }
        : {}),
      ...(current.evidenceQuote !== undefined ? { evidenceQuote: current.evidenceQuote } : {}),
      createdAt: now,
    };

    // Append foreshadow event and atomically update callbacks ledger.
    const foreshadowPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.foreshadowEvents);
    await appendJsonl(foreshadowPath, demoteEvent, ForeshadowEventSchema);

    const callbacksPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.callbacks);
    const callbacksLedger = await readJsonFile(callbacksPath, CallbacksLedgerSchema);
    const byId = new Map<string, CallbackItem>(
      callbacksLedger.items.map((item) => [item.id, item]),
    );
    byId.set(callbackItem.id, callbackItem);
    const nextCallbacks = CallbacksLedgerSchema.parse({
      ...callbacksLedger,
      items: [...byId.values()],
    });
    await atomicWriteJson(callbacksPath, nextCallbacks);

    const auditPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.audit);
    await appendJsonl(
      auditPath,
      {
        timestamp: now,
        actor,
        action: 'foreshadow.demote',
        target: foreshadowId,
        details: {
          seq: nextSeq,
          previousStatus: current.status,
          status: updated.status,
          callbackId: callbackItem.id,
        },
      },
      AuditEntrySchema,
    );

    return {
      updated,
      callback: callbackItem,
      seq: nextSeq,
    };
  });
}

export interface PlannedForeshadowCommit {
  eventsToAppend: ForeshadowEvent[];
  callbacksToAdd: CallbackItem[];
}

/**
 * Computes and strictly validates the Foreshadowing events (including `retract` events
 * when an upstream chapter is rewritten without a previously planted setup) prior to
 * mutating any ledger files during `stageCommit`.
 */
export async function planChapterForeshadowCommit(options: {
  bookRoot: string;
  chapterId: string;
  delta: StateDelta;
  now: string;
}): Promise<PlannedForeshadowCommit> {
  const { bookRoot, chapterId, delta, now } = options;
  const existingEvents = await loadForeshadowEvents(bookRoot);
  const currentThreads = replayForeshadowing(existingEvents, {
    strict: true,
    includeRetracted: true,
  });

  const fallbackStoryTime: StoryTime = delta.sceneDeltas[0]!.storyTime;
  const incomingKeys = new Set<string>(
    delta.foreshadowOps.map((op) => `${op.foreshadowId}::${op.op}`),
  );

  let nextSeq = getNextSeq(existingEvents);
  const eventsToAppend: ForeshadowEvent[] = [];
  const callbacksToAdd: CallbackItem[] = [];

  // 1. Detect previously committed ops from this chapter that were removed on rewrite.
  for (const thread of currentThreads) {
    if (
      thread.plantedInChapter === chapterId &&
      !incomingKeys.has(`${thread.foreshadowId}::plant`)
    ) {
      eventsToAppend.push(
        ForeshadowEventSchema.parse({
          seq: nextSeq++,
          foreshadowId: thread.foreshadowId,
          op: 'retract',
          retractedOp: 'plant',
          chapterId,
          storyTime: fallbackStoryTime,
          origin: thread.origin,
          revealMode: thread.revealMode,
          ...(thread.targetAnchor ? { targetAnchor: thread.targetAnchor } : {}),
          description: thread.description,
        }),
      );
    }

    if (
      thread.paidOffInChapter === chapterId &&
      !incomingKeys.has(`${thread.foreshadowId}::pay_off`)
    ) {
      eventsToAppend.push(
        ForeshadowEventSchema.parse({
          seq: nextSeq++,
          foreshadowId: thread.foreshadowId,
          op: 'retract',
          retractedOp: 'pay_off',
          chapterId,
          storyTime: fallbackStoryTime,
          origin: thread.origin,
          revealMode: thread.revealMode,
          ...(thread.targetAnchor ? { targetAnchor: thread.targetAnchor } : {}),
          description: thread.description,
        }),
      );
    }

    if (
      thread.advancedInChapters.includes(chapterId) &&
      !incomingKeys.has(`${thread.foreshadowId}::advance`)
    ) {
      eventsToAppend.push(
        ForeshadowEventSchema.parse({
          seq: nextSeq++,
          foreshadowId: thread.foreshadowId,
          op: 'retract',
          retractedOp: 'advance',
          chapterId,
          storyTime: fallbackStoryTime,
          origin: thread.origin,
          revealMode: thread.revealMode,
          ...(thread.targetAnchor ? { targetAnchor: thread.targetAnchor } : {}),
          description: thread.description,
        }),
      );
    }
  }

  // 2. Append staged foreshadowOps for this chapter.
  for (const op of delta.foreshadowOps) {
    const event = ForeshadowEventSchema.parse({
      seq: nextSeq++,
      foreshadowId: op.foreshadowId,
      op: op.op,
      chapterId,
      storyTime: op.storyTime,
      origin: op.origin,
      revealMode: op.revealMode,
      ...(hasTargetAnchor(op.targetAnchor) ? { targetAnchor: op.targetAnchor } : {}),
      description: op.description,
      evidenceQuote: op.evidenceQuote,
    });
    eventsToAppend.push(event);

    if (op.op === 'demote_callback') {
      callbacksToAdd.push({
        id: `cb:${op.foreshadowId}`,
        chapterId,
        description: op.description.length > 0 ? op.description : op.foreshadowId,
        evidenceQuote: op.evidenceQuote,
        createdAt: now,
      });
    }
  }

  // 3. Dry-run replay to enforce the Foreshadowing state machine before any write occurs.
  if (eventsToAppend.length > 0) {
    replayForeshadowing([...existingEvents, ...eventsToAppend], {
      strict: true,
      includeRetracted: true,
    });
  }

  return { eventsToAppend, callbacksToAdd };
}

export async function applyChapterForeshadowCommit(options: {
  bookRoot: string;
  plan: PlannedForeshadowCommit;
}): Promise<void> {
  const { bookRoot, plan } = options;
  if (plan.eventsToAppend.length === 0 && plan.callbacksToAdd.length === 0) {
    return;
  }

  const foreshadowPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.foreshadowEvents);
  for (const event of plan.eventsToAppend) {
    await appendJsonl(foreshadowPath, event, ForeshadowEventSchema);
  }

  if (plan.callbacksToAdd.length > 0) {
    const callbacksPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.callbacks);
    const callbacksLedger = await readJsonFile(callbacksPath, CallbacksLedgerSchema);
    const byId = new Map<string, CallbackItem>(
      callbacksLedger.items.map((item) => [item.id, item]),
    );
    for (const cb of plan.callbacksToAdd) {
      byId.set(cb.id, cb);
    }
    const nextCallbacks = CallbacksLedgerSchema.parse({
      ...callbacksLedger,
      items: [...byId.values()],
    });
    await atomicWriteJson(callbacksPath, nextCallbacks);
  }
}

export async function commitChapterForeshadowOps(options: {
  bookRoot: string;
  chapterId: string;
  delta: StateDelta;
  now: string;
}): Promise<PlannedForeshadowCommit> {
  const plan = await planChapterForeshadowCommit(options);
  await applyChapterForeshadowCommit({ bookRoot: options.bookRoot, plan });
  return plan;
}
