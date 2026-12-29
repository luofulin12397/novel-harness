import type { PrewriteStatus } from './prewrite-state.js';
import { chapterSnapshot } from './candidate.js';
import { dependencies, receiptPath, block } from './candidate.js';
import { atomicWriteJson, withWorkspaceLock } from '../storage/index.js';
import { requireContinuation } from './migration.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  EXIT_CLI_ARG_ERROR,
  EXIT_GATE_BLOCK,
  EXIT_SYSTEM_ERROR,
  EXIT_VALIDATION_ERROR,
  NovelError,
} from '../errors.js';
import {
  GatesLedgerSchema,
  SummariesLedgerSchema,
  type CanonEntityType,
  type CharacterState,
  type ContinuityState,
  type EpistemicBelief,
  type EpistemicFact,
  type EventOutline,
  type ForeshadowAnchor,
  type ForeshadowStatus,
  type SceneOutline,
} from '../schemas/index.js';
import {
  assertSafeId,
  assertValidWorkspace,
  loadGenreProfile,
  pathExists,
  readJsonFile,
  resolveWithinBookRoot,
  WORKSPACE_PATHS,
} from '../storage/index.js';
import {
  findMentionedCanonEntities,
  getEntitySearchTerms,
  buildEntityTermRegex,
  loadCanon,
  resolveCanonForStoryTime,
  resolveEntityEra,
  type CanonStore,
  type ResolvedCanonCard,
} from './canon.js';
import {
  chapterHistory,
  eventWindow,
  compareOrderKey,
  compareStoryTime,
  loadCommittedSceneDeltas,
  materializeContinuityState,
  materializeWorkspaceContinuityState,
} from './continuity.js';
import { compareChapterOrder, loadForeshadowEvents, replayForeshadowing } from './foreshadow.js';
import { filterBlockingDirtyEntries } from './impact.js';
import { checkPinnedBudget } from './pinned-budget.js';
import { loadAndValidateOutline } from './outline.js';
import { getWorkspaceStatus } from './status.js';

/**
 * Swappable token estimation interface.
 * MVP provides a lightweight CJK/Latin heuristic estimator without heavy tokenizer dependencies.
 */
export interface TokenEstimator {
  estimateText(text: string): number;
  estimateValue(value: unknown): number;
}

const CJK_CHAR_REGEX =
  /[\u2E80-\u2FFF\u3000-\u303F\u3040-\u309F\u30A0-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF\uFF00-\uFFEF]/g;

/**
 * Heuristic token estimator:
 * - CJK characters: ~1.5 chars/token
 * - Latin / punctuation / other characters: ~4 chars/token
 */
export function estimateTokens(text: string): number {
  if (text.length === 0) return 0;
  const cjkMatches = text.match(CJK_CHAR_REGEX);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const otherCount = text.length - cjkCount;
  return Math.ceil(cjkCount / 1.5 + otherCount / 4);
}

export function estimateJsonTokens(value: unknown): number {
  const serialized = JSON.stringify(value);
  return serialized ? estimateTokens(serialized) : 0;
}

export const heuristicTokenEstimator: TokenEstimator = {
  estimateText: estimateTokens,
  estimateValue: estimateJsonTokens,
};

export interface ContextPackGenreProfile {
  name: string;
  displayName: string;
  targetWords: [number, number];
  hookRule: string;
  forbiddenWords: string[];
  aiClicheMaxDensity: number;
  aiCliches: string[];
}

export interface ContextPackAxiom {
  id: string;
  name: string;
  content: string;
}

export type ContextPackEventSlice = Pick<
  EventOutline,
  | 'id'
  | 'title'
  | 'partId'
  | 'preconditions'
  | 'postconditions'
  | 'scene'
  | 'sequel'
  | 'turn'
  | 'consequence'
  | 'pacingBeat'
  | 'suggestedChapters'
>;

export interface ContextPackChapterPlan {
  id: string;
  title: string;
  pov: string;
  hook: string;
  targetWords?: number;
  scenes: SceneOutline[];
  notes: string;
}

export interface ContextPackCanonCard {
  id: string;
  type: CanonEntityType;
  name: string;
  pinned: boolean;
  eraId: string;
  hop: number;
  content: string;
}

export interface ContextPackContinuitySlice {
  inkos?: ContinuityState['inkos'];
  asOfStoryTime?: string;
  characters: Record<string, CharacterState>;
  epistemic: EpistemicFact;
  worldFacts: Record<string, unknown>;
}

export interface ContextPackForeshadowItem {
  foreshadowId: string;
  status: ForeshadowStatus;
  revealMode: 'forward' | 'reverse_reveal';
  targetAnchor?: ForeshadowAnchor;
  description: string;
  plantedInChapter?: string;
}

export interface ContextPackChapterSummary {
  chapterId: string;
  summary: string;
}

