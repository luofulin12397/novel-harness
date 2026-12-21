import fs from 'node:fs/promises';
import path from 'node:path';
import { EXIT_VALIDATION_ERROR, NovelError } from '../errors.js';
import {
  CanonEntitySchema,
  CanonFrontmatterSchema,
  type CanonEntity,
  type CanonEntityType,
  type CanonEra,
} from '../schemas/canon.js';
import type { StoryTime } from '../schemas/story-time.js';
import {
  WORKSPACE_PATHS,
  parseMarkdownWithFrontmatter,
  resolveWithinBookRoot,
  toBookRelativePath,
} from '../storage/index.js';

export interface CanonStore {
  axioms: CanonEntity[];
  entities: CanonEntity[];
  all: CanonEntity[];
  byId: ReadonlyMap<string, CanonEntity>;
}

export interface ResolvedCanonCard {
  id: string;
  type: CanonEntityType;
  name: string;
  pinned: boolean;
  aliases: string[];
  links: string[];
  hop: number;
  eraId: string;
  content: string;
  file: string;
}

export interface ResolvedCanon {
  storyTime: string;
  pinnedAxioms: ResolvedCanonCard[];
  entities: ResolvedCanonCard[];
}

export interface TraverseCanonOptions {
  maxHops?: number;
  storyTime?: StoryTime | string;
  ignoreMissingSeeds?: boolean;
}

export interface ResolveCanonOptions {
  seedIds?: string[];
  maxHops?: number;
  ignoreMissingSeeds?: boolean;
}

export function compareOrderKeys(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function extractStoryTimeOrderKey(storyTime: StoryTime | string): string {
  return typeof storyTime === 'string' ? storyTime : storyTime.orderKey;
}

export function isStoryTimeInEra(storyTime: StoryTime | string, era: CanonEra): boolean {
  const key = extractStoryTimeOrderKey(storyTime);
  if (era.validFromStoryTime !== undefined && compareOrderKeys(key, era.validFromStoryTime) < 0) {
    return false;
  }
  if (era.validUntilStoryTime !== undefined && compareOrderKeys(key, era.validUntilStoryTime) > 0) {
    return false;
  }
  return true;
}

/**
 * Closed-interval overlap check: [a.from ?? -inf, a.until ?? +inf] intersects [b.from ?? -inf, b.until ?? +inf].
 */
export function doErasOverlap(a: CanonEra, b: CanonEra): boolean {
  const aStartsBeforeOrAtBEnd =
    a.validFromStoryTime === undefined ||
    b.validUntilStoryTime === undefined ||
    compareOrderKeys(a.validFromStoryTime, b.validUntilStoryTime) <= 0;

  const bStartsBeforeOrAtAEnd =
    b.validFromStoryTime === undefined ||
    a.validUntilStoryTime === undefined ||
    compareOrderKeys(b.validFromStoryTime, a.validUntilStoryTime) <= 0;

  return aStartsBeforeOrAtBEnd && bStartsBeforeOrAtAEnd;
}

export async function listMarkdownFiles(bookRoot: string, relDir: string): Promise<string[]> {
  const dirAbs = resolveWithinBookRoot(bookRoot, relDir);
  const collected: string[] = [];

  async function walk(currentAbs: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(currentAbs, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return;
      }
      throw err;
    }

    for (const entry of entries) {
      const childAbs = resolveWithinBookRoot(bookRoot, path.join(currentAbs, entry.name));
      if (entry.isDirectory()) {
        await walk(childAbs);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        collected.push(toBookRelativePath(bookRoot, childAbs));
      }
    }
  }

  await walk(dirAbs);
  collected.sort(compareOrderKeys);
  return collected;
}

