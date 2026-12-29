import fs from 'node:fs/promises';
import { parse as parseYaml } from 'yaml';
import { EXIT_SYSTEM_ERROR, EXIT_VALIDATION_ERROR, NovelError } from '../errors.js';
import {
  BookConfigSchema,
  GenreProfileSchema,
  type BookConfig,
  type GenreProfile,
} from '../schemas/book.js';
import { pathExists } from './atomic-fs.js';
import { resolveWithinBookRoot } from './path-guard.js';

export const WORKSPACE_PATHS = {
  bookConfig: 'book.yaml',
  styleGuide: 'style_guide.md',
  defaultProfile: 'profile/default.yaml',
  bookOutline: 'outline/book.md',
  partsDir: 'outline/parts',
  eventsDir: 'outline/events',
  chaptersOutlineDir: 'outline/chapters',
  axiomsDir: 'canon/axioms',
  entitiesDir: 'canon/entities',
  chaptersDir: 'chapters',
  novelDir: '.novel',
  scenesStateDir: '.novel/state/scenes',
  materializedStateDir: '.novel/state/materialized',
  foreshadowEvents: '.novel/foreshadow/events.jsonl',
  callbacks: '.novel/callbacks.json',
  stagingDir: '.novel/staging',
  gates: '.novel/gates.json',
  summaries: '.novel/summaries.json',
  audit: '.novel/audit.jsonl',
} as const;

export async function loadBookConfig(bookRoot: string): Promise<BookConfig> {
  const configPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.bookConfig);
  let raw: string;
  try {
    raw = await fs.readFile(configPath, 'utf8');
  } catch (err) {
    throw new NovelError(
      'INVALID_WORKSPACE',
      EXIT_SYSTEM_ERROR,
      `Not a valid Book Workspace: cannot read "${configPath}" (${(err as Error).message})`,
    );
  }

  let parsed: unknown;
  try {
    parsed = parseYaml(raw);
  } catch (err) {
    throw new NovelError(
      'YAML_PARSE_ERROR',
      EXIT_VALIDATION_ERROR,
      `Invalid YAML in "${configPath}": ${(err as Error).message}`,
    );
  }

  const result = BookConfigSchema.safeParse(parsed);
  if (!result.success) {
    throw new NovelError(
      'SCHEMA_VALIDATION_ERROR',
      EXIT_VALIDATION_ERROR,
      `Invalid book.yaml schema in "${configPath}"`,
      result.error.issues,
    );
  }

  return result.data;
}

export async function loadGenreProfile(
  bookRoot: string,
  profileRelPath: string,
): Promise<GenreProfile> {
  const profilePath = resolveWithinBookRoot(bookRoot, profileRelPath);
  let raw: string;
  try {
    raw = await fs.readFile(profilePath, 'utf8');
  } catch (err) {
    throw new NovelError(
      'PROFILE_NOT_FOUND',
      EXIT_SYSTEM_ERROR,
      `Cannot read Genre Profile at "${profilePath}": ${(err as Error).message}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = parseYaml(raw);
  } catch (err) {
    throw new NovelError(
      'YAML_PARSE_ERROR',
      EXIT_VALIDATION_ERROR,
      `Invalid YAML in Genre Profile "${profilePath}": ${(err as Error).message}`,
    );
  }

  const result = GenreProfileSchema.safeParse(parsed);
  if (!result.success) {
    throw new NovelError(
      'SCHEMA_VALIDATION_ERROR',
      EXIT_VALIDATION_ERROR,
      `Invalid Genre Profile schema in "${profilePath}"`,
      result.error.issues,
    );
  }

  return result.data;
}

export async function assertValidWorkspace(bookRoot: string): Promise<BookConfig> {
  const config = await loadBookConfig(bookRoot);
  if (config.importedFrom === 'inkos' &&
      !(await pathExists(resolveWithinBookRoot(bookRoot, '.novel/inkos/manifest.json')))) {
    throw new NovelError('MISSING_MIGRATION_REPORT', EXIT_VALIDATION_ERROR, 'Missing InkOS migration manifest');
  }
  const gatesPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.gates);
  if (!(await pathExists(gatesPath))) {
    throw new NovelError(
      'INVALID_WORKSPACE',
      EXIT_SYSTEM_ERROR,
      `Book Workspace is missing required ledger "${gatesPath}"`,
    );
  }
  return config;
}
