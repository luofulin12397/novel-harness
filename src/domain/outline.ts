import fs from 'node:fs/promises';
import path from 'node:path';
import type { z } from 'zod';
import { isNovelError } from '../errors.js';
import {
  BookOutlineSchema,
  ChapterOutlineSchema,
  EventOutlineSchema,
  EventOutlineStrictSchema,
  PartOutlineSchema,
  type BookOutline,
  type ChapterOutline,
  type EventOutline,
  type OutlineScope,
  type PartOutline,
} from '../schemas/index.js';
import {
  assertValidWorkspace,
  listMarkdownFiles,
  loadGenreProfile,
  parseMarkdownWithFrontmatter,
  pathExists,
  resolveWithinBookRoot,
  sha256String,
  toBookRelativePath,
  WORKSPACE_PATHS,
} from '../storage/index.js';
import { migration } from './migration.js';

export type OutlineValidationScope = 'all' | OutlineScope;

export interface OutlineValidationIssue {
  code: string;
  level: OutlineScope;
  file: string;
  path: string;
  message: string;
}

export interface ParsedOutlineDocument<T> {
  file: string;
  data: T;
  body: string;
}

export interface LoadedOutline {
  book?: ParsedOutlineDocument<BookOutline>;
  parts: Map<string, ParsedOutlineDocument<PartOutline>>;
  events: Map<string, ParsedOutlineDocument<EventOutline>>;
  chapters: Map<string, ParsedOutlineDocument<ChapterOutline>>;
}

export interface OutlineValidationResult {
  ok: boolean;
  scope: OutlineValidationScope;
  counts: {
    books: number;
    parts: number;
    events: number;
    chapters: number;
    scenes: number;
  };
  errors: OutlineValidationIssue[];
}

export function formatZodPath(segments: ReadonlyArray<string | number>): string {
  let out = '';
  for (const segment of segments) {
    if (typeof segment === 'number') {
      out += `[${segment}]`;
    } else if (out.length === 0) {
      out = segment;
    } else {
      out += `.${segment}`;
    }
  }
  return out;
}

async function parseOutlineFile<Schema extends z.ZodTypeAny>(
  bookRoot: string,
  relFile: string,
  level: OutlineScope,
  schema: Schema,
  errors: OutlineValidationIssue[],
  snapshot?: Buffer,
): Promise<ParsedOutlineDocument<z.output<Schema>> | undefined> {
  const absFile = resolveWithinBookRoot(bookRoot, relFile);
  const normalizedRel = toBookRelativePath(bookRoot, absFile);
  const raw = snapshot?.toString('utf8') ?? await fs.readFile(absFile, 'utf8');

  let parsedRaw: ReturnType<typeof parseMarkdownWithFrontmatter>;
  try {
    parsedRaw = parseMarkdownWithFrontmatter(raw, undefined, normalizedRel);
  } catch (err) {
    if (isNovelError(err) && err.code === 'FRONTMATTER_PARSE_ERROR') {
      errors.push({
        code: 'FRONTMATTER_PARSE_ERROR',
        level,
        file: normalizedRel,
        path: '',
        message: err.message,
      });
      return undefined;
    }
    throw err;
  }

  if (!parsedRaw.hasFrontmatter) {
    errors.push({
      code: 'MISSING_FRONTMATTER',
      level,
      file: normalizedRel,
      path: '',
      message: `Outline file "${normalizedRel}" is missing required YAML frontmatter`,
    });
    return undefined;
  }

  const result = schema.safeParse(parsedRaw.frontmatter);
  if (!result.success) {
    for (const issue of result.error.issues) {
      errors.push({
        code: 'SCHEMA_VALIDATION_ERROR',
        level,
        file: normalizedRel,
        path: formatZodPath(issue.path),
        message: issue.message,
      });
    }
    return undefined;
  }

  return {
    file: normalizedRel,
    data: result.data as z.output<Schema>,
    body: parsedRaw.body,
  };
}

function shouldValidateLevel(scope: OutlineValidationScope, level: OutlineScope): boolean {
  if (scope === 'all' || scope === 'chapter') {
    return true;
  }
  if (scope === 'event') {
    return level === 'book' || level === 'part' || level === 'event';
  }
  if (scope === 'part') {
    return level === 'book' || level === 'part';
  }
  return level === 'book';
}