function validateEntityEras(entityId: string, file: string, eras: CanonEra[]): void {
  const seenEraIds = new Set<string>();

  for (const era of eras) {
    if (seenEraIds.has(era.id)) {
      throw new NovelError(
        'DUPLICATE_ERA_ID',
        EXIT_VALIDATION_ERROR,
        `Canon entity "${entityId}" in "${file}" declares duplicate era id "${era.id}"`,
        { entityId, file, eraId: era.id },
      );
    }
    seenEraIds.add(era.id);

    if (
      era.validFromStoryTime !== undefined &&
      era.validUntilStoryTime !== undefined &&
      compareOrderKeys(era.validFromStoryTime, era.validUntilStoryTime) > 0
    ) {
      throw new NovelError(
        'INVALID_ERA_INTERVAL',
        EXIT_VALIDATION_ERROR,
        `Canon entity "${entityId}" era "${era.id}" in "${file}" has validFromStoryTime "${era.validFromStoryTime}" after validUntilStoryTime "${era.validUntilStoryTime}"`,
        { entityId, file, eraId: era.id },
      );
    }
  }

  for (let i = 0; i < eras.length; i++) {
    const eraA = eras[i];
    if (!eraA) continue;
    for (let j = i + 1; j < eras.length; j++) {
      const eraB = eras[j];
      if (!eraB) continue;
      if (doErasOverlap(eraA, eraB)) {
        throw new NovelError(
          'OVERLAPPING_ERA_INTERVALS',
          EXIT_VALIDATION_ERROR,
          `Canon entity "${entityId}" in "${file}" has overlapping or ambiguous Era intervals between "${eraA.id}" and "${eraB.id}"`,
          { entityId, file, eraA: eraA.id, eraB: eraB.id },
        );
      }
    }
  }
}

async function parseCanonFile(
  bookRoot: string,
  relPath: string,
  category: 'axiom' | 'entity',
): Promise<CanonEntity> {
  const absPath = resolveWithinBookRoot(bookRoot, relPath);
  const raw = await fs.readFile(absPath, 'utf8');
  const parsed = parseMarkdownWithFrontmatter(raw, CanonFrontmatterSchema, relPath);
  const fm = parsed.frontmatter;

  if (category === 'axiom') {
    if (fm.type !== 'axiom') {
      throw new NovelError(
        'INVALID_AXIOM_TYPE',
        EXIT_VALIDATION_ERROR,
        `File "${relPath}" in canon/axioms/ must have type "axiom", got "${fm.type}"`,
        { file: relPath, type: fm.type },
      );
    }
    if (fm.pinned === false) {
      throw new NovelError(
        'AXIOM_MUST_BE_PINNED',
        EXIT_VALIDATION_ERROR,
        `Canon Axiom "${fm.id}" in "${relPath}" must be pinned (pinned cannot be false)`,
        { entityId: fm.id, file: relPath },
      );
    }
  } else if (fm.type === 'axiom') {
    throw new NovelError(
      'MISPLACED_AXIOM',
      EXIT_VALIDATION_ERROR,
      `Canon Axiom "${fm.id}" in "${relPath}" must live under canon/axioms/, not canon/entities/`,
      { entityId: fm.id, file: relPath },
    );
  }

  const pinned = fm.type === 'axiom' ? true : (fm.pinned ?? false);

  let eras: CanonEra[];
  if (fm.eras !== undefined) {
    eras = fm.eras;
  } else {
    const trimmedBody = parsed.body.trim();
    if (trimmedBody.length === 0) {
      throw new NovelError(
        'EMPTY_CANON_CONTENT',
        EXIT_VALIDATION_ERROR,
        `Canon entry "${fm.id}" in "${relPath}" must define either frontmatter "eras" or a non-empty Markdown body`,
        { entityId: fm.id, file: relPath },
      );
    }
    eras = [{ id: 'default', content: trimmedBody }];
  }

  if (fm.type === 'axiom') {
    for (const era of eras) {
      if (era.validFromStoryTime !== undefined || era.validUntilStoryTime !== undefined) {
        throw new NovelError(
          'TIMED_AXIOM_FORBIDDEN',
          EXIT_VALIDATION_ERROR,
          `Canon Axiom "${fm.id}" in "${relPath}" must be timeless and cannot specify validFromStoryTime/validUntilStoryTime`,
          { entityId: fm.id, file: relPath, eraId: era.id },
        );
      }
    }
  }

  validateEntityEras(fm.id, relPath, eras);

  const entity = CanonEntitySchema.parse({
    id: fm.id,
    type: fm.type,
    pinned,
    name: fm.name,
    aliases: fm.aliases,
    links: fm.links,
    eras,
    file: relPath,
  });

  return entity;
}

