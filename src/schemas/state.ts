import { z } from 'zod';
import { ForeshadowAnchorSchema, ForeshadowOpTypeSchema } from './foreshadow.js';
import { StoryTimeSchema } from './story-time.js';

export const EpistemicStanceSchema = z.enum([
  'believes_true',
  'believes_false',
  'suspects',
  'unaware',
]);
export type EpistemicStance = z.infer<typeof EpistemicStanceSchema>;

export const EpistemicBeliefSchema = z.object({
  holderId: z.string().min(1),
  propositionId: z.string().min(1),
  stance: EpistemicStanceSchema,
  truthValue: z.boolean(),
  aboutHolderId: z.string().min(1).optional(),
});
export type EpistemicBelief = z.infer<typeof EpistemicBeliefSchema>;

export const EpistemicFactSchema = z.object({
  beliefs: z.array(EpistemicBeliefSchema).default([]),
  readerKnows: z.array(z.string().min(1)).default([]),
});
export type EpistemicFact = z.infer<typeof EpistemicFactSchema>;

export const FactKindSchema = z.enum([
  'character',
  'epistemic',
  'item',
  'location',
  'relationship',
  'world',
]);
export type FactKind = z.infer<typeof FactKindSchema>;

export const FactRefSchema = z.object({
  kind: FactKindSchema.default('character'),
  entityId: z.string().min(1),
  field: z.string().min(1),
  expectedValue: z.unknown().optional(),
  evidenceQuote: z.string().min(1),
});
export type FactRef = z.infer<typeof FactRefSchema>;

export const StateMutationSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('character.location'),
    characterId: z.string().min(1),
    location: z.string().min(1),
    evidenceQuote: z.string().min(1),
  }),
  z.object({
    type: z.literal('character.status'),
    characterId: z.string().min(1),
    alive: z.boolean().optional(),
    status: z.string().min(1).optional(),
    evidenceQuote: z.string().min(1),
  }),
  z.object({
    type: z.literal('character.injury.add'),
    characterId: z.string().min(1),
    injury: z.string().min(1),
    evidenceQuote: z.string().min(1),
  }),
  z.object({
    type: z.literal('character.injury.remove'),
    characterId: z.string().min(1),
    injury: z.string().min(1),
    evidenceQuote: z.string().min(1),
  }),
  z.object({
    type: z.literal('character.possession.add'),
    characterId: z.string().min(1),
    itemId: z.string().min(1),
    evidenceQuote: z.string().min(1),
  }),
  z.object({
    type: z.literal('character.possession.remove'),
    characterId: z.string().min(1),
    itemId: z.string().min(1),
    evidenceQuote: z.string().min(1),
  }),
  z.object({
    type: z.literal('character.relationship'),
    characterId: z.string().min(1),
    targetId: z.string().min(1),
    relation: z.string().min(1),
    status: z.string().min(1).optional(),
    evidenceQuote: z.string().min(1),
  }),
  z.object({
    type: z.literal('epistemic.belief'),
    holderId: z.string().min(1),
    propositionId: z.string().min(1),
    stance: EpistemicStanceSchema,
    truthValue: z.boolean(),
    aboutHolderId: z.string().min(1).optional(),
    evidenceQuote: z.string().min(1),
  }),
  z.object({
    type: z.literal('epistemic.reader_knows'),
    propositionId: z.string().min(1),
    knows: z.boolean().default(true),
    evidenceQuote: z.string().min(1),
  }),
  z.object({
    type: z.literal('world.fact'),
    key: z.string().min(1),
    value: z.unknown(),
    evidenceQuote: z.string().min(1),
  }),
]);
export type StateMutation = z.infer<typeof StateMutationSchema>;

export const StagedForeshadowOpSchema = z.object({
  foreshadowId: z.string().min(1),
  op: ForeshadowOpTypeSchema,
  storyTime: StoryTimeSchema,
  origin: z.enum(['outline', 'prose']).default('prose'),
  revealMode: z.enum(['forward', 'reverse_reveal']).default('forward'),
  targetAnchor: ForeshadowAnchorSchema.optional(),
  description: z.string(),
  evidenceQuote: z.string().min(1),
});
export type StagedForeshadowOp = z.infer<typeof StagedForeshadowOpSchema>;