export interface ContextPack {
  partGuardrails?: {
    id: string;
    title: string;
    minChapters?: number;
    maxChapters?: number;
    committedChapters: number;
    climax: string;
    remainingEvents: number;
  };
  eventProgress: {
    id: string;
    suggestedChapters?: EventOutline['suggestedChapters'];
    plannedStoryTime?: EventOutline['storyTime'];
    consumedChapters: number;
    completionEligible: boolean;
  }[];
  boundary?: PrewriteStatus['boundary'];
  genreProfile: ContextPackGenreProfile;
  styleGuide?: string;
  pinnedAxioms: ContextPackAxiom[];
  outline: {
    bookSummary: string;
    partId?: string;
    partGoal: string;
    events: ContextPackEventSlice[];
    chapterPlan: ContextPackChapterPlan;
  };
  canonCards: ContextPackCanonCard[];
  continuitySlice: ContextPackContinuitySlice;
  activeForeshadowing: ContextPackForeshadowItem[];
  summaries: {
    part: string;
    recentChapters: ContextPackChapterSummary[];
  };
}

export interface BuildContextPackOptions {
  chapterId: string;
  budget?: number;
  estimator?: TokenEstimator;
}

export interface BuildContextPackResult {
  dependencyDigest: string;
  chapterId: string;
  storyTimeRange: { from: string; to: string };
  tokenEstimate: number;
  tokenBudget: number;
  trimmedSections: string[];
  pack: ContextPack;
}

export { filterBlockingDirtyEntries };

function resolveCanonCardsForChapter(
  canon: CanonStore,
  storyTimes: readonly string[],
  seedIds: string[],
): { pinnedAxioms: ContextPackAxiom[]; canonCards: ContextPackCanonCard[] } {
  const primaryStoryTime = storyTimes[0]!;
  const primaryResolved = resolveCanonForStoryTime(canon, primaryStoryTime, {
    seedIds,
    maxHops: 2,
    ignoreMissingSeeds: true,
  });

  const pinnedAxioms: ContextPackAxiom[] = primaryResolved.pinnedAxioms.map((card) => ({
    id: card.id,
    name: card.name,
    content: card.content,
  }));

  const cardMap = new Map<string, ContextPackCanonCard>();
  const addCard = (card: ResolvedCanonCard): void => {
    const key = `${card.id}::${card.eraId}`;
    if (!cardMap.has(key)) {
      cardMap.set(key, {
        id: card.id,
        type: card.type,
        name: card.name,
        pinned: card.pinned,
        eraId: card.eraId,
        hop: card.hop,
        content: card.content,
      });
    }
  };

  for (const card of primaryResolved.entities) {
    addCard(card);
  }

  // If a Chapter spans multiple StoryTimes/Eras, include any additional Era-appropriate cards.
  for (let i = 1; i < storyTimes.length; i += 1) {
    const st = storyTimes[i];
    if (!st || st === primaryStoryTime) continue;
    const resolved = resolveCanonForStoryTime(canon, st, {
      seedIds,
      maxHops: 2,
      ignoreMissingSeeds: true,
    });
    for (const card of resolved.entities) {
      addCard(card);
    }
  }

  const canonCards = Array.from(cardMap.values()).sort((a, b) => {
    if (a.hop !== b.hop) return a.hop - b.hop;
    const idCmp = compareOrderKey(a.id, b.id);
    if (idCmp !== 0) return idCmp;
    return compareOrderKey(a.eraId, b.eraId);
  });

  return { pinnedAxioms, canonCards };
}

