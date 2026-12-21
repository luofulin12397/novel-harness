import { z } from 'zod';

export const StoryTimeSchema = z.object({
  era: z.string().min(1),
  day: z.number().int().nonnegative(),
  slot: z.number().int().nonnegative(),
  orderKey: z.string().min(1),
});

export type StoryTime = z.infer<typeof StoryTimeSchema>;
