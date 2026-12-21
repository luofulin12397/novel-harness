import fs from 'node:fs/promises';
import path from 'node:path';
import type { z } from 'zod';
import { EXIT_SYSTEM_ERROR, EXIT_VALIDATION_ERROR, NovelError } from '../errors.js';

export async function readJsonl<Schema extends z.ZodTypeAny>(
  filePath: string,
  schema: Schema,
): Promise<Array<z.output<Schema>>> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw new NovelError(
      'FILE_READ_ERROR',
      EXIT_SYSTEM_ERROR,
      `Failed to read JSONL file "${filePath}": ${(err as Error).message}`,
    );
  }

  const lines = raw.split(/\r?\n/);
  const items: Array<z.output<Schema>> = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]?.trim();
    if (!line) continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (err) {
      throw new NovelError(
        'JSONL_PARSE_ERROR',
        EXIT_VALIDATION_ERROR,
        `Invalid JSON on line ${i + 1} of "${filePath}": ${(err as Error).message}`,
      );
    }

    const result = schema.safeParse(parsed);
    if (!result.success) {
      throw new NovelError(
        'SCHEMA_VALIDATION_ERROR',
        EXIT_VALIDATION_ERROR,
        `Schema validation failed on line ${i + 1} of "${filePath}"`,
        result.error.issues,
      );
    }

    items.push(result.data as z.output<Schema>);
  }

  return items;
}

export async function appendJsonl<Schema extends z.ZodTypeAny>(
  filePath: string,
  item: z.input<Schema>,
  schema: Schema,
): Promise<void>;
export async function appendJsonl<T>(filePath: string, item: T): Promise<void>;
export async function appendJsonl(
  filePath: string,
  item: unknown,
  schema?: z.ZodTypeAny,
): Promise<void> {
  let value: unknown = item;
  if (schema) {
    const result = schema.safeParse(item);
    if (!result.success) {
      throw new NovelError(
        'SCHEMA_VALIDATION_ERROR',
        EXIT_VALIDATION_ERROR,
        `Schema validation failed before appending to "${filePath}"`,
        result.error.issues,
      );
    }
    value = result.data;
  }

  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.appendFile(filePath, `${JSON.stringify(value)}\n`, 'utf8');
}
