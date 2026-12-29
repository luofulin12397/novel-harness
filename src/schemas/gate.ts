import { z } from 'zod';

export const GateStatusSchema = z.enum([
  'draft',
  'staged',
  'lint_passed',
  'critic_passed',
  'approved',
  'dirty',
  'stale',
  'escalated',
]);
export type GateStatus = z.infer<typeof GateStatusSchema>;

export const GateTargetTypeSchema = z.enum(['book', 'part', 'event', 'chapter']);
export type GateTargetType = z.infer<typeof GateTargetTypeSchema>;

export const StaleConflictReasonSchema = z.object({
  kind: z.enum(['read_set', 'event_precondition', 'foreshadow']),
  sourceChapterId: z.string().min(1),
  factKey: z.string().min(1).optional(),
  eventId: z.string().min(1).optional(),
  condition: z.string().min(1).optional(),
  foreshadowId: z.string().min(1).optional(),
  sceneId: z.string().min(1).optional(),
  message: z.string().min(1),
});
export type StaleConflictReason = z.infer<typeof StaleConflictReasonSchema>;

export const StaleConflictSummarySchema = z.object({
  sourceChapterId: z.string().min(1),
  detectedAt: z.string().min(1),
  summary: z.string().min(1),
  reasons: z.array(StaleConflictReasonSchema).min(1),
});
export type StaleConflictSummary = z.infer<typeof StaleConflictSummarySchema>;

export const GateRecordSchema = z.object({
  targetId: z.string().min(1),
  targetType: GateTargetTypeSchema,
  status: GateStatusSchema,
  retryCount: z.number().int().nonnegative().default(0),
  sourceHashes: z.record(z.string(), z.string()).default({}),
  submission: z.object({ id: z.string(), deltaHash: z.string(), dependencyDigest: z.string() }).optional(),
  failedReviews: z.array(z.string()).optional(),
  approval: z
    .object({
      reviewId: z.string(),
      contentHash: z.string(),
      deltaHash: z.string(),
      verdict: z.enum(['pass', 'revise']),
      actor: z.string().trim().min(1),
      timestamp: z.string(),
      reason: z.string().optional(),
      findingIds: z.array(z.string()),
    })
    .optional(),
  committedDeltaHash: z.string().optional(),
  note: z.string().optional(),
  staleConflict: StaleConflictSummarySchema.optional(),
  updatedAt: z.string().min(1),
});
export type GateRecord = z.infer<typeof GateRecordSchema>;

export const GatesLedgerSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  baselines: z.record(z.string(), z.object({
    hash: z.string().regex(/^[a-f0-9]{64}$/),
    permissionHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    cancelled: z.string().uuid().optional(),
  })).optional(),
  gates: z.record(z.string(), GateRecordSchema).default({}),
});
export type GatesLedger = z.infer<typeof GatesLedgerSchema>;
