import { EXIT_CLI_ARG_ERROR, NovelError } from '../errors.js';
import type { GenreProfile } from '../schemas/book.js';

export const DEFAULT_PROFILE_NAME = 'mystery-mid';

export function getBuiltinGenreProfile(name: string = DEFAULT_PROFILE_NAME): GenreProfile {
  const normalized = name.trim().toLowerCase();
  if (normalized === 'default' || normalized === 'mystery-mid') {
    return {
      schemaVersion: 1,
      name: 'mystery-mid',
      displayName: 'Mystery / Plot-Driven Mid-Length',
      description:
        'Default Genre Profile for mystery and plot-driven mid-length fiction with tight Foreshadowing tracking and Scene/Sequel pacing.',
      pacing: {
        targetWords: [2500, 3500],
        hookRule: 'end_on_tension_or_reveal',
        sceneSequelRequired: true,
      },
      style: {
        forbiddenWords: [],
        aiClicheMaxDensity: 0,
        aiCliches: [
          '嘴角勾起一抹弧度',
          '眼神中闪过一丝不易察觉',
          '空气仿佛凝固了',
          '心头猛地一震',
          '总而言之',
          '值得注意的是',
          '从本质上来看',
          '命运的齿轮开始转动',
        ],
      },
      canonExtensions: {},
    };
  }

  throw new NovelError(
    'UNKNOWN_PROFILE',
    EXIT_CLI_ARG_ERROR,
    `Unknown built-in Genre Profile "${name}". Available profiles: mystery-mid`,
    { profile: name, available: ['mystery-mid'] },
  );
}
