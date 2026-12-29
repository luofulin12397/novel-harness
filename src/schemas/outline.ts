import { z } from 'zod';
import { StoryTimeSchema } from './story-time.js';

export const OutlineScopeSchema = z.enum(['book', 'part', 'event', 'chapter']);
export type OutlineScope = z.infer<typeof OutlineScopeSchema>;

export const BookOutlineSchema = z.object({
  id: z.string().min(1),
  type: z.literal('book'),
  title: z.string().min(1),
  parts: z.array(z.string().min(1)).default([]),
  premise: z.string().min(1).optional(),
  theme: z.string().min(1).optional(),
  targetWordCount: z.number().int().positive().optional(),
});
export type BookOutline = z.infer<typeof BookOutlineSchema>;

export const PartOutlineSchema = z.object({
  id: z.string().min(1),
  type: z.literal('part'),
  bookId: z.string().min(1).optional(),
  title: z.string().min(1),
  arcGoal: z.string().min(1),
  climax: z.string().min(1),
  events: z.array(z.string().min(1)).optional(),
  minChapters: z.number().int().positive().optional(),
  maxChapters: z.number().int().positive().optional(),
}).refine(
  ({ minChapters, maxChapters }) =>
    minChapters === undefined || maxChapters === undefined || minChapters <= maxChapters,
  { path: ['maxChapters'], message: 'maxChapters must be at least minChapters' },
);
export type PartOutline = z.infer<typeof PartOutlineSchema>;

export const EventSceneSchema = z.object({
  goal: z.string().min(1),
  conflict: z.string().min(1),
  outcome: z.string().min(1),
});
export type EventScene = z.infer<typeof EventSceneSchema>;

export const EventSequelSchema = z.object({
  reaction: z.string().min(1),
  dilemma: z.string().min(1),
  decision: z.string().min(1),
});
export type EventSequel = z.infer<typeof EventSequelSchema>;

const EventOutlineBaseSchema = z.object({
  id: z.string().min(1),
  type: z.literal('event'),
  partId: z.string().min(1),
  title: z.string().min(1),
  turn: z.string().min(1).optional(),
  consequence: z.string().min(1).optional(),
  pacingBeat: z.string().min(1).optional(),
  suggestedChapters: z.union([z.number().int().positive(), z.string().min(1)]).optional(),
  preconditions: z.array(z.string().min(1)),
  postconditions: z.array(z.string().min(1)),
  storyTime: StoryTimeSchema.optional(),
  participants: z.array(z.string().min(1)).default([]),
  locations: z.array(z.string().min(1)).default([]),
});

export const EventOutlineSchema = EventOutlineBaseSchema.extend({
  scene: EventSceneSchema.optional(),
  sequel: EventSequelSchema.optional(),
});
export type EventOutline = z.infer<typeof EventOutlineSchema>;

export const EventOutlineStrictSchema = EventOutlineBaseSchema.extend({
  scene: EventSceneSchema,
  sequel: EventSequelSchema,
});
export type EventOutlineStrict = z.infer<typeof EventOutlineStrictSchema>;

export const SceneOutlineSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1).optional(),
  storyTime: StoryTimeSchema,
  isFlashback: z.boolean().default(false),
  location: z.string().min(1),
  pov: z.string().min(1),
  eventId: z.string().min(1).optional(),
  summary: z.string().min(1).optional(),
  entities: z.array(z.string().min(1)).default([]),
});
export type SceneOutline = z.infer<typeof SceneOutlineSchema>;

const ChapterOutlineInnerSchema = z.object({
  id: z.string().min(1),
  type: z.literal('chapter'),
  title: z.string().min(1),
  eventIds: z.array(z.string().min(1)).min(1),
  pov: z.string().min(1),
  hook: z.string().min(1),
  targetWords: z.number().int().positive().optional(),
  scenes: z.array(SceneOutlineSchema).min(1),
});

function normalizeChapterFrontmatter(raw: unknown): unknown {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return raw;
  }
  const obj = { ...(raw as Record<string, unknown>) };
  if (obj['eventIds'] === undefined && obj['event_ids'] !== undefined) {
    obj['eventIds'] = obj['event_ids'];
  }
  if (Array.isArray(obj['scenes'])) {
    obj['scenes'] = obj['scenes'].map((scene) => {
      if (scene === null || typeof scene !== 'object' || Array.isArray(scene)) {
        return scene;
      }
      const s = { ...(scene as Record<string, unknown>) };
      if (s['storyTime'] === undefined && s['story_time'] !== undefined) {
        s['storyTime'] = s['story_time'];
      }
      if (s['eventId'] === undefined && s['event_id'] !== undefined) {
        s['eventId'] = s['event_id'];
      }
      return s;
    });
  }
  return obj;
}

export const ChapterOutlineSchema = z.preprocess(
  normalizeChapterFrontmatter,
  ChapterOutlineInnerSchema,
);
export type ChapterOutline = z.infer<typeof ChapterOutlineSchema>;