function trimPackToBudget(
  pack: ContextPack,
  budget: number,
  estimator: TokenEstimator,
  seedIdSet: ReadonlySet<string>,
  chapterEventIds: ReadonlySet<string>,
): { tokenEstimate: number; trimmedSections: string[] } {
  const trimmedSections = new Set<string>();

  const measure = (): number => estimator.estimateValue(pack);

  let current = measure();
  if (current <= budget) {
    return { tokenEstimate: current, trimmedSections: [] };
  }

  // 1. Trim oldest recent chapter summaries first (preserving the most recent chapters longest).
  if (pack.summaries.recentChapters.length > 0 && current > budget) {
    // Fast-path drop when there are many summaries (e.g. 200-chapter book).
    while (pack.summaries.recentChapters.length > 0 && current > budget) {
      const excess = current - budget;
      if (pack.summaries.recentChapters.length > 8 && excess > 200) {
        const dropCount = Math.max(1, Math.floor(pack.summaries.recentChapters.length / 2));
        const candidate = pack.summaries.recentChapters.slice(dropCount);
        const saved = pack.summaries.recentChapters;
        pack.summaries.recentChapters = candidate;
        const afterDrop = measure();
        if (afterDrop > budget) {
          current = afterDrop;
          trimmedSections.add('summaries.recentChapters');
          continue;
        }
        // Overshot — restore and step down one-by-one to keep as many recent summaries as fit.
        pack.summaries.recentChapters = saved;
      }
      pack.summaries.recentChapters.shift();
      trimmedSections.add('summaries.recentChapters');
      current = measure();
    }
  }

  // Historical snapshots are retrievable. Drop whole records, never cut source assertions mid-sentence.
  const imported = pack.continuitySlice.inkos;
  if (imported) {
    for (const key of ['summaries', 'hooks', 'facts'] as const) {
      const records = imported[key];
      while (current > budget && records.length) {
        records.splice(0, Math.max(1, Math.floor(records.length / 4)));
        trimmedSections.add('continuitySlice.inkos.' + key);
        current = measure();
      }
    }
  }

  // 2. Trim 2-hop non-pinned Canon cards (lowest graph proximity).
  if (current > budget) {
    for (let i = pack.canonCards.length - 1; i >= 0 && current > budget; i -= 1) {
      const card = pack.canonCards[i];
      if (card && card.hop === 2 && !card.pinned) {
        pack.canonCards.splice(i, 1);
        trimmedSections.add('canonCards.hop2');
        current = measure();
      }
    }
  }

  // 3. Trim Part summary.
  if (current > budget && pack.summaries.part.length > 0) {
    pack.summaries.part = '';
    trimmedSections.add('summaries.part');
    current = measure();
  }

  // 4. Trim 1-hop non-pinned Canon cards.
  if (current > budget) {
    for (let i = pack.canonCards.length - 1; i >= 0 && current > budget; i -= 1) {
      const card = pack.canonCards[i];
      if (card && card.hop === 1 && !card.pinned) {
        pack.canonCards.splice(i, 1);
        trimmedSections.add('canonCards.hop1');
        current = measure();
      }
    }
  }

  // 5. Trim Foreshadowing threads not directly anchored to this Chapter's Events.
  if (current > budget && pack.activeForeshadowing.length > 0) {
    for (let i = pack.activeForeshadowing.length - 1; i >= 0 && current > budget; i -= 1) {
      const item = pack.activeForeshadowing[i];
      if (!item) continue;
      const isDirectlyAnchored =
        item.targetAnchor?.eventId !== undefined && chapterEventIds.has(item.targetAnchor.eventId);
      if (!isDirectlyAnchored) {
        pack.activeForeshadowing.splice(i, 1);
        trimmedSections.add('activeForeshadowing.unanchored');
        current = measure();
      }
    }
  }

  // 6. Trim secondary Continuity State (worldFacts, readerKnows, non-seed beliefs/characters).
  if (current > budget && Object.keys(pack.continuitySlice.worldFacts).length > 0) {
    pack.continuitySlice.worldFacts = {};
    trimmedSections.add('continuitySlice.worldFacts');
    current = measure();
  }

  if (current > budget && pack.continuitySlice.epistemic.readerKnows.length > 0) {
    pack.continuitySlice.epistemic.readerKnows = [];
    trimmedSections.add('continuitySlice.epistemic.readerKnows');
    current = measure();
  }

  if (current > budget && pack.continuitySlice.epistemic.beliefs.length > 0) {
    for (let i = pack.continuitySlice.epistemic.beliefs.length - 1; i >= 0 && current > budget; i -= 1) {
      const belief = pack.continuitySlice.epistemic.beliefs[i];
      if (belief && !seedIdSet.has(belief.holderId)) {
        pack.continuitySlice.epistemic.beliefs.splice(i, 1);
        trimmedSections.add('continuitySlice.epistemic.beliefs');
        current = measure();
      }
    }
  }

  if (current > budget) {
    const nonSeedChars = Object.keys(pack.continuitySlice.characters)
      .filter((id) => !seedIdSet.has(id))
      .sort(compareOrderKey)
      .reverse();
    for (const charId of nonSeedChars) {
      if (current <= budget) break;
      delete pack.continuitySlice.characters[charId];
      trimmedSections.add('continuitySlice.characters');
      current = measure();
    }
  }

  // 7. Trim remaining Foreshadowing, beliefs, and 0-hop non-pinned Canon cards (NEVER Pinned Axioms or pinned entities).
  if (current > budget && pack.activeForeshadowing.length > 0) {
    while (pack.activeForeshadowing.length > 0 && current > budget) {
      pack.activeForeshadowing.pop();
      trimmedSections.add('activeForeshadowing');
      current = measure();
    }
  }

  if (current > budget && pack.continuitySlice.epistemic.beliefs.length > 0) {
    pack.continuitySlice.epistemic.beliefs = [];
    trimmedSections.add('continuitySlice.epistemic.beliefs');
    current = measure();
  }

  if (current > budget && pack.canonCards.length > 0) {
    for (let i = pack.canonCards.length - 1; i >= 0 && current > budget; i -= 1) {
      if (!pack.canonCards[i]?.pinned) {
        pack.canonCards.splice(i, 1);
        trimmedSections.add('canonCards.hop0');
        current = measure();
      }
    }
  }

  if (current > budget && Object.keys(pack.continuitySlice.characters).length > 0) {
    pack.continuitySlice.characters = {};
    trimmedSections.add('continuitySlice.characters');
    current = measure();
  }

  if (current > budget && pack.outline.bookSummary.length > 0) {
    pack.outline.bookSummary = '';
    trimmedSections.add('outline.bookSummary');
    current = measure();
  }

  if (current > budget && pack.outline.partGoal.length > 0) {
    pack.outline.partGoal = '';
    trimmedSections.add('outline.partGoal');
    current = measure();
  }

  // Pinned Axioms + mandatory core (genreProfile + chapterPlan + events) are NEVER truncated.
  if (current > budget) {
    throw new NovelError(
      'CONTEXT_BUDGET_EXCEEDED',
      EXIT_GATE_BLOCK,
      `Context Pack for Chapter "${pack.outline.chapterPlan.id}" requires at least ${current} tokens (Pinned Axioms + Style Guide + mandatory core), exceeding budget ${budget}. Increase --budget rather than truncating Pinned Axioms.`,
      {
        chapterId: pack.outline.chapterPlan.id,
        minimumRequiredTokens: current,
        tokenBudget: budget,
        pinnedAxiomCount: pack.pinnedAxioms.length,
      },
    );
  }

  return {
    tokenEstimate: current,
    trimmedSections: Array.from(trimmedSections),
  };
}

