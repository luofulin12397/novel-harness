import { z } from 'zod';

export const CanonEntityTypeSchema = z.enum([
  'axiom',
  'character',
  'faction',
  'location',
  'item',
  'rule',
]);

export type CanonEntityType = z.infer<typeof CanonEntityTypeSchema>;

export const CanonEraSchema = z.object({
  id: z.string().min(1),
  validFromStoryTime: z.string().min(1).optional(),
  validUntilStoryTime: z.string().min(1).optional(),
  content: z.string().min(1),
});

export type CanonEra = z.infer<typeof CanonEraSchema>;

export const CanonFrontmatterSchema = z.object({
  id: z.string().min(1),
  type: CanonEntityTypeSchema,
  pinned: z.boolean().optional(),
  name: z.string().min(1),
  aliases: z.array(z.string().min(1)).default([]),
  links: z.array(z.string().min(1)).default([]),
  eras: z.array(CanonEraSchema).min(1).optional(),
});

export type CanonFrontmatter = z.infer<typeof CanonFrontmatterSchema>;

export const CanonEntitySchema = z.object({
  id: z.string().min(1),
  type: CanonEntityTypeSchema,
  pinned: z.boolean(),
  name: z.string().min(1),
  aliases: z.array(z.string().min(1)),
  links: z.array(z.string().min(1)),
  eras: z.array(CanonEraSchema).min(1),
  file: z.string().min(1),
});

export type CanonEntity = z.infer<typeof CanonEntitySchema>;

export const SearchHitSchema = z.object({
  file: z.string().min(1),
  line: z.number().int().positive(),
  excerpt: z.string(),
});

export type SearchHit = z.infer<typeof SearchHitSchema>;

export const SearchResultSchema = z.object({
  hits: z.array(SearchHitSchema),
});

export type SearchResult = z.infer<typeof SearchResultSchema>;