export async function loadCanon(bookRoot: string): Promise<CanonStore> {
  const [axiomFiles, entityFiles] = await Promise.all([
    listMarkdownFiles(bookRoot, WORKSPACE_PATHS.axiomsDir),
    listMarkdownFiles(bookRoot, WORKSPACE_PATHS.entitiesDir),
  ]);

  const byId = new Map<string, CanonEntity>();
  const axioms: CanonEntity[] = [];
  const entities: CanonEntity[] = [];

  for (const relPath of axiomFiles) {
    const axiom = await parseCanonFile(bookRoot, relPath, 'axiom');
    if (byId.has(axiom.id)) {
      throw new NovelError(
        'DUPLICATE_CANON_ID',
        EXIT_VALIDATION_ERROR,
        `Duplicate Canon id "${axiom.id}" found in "${relPath}" and "${byId.get(axiom.id)?.file ?? ''}"`,
        { entityId: axiom.id, file: relPath },
      );
    }
    byId.set(axiom.id, axiom);
    axioms.push(axiom);
  }

  for (const relPath of entityFiles) {
    const entity = await parseCanonFile(bookRoot, relPath, 'entity');
    if (byId.has(entity.id)) {
      throw new NovelError(
        'DUPLICATE_CANON_ID',
        EXIT_VALIDATION_ERROR,
        `Duplicate Canon id "${entity.id}" found in "${relPath}" and "${byId.get(entity.id)?.file ?? ''}"`,
        { entityId: entity.id, file: relPath },
      );
    }
    byId.set(entity.id, entity);
    entities.push(entity);
  }

  // Validate all entity links against the complete Canon graph.
  const all = [...axioms, ...entities];
  for (const item of all) {
    for (const targetId of item.links) {
      if (!byId.has(targetId)) {
        throw new NovelError(
          'DANGLING_CANON_LINK',
          EXIT_VALIDATION_ERROR,
          `Canon entity "${item.id}" in "${item.file}" links to unknown entity "${targetId}"`,
          { sourceId: item.id, targetId, file: item.file },
        );
      }
    }
  }

  axioms.sort((a, b) => compareOrderKeys(a.id, b.id));
  entities.sort((a, b) => compareOrderKeys(a.id, b.id));
  all.sort((a, b) => compareOrderKeys(a.id, b.id));

  return {
    axioms,
    entities,
    all,
    byId,
  };
}

export function resolveEntityEra(
  entity: CanonEntity,
  storyTime: StoryTime | string,
): CanonEra | undefined {
  if (entity.type === 'axiom') {
    return entity.eras[0];
  }
  const matches = entity.eras.filter((era) => isStoryTimeInEra(storyTime, era));
  if (matches.length > 1) {
    throw new NovelError(
      'AMBIGUOUS_ERA_RESOLUTION',
      EXIT_VALIDATION_ERROR,
      `Canon entity "${entity.id}" has multiple valid Eras at StoryTime "${extractStoryTimeOrderKey(storyTime)}"`,
      { entityId: entity.id, storyTime: extractStoryTimeOrderKey(storyTime), eraIds: matches.map((m) => m.id) },
    );
  }
  return matches[0];
}

function toResolvedCard(entity: CanonEntity, era: CanonEra, hop: number): ResolvedCanonCard {
  return {
    id: entity.id,
    type: entity.type,
    name: entity.name,
    pinned: entity.pinned,
    aliases: [...entity.aliases],
    links: [...entity.links],
    hop,
    eraId: era.id,
    content: era.content,
    file: entity.file,
  };
}

/**
 * Deterministic breadth-first Canon link traversal up to `maxHops` (default 2)
 * with cycle protection. When `storyTime` is provided, only entities with a valid
 * Era at that StoryTime are included and expanded.
 */