/**
 * Stage 1 Context Pack assembly for the Drafter:
 * - Refuses to run (exit code 4) if any required upstream Chapter or Canon file is `dirty`.
 * - Assembles GenreProfile, 100% of Pinned Axioms, outline slice, 2-hop Era-appropriate Canon cards,
 *   Story-Time Continuity State slice, `asOf(chapterId)` active Foreshadowing, and layered summaries.
 * - Deterministically trims low-priority sections to fit `budget` while NEVER truncating Pinned Axioms.
 */
export async function buildContextPack(
  bookRootInput: string,
  options: BuildContextPackOptions,
): Promise<BuildContextPackResult> {
  const bookRoot = path.resolve(bookRootInput);
  const chapterId = assertSafeId(options.chapterId, 'chapterId');
  const estimator = options.estimator ?? heuristicTokenEstimator;

  const bookConfig = await assertValidWorkspace(bookRoot);
  await requireContinuation(bookRoot, chapterId);
  const { dependencyDigest, scope } = await dependencies(bookRoot, bookConfig, chapterId);
  const genreProfile = await loadGenreProfile(bookRoot, bookConfig.profile);
  const tokenBudget = options.budget ?? bookConfig.contextBudget.defaultTokens;

  if (!Number.isInteger(tokenBudget) || tokenBudget <= 0) {
    throw new NovelError(
      'INVALID_BUDGET',
      EXIT_CLI_ARG_ERROR,
      `Invalid token budget "${tokenBudget}": must be a positive integer`,
      { budget: tokenBudget },
    );
  }

  const { loaded } = await loadAndValidateOutline(bookRoot, 'chapter');
  const chapterDoc = loaded.chapters.get(chapterId);
  if (!chapterDoc) {
    throw new NovelError(
      'CHAPTER_OUTLINE_NOT_FOUND',
      EXIT_VALIDATION_ERROR,
      `Chapter outline for "${chapterId}" was not found under "${WORKSPACE_PATHS.chaptersOutlineDir}"`,
      { chapterId },
    );
  }

  const chapterOrder = Array.from(loaded.chapters.keys()).sort((a, b) => compareChapterOrder(a, b));
  const chapterEventIds = new Set<string>(chapterDoc.data.eventIds);
  const chapterPartIds = new Set<string>();
  const eventSlices: ContextPackEventSlice[] = [];

  for (const eventId of chapterDoc.data.eventIds) {
    const eventDoc = loaded.events.get(eventId);
    if (!eventDoc) continue;
    chapterPartIds.add(eventDoc.data.partId);
    eventSlices.push({
      turn: eventDoc.data.turn,
      consequence: eventDoc.data.consequence,
      pacingBeat: eventDoc.data.pacingBeat,
      suggestedChapters: eventDoc.data.suggestedChapters,
      id: eventDoc.data.id,
      title: eventDoc.data.title,
      partId: eventDoc.data.partId,
      preconditions: [...eventDoc.data.preconditions],
      postconditions: [...eventDoc.data.postconditions],
      ...(eventDoc.data.scene !== undefined ? { scene: eventDoc.data.scene } : {}),
      ...(eventDoc.data.sequel !== undefined ? { sequel: eventDoc.data.sequel } : {}),
    });
  }

  const canon = await loadCanon(bookRoot);
  const styleGuide = await checkPinnedBudget(bookRoot, bookConfig.contextBudget, canon);

  // 1. Dirty / SHA-256 freshness gate check (blocks with exit code 4).
  const status = await getWorkspaceStatus(bookRoot);
  const blockingDirty = filterBlockingDirtyEntries(status.dirty, {
    chapterId,
    chapterOrder,
    chapterEventIds,
    chapterPartIds,
  });

  if (blockingDirty.length > 0) {
    const summaryList = blockingDirty
      .map((d) => (d.file ? `${d.targetId} (${d.file}: ${d.reason})` : `${d.targetId} (${d.reason})`))
      .join(', ');
    throw new NovelError(
      'DIRTY_UPSTREAM_BLOCK',
      EXIT_GATE_BLOCK,
      `Cannot build Context Pack for Chapter "${chapterId}": required upstream artifact(s) are dirty: ${summaryList}`,
      { chapterId, dirty: blockingDirty },
    );
  }

  // 2. Determine Chapter StoryTime range.
  const orderedScenes = [...chapterDoc.data.scenes].sort((a, b) =>
    compareStoryTime(a.storyTime, b.storyTime),
  );
  const earliestOrderKey = orderedScenes[0]!.storyTime.orderKey;
  const latestOrderKey = orderedScenes[orderedScenes.length - 1]!.storyTime.orderKey;
  const uniqueStoryTimes = Array.from(new Set(orderedScenes.map((s) => s.storyTime.orderKey)));

  // 3. Collect outline seed entities and resolve 2-hop Era-appropriate Canon + 100% Pinned Axioms.
  const seedIdSet = new Set<string>();
  seedIdSet.add(chapterDoc.data.pov);
  for (const scene of chapterDoc.data.scenes) {
    seedIdSet.add(scene.pov);
    seedIdSet.add(scene.location);
    for (const ent of scene.entities) {
      seedIdSet.add(ent);
    }
  }
  for (const eventId of chapterDoc.data.eventIds) {
    const eventDoc = loaded.events.get(eventId);
    if (!eventDoc) continue;
    for (const p of eventDoc.data.participants) seedIdSet.add(p);
    for (const loc of eventDoc.data.locations) seedIdSet.add(loc);
  }

  const { pinnedAxioms, canonCards } = resolveCanonCardsForChapter(
    canon,
    uniqueStoryTimes,
    Array.from(seedIdSet),
  );

  // 4. Materialize Story-Time Continuity State strictly before this Chapter's earliest StoryTime.
  const committed = await loadCommittedSceneDeltas(bookRoot);
  const history = chapterHistory(chapterId, committed, loaded);
  const fullState = await materializeWorkspaceContinuityState(bookRoot, {
    asOfOrderKey: earliestOrderKey,
    inclusive: false,
    excludeChapterId: chapterId,
  }, committed);

  const relevantEntityIds = new Set<string>([...seedIdSet, ...canonCards.map((c) => c.id)]);

  const charactersSlice: Record<string, CharacterState> = {};
  for (const charId of Object.keys(fullState.characters).sort(compareOrderKey)) {
    const charState = fullState.characters[charId];
    if (!charState) continue;
    const holdsRelevantItem = charState.possessions.some((item) => relevantEntityIds.has(item));
    if (relevantEntityIds.has(charId) || holdsRelevantItem) {
      charactersSlice[charId] = charState;
    }
  }

  const beliefsSlice = fullState.epistemic.beliefs.filter(
    (b) =>
      relevantEntityIds.has(b.holderId) ||
      (b.aboutHolderId !== undefined && relevantEntityIds.has(b.aboutHolderId)),
  );

  const { inkos } = fullState;
  if (inkos) {
    inkos.facts = inkos.facts
      .filter((f) => f.validUntilChapter == null || f.validUntilChapter >= inkos.chapter)
      .sort((a, b) => (a.sourceChapter ?? 0) - (b.sourceChapter ?? 0));
    inkos.hooks.sort((a, b) => a.startChapter - b.startChapter);
    inkos.summaries = inkos.summaries.slice(-3);
  }
  const continuitySlice: ContextPackContinuitySlice = {
    ...(inkos ? { inkos } : {}),
    ...(fullState.asOfStoryTime !== undefined ? { asOfStoryTime: fullState.asOfStoryTime } : {}),
    characters: charactersSlice,
    epistemic: {
      beliefs: beliefsSlice,
      readerKnows: [...fullState.epistemic.readerKnows],
    },
    worldFacts: { ...fullState.worldFacts },
  };

  // 5. Replay Foreshadowing `asOf(chapterId)` (excluding this chapter's own prior events if re-drafting).
  const allForeshadowEvents = await loadForeshadowEvents(bookRoot);
  const priorForeshadowEvents = allForeshadowEvents.filter((ev) => ev.chapterId !== chapterId);
  const replayedThreads = replayForeshadowing(priorForeshadowEvents, {
    asOfChapterId: chapterId,
    chapterOrder,
    strict: false,
    includeRetracted: false,
  });

  const activeForeshadowing: ContextPackForeshadowItem[] = replayedThreads
    .filter((t) => t.isActive)
    .sort((a, b) => {
      const aDirect =
        a.targetAnchor?.eventId !== undefined && chapterEventIds.has(a.targetAnchor.eventId) ? 0 : 1;
      const bDirect =
        b.targetAnchor?.eventId !== undefined && chapterEventIds.has(b.targetAnchor.eventId) ? 0 : 1;
      if (aDirect !== bDirect) return aDirect - bDirect;
      return compareOrderKey(a.foreshadowId, b.foreshadowId);
    })
    .map((t) => ({
      foreshadowId: t.foreshadowId,
      status: t.status,
      revealMode: t.revealMode,
      ...(t.targetAnchor ? { targetAnchor: t.targetAnchor } : {}),
      description: t.description,
      ...(t.plantedInChapter !== undefined ? { plantedInChapter: t.plantedInChapter } : {}),
    }));

  // 6. Load layered summaries (Book / Part / recent prior Chapters).
  const summariesPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.summaries);
  const summariesLedger = (await pathExists(summariesPath))
    ? await readJsonFile(summariesPath, SummariesLedgerSchema)
    : SummariesLedgerSchema.parse({});

  const primaryPartId = Array.from(chapterPartIds).sort(compareOrderKey)[0];
  const partDoc = primaryPartId ? loaded.parts.get(primaryPartId) : undefined;

  const bookSummary =
    summariesLedger.book.trim().length > 0
      ? summariesLedger.book.trim()
      : (loaded.book?.data.premise ?? loaded.book?.body.trim() ?? '');

  const partSummary = primaryPartId !== undefined ? (summariesLedger.parts[primaryPartId] ?? '') : '';

  const recentChapters: ContextPackChapterSummary[] = Object.keys(summariesLedger.chapters)
    .filter((cid) => compareChapterOrder(cid, chapterId, chapterOrder) < 0)
    .sort((a, b) => compareChapterOrder(a, b, chapterOrder))
    .map((cid) => ({
      chapterId: cid,
      summary: summariesLedger.chapters[cid] ?? '',
    }))
    .filter((entry) => entry.summary.trim().length > 0);

  const ledger = await readJsonFile(resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.gates), GatesLedgerSchema);
  const part = partDoc?.data;
  const partEvents = part?.events ?? [...loaded.events.values()]
    .filter(e => e.data.partId === primaryPartId).map(e => e.data.id);
  const partChapters = new Set<string>();
  const completed = new Set<string>();
  for (const id of partEvents) {
    for (const cid of history.chaptersByEvent.get(id) ?? []) partChapters.add(cid);
  }
  for (const [cid, record] of Object.entries(ledger.prewrite?.chapters ?? {})) {
    if (record.partId !== primaryPartId || compareChapterOrder(cid, chapterId) >= 0) continue;
    partChapters.add(cid);
    for (const id of record.completedEventIds) completed.add(id);
  }

  const pack: ContextPack = {
    partGuardrails: part && {
      id: part.id,
      title: part.title,
      minChapters: part.minChapters,
      maxChapters: part.maxChapters,
      committedChapters: partChapters.size,
      climax: part.climax,
      remainingEvents: partEvents.filter(id => !completed.has(id)).length,
    },
    eventProgress: eventSlices.map(({ id, suggestedChapters }) => {
      const event = loaded.events.get(id)!.data;
      const { consumedChapters, completionEligible } = eventWindow(chapterId, event, history);
      return { id, suggestedChapters, plannedStoryTime: event.storyTime, consumedChapters, completionEligible };
    }),
    ...(scope?.boundary ? { boundary: scope.boundary } : {}),
    genreProfile: {
      name: genreProfile.name,
      displayName: genreProfile.displayName,
      targetWords: [...genreProfile.pacing.targetWords] as [number, number],
      hookRule: genreProfile.pacing.hookRule,
      forbiddenWords: [...genreProfile.style.forbiddenWords],
      aiClicheMaxDensity: genreProfile.style.aiClicheMaxDensity,
      aiCliches: [...genreProfile.style.aiCliches],
    },
    pinnedAxioms,
    ...(styleGuide ? { styleGuide } : {}),
    outline: {
      bookSummary,
      ...(primaryPartId !== undefined ? { partId: primaryPartId } : {}),
      partGoal: partDoc?.data.arcGoal ?? '',
      events: eventSlices,
      chapterPlan: {
        id: chapterDoc.data.id,
        title: chapterDoc.data.title,
        pov: chapterDoc.data.pov,
        hook: chapterDoc.data.hook,
        ...(chapterDoc.data.targetWords !== undefined ? { targetWords: chapterDoc.data.targetWords } : {}),
        scenes: chapterDoc.data.scenes,
        notes: chapterDoc.body.trim(),
      },
    },
    canonCards,
    continuitySlice,
    activeForeshadowing,
    summaries: {
      part: partSummary,
      recentChapters,
    },
  };

  const { tokenEstimate, trimmedSections } = trimPackToBudget(
    pack,
    tokenBudget,
    estimator,
    seedIdSet,
    chapterEventIds,
  );

  await withWorkspaceLock(bookRoot, async () => {
    if ((await dependencies(bookRoot, bookConfig, chapterId)).dependencyDigest !== dependencyDigest)
      block('CONTEXT_DRIFT', 'Context changed while building');
    await atomicWriteJson(receiptPath(bookRoot, chapterId), { dependencyDigest });
  });
  return {
    chapterId,
    dependencyDigest,
    storyTimeRange: { from: earliestOrderKey, to: latestOrderKey },
    tokenEstimate,
    tokenBudget,
    trimmedSections,
    pack,
  };
}

