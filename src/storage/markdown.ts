import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import type { z } from 'zod';
import { EXIT_VALIDATION_ERROR, NovelError } from '../errors.js';

export interface ParsedMarkdown<T = Record<string, unknown>> {
  frontmatter: T;
  body: string;
  hasFrontmatter: boolean;
}

const FRONTMATTER_REGEX = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

export function parseMarkdownWithFrontmatter<Schema extends z.ZodTypeAny>(
  raw: string,
  schema: Schema,
  sourceLabel?: string,
): ParsedMarkdown<z.output<Schema>>;
export function parseMarkdownWithFrontmatter<T = Record<string, unknown>>(
  raw: string,
  schema?: undefined,
  sourceLabel?: string,
): ParsedMarkdown<T>;
export function parseMarkdownWithFrontmatter(
  raw: string,
  schema?: z.ZodTypeAny,
  sourceLabel = '<markdown>',
): ParsedMarkdown<unknown> {
  const match = FRONTMATTER_REGEX.exec(raw);
  let frontmatterRaw: unknown = {};
  let body = raw;
  let hasFrontmatter = false;

  if (match) {
    hasFrontmatter = true;
    const yamlBlock = match[1] ?? '';
    try {
      const parsed = parseYaml(yamlBlock);
      frontmatterRaw = parsed ?? {};
    } catch (err) {
      throw new NovelError(
        'FRONTMATTER_PARSE_ERROR',
        EXIT_VALIDATION_ERROR,
        `Invalid YAML frontmatter in "${sourceLabel}": ${(err as Error).message}`,
      );
    }
    body = raw.slice(match[0].length);
  }

  if (schema) {
    const result = schema.safeParse(frontmatterRaw);
    if (!result.success) {
      throw new NovelError(
        'SCHEMA_VALIDATION_ERROR',
        EXIT_VALIDATION_ERROR,
        `Frontmatter schema validation failed for "${sourceLabel}"`,
        result.error.issues,
      );
    }
    return { frontmatter: result.data, body, hasFrontmatter };
  }

  return {
    frontmatter: frontmatterRaw,
    body,
    hasFrontmatter,
  };
}

export function serializeMarkdownWithFrontmatter(
  frontmatter: Record<string, unknown>,
  body: string,
): string {
  const yamlText = stringifyYaml(frontmatter).trimEnd();
  const normalizedBody = body.startsWith('\n') ? body.slice(1) : body;
  return `---\n${yamlText}\n---\n\n${normalizedBody}`;
}