export const StagedCallbackAddSchema = z.object({
  id: z.string().min(1),
  description: z.string().min(1),
  motif: z.string().optional(),
  evidenceQuote: z.string().min(1).optional(),
});
export type StagedCallbackAdd = z.infer<typeof StagedCallbackAddSchema>;

export const SceneDeltaSchema = z.object({
  sceneId: z.string().min(1),
  storyTime: StoryTimeSchema,
  pov: z.string().min(1).optional(),
  eventId: z.string().min(1).optional(),
  mutations: z.array(StateMutationSchema).default([]),
  readSet: z.array(FactRefSchema).default([]),
});
export type SceneDelta = z.infer<typeof SceneDeltaSchema>;

export const CommittedSceneDeltaSchema = SceneDeltaSchema.extend({
  chapterId: z.string().min(1),
  committedAt: z.string().min(1),
});
export type CommittedSceneDelta = z.infer<typeof CommittedSceneDeltaSchema>;

export const StateDeltaSchema = z.object({
  completedEventIds: z.array(z.string().min(1)).optional(),
  chapterId: z.string().min(1),
  sceneDeltas: z.array(SceneDeltaSchema).min(1),
  foreshadowOps: z.array(StagedForeshadowOpSchema).default([]),
  callbackAdds: z.array(StagedCallbackAddSchema).default([]),
  summary: z.string().default(''),
  sourceHashes: z.record(z.string(), z.string()).default({}),
});
export type StateDelta = z.infer<typeof StateDeltaSchema>;

export const CriticIssueSchema = z.object({
  code: z.string().min(1),
  severity: z.enum(['error', 'warning']).default('error'),
  message: z.string().min(1),
  path: z.string().optional(),
});
export type CriticIssue = z.infer<typeof CriticIssueSchema>;

export const CriticPassResultSchema = z.object({
  critic: z.string().min(1),
  passed: z.boolean(),
  summary: z.string().optional(),
  issues: z.array(CriticIssueSchema).default([]),
});
export type CriticPassResult = z.infer<typeof CriticPassResultSchema>;

export const CriticReportSchema = z.object({
  chapterId: z.string().min(1),
  passed: z.boolean(),
  critics: z.array(CriticPassResultSchema).min(1),
  deltaAuditPassed: z.boolean().default(true),
  retryCount: z.number().int().nonnegative().optional(),
  notes: z.string().optional(),
  generatedAt: z.string().min(1).optional(),
});
export type CriticReport = z.infer<typeof CriticReportSchema>;

export const CharacterRelationshipSchema = z.object({
  relation: z.string().min(1),
  status: z.string().optional(),
});
export type CharacterRelationship = z.infer<typeof CharacterRelationshipSchema>;

export const CharacterStateSchema = z.object({
  alive: z.boolean().default(true),
  status: z.string().default('active'),
  location: z.string().optional(),
  injuries: z.array(z.string()).default([]),
  possessions: z.array(z.string()).default([]),
  relationships: z.record(z.string(), CharacterRelationshipSchema).default({}),
});
export type CharacterState = z.infer<typeof CharacterStateSchema>;

// Source assertions retain their attribution and chapter validity, separate from objective worldFacts.
const chapterNumber = z.number().int().nonnegative();
export const InkosBaselineSchema = z.object({
  chapter: chapterNumber,
  facts: z.array(z.object({
    sourceChapter: chapterNumber.nullish(),
    validFromChapter: chapterNumber.nullish(),
    validUntilChapter: chapterNumber.nullish(),
  }).passthrough()),
  hooks: z.array(z.object({
    hookId: z.string().min(1),
    startChapter: chapterNumber,
    status: z.string(),
  }).passthrough()),
  summaries: z.array(z.object({ chapter: chapterNumber }).passthrough()),
});

export const ContinuityStateSchema = z.object({
  inkos: InkosBaselineSchema.optional(),
  asOfStoryTime: z.string().optional(),
  appliedSceneIds: z.array(z.string()).default([]),
  characters: z.record(z.string(), CharacterStateSchema).default({}),
  epistemic: EpistemicFactSchema.default({ beliefs: [], readerKnows: [] }),
  worldFacts: z.record(z.string(), z.unknown()).default({}),
});
export type ContinuityState = z.infer<typeof ContinuityStateSchema>;
