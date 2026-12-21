import { z } from 'zod';
import { StoryTimeSchema } from './story-time.js';

export const ForeshadowOpTypeSchema = z.enum([
  'plan',
  'plant',
  'advance',
  'pay_off',
  'retire',
  'demote_callback',
  'schedule',
]);
export type ForeshadowOpType = z.infer<typeof ForeshadowOpTypeSchema>;

export const ForeshadowAnchorSchema = z.object({
  partId: z.string().min(1).optional(),
  eventId: z.string().min(1).optional(),
});
export type ForeshadowAnchor = z.infer<typeof ForeshadowAnchorSchema>;

export const ForeshadowEventSchema = z.object({
  seq: z.number().int().positive(),
  foreshadowId: z.string().min(1),
  op: ForeshadowOpTypeSchema,
  chapterId: z.string().min(1),
  storyTime: StoryTimeSchema,
  origin: z.enum(['outline', 'prose']),
  revealMode: z.enum(['forward', 'reverse_reveal']).default('forward'),
  targetAnchor: ForeshadowAnchorSchema.optional(),
  description: z.string(),
  evidenceQuote: z.string().optional(),
});
export type ForeshadowEvent = z.infer<typeof ForeshadowEventSchema>;

export const CallbackItemSchema = z.object({
  id: z.string().min(1),
  chapterId: z.string().min(1),
  description: z.string().min(1),
  motif: z.string().optional(),
  evidenceQuote: z.string().optional(),
  createdAt: z.string().min(1),
});
export type CallbackItem = z.infer<typeof CallbackItemSchema>;

export const CallbacksLedgerSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  items: z.array(CallbackItemSchema).default([]),
});
export type CallbacksLedger = z.infer<typeof CallbacksLedgerSchema>;