export function traverseCanonGraph(
  canon: CanonStore,
  seedIds: string[],
  options: TraverseCanonOptions = {},
): ResolvedCanonCard[] {
  const maxHops = options.maxHops ?? 2;
  const ignoreMissingSeeds = options.ignoreMissingSeeds ?? false;
  const uniqueSeeds = Array.from(new Set(seedIds)).sort(compareOrderKeys);

  const visited = new Map<string, number>();
  const resolved = new Map<string, ResolvedCanonCard>();
  const queue: Array<{ id: string; hop: number }> = [];

  for (const seedId of uniqueSeeds) {
    const entity = canon.byId.get(seedId);
    if (!entity) {
      if (ignoreMissingSeeds) {
        continue;
      }
      throw new NovelError(
        'UNKNOWN_CANON_ENTITY',
        EXIT_VALIDATION_ERROR,
        `Seed Canon entity "${seedId}" does not exist`,
        { entityId: seedId },
      );
    }

    const era =
      options.storyTime !== undefined
        ? resolveEntityEra(entity, options.storyTime)
        : entity.eras[0];
    if (!era) {
      continue;
    }

    visited.set(seedId, 0);
    resolved.set(seedId, toResolvedCard(entity, era, 0));
    queue.push({ id: seedId, hop: 0 });
  }

  let head = 0;
  while (head < queue.length) {
    const current = queue[head];
    head += 1;
    if (!current || current.hop >= maxHops) {
      continue;
    }

    const entity = canon.byId.get(current.id);
    if (!entity) {
      continue;
    }

    const sortedLinks = [...entity.links].sort(compareOrderKeys);
    for (const neighborId of sortedLinks) {
      if (visited.has(neighborId)) {
        continue;
      }
      const neighbor = canon.byId.get(neighborId);
      if (!neighbor) {
        continue;
      }

      const era =
        options.storyTime !== undefined
          ? resolveEntityEra(neighbor, options.storyTime)
          : neighbor.eras[0];
      if (!era) {
        continue;
      }

      const nextHop = current.hop + 1;
      visited.set(neighborId, nextHop);
      resolved.set(neighborId, toResolvedCard(neighbor, era, nextHop));
      queue.push({ id: neighborId, hop: nextHop });
    }
  }

  return Array.from(resolved.values()).sort((a, b) => {
    if (a.hop !== b.hop) return a.hop - b.hop;
    return compareOrderKeys(a.id, b.id);
  });
}

/**
 * Resolves Canon at a given StoryTime:
 * - Always includes all Pinned Axioms.
 * - Resolves either the 2-hop graph from `seedIds` or all active entities at `storyTime`.
 */
export function resolveCanonForStoryTime(
  canon: CanonStore,
  storyTime: StoryTime | string,
  options: ResolveCanonOptions = {},
): ResolvedCanon {
  const orderKey = extractStoryTimeOrderKey(storyTime);

  const pinnedAxioms: ResolvedCanonCard[] = [];
  for (const axiom of canon.axioms) {
    const era = resolveEntityEra(axiom, orderKey);
    if (era) {
      pinnedAxioms.push(toResolvedCard(axiom, era, 0));
    }
  }

  let entities: ResolvedCanonCard[];
  if (options.seedIds !== undefined) {
    const traversed = traverseCanonGraph(canon, options.seedIds, {
      maxHops: options.maxHops ?? 2,
      storyTime: orderKey,
      ignoreMissingSeeds: options.ignoreMissingSeeds ?? false,
    });
    entities = traversed.filter((card) => card.type !== 'axiom');
  } else {
    entities = [];
    for (const entity of canon.entities) {
      const era = resolveEntityEra(entity, orderKey);
      if (era) {
        entities.push(toResolvedCard(entity, era, 0));
      }
    }
  }

  return {
    storyTime: orderKey,
    pinnedAxioms,
    entities,
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const ASCII_WORD_CHAR = /^[A-Za-z0-9_]$/;

export function buildEntityTermRegex(term: string): RegExp {
  const escaped = escapeRegExp(term);
  const firstChar = term.charAt(0);
  const lastChar = term.charAt(term.length - 1);
  const prefix = ASCII_WORD_CHAR.test(firstChar) ? '(?<![A-Za-z0-9_])' : '';
  const suffix = ASCII_WORD_CHAR.test(lastChar) ? '(?![A-Za-z0-9_])' : '';
  return new RegExp(`${prefix}${escaped}${suffix}`, 'i');
}

export function getEntitySearchTerms(entity: CanonEntity): string[] {
  const terms = [entity.id, entity.name, ...entity.aliases];
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const term of terms) {
    const trimmed = term.trim();
    if (trimmed.length === 0) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(trimmed);
    }
  }
  return unique;
}

/**
 * Scans arbitrary text (e.g. Chapter prose) for any Canon entity referenced by
 * its id, canonical name, or any alias. Returned sorted deterministically by id.
 */
export function findMentionedCanonEntities(canon: CanonStore, text: string): CanonEntity[] {
  const matched: CanonEntity[] = [];
  for (const entity of canon.all) {
    const terms = getEntitySearchTerms(entity);
    const isMentioned = terms.some((term) => buildEntityTermRegex(term).test(text));
    if (isMentioned) {
      matched.push(entity);
    }
  }
  return matched;
}