export async function loadAndValidateOutline(
  bookRootInput: string,
  scope: OutlineValidationScope = 'all',
): Promise<{ result: OutlineValidationResult; loaded: LoadedOutline }> {
  const bookRoot = path.resolve(bookRootInput);
  const bookConfig = await assertValidWorkspace(bookRoot);
  const genreProfile = await loadGenreProfile(bookRoot, bookConfig.profile);

  const errors: OutlineValidationIssue[] = [];
  const loaded: LoadedOutline = {
    parts: new Map(),
    events: new Map(),
    chapters: new Map(),
  };

  // 1. Book outline
  const bookOutlineAbs = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.bookOutline);
  if (!(await pathExists(bookOutlineAbs))) {
    errors.push({
      code: 'MISSING_BOOK_OUTLINE',
      level: 'book',
      file: WORKSPACE_PATHS.bookOutline,
      path: '',
      message: `Book outline file "${WORKSPACE_PATHS.bookOutline}" does not exist`,
    });
  } else {
    loaded.book = await parseOutlineFile(
      bookRoot,
      WORKSPACE_PATHS.bookOutline,
      'book',
      BookOutlineSchema,
      errors,
    );
  }

  // 2. Part outlines
  if (shouldValidateLevel(scope, 'part')) {
    const partFiles = await listMarkdownFiles(bookRoot, WORKSPACE_PATHS.partsDir);
    for (const relFile of partFiles) {
      const doc = await parseOutlineFile(bookRoot, relFile, 'part', PartOutlineSchema, errors);
      if (!doc) continue;

      const existing = loaded.parts.get(doc.data.id);
      if (existing) {
        errors.push({
          code: 'DUPLICATE_ID',
          level: 'part',
          file: doc.file,
          path: 'id',
          message: `Duplicate Part id "${doc.data.id}" (already defined in "${existing.file}")`,
        });
        continue;
      }
      loaded.parts.set(doc.data.id, doc);
    }

    // Referential integrity: Book <-> Part
    if (loaded.book) {
      const bookPartsSet = new Set<string>();
      for (let i = 0; i < loaded.book.data.parts.length; i += 1) {
        const partId = loaded.book.data.parts[i];
        if (!partId) continue;

        if (bookPartsSet.has(partId)) {
          errors.push({
            code: 'DUPLICATE_PART_REF',
            level: 'book',
            file: loaded.book.file,
            path: `parts[${i}]`,
            message: `Duplicate Part reference "${partId}" in Book outline`,
          });
          continue;
        }
        bookPartsSet.add(partId);

        if (!loaded.parts.has(partId)) {
          errors.push({
            code: 'BROKEN_PART_REF',
            level: 'book',
            file: loaded.book.file,
            path: `parts[${i}]`,
            message: `Book outline references missing Part "${partId}"`,
          });
        }
      }

      for (const [partId, partDoc] of loaded.parts.entries()) {
        if (!bookPartsSet.has(partId)) {
          errors.push({
            code: 'ORPHAN_PART',
            level: 'part',
            file: partDoc.file,
            path: 'id',
            message: `Part "${partId}" is not listed in Book outline "${loaded.book.file}"`,
          });
        }
        if (partDoc.data.bookId !== undefined && partDoc.data.bookId !== loaded.book.data.id) {
          errors.push({
            code: 'BROKEN_BOOK_REF',
            level: 'part',
            file: partDoc.file,
            path: 'bookId',
            message: `Part "${partId}" references bookId "${partDoc.data.bookId}", expected "${loaded.book.data.id}"`,
          });
        }
      }
    }
  }

  // 3. Event outlines
  if (shouldValidateLevel(scope, 'event')) {
    const imported = bookConfig.importedFrom === 'inkos' ? await migration(bookRoot) : undefined;
    const eventFiles = await listMarkdownFiles(bookRoot, WORKSPACE_PATHS.eventsDir);

    for (const relFile of eventFiles) {
      // Only unmodified historical plans lack Scene/Sequel evidence.
      const hash = imported?.planning.eventHashes[relFile];
      const snapshot = hash ? await fs.readFile(resolveWithinBookRoot(bookRoot, relFile)) : undefined;
      const historical = snapshot && hash === sha256String(snapshot);
      const eventSchema = genreProfile.pacing.sceneSequelRequired && !historical
        ? EventOutlineStrictSchema
        : EventOutlineSchema;
      const doc = await parseOutlineFile(bookRoot, relFile, 'event', eventSchema, errors, snapshot);
      if (!doc) continue;

      const existing = loaded.events.get(doc.data.id);
      if (existing) {
        errors.push({
          code: 'DUPLICATE_ID',
          level: 'event',
          file: doc.file,
          path: 'id',
          message: `Duplicate Event id "${doc.data.id}" (already defined in "${existing.file}")`,
        });
        continue;
      }
      loaded.events.set(doc.data.id, doc);
    }

    // Referential integrity: Part <-> Event
    for (const [, eventDoc] of loaded.events.entries()) {
      if (!loaded.parts.has(eventDoc.data.partId)) {
        errors.push({
          code: 'BROKEN_PART_REF',
          level: 'event',
          file: eventDoc.file,
          path: 'partId',
          message: `Event "${eventDoc.data.id}" references missing Part "${eventDoc.data.partId}"`,
        });
      }
    }

    for (const [, partDoc] of loaded.parts.entries()) {
      if (!partDoc.data.events) continue;
      for (let i = 0; i < partDoc.data.events.length; i += 1) {
        const eventId = partDoc.data.events[i];
        if (!eventId) continue;

        const eventDoc = loaded.events.get(eventId);
        if (!eventDoc) {
          errors.push({
            code: 'BROKEN_EVENT_REF',
            level: 'part',
            file: partDoc.file,
            path: `events[${i}]`,
            message: `Part "${partDoc.data.id}" references missing Event "${eventId}"`,
          });
        } else if (eventDoc.data.partId !== partDoc.data.id) {
          errors.push({
            code: 'EVENT_PART_MISMATCH',
            level: 'part',
            file: partDoc.file,
            path: `events[${i}]`,
            message: `Part "${partDoc.data.id}" lists Event "${eventId}", but Event declares partId "${eventDoc.data.partId}"`,
          });
        }
      }
    }
  }

  // 4. Chapter & Scene outlines
  let sceneCount = 0;
  if (shouldValidateLevel(scope, 'chapter')) {
    const chapterFiles = await listMarkdownFiles(bookRoot, WORKSPACE_PATHS.chaptersOutlineDir);
    const seenSceneIds = new Map<string, string>();

    for (const relFile of chapterFiles) {
      const doc = await parseOutlineFile(
        bookRoot,
        relFile,
        'chapter',
        ChapterOutlineSchema,
        errors,
      );
      if (!doc) continue;

      const existing = loaded.chapters.get(doc.data.id);
      if (existing) {
        errors.push({
          code: 'DUPLICATE_ID',
          level: 'chapter',
          file: doc.file,
          path: 'id',
          message: `Duplicate Chapter id "${doc.data.id}" (already defined in "${existing.file}")`,
        });
        continue;
      }
      loaded.chapters.set(doc.data.id, doc);
      sceneCount += doc.data.scenes.length;

      // M:N Event references
      const chapterEventSet = new Set<string>();
      for (let i = 0; i < doc.data.eventIds.length; i += 1) {
        const eventId = doc.data.eventIds[i];
        if (!eventId) continue;

        if (chapterEventSet.has(eventId)) {
          errors.push({
            code: 'DUPLICATE_EVENT_REF',
            level: 'chapter',
            file: doc.file,
            path: `eventIds[${i}]`,
            message: `Duplicate Event reference "${eventId}" in Chapter "${doc.data.id}"`,
          });
          continue;
        }
        chapterEventSet.add(eventId);

        if (!loaded.events.has(eventId)) {
          errors.push({
            code: 'BROKEN_EVENT_REF',
            level: 'chapter',
            file: doc.file,
            path: `eventIds[${i}]`,
            message: `Chapter "${doc.data.id}" references missing Event "${eventId}"`,
          });
        }
      }

      // Scene checks (unique Scene IDs + optional scene.eventId referential integrity)
      for (let i = 0; i < doc.data.scenes.length; i += 1) {
        const scene = doc.data.scenes[i];
        if (!scene) continue;

        const prevFile = seenSceneIds.get(scene.id);
        if (prevFile) {
          errors.push({
            code: 'DUPLICATE_SCENE_ID',
            level: 'chapter',
            file: doc.file,
            path: `scenes[${i}].id`,
            message: `Duplicate Scene id "${scene.id}" (already defined in "${prevFile}")`,
          });
        } else {
          seenSceneIds.set(scene.id, doc.file);
        }

        if (scene.eventId !== undefined) {
          if (!loaded.events.has(scene.eventId)) {
            errors.push({
              code: 'BROKEN_EVENT_REF',
              level: 'chapter',
              file: doc.file,
              path: `scenes[${i}].eventId`,
              message: `Scene "${scene.id}" references missing Event "${scene.eventId}"`,
            });
          } else if (!chapterEventSet.has(scene.eventId)) {
            errors.push({
              code: 'SCENE_EVENT_NOT_IN_CHAPTER',
              level: 'chapter',
              file: doc.file,
              path: `scenes[${i}].eventId`,
              message: `Scene "${scene.id}" references Event "${scene.eventId}", which is not listed in Chapter "${doc.data.id}" eventIds`,
            });
          }
        }
      }
    }
  }

  return {
    result: {
      ok: errors.length === 0,
      scope,
      counts: {
        books: loaded.book ? 1 : 0,
        parts: loaded.parts.size,
        events: loaded.events.size,
        chapters: loaded.chapters.size,
        scenes: sceneCount,
      },
      errors,
    },
    loaded,
  };
}

export async function validateOutline(
  bookRootInput: string,
  scope: OutlineValidationScope = 'all',
): Promise<OutlineValidationResult> {
  const { result } = await loadAndValidateOutline(bookRootInput, scope);
  return result;
}
