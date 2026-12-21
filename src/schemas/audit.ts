import { z } from 'zod';

export const AuditEntrySchema = z.object({
  timestamp: z.string().min(1),
  actor: z.string().min(1).default('cli'),
  action: z.string().min(1),
  target: z.string().optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});
export type AuditEntry = z.infer<typeof AuditEntrySchema>;
