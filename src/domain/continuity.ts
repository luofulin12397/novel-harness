import { compareChapterOrder } from './foreshadow.js';
import type { LoadedOutline } from './outline.js';
import { visibleBaseline } from './migration.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  CommittedSceneDeltaSchema,
  type ChapterOutline,
  type CharacterState,
  type CommittedSceneDelta,
  type ContinuityState,
  type EpistemicBelief,
  type EventOutline,
  type FactRef,
  type SceneDelta,
  type StateMutation,
  type StoryTime,
} from '../schemas/index.js';
import {
  atomicWriteJson,
  pathExists,
  readJsonFile,
  resolveWithinBookRoot,
  WORKSPACE_PATHS,
} from '../storage/index.js';

export function compareOrderKey(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

// Count publications, never future outlines, multiple scenes or the chapter being revised.
export function chapterHistory(
  chapterId: string,
  committed: readonly CommittedSceneDelta[],
  outline: LoadedOutline,
) {
  const chaptersByEvent = new Map<string, Set<string>>();
  let latestMainline: CommittedSceneDelta | undefined;
  for (const scene of committed) {
    if (compareChapterOrder(scene.chapterId, chapterId) >= 0) continue;
    const chapter = outline.chapters.get(scene.chapterId)?.data;
    const plan = chapter?.scenes.find((s) => s.id === scene.sceneId);
    if (
      !plan?.isFlashback &&
      (!latestMainline || compareOrderKey(scene.storyTime.orderKey, latestMainline.storyTime.orderKey) > 0)
    ) {
      latestMainline = scene;
    }
    const id = scene.eventId ?? plan?.eventId;
    for (const eventId of id ? [id] : chapter?.eventIds ?? []) {
      const ids = chaptersByEvent.get(eventId) ?? new Set<string>();
      ids.add(scene.chapterId);
      chaptersByEvent.set(eventId, ids);
    }
  }
  return { latestMainline, chaptersByEvent };
}

// A scalar suggestion is advisory. Only an explicit chapter interval sets a lower bound.
function chapterRange(event: EventOutline) {
  const suggestion = event.suggestedChapters;
  const range = typeof suggestion === 'string' && /^\s*(\d+)\s*-\s*(\d+)\s*$/.exec(suggestion);
  if (!range) return;
  const min = Number(range[1]);
  const max = Number(range[2]);
  if (Number.isSafeInteger(min) && Number.isSafeInteger(max) && min > 0 && max >= min) {
    return { min, max };
  }
}

export function eventWindow(
  chapterId: string,
  event: EventOutline,
  history: ReturnType<typeof chapterHistory>,
) {
  const consumedChapters = history.chaptersByEvent.get(event.id)?.size ?? 0;
  const range = chapterRange(event);
  const chapter = /^ch-(\d+)$/.exec(chapterId);
  const tooEarly = !!range && !!chapter && Number(chapter[1]) < range.min;
  const needsPriorChapter = !!range && range.max > range.min && consumedChapters === 0;
  return { consumedChapters, tooEarly, completionEligible: !tooEarly && !needsPriorChapter };
}

export function compareStoryTime(a: StoryTime, b: StoryTime): number {
  const keyCmp = compareOrderKey(a.orderKey, b.orderKey);
  if (keyCmp !== 0) return keyCmp;
  const eraCmp = compareOrderKey(a.era, b.era);
  if (eraCmp !== 0) return eraCmp;
  if (a.day !== b.day) return a.day - b.day;
  return a.slot - b.slot;
}

export function sortSceneDeltasByStoryTime<T extends SceneDelta>(scenes: readonly T[]): T[] {
  return [...scenes].sort((a, b) => {
    const timeCmp = compareStoryTime(a.storyTime, b.storyTime);
    if (timeCmp !== 0) return timeCmp;
    return compareOrderKey(a.sceneId, b.sceneId);
  });
}

export function createEmptyContinuityState(): ContinuityState {
  return {
    appliedSceneIds: [],
    characters: {},
    epistemic: {
      beliefs: [],
      readerKnows: [],
    },
    worldFacts: {},
  };
}

function cloneContinuityState(state: ContinuityState): ContinuityState {
  return structuredClone(state);
}

function ensureCharacter(state: ContinuityState, characterId: string): CharacterState {
  let char = state.characters[characterId];
  if (!char) {
    char = {
      alive: true,
      status: 'active',
      injuries: [],
      possessions: [],
      relationships: {},
    };
    state.characters[characterId] = char;
  }
  return char;
}

function beliefKey(holderId: string, propositionId: string, aboutHolderId?: string): string {
  return `${holderId}::${propositionId}::${aboutHolderId ?? ''}`;
}

function applyMutationInPlace(state: ContinuityState, mutation: StateMutation): void {
  switch (mutation.type) {
    case 'character.location': {
      const char = ensureCharacter(state, mutation.characterId);
      char.location = mutation.location;
      break;
    }
    case 'character.status': {
      const char = ensureCharacter(state, mutation.characterId);
      if (mutation.alive !== undefined) {
        char.alive = mutation.alive;
        if (mutation.alive === false && mutation.status === undefined) {
          char.status = 'dead';
        }
      }
      if (mutation.status !== undefined) {
        char.status = mutation.status;
      }
      break;
    }
    case 'character.injury.add': {
      const char = ensureCharacter(state, mutation.characterId);
      if (!char.injuries.includes(mutation.injury)) {
        char.injuries.push(mutation.injury);
      }
      break;
    }
    case 'character.injury.remove': {
      const char = ensureCharacter(state, mutation.characterId);
      char.injuries = char.injuries.filter((item) => item !== mutation.injury);
      break;
    }
    case 'character.possession.add': {
      const char = ensureCharacter(state, mutation.characterId);
      if (!char.possessions.includes(mutation.itemId)) {
        char.possessions.push(mutation.itemId);
      }
      break;
    }
    case 'character.possession.remove': {
      const char = ensureCharacter(state, mutation.characterId);
      char.possessions = char.possessions.filter((item) => item !== mutation.itemId);
      break;
    }
    case 'character.relationship': {
      const char = ensureCharacter(state, mutation.characterId);
      char.relationships[mutation.targetId] = {
        relation: mutation.relation,
        ...(mutation.status !== undefined ? { status: mutation.status } : {}),
      };
      break;
    }
    case 'epistemic.belief': {
      const targetKey = beliefKey(
        mutation.holderId,
        mutation.propositionId,
        mutation.aboutHolderId,
      );
      const nextBelief: EpistemicBelief = {
        holderId: mutation.holderId,
        propositionId: mutation.propositionId,
        stance: mutation.stance,
        truthValue: mutation.truthValue,
        ...(mutation.aboutHolderId !== undefined ? { aboutHolderId: mutation.aboutHolderId } : {}),
      };
      const idx = state.epistemic.beliefs.findIndex(
        (b) => beliefKey(b.holderId, b.propositionId, b.aboutHolderId) === targetKey,
      );
      if (idx >= 0) {
        state.epistemic.beliefs[idx] = nextBelief;
      } else {
        state.epistemic.beliefs.push(nextBelief);
      }
      break;
    }
    case 'epistemic.reader_knows': {
      const knows = mutation.knows ?? true;
      if (knows) {
        if (!state.epistemic.readerKnows.includes(mutation.propositionId)) {
          state.epistemic.readerKnows.push(mutation.propositionId);
        }
      } else {
        state.epistemic.readerKnows = state.epistemic.readerKnows.filter(
          (id) => id !== mutation.propositionId,
        );
      }
      break;
    }
    case 'world.fact': {
      state.worldFacts[mutation.key] = mutation.value;
      break;
    }
  }
}

export function applySceneDelta(state: ContinuityState, scene: SceneDelta): ContinuityState {
  const next = cloneContinuityState(state);
  for (const mutation of scene.mutations) {
    applyMutationInPlace(next, mutation);
  }
  next.appliedSceneIds.push(scene.sceneId);
  next.asOfStoryTime = scene.storyTime.orderKey;
  return next;
}

export interface MaterializeContinuityOptions {
  asOfOrderKey?: string;
  inclusive?: boolean;
  excludeChapterId?: string;
  excludeSceneIds?: ReadonlySet<string>;
}

export function materializeContinuityState(
  scenes: readonly (SceneDelta | CommittedSceneDelta)[],
  options: MaterializeContinuityOptions = {},
): ContinuityState {
  const inclusive = options.inclusive ?? true;
  const filtered = scenes.filter((scene) => {
    if (
      options.excludeChapterId !== undefined &&
      'chapterId' in scene &&
      scene.chapterId === options.excludeChapterId
    ) {
      return false;
    }
    if (options.excludeSceneIds?.has(scene.sceneId)) {
      return false;
    }
    if (options.asOfOrderKey !== undefined) {
      const cmp = compareOrderKey(scene.storyTime.orderKey, options.asOfOrderKey);
      if (inclusive ? cmp > 0 : cmp >= 0) {
        return false;
      }
    }
    return true;
  });

  const ordered = sortSceneDeltasByStoryTime(filtered);
  const state = createEmptyContinuityState();

  for (const scene of ordered) {
    for (const mutation of scene.mutations) {
      applyMutationInPlace(state, mutation);
    }
    state.appliedSceneIds.push(scene.sceneId);
  }

  if (options.asOfOrderKey !== undefined) {
    state.asOfStoryTime = options.asOfOrderKey;
  } else if (ordered.length > 0) {
    state.asOfStoryTime = ordered[ordered.length - 1]?.storyTime.orderKey;
  }

  return state;
}

export function getBelief(
  state: ContinuityState,
  holderId: string,
  propositionId: string,
  aboutHolderId?: string,
): EpistemicBelief | undefined {
  const key = beliefKey(holderId, propositionId, aboutHolderId);
  return state.epistemic.beliefs.find(
    (b) => beliefKey(b.holderId, b.propositionId, b.aboutHolderId) === key,
  );
}

export function doesReaderKnow(state: ContinuityState, propositionId: string): boolean {
  return state.epistemic.readerKnows.includes(propositionId);
}

export function formatFactRefKey(ref: Pick<FactRef, 'kind' | 'entityId' | 'field'>): string {
  return `${ref.kind}:${ref.entityId}:${ref.field}`;
}

export function extractMutationFactKeys(mutation: StateMutation): string[] {
  switch (mutation.type) {
    case 'character.location':
      return [`character:${mutation.characterId}:location`];
    case 'character.status': {
      const keys: string[] = [];
      if (mutation.alive !== undefined) {
        keys.push(`character:${mutation.characterId}:alive`);
      }
      if (mutation.status !== undefined || mutation.alive === false) {
        keys.push(`character:${mutation.characterId}:status`);
      }
      return keys.length > 0 ? keys : [`character:${mutation.characterId}:status`];
    }
    case 'character.injury.add':
    case 'character.injury.remove':
      return [`character:${mutation.characterId}:injuries`];
    case 'character.possession.add':
    case 'character.possession.remove':
      return [
        `character:${mutation.characterId}:possessions`,
        `item:${mutation.itemId}:holder`,
      ];
    case 'character.relationship':
      return [
        `character:${mutation.characterId}:relationships`,
        `relationship:${mutation.characterId}:${mutation.targetId}`,
      ];
    case 'epistemic.belief': {
      const field =
        mutation.aboutHolderId !== undefined
          ? `${mutation.propositionId}@${mutation.aboutHolderId}`
          : mutation.propositionId;
      return [`epistemic:${mutation.holderId}:${field}`];
    }
    case 'epistemic.reader_knows':
      return [`epistemic:reader:${mutation.propositionId}`];
    case 'world.fact':
      return [`world:global:${mutation.key}`];
  }
}

export type ParsedCondition =
  | { kind: 'empty' }
  | { kind: 'invalid' }
  | { kind: 'reader_knows'; negated: boolean; propositionId: string }
  | {
      kind: 'epistemic';
      negated: boolean;
      holderId: string;
      propositionId: string;
      aboutHolderId?: string;
      expectedStance?: string;
    }
  | {
      kind: 'character';
      negated: boolean;
      characterId: string;
      field: string;
      expectedValue: string;
    }
  | {
      kind: 'world';
      negated: boolean;
      key: string;
      expectedValue?: string;
    };

/**
 * Parses an Event precondition/postcondition expression into a typed discriminated union
 * shared by `evaluateCondition` (`continuity.ts`) and `extractPreconditionFactKeys` (`impact.ts`).
 */
export function parseCondition(condition: string): ParsedCondition {
  let expr = condition.trim();
  if (expr.length === 0) return { kind: 'empty' };

  let negated = false;
  if (expr.startsWith('!')) {
    negated = true;
    expr = expr.slice(1).trim();
    if (expr.length === 0) return { kind: 'empty' };
  }

  if (expr.startsWith('reader_knows:')) {
    const propositionId = expr.slice('reader_knows:'.length).trim();
    return propositionId.length > 0
      ? { kind: 'reader_knows', negated, propositionId }
      : { kind: 'invalid' };
  }

  if (expr.startsWith('epistemic:')) {
    const rest = expr.slice('epistemic:'.length);
    const eqIdx = rest.indexOf('=');
    const lhs = (eqIdx > 0 ? rest.slice(0, eqIdx) : rest).trim();
    const expectedStance = eqIdx > 0 ? rest.slice(eqIdx + 1).trim() : undefined;
    const dotIdx = lhs.indexOf('.');
    if (dotIdx > 0) {
      const holderId = lhs.slice(0, dotIdx);
      const propPart = lhs.slice(dotIdx + 1);
      if (holderId.length > 0 && propPart.length > 0) {
        const atIdx = propPart.indexOf('@');
        const propositionId = atIdx >= 0 ? propPart.slice(0, atIdx) : propPart;
        const aboutHolderId = atIdx >= 0 ? propPart.slice(atIdx + 1) : undefined;
        return {
          kind: 'epistemic',
          negated,
          holderId,
          propositionId,
          ...(aboutHolderId !== undefined ? { aboutHolderId } : {}),
          ...(expectedStance !== undefined ? { expectedStance } : {}),
        };
      }
    }
    return { kind: 'invalid' };
  }

  if (expr.startsWith('character:')) {
    const rest = expr.slice('character:'.length);
    const eqIdx = rest.indexOf('=');
    if (eqIdx > 0) {
      const lhs = rest.slice(0, eqIdx).trim();
      const expectedValue = rest.slice(eqIdx + 1).trim();
      const dotIdx = lhs.lastIndexOf('.');
      if (dotIdx > 0) {
        const characterId = lhs.slice(0, dotIdx);
        const field = lhs.slice(dotIdx + 1);
        return { kind: 'character', negated, characterId, field, expectedValue };
      }
    }
    return { kind: 'invalid' };
  }

  const worldExpr = expr.startsWith('world:') ? expr.slice('world:'.length) : expr;
  const eqIdx = worldExpr.indexOf('=');
  if (eqIdx > 0) {
    const key = worldExpr.slice(0, eqIdx).trim();
    const expectedValue = worldExpr.slice(eqIdx + 1).trim();
    return key.length > 0
      ? { kind: 'world', negated, key, expectedValue }
      : { kind: 'invalid' };
  }

  const key = worldExpr.trim();
  return key.length > 0 ? { kind: 'world', negated, key } : { kind: 'empty' };
}

function evaluatePositiveCondition(
  state: ContinuityState,
  parsed: Exclude<ParsedCondition, { kind: 'empty' } | { kind: 'invalid' }>,
): boolean {
  switch (parsed.kind) {
    case 'reader_knows':
      return doesReaderKnow(state, parsed.propositionId);
    case 'epistemic': {
      if (parsed.expectedStance === undefined) return false;
      const belief = getBelief(state, parsed.holderId, parsed.propositionId, parsed.aboutHolderId);
      return belief?.stance === parsed.expectedStance;
    }
    case 'character': {
      const char = state.characters[parsed.characterId];
      if (!char) {
        return parsed.field === 'alive' && parsed.expectedValue === 'true';
      }
      if (parsed.field === 'alive') {
        return String(char.alive) === parsed.expectedValue;
      }
      if (parsed.field === 'status') {
        return char.status === parsed.expectedValue;
      }
      if (parsed.field === 'location') {
        return char.location === parsed.expectedValue;
      }
      if (parsed.field === 'has' || parsed.field === 'possessions') {
        return char.possessions.includes(parsed.expectedValue);
      }
      if (parsed.field === 'injured' || parsed.field === 'injuries') {
        return char.injuries.includes(parsed.expectedValue);
      }
      return false;
    }
    case 'world': {
      const actual = state.worldFacts[parsed.key];
      if (parsed.expectedValue !== undefined) {
        if (actual === undefined) return false;
        return String(actual) === parsed.expectedValue;
      }
      return Boolean(actual);
    }
  }
}

export function evaluateCondition(state: ContinuityState, condition: string): boolean {
  const parsed = parseCondition(condition);
  if (parsed.kind === 'empty') return true;
  if (parsed.kind === 'invalid') return false;
  const result = evaluatePositiveCondition(state, parsed);
  return parsed.negated ? !result : result;
}

function getChapterEventEarliestOrderKey(chapter: ChapterOutline, eventId: string): string {
  const matching = chapter.scenes.filter((s) => s.eventId === eventId);
  const candidates = matching.length > 0 ? matching : chapter.scenes;
  const sorted = [...candidates].sort((a, b) => compareStoryTime(a.storyTime, b.storyTime));
  return sorted[0]?.storyTime.orderKey ?? '';
}

export function resolveEventChapterSpan(
  eventId: string,
  allChapters: readonly ChapterOutline[],
): ChapterOutline[] {
  const participating = allChapters.filter((ch) => ch.eventIds.includes(eventId));
  return participating.sort((a, b) => {
    const keyA = getChapterEventEarliestOrderKey(a, eventId);
    const keyB = getChapterEventEarliestOrderKey(b, eventId);
    const cmp = compareOrderKey(keyA, keyB);
    if (cmp !== 0) return cmp;
    return compareOrderKey(a.id, b.id);
  });
}

export interface EventConditionCheck {
  eventId: string;
  chapterId: string;
  phase: 'precondition' | 'postcondition';
  condition: string;
  passed: boolean;
  asOfStoryTime?: string;
}

export interface EventConditionError {
  code: 'EVENT_NOT_FOUND' | 'EVENT_PRECONDITION_FAILED' | 'EVENT_POSTCONDITION_FAILED';
  eventId: string;
  chapterId: string;
  condition?: string;
  message: string;
}

export interface EventConditionValidationResult {
  ok: boolean;
  checks: EventConditionCheck[];
  errors: EventConditionError[];
}

export function validateChapterEventConditions(params: {
  chapterOutline: ChapterOutline;
  chapterScenes: readonly SceneDelta[];
  allChapters: readonly ChapterOutline[];
  events: ReadonlyMap<string, EventOutline>;
  committedScenes: readonly CommittedSceneDelta[];
  completedEventIds?: readonly string[];
}): EventConditionValidationResult {
  const { chapterOutline, chapterScenes, allChapters, events, committedScenes } = params;
  const checks: EventConditionCheck[] = [];
  const errors: EventConditionError[] = [];

  const outlineSceneEventMap = new Map<string, string>();
  for (const s of chapterOutline.scenes) {
    if (s.eventId) {
      outlineSceneEventMap.set(s.id, s.eventId);
    }
  }

  for (const eventId of chapterOutline.eventIds) {
    const eventOutline = events.get(eventId);
    if (!eventOutline) {
      errors.push({
        code: 'EVENT_NOT_FOUND',
        eventId,
        chapterId: chapterOutline.id,
        message: `Event "${eventId}" referenced by Chapter "${chapterOutline.id}" was not found`,
      });
      continue;
    }

    const span = resolveEventChapterSpan(eventId, allChapters);
    const isFirstChapter = span[0]?.id === chapterOutline.id;
    // A rolling outline's current tail is not evidence that a ranged event has ended.
    const range = chapterRange(eventOutline);
    const isFinalChapter = range && range.min < range.max
      ? params.completedEventIds?.includes(eventId)
      : span[span.length - 1]?.id === chapterOutline.id;

    // Identify scenes belonging to this event inside this chapter.
    let eventScenes = chapterScenes.filter((s) => {
      const tagged = s.eventId ?? outlineSceneEventMap.get(s.sceneId);
      return tagged === eventId;
    });
    if (eventScenes.length === 0) {
      eventScenes = [...chapterScenes];
    }
    const orderedEventScenes = sortSceneDeltasByStoryTime(eventScenes);
    const earliestOrderKey = orderedEventScenes[0]?.storyTime.orderKey;
    const latestOrderKey = orderedEventScenes[orderedEventScenes.length - 1]?.storyTime.orderKey;

    if (isFirstChapter && eventOutline.preconditions.length > 0) {
      // Combine committed scenes (excluding current chapter) + any scenes in current chapter strictly before earliestOrderKey.
      const priorSameChapterScenes =
        earliestOrderKey !== undefined
          ? chapterScenes.filter(
              (s) => compareOrderKey(s.storyTime.orderKey, earliestOrderKey) < 0,
            )
          : [];
      const combinedBefore: Array<SceneDelta | CommittedSceneDelta> = [
        ...committedScenes.filter((s) => s.chapterId !== chapterOutline.id),
        ...priorSameChapterScenes,
      ];
      const stateBefore = materializeContinuityState(combinedBefore, {
        ...(earliestOrderKey !== undefined ? { asOfOrderKey: earliestOrderKey } : {}),
        inclusive: false,
      });

      for (const condition of eventOutline.preconditions) {
        const passed = evaluateCondition(stateBefore, condition);
        checks.push({
          eventId,
          chapterId: chapterOutline.id,
          phase: 'precondition',
          condition,
          passed,
          ...(earliestOrderKey !== undefined ? { asOfStoryTime: earliestOrderKey } : {}),
        });
        if (!passed) {
          errors.push({
            code: 'EVENT_PRECONDITION_FAILED',
            eventId,
            chapterId: chapterOutline.id,
            condition,
            message: `Event "${eventId}" precondition "${condition}" failed before Chapter "${chapterOutline.id}"`,
          });
        }
      }
    }

    if (isFinalChapter && eventOutline.postconditions.length > 0) {
      const combinedAfter: Array<SceneDelta | CommittedSceneDelta> = [
        ...committedScenes.filter((s) => s.chapterId !== chapterOutline.id),
        ...chapterScenes,
      ];
      const stateAfter = materializeContinuityState(combinedAfter, {
        ...(latestOrderKey !== undefined ? { asOfOrderKey: latestOrderKey } : {}),
        inclusive: true,
      });

      for (const condition of eventOutline.postconditions) {
        const passed = evaluateCondition(stateAfter, condition);
        checks.push({
          eventId,
          chapterId: chapterOutline.id,
          phase: 'postcondition',
          condition,
          passed,
          ...(latestOrderKey !== undefined ? { asOfStoryTime: latestOrderKey } : {}),
        });
        if (!passed) {
          errors.push({
            code: 'EVENT_POSTCONDITION_FAILED',
            eventId,
            chapterId: chapterOutline.id,
            condition,
            message: `Event "${eventId}" postcondition "${condition}" failed after Chapter "${chapterOutline.id}"`,
          });
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    checks,
    errors,
  };
}

export async function loadCommittedSceneDeltas(bookRootInput: string): Promise<CommittedSceneDelta[]> {
  const bookRoot = path.resolve(bookRootInput);
  const scenesDir = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.scenesStateDir);
  if (!(await pathExists(scenesDir))) {
    return [];
  }

  const entries = await fs.readdir(scenesDir, { withFileTypes: true });
  const jsonFiles = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const scenes: CommittedSceneDelta[] = [];
  for (const name of jsonFiles) {
    const filePath = resolveWithinBookRoot(bookRoot, path.posix.join(WORKSPACE_PATHS.scenesStateDir, name));
    const scene = await readJsonFile(filePath, CommittedSceneDeltaSchema);
    scenes.push(scene);
  }

  return sortSceneDeltasByStoryTime(scenes);
}

export async function materializeWorkspaceContinuityState(
  bookRootInput: string,
  options: MaterializeContinuityOptions = {},
  committedScenes?: readonly CommittedSceneDelta[],
): Promise<ContinuityState> {
  const scenes = committedScenes ?? await loadCommittedSceneDeltas(bookRootInput);
  const state = materializeContinuityState(scenes, options);
  const inkos = await visibleBaseline(bookRootInput, options.asOfOrderKey, options.inclusive);
  if (inkos) state.inkos = inkos;
  return state;
}

function sanitizeSnapshotName(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_');
}

export async function writeMaterializedSnapshot(
  bookRootInput: string,
  state: ContinuityState,
  snapshotName = 'latest',
): Promise<string> {
  const bookRoot = path.resolve(bookRootInput);
  const safeName = sanitizeSnapshotName(snapshotName);
  const relPath = path.posix.join(WORKSPACE_PATHS.materializedStateDir, `${safeName}.json`);
  const absPath = resolveWithinBookRoot(bookRoot, relPath);
  await atomicWriteJson(absPath, state);
  return relPath;
}
