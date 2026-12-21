import fs from 'node:fs/promises';
import { EXIT_CLI_ARG_ERROR, NovelError } from '../errors.js';
import type { SearchHit, SearchResult } from '../schemas/canon.js';
import {
  WORKSPACE_PATHS,
  assertValidWorkspace,
  listMarkdownFiles,
  resolveWithinBookRoot,
} from '../storage/index.js';
import {
  buildEntityTermRegex,
  getEntitySearchTerms,
  loadCanon,
} from './canon.js';
import { compareOrderKey } from './continuity.js';

export interface SearchOptions {
  query?: string;
  entity?: string;
}

const MAX_EXCERPT_LENGTH = 200;

function formatExcerpt(line: string, matchIndex: number, matchLength: number): string {
  const trimmed = line.trim();
  if (trimmed.length <= MAX_EXCERPT_LENGTH) {
    return trimmed;
  }

  const leadingTrimmed = line.length - line.trimStart().length;
  const adjustedIndex = Math.max(0, matchIndex - leadingTrimmed);
  const halfWindow = Math.floor((MAX_EXCERPT_LENGTH - matchLength) / 2);
  let start = Math.max(0, adjustedIndex - halfWindow);
  let end = Math.min(trimmed.length, start + MAX_EXCERPT_LENGTH);
  if (end - start < MAX_EXCERPT_LENGTH) {
    start = Math.max(0, end - MAX_EXCERPT_LENGTH);
  }

  const prefix = start > 0 ? '...' : '';
  const suffix = end < trimmed.length ? '...' : '';
  return `${prefix}${trimmed.slice(start, end)}${suffix}`;
}

function findQueryMatch(line: string, queryLower: string): { index: number; length: number } | undefined {
  const idx = line.toLowerCase().indexOf(queryLower);
  if (idx === -1) return undefined;
  return { index: idx, length: queryLower.length };
}

function findRegexMatch(line: string, regexes: RegExp[]): { index: number; length: number } | undefined {
  for (const regex of regexes) {
    const match = regex.exec(line);
    if (match && match.index !== undefined) {
      return { index: match.index, length: match[0].length };
    }
  }
  return undefined;
}

export async function searchWorkspace(
  bookRoot: string,
  options: SearchOptions,
): Promise<SearchResult> {
  await assertValidWorkspace(bookRoot);

  const query = options.query?.trim();
  const entityId = options.entity?.trim();

  if (!query && !entityId) {
    throw new NovelError(
      'MISSING_SEARCH_CRITERIA',
      EXIT_CLI_ARG_ERROR,
      'At least one of --query or --entity must be provided',
    );
  }

  // Always load and validate Canon so malformed frontmatter, overlapping eras,
  // or dangling links fail fast with EXIT_VALIDATION_ERROR (exit code 3).
  const canon = await loadCanon(bookRoot);

  let entityFile: string | undefined;
  let entityRegexes: RegExp[] | undefined;

  if (entityId) {
    const entity = canon.byId.get(entityId);
    if (!entity) {
      return { hits: [] };
    }
    entityFile = entity.file;
    entityRegexes = getEntitySearchTerms(entity).map(buildEntityTermRegex);
  }

  const [axiomFiles, entityFiles, chapterFiles] = await Promise.all([
    listMarkdownFiles(bookRoot, WORKSPACE_PATHS.axiomsDir),
    listMarkdownFiles(bookRoot, WORKSPACE_PATHS.entitiesDir),
    listMarkdownFiles(bookRoot, WORKSPACE_PATHS.chaptersDir),
  ]);

  const files = Array.from(new Set([...axiomFiles, ...entityFiles, ...chapterFiles])).sort(
    compareOrderKey,
  );

  const queryLower = query?.toLowerCase();
  const hits: SearchHit[] = [];

  for (const relPath of files) {
    const absPath = resolveWithinBookRoot(bookRoot, relPath);
    const raw = await fs.readFile(absPath, 'utf8');
    const lines = raw.split(/\r?\n/);

    if (entityRegexes && queryLower) {
      const mentionsEntity =
        relPath === entityFile || lines.some((line) => findRegexMatch(line, entityRegexes) !== undefined);
      if (!mentionsEntity) {
        continue;
      }
      for (let i = 0; i < lines.length; i++) {
        const lineText = lines[i] ?? '';
        const match = findQueryMatch(lineText, queryLower);
        if (match) {
          hits.push({
            file: relPath,
            line: i + 1,
            excerpt: formatExcerpt(lineText, match.index, match.length),
          });
        }
      }
    } else if (entityRegexes) {
      for (let i = 0; i < lines.length; i++) {
        const lineText = lines[i] ?? '';
        const match = findRegexMatch(lineText, entityRegexes);
        if (match) {
          hits.push({
            file: relPath,
            line: i + 1,
            excerpt: formatExcerpt(lineText, match.index, match.length),
          });
        }
      }
    } else if (queryLower) {
      for (let i = 0; i < lines.length; i++) {
        const lineText = lines[i] ?? '';
        const match = findQueryMatch(lineText, queryLower);
        if (match) {
          hits.push({
            file: relPath,
            line: i + 1,
            excerpt: formatExcerpt(lineText, match.index, match.length),
          });
        }
      }
    }
  }

  return { hits };
}
