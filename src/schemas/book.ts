import { z } from 'zod';

export const GateModeSchema = z.enum(['manual', 'auto', 'escalate_only']);
export type GateMode = z.infer<typeof GateModeSchema>;

export const GateConfigSchema = z.object({
  bookOutline: GateModeSchema.default('manual'),
  partOutline: GateModeSchema.default('manual'),
  eventOutline: GateModeSchema.default('manual'),
  chapterDraft: GateModeSchema.default('manual'),
  maxCriticRetries: z.number().int().min(1).max(10).default(2),
});
export type GateConfig = z.infer<typeof GateConfigSchema>;

export const ContextBudgetConfigSchema = z.object({
  maxPinnedAxiomsChars: z.number().int().nonnegative().default(1500),
  maxStyleGuideChars: z.number().int().nonnegative().default(1200),
  defaultTokens: z.number().int().positive().default(12000),
});
export type ContextBudgetConfig = z.infer<typeof ContextBudgetConfigSchema>;

export const BookConfigSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  id: z.string().min(1),
  title: z.string().min(1),
  author: z.string().optional(),
  profile: z.string().min(1).default('profile/default.yaml'),
  gates: GateConfigSchema.default({}),
  importedFrom: z.literal('inkos').optional(),
  targetWordCount: z.number().int().positive().optional(),
  targetChapters: z.number().int().positive().optional(),
  contextBudget: ContextBudgetConfigSchema.default({}),
  createdAt: z.string().min(1),
});
export type BookConfig = z.infer<typeof BookConfigSchema>;

export const GenreProfilePacingSchema = z.object({
  targetWords: z.tuple([z.number().int().positive(), z.number().int().positive()]),
  hookRule: z.string().min(1),
  sceneSequelRequired: z.boolean().default(true),
});

export const GenreProfileStyleSchema = z.object({
  forbiddenWords: z.array(z.string()).default([]),
  aiClicheMaxDensity: z.number().int().nonnegative().default(0),
  aiCliches: z.array(z.string()).default([]),
});

export const GenreProfileSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  name: z.string().min(1),
  displayName: z.string().min(1),
  description: z.string().default(''),
  pacing: GenreProfilePacingSchema,
  style: GenreProfileStyleSchema.default({}),
  canonExtensions: z.record(z.string(), z.unknown()).default({}),
});
export type GenreProfile = z.infer<typeof GenreProfileSchema>;