export interface DetectedProseEntity {
  id: string;
  type: CanonEntityType;
  name: string;
  matchedTerms: string[];
  inOutlineScope: boolean;
}

export interface ExpandedCanonCard {
  id: string;
  type: CanonEntityType;
  name: string;
  pinned: boolean;
  eraId: string;
  content: string;
  file: string;
  inOutlineScope: boolean;
}

export interface ExpandedEntityState {
  entityId: string;
  type: CanonEntityType;
  storyTime?: string;
  character?: CharacterState;
  heldBy?: string[];
  presentCharacters?: string[];
  beliefs: EpistemicBelief[];
}

export interface ExpandProseContextOptions {
  chapterId: string;
}

export interface ExpandProseContextResult {
  chapterId: string;
  chapterFile: string;
  storyTime?: string;
  storyTimes?: string[];
  detectedEntities: DetectedProseEntity[];
  extraCanon: ExpandedCanonCard[];
  extraState: ExpandedEntityState[];
}

/**
 * Stage 2 Context Pack expansion for the L2 Consistency Critic:
 * - Reads `chapters/<chapterId>.md` (fails with exit code 1 if missing).
 * - Scans drafted prose for ALL Canon entities and registered aliases (including entities omitted from outline).
 * - Resolves Era-appropriate Canon cards and Story-Time Continuity State slices across every unique
 *   scene `StoryTime` in the Chapter (supporting multi-era flashback/present Chapters).
 */
