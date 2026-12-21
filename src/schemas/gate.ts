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

export const GateRecordSchema = z.object({
  targetId: z.string().min(1),
  targetType: GateTargetTypeSchema,
  status: GateStatusSchema,
  retryCount: z.number().int().nonnegative().default(0),
  sourceHashes: z.record(z.string(), z.string()).default({}),
  committedDeltaHash: z.string().optional(),
  note: z.string().optional(),
  updatedAt: z.string().min(1),
});
export type GateRecord = z.infer<typeof GateRecordSchema>;

export const GatesLedgerSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  gates: z.record(z.string(), GateRecordSchema).default({}),
});
export type GatesLedger = z.infer<typeof GatesLedgerSchema>;
