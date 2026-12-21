import { describe, expect, it } from 'vitest';
import {
  doesReaderKnow,
  evaluateCondition,
  extractMutationFactKeys,
  formatFactRefKey,
  getBelief,
  materializeContinuityState,
  validateChapterEventConditions,
  type ChapterOutline,
  type CommittedSceneDelta,
  type EventOutline,
  type SceneDelta,
} from '../src/index.js';

function makeCommittedScene(
  overrides: Partial<CommittedSceneDelta> & Pick<CommittedSceneDelta, 'sceneId' | 'chapterId' | 'storyTime'>,
): CommittedSceneDelta {
  return {
    mutations: [],
    readSet: [],
    committedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('Story-Time Continuity State & Epistemic State', () => {
  it('isolates flashbacks from future events and preserves present-day state after flashback commits', () => {
    // Chapter 1 (Day 1, Slot 1): Lin at dock, Old Chen alive at archive.
    const ch1Scene = makeCommittedScene({
      sceneId: 'sc-001',
      chapterId: 'ch-001',
      storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d001:s01' },
      pov: 'char:lin',
      mutations: [
        {
          type: 'character.location',
          characterId: 'char:lin',
          location: 'loc:dock',
          evidenceQuote: 'Lin stood on the rain-slick dock.',
        },
        {
          type: 'character.location',
          characterId: 'char:old-chen',
          location: 'loc:archive',
          evidenceQuote: 'Old Chen locked the archive shutters.',
        },
        {
          type: 'character.status',
          characterId: 'char:old-chen',
          alive: true,
          status: 'active',
          evidenceQuote: 'Old Chen was steady and alert.',
        },
      ],
    });

    // Chapter 2 (Day 2, Slot 1): Old Chen dies; Lin moves to pier and learns secret; reader learns secret.
    const ch2Scene = makeCommittedScene({
      sceneId: 'sc-002',
      chapterId: 'ch-002',
      storyTime: { era: 'era1', day: 2, slot: 1, orderKey: 'era1:d002:s01' },
      pov: 'char:lin',
      mutations: [
        {
          type: 'character.status',
          characterId: 'char:old-chen',
          alive: false,
          evidenceQuote: 'Old Chen lay motionless beneath the fallen beam.',
        },
        {
          type: 'character.location',
          characterId: 'char:lin',
          location: 'loc:pier-nine',
          evidenceQuote: 'Lin reached Pier Nine before dawn.',
        },
        {
          type: 'epistemic.belief',
          holderId: 'char:lin',
          propositionId: 'prop:killer_glove',
          stance: 'believes_true',
          truthValue: true,
          evidenceQuote: 'Lin recognized the torn leather glove.',
        },
        {
          type: 'epistemic.reader_knows',
          propositionId: 'prop:killer_glove',
          knows: true,
          evidenceQuote: 'The torn leather glove bore the harbor seal.',
        },
      ],
    });

    // Materialize BEFORE drafting Chapter 3 (a flashback to Day 1, Slot 2).
    const beforeFlashback = materializeContinuityState([ch1Scene, ch2Scene], {
      asOfOrderKey: 'era1:d001:s02',
    });

    expect(beforeFlashback.appliedSceneIds).toEqual(['sc-001']);
    expect(beforeFlashback.characters['char:old-chen']?.alive).toBe(true);
    expect(beforeFlashback.characters['char:old-chen']?.status).toBe('active');
    expect(beforeFlashback.characters['char:lin']?.location).toBe('loc:dock');
    expect(getBelief(beforeFlashback, 'char:lin', 'prop:killer_glove')).toBeUndefined();
    expect(doesReaderKnow(beforeFlashback, 'prop:killer_glove')).toBe(false);

    // Chapter 3 (Flashback at Day 1, Slot 2) commits: Lin acquires bronze bell, Old Chen sprains wrist.
    const ch3Flashback = makeCommittedScene({
      sceneId: 'sc-003',
      chapterId: 'ch-003',
      storyTime: { era: 'era1', day: 1, slot: 2, orderKey: 'era1:d001:s02' },
      pov: 'char:lin',
      mutations: [
        {
          type: 'character.possession.add',
          characterId: 'char:lin',
          itemId: 'item:bronze_bell',
          evidenceQuote: 'Old Chen pressed the cracked bronze bell into Lin’s palm.',
        },
        {
          type: 'character.injury.add',
          characterId: 'char:old-chen',
          injury: 'sprained_wrist',
          evidenceQuote: 'Old Chen winced and cradled his sprained wrist.',
        },
      ],
    });

    // Present-day state AFTER flashback commits: Day 2 facts remain intact!
    const presentDay = materializeContinuityState([ch1Scene, ch2Scene, ch3Flashback]);
    expect(presentDay.appliedSceneIds).toEqual(['sc-001', 'sc-003', 'sc-002']);
    expect(presentDay.asOfStoryTime).toBe('era1:d002:s01');
    expect(presentDay.characters['char:old-chen']?.alive).toBe(false);
    expect(presentDay.characters['char:old-chen']?.status).toBe('dead');
    expect(presentDay.characters['char:old-chen']?.injuries).toEqual(['sprained_wrist']);
    expect(presentDay.characters['char:lin']?.location).toBe('loc:pier-nine');
    expect(presentDay.characters['char:lin']?.possessions).toEqual(['item:bronze_bell']);
    expect(getBelief(presentDay, 'char:lin', 'prop:killer_glove')?.stance).toBe('believes_true');
    expect(doesReaderKnow(presentDay, 'prop:killer_glove')).toBe(true);
  });

  it('supports parallel POV scenes at the same Story Time without interference', () => {
    const sharedTime = { era: 'era1', day: 2, slot: 3, orderKey: 'era1:d002:s03' };

    const povLin = makeCommittedScene({
      sceneId: 'sc-010-lin',
      chapterId: 'ch-004',
      storyTime: sharedTime,
      pov: 'char:lin',
      mutations: [
        {
          type: 'character.location',
          characterId: 'char:lin',
          location: 'loc:dock',
          evidenceQuote: 'Lin slipped behind the dock pilings.',
        },
        {
          type: 'character.possession.add',
          characterId: 'char:lin',
          itemId: 'item:iron_key',
          evidenceQuote: 'Lin pocketed the iron key.',
        },
        {
          type: 'epistemic.belief',
          holderId: 'char:lin',
          propositionId: 'prop:fake_alibi',
          stance: 'believes_true',
          truthValue: false,
          evidenceQuote: 'Lin took the captain’s alibi at face value.',
        },
      ],
    });

    const povSu = makeCommittedScene({
      sceneId: 'sc-011-su',
      chapterId: 'ch-005',
      storyTime: sharedTime,
      pov: 'char:su',
      mutations: [
        {
          type: 'character.location',
          characterId: 'char:su',
          location: 'loc:customs_house',
          evidenceQuote: 'Su waited inside the customs house.',
        },
        {
          type: 'epistemic.belief',
          holderId: 'char:su',
          propositionId: 'prop:fake_alibi',
          stance: 'believes_false',
          truthValue: false,
          evidenceQuote: 'Su knew the captain’s logbook was forged.',
        },
        {
          type: 'epistemic.belief',
          holderId: 'char:su',
          propositionId: 'prop:fake_alibi',
          aboutHolderId: 'char:lin',
          stance: 'believes_true',
          truthValue: true,
          evidenceQuote: 'Su realized Lin had bought the captain’s lie.',
        },
      ],
    });

    const state = materializeContinuityState([povSu, povLin]);

    expect(state.characters['char:lin']?.location).toBe('loc:dock');
    expect(state.characters['char:lin']?.possessions).toEqual(['item:iron_key']);
    expect(state.characters['char:su']?.location).toBe('loc:customs_house');
    expect(state.characters['char:su']?.possessions).toEqual([]);

    // Separate epistemic beliefs for each POV + higher-order belief
    expect(getBelief(state, 'char:lin', 'prop:fake_alibi')).toEqual({
      holderId: 'char:lin',
      propositionId: 'prop:fake_alibi',
      stance: 'believes_true',
      truthValue: false,
    });
    expect(getBelief(state, 'char:su', 'prop:fake_alibi')).toEqual({
      holderId: 'char:su',
      propositionId: 'prop:fake_alibi',
      stance: 'believes_false',
      truthValue: false,
    });
    expect(getBelief(state, 'char:su', 'prop:fake_alibi', 'char:lin')).toEqual({
      holderId: 'char:su',
      propositionId: 'prop:fake_alibi',
      aboutHolderId: 'char:lin',
      stance: 'believes_true',
      truthValue: true,
    });
  });

  it('distinguishes false beliefs, ground truth, higher-order beliefs, and readerKnows', () => {
    const sc1 = makeCommittedScene({
      sceneId: 'sc-1',
      chapterId: 'ch-1',
      storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d001:s01' },
      mutations: [
        {
          type: 'epistemic.belief',
          holderId: 'char:lin',
          propositionId: 'prop:box_is_empty',
          stance: 'believes_true',
          truthValue: false,
          evidenceQuote: 'Lin assumed the iron box was empty.',
        },
        {
          type: 'epistemic.belief',
          holderId: 'char:lin',
          propositionId: 'prop:box_is_empty',
          aboutHolderId: 'char:su',
          stance: 'suspects',
          truthValue: true,
          evidenceQuote: 'Lin suspected Su thought the box was empty too.',
        },
        {
          type: 'epistemic.reader_knows',
          propositionId: 'prop:box_contains_cipher',
          knows: true,
          evidenceQuote: 'Beneath the false bottom rested the brass cipher.',
        },
      ],
    });

    const sc2 = makeCommittedScene({
      sceneId: 'sc-2',
      chapterId: 'ch-2',
      storyTime: { era: 'era1', day: 1, slot: 2, orderKey: 'era1:d001:s02' },
      mutations: [
        {
          type: 'epistemic.belief',
          holderId: 'char:lin',
          propositionId: 'prop:box_is_empty',
          stance: 'believes_false',
          truthValue: false,
          evidenceQuote: 'Lin pried up the false bottom and gasped.',
        },
      ],
    });

    const state = materializeContinuityState([sc1, sc2]);

    // First-order belief updated cleanly; higher-order belief preserved separately.
    expect(getBelief(state, 'char:lin', 'prop:box_is_empty')?.stance).toBe('believes_false');
    expect(getBelief(state, 'char:lin', 'prop:box_is_empty')?.truthValue).toBe(false);
    expect(getBelief(state, 'char:lin', 'prop:box_is_empty', 'char:su')?.stance).toBe('suspects');
    expect(doesReaderKnow(state, 'prop:box_contains_cipher')).toBe(true);
    expect(doesReaderKnow(state, 'prop:box_is_empty')).toBe(false);

    // Condition evaluator checks epistemic and reader_knows expressions.
    expect(evaluateCondition(state, 'epistemic:char:lin.prop:box_is_empty=believes_false')).toBe(true);
    expect(evaluateCondition(state, 'epistemic:char:lin.prop:box_is_empty@char:su=suspects')).toBe(true);
    expect(evaluateCondition(state, 'reader_knows:prop:box_contains_cipher')).toBe(true);
    expect(evaluateCondition(state, '!reader_knows:prop:box_is_empty')).toBe(true);

    // Fact keys align between mutations and FactRefs.
    expect(
      extractMutationFactKeys(sc1.mutations[0]!),
    ).toEqual(['epistemic:char:lin:prop:box_is_empty']);
    expect(
      formatFactRefKey({
        kind: 'epistemic',
        entityId: 'char:lin',
        field: 'prop:box_is_empty',
      }),
    ).toBe('epistemic:char:lin:prop:box_is_empty');
  });

  it('checks Event preconditions only on the Event first Chapter and postconditions only on its final Chapter across M:N splits', () => {
    const event: EventOutline = {
      id: 'ev-vault',
      type: 'event',
      partId: 'part-01',
      title: 'Vault Heist',
      preconditions: ['character:char:lin.location=loc:dock', 'world:gate_unlocked'],
      postconditions: ['character:char:lin.has=item:ledger', 'world:vault_opened'],
      participants: ['char:lin'],
      locations: ['loc:dock', 'loc:vault'],
    };

    const ch1Outline: ChapterOutline = {
      id: 'ch-001',
      type: 'chapter',
      title: 'Approach the Vault',
      eventIds: ['ev-vault'],
      pov: 'char:lin',
      hook: 'The alarm wire snaps.',
      scenes: [
        {
          id: 'sc-101',
          storyTime: { era: 'era1', day: 2, slot: 1, orderKey: 'era1:d002:s01' },
          location: 'loc:vault',
          pov: 'char:lin',
          eventId: 'ev-vault',
          entities: [],
        },
      ],
    };

    const ch2Outline: ChapterOutline = {
      id: 'ch-002',
      type: 'chapter',
      title: 'Crack the Vault',
      eventIds: ['ev-vault'],
      pov: 'char:lin',
      hook: 'Footsteps echo outside.',
      scenes: [
        {
          id: 'sc-102',
          storyTime: { era: 'era1', day: 2, slot: 2, orderKey: 'era1:d002:s02' },
          location: 'loc:vault',
          pov: 'char:lin',
          eventId: 'ev-vault',
          entities: [],
        },
      ],
    };

    const events = new Map<string, EventOutline>([[event.id, event]]);
    const allChapters = [ch1Outline, ch2Outline];

    // Setup scene from ch-000 satisfying preconditions before ch-001.
    const setupScene = makeCommittedScene({
      sceneId: 'sc-000',
      chapterId: 'ch-000',
      storyTime: { era: 'era1', day: 1, slot: 1, orderKey: 'era1:d001:s01' },
      mutations: [
        {
          type: 'character.location',
          characterId: 'char:lin',
          location: 'loc:dock',
          evidenceQuote: 'Lin waited at the dock.',
        },
        {
          type: 'world.fact',
          key: 'gate_unlocked',
          value: true,
          evidenceQuote: 'The outer gate stood unlocked.',
        },
      ],
    });

    // ch-001 moves Lin away from dock into vault, but does NOT yet open vault or grab ledger.
    const ch1SceneDelta: SceneDelta = {
      sceneId: 'sc-101',
      storyTime: { era: 'era1', day: 2, slot: 1, orderKey: 'era1:d002:s01' },
      eventId: 'ev-vault',
      mutations: [
        {
          type: 'character.location',
          characterId: 'char:lin',
          location: 'loc:vault',
          evidenceQuote: 'Lin slipped inside the vault corridor.',
        },
      ],
      readSet: [],
    };

    // 1. Validate ch-001 (first chapter): preconditions pass, postconditions NOT checked!
    const ch1Result = validateChapterEventConditions({
      chapterOutline: ch1Outline,
      chapterScenes: [ch1SceneDelta],
      allChapters,
      events,
      committedScenes: [setupScene],
    });
    expect(ch1Result.ok).toBe(true);
    expect(ch1Result.checks.every((c) => c.phase === 'precondition')).toBe(true);
    expect(ch1Result.checks).toHaveLength(2);

    // 1b. If setupScene is absent, ch-001 fails preconditions.
    const ch1MissingPre = validateChapterEventConditions({
      chapterOutline: ch1Outline,
      chapterScenes: [ch1SceneDelta],
      allChapters,
      events,
      committedScenes: [],
    });
    expect(ch1MissingPre.ok).toBe(false);
    expect(ch1MissingPre.errors.map((e) => e.code)).toEqual([
      'EVENT_PRECONDITION_FAILED',
      'EVENT_PRECONDITION_FAILED',
    ]);

    // Commit ch-001 so Lin is now at loc:vault (precondition location=loc:dock is no longer true!).
    const committedCh1 = makeCommittedScene({
      ...ch1SceneDelta,
      chapterId: 'ch-001',
    });

    // 2. Validate ch-002 (final chapter): preconditions NOT re-checked, postconditions ARE checked!
    const ch2SceneDelta: SceneDelta = {
      sceneId: 'sc-102',
      storyTime: { era: 'era1', day: 2, slot: 2, orderKey: 'era1:d002:s02' },
      eventId: 'ev-vault',
      mutations: [
        {
          type: 'character.possession.add',
          characterId: 'char:lin',
          itemId: 'item:ledger',
          evidenceQuote: 'Lin lifted the ledger from the shelf.',
        },
        {
          type: 'world.fact',
          key: 'vault_opened',
          value: true,
          evidenceQuote: 'The heavy vault door swung open.',
        },
      ],
      readSet: [],
    };

    const ch2Result = validateChapterEventConditions({
      chapterOutline: ch2Outline,
      chapterScenes: [ch2SceneDelta],
      allChapters,
      events,
      committedScenes: [setupScene, committedCh1],
    });
    expect(ch2Result.ok).toBe(true);
    expect(ch2Result.checks.every((c) => c.phase === 'postcondition')).toBe(true);
    expect(ch2Result.checks).toHaveLength(2);

    // 2b. If ch-002 omits vault_opened, postcondition fails.
    const ch2Incomplete: SceneDelta = {
      ...ch2SceneDelta,
      mutations: [ch2SceneDelta.mutations[0]!],
    };
    const ch2Failed = validateChapterEventConditions({
      chapterOutline: ch2Outline,
      chapterScenes: [ch2Incomplete],
      allChapters,
      events,
      committedScenes: [setupScene, committedCh1],
    });
    expect(ch2Failed.ok).toBe(false);
    expect(ch2Failed.errors).toHaveLength(1);
    expect(ch2Failed.errors[0]?.code).toBe('EVENT_POSTCONDITION_FAILED');
    expect(ch2Failed.errors[0]?.condition).toBe('world:vault_opened');
  });
});