export async function expandProseContext(
  bookRootInput: string,
  options: ExpandProseContextOptions,
): Promise<ExpandProseContextResult> {
  const bookRoot = path.resolve(bookRootInput);
  const chapterId = assertSafeId(options.chapterId, 'chapterId');

  await assertValidWorkspace(bookRoot);
  await requireContinuation(bookRoot);

  const chapterRelPath = path.posix.join(WORKSPACE_PATHS.chaptersDir, `${chapterId}.md`);
  const chapterAbsPath = resolveWithinBookRoot(bookRoot, chapterRelPath);
  if (!(await pathExists(chapterAbsPath))) {
    throw new NovelError(
      'CHAPTER_PROSE_NOT_FOUND',
      EXIT_SYSTEM_ERROR,
      `Chapter prose file "${chapterRelPath}" does not exist`,
      { chapterId, chapterFile: chapterRelPath },
    );
  }

  const { body: proseBody } = await chapterSnapshot(bookRoot, chapterId);

  const canon = await loadCanon(bookRoot);
  const mentioned = findMentionedCanonEntities(canon, proseBody);

  // Load outline (best-effort) to determine all scene StoryTimes and the outline's 2-hop scope.
  const { loaded } = await loadAndValidateOutline(bookRoot, 'chapter');
  const chapterDoc = loaded.chapters.get(chapterId);

  let uniqueStoryTimes: string[] = [];
  const outlineScopeIds = new Set<string>();

  if (chapterDoc) {
    const orderedScenes = [...chapterDoc.data.scenes].sort((a, b) =>
      compareStoryTime(a.storyTime, b.storyTime),
    );
    uniqueStoryTimes = Array.from(new Set(orderedScenes.map((s) => s.storyTime.orderKey)));

    const seedIds = new Set<string>();
    seedIds.add(chapterDoc.data.pov);
    for (const scene of chapterDoc.data.scenes) {
      seedIds.add(scene.pov);
      seedIds.add(scene.location);
      for (const ent of scene.entities) seedIds.add(ent);
    }
    for (const eventId of chapterDoc.data.eventIds) {
      const eventDoc = loaded.events.get(eventId);
      if (!eventDoc) continue;
      for (const p of eventDoc.data.participants) seedIds.add(p);
      for (const loc of eventDoc.data.locations) seedIds.add(loc);
    }

    if (uniqueStoryTimes.length > 0) {
      for (const st of uniqueStoryTimes) {
        const resolvedOutlineCanon = resolveCanonForStoryTime(canon, st, {
          seedIds: Array.from(seedIds),
          maxHops: 2,
          ignoreMissingSeeds: true,
        });
        for (const card of resolvedOutlineCanon.pinnedAxioms) outlineScopeIds.add(card.id);
        for (const card of resolvedOutlineCanon.entities) outlineScopeIds.add(card.id);
      }
    } else {
      for (const id of seedIds) outlineScopeIds.add(id);
    }
  }

  const primaryStoryTime = uniqueStoryTimes[0];

  // Materialize Continuity State for every unique scene StoryTime (excluding this chapter's own scenes).
  const committedScenes = await loadCommittedSceneDeltas(bookRoot);
  const stateSlices =
    uniqueStoryTimes.length > 0
      ? uniqueStoryTimes.map((st) => ({
          storyTime: st,
          state: materializeContinuityState(committedScenes, {
            asOfOrderKey: st,
            inclusive: false,
            excludeChapterId: chapterId,
          }),
        }))
      : [
          {
            storyTime: undefined as string | undefined,
            state: materializeContinuityState(committedScenes, {
              inclusive: false,
              excludeChapterId: chapterId,
            }),
          },
        ];

  const detectedEntities: DetectedProseEntity[] = [];
  const extraCanon: ExpandedCanonCard[] = [];
  const extraState: ExpandedEntityState[] = [];

  for (const entity of mentioned) {
    const matchedTerms = getEntitySearchTerms(entity).filter((term) =>
      buildEntityTermRegex(term).test(proseBody),
    );
    const inOutlineScope = outlineScopeIds.has(entity.id);

    detectedEntities.push({
      id: entity.id,
      type: entity.type,
      name: entity.name,
      matchedTerms,
      inOutlineScope,
    });

    if (uniqueStoryTimes.length > 0) {
      const seenEraIds = new Set<string>();
      for (const st of uniqueStoryTimes) {
        const era = resolveEntityEra(entity, st);
        if (era && !seenEraIds.has(era.id)) {
          seenEraIds.add(era.id);
          extraCanon.push({
            id: entity.id,
            type: entity.type,
            name: entity.name,
            pinned: entity.pinned,
            eraId: era.id,
            content: era.content,
            file: entity.file,
            inOutlineScope,
          });
        }
      }
    } else {
      const era = entity.eras[0];
      if (era) {
        extraCanon.push({
          id: entity.id,
          type: entity.type,
          name: entity.name,
          pinned: entity.pinned,
          eraId: era.id,
          content: era.content,
          file: entity.file,
          inOutlineScope,
        });
      }
    }

    // Build Continuity State slice(s) for this detected entity across all unique scene StoryTimes.
    const seenStateSignatures = new Set<string>();
    for (const { storyTime: st, state } of stateSlices) {
      const charState = state.characters[entity.id];
      const beliefs = state.epistemic.beliefs.filter(
        (b) => b.holderId === entity.id || b.aboutHolderId === entity.id,
      );

      const heldBy: string[] = [];
      const presentCharacters: string[] = [];
      for (const [charId, cState] of Object.entries(state.characters)) {
        if (cState.possessions.includes(entity.id)) {
          heldBy.push(charId);
        }
        if (cState.location === entity.id) {
          presentCharacters.push(charId);
        }
      }
      heldBy.sort(compareOrderKey);
      presentCharacters.sort(compareOrderKey);

      if (
        charState !== undefined ||
        beliefs.length > 0 ||
        heldBy.length > 0 ||
        presentCharacters.length > 0
      ) {
        const signature = JSON.stringify({
          character: charState ?? null,
          heldBy,
          presentCharacters,
          beliefs,
        });
        if (!seenStateSignatures.has(signature)) {
          seenStateSignatures.add(signature);
          extraState.push({
            entityId: entity.id,
            type: entity.type,
            ...(st !== undefined ? { storyTime: st } : {}),
            ...(charState !== undefined ? { character: charState } : {}),
            ...(heldBy.length > 0 ? { heldBy } : {}),
            ...(presentCharacters.length > 0 ? { presentCharacters } : {}),
            beliefs,
          });
        }
      }
    }
  }

  return {
    chapterId,
    chapterFile: chapterRelPath,
    ...(primaryStoryTime !== undefined ? { storyTime: primaryStoryTime } : {}),
    ...(uniqueStoryTimes.length > 0 ? { storyTimes: uniqueStoryTimes } : {}),
    detectedEntities,
    extraCanon,
    extraState,
  };
}