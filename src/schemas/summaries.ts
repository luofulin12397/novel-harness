import { z } from 'zod';

export const SummariesLedgerSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  book: z.string().default(''),
  parts: z.record(z.string(), z.string()).default({}),
  chapters: z.record(z.string(), z.string()).default({}),
});
export type SummariesLedger = z.infer<typeof SummariesLedgerSchema>;
