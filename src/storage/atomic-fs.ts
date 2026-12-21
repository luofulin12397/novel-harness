import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { z } from 'zod';
import { EXIT_SYSTEM_ERROR, EXIT_VALIDATION_ERROR, NovelError } from '../errors.js';
import { resolveWithinBookRoot, toBookRelativePath } from './path-guard.js';

/**
 * Atomically writes `content` to `filePath` by writing to a sibling temp file,
 * fsyncing it, and renaming it into place.
 */
export async function atomicWriteFile(filePath: string, content: string | Buffer): Promise<void> {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  await fs.mkdir(dir, { recursive: true });

  const suffix = crypto.randomBytes(6).toString('hex');
  const tmpPath = path.join(dir, `.${base}.${process.pid}.${suffix}.tmp`);

  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(tmpPath, 'wx', 0o644);
    await handle.writeFile(content);
    await handle.sync();
    await handle.close();
    handle = undefined;

    await fs.rename(tmpPath, filePath);
  } catch (err) {
    if (handle) {
      try {
        await handle.close();
      } catch {
        // ignore close error during cleanup
      }
    }
    try {
      await fs.unlink(tmpPath);
    } catch {
      // ignore unlink error if temp file was never created or already renamed
    }
    throw err;
  }
}

export async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  const serialized = `${JSON.stringify(data, null, 2)}\n`;
  await atomicWriteFile(filePath, serialized);
}

export async function readJsonFile<Schema extends z.ZodTypeAny>(
  filePath: string,
  schema: Schema,
): Promise<z.output<Schema>> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (err) {
    throw new NovelError(
      'FILE_READ_ERROR',
      EXIT_SYSTEM_ERROR,
      `Failed to read JSON file "${filePath}": ${(err as Error).message}`,
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch (err) {
    throw new NovelError(
      'JSON_PARSE_ERROR',
      EXIT_VALIDATION_ERROR,
      `Invalid JSON in "${filePath}": ${(err as Error).message}`,
    );
  }

  const result = schema.safeParse(parsedJson);
  if (!result.success) {
    throw new NovelError(
      'SCHEMA_VALIDATION_ERROR',
      EXIT_VALIDATION_ERROR,
      `Schema validation failed for "${filePath}"`,
      result.error.issues,
    );
  }

  return result.data;
}

export async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Recursively lists all `.md` files under `relDir` within `bookRoot`, returning
 * deterministically sorted book-relative POSIX paths.
 */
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
  collected.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return collected;
}
