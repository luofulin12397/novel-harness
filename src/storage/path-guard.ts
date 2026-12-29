import fs from 'node:fs';
import path from 'node:path';
import { EXIT_CLI_ARG_ERROR, NovelError } from '../errors.js';

function resolveRealAncestor(targetPath: string): string {
  const abs = path.resolve(targetPath);
  const tail: string[] = [];
  let current = abs;

  while (true) {
    try {
      const real = fs.realpathSync(current);
      return tail.length > 0 ? path.join(real, ...tail.reverse()) : real;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) {
        return abs;
      }
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

export function isPathInside(rootAbs: string, candidateAbs: string): boolean {
  const rel = path.relative(rootAbs, candidateAbs);
  if (rel === '') {
    return true;
  }
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

/**
 * Resolves `targetPath` relative to `bookRoot` and guarantees the resolved path
 * (including any symlink targets) stays strictly within `bookRoot`.
 * Throws NovelError(PATH_ESCAPE, EXIT_CLI_ARG_ERROR) if it escapes.
 */
export function resolveWithinBookRoot(bookRoot: string, targetPath: string): string {
  if (targetPath.includes('\0') || bookRoot.includes('\0')) {
    throw new NovelError(
      'PATH_ESCAPE',
      EXIT_CLI_ARG_ERROR,
      'Invalid null byte in path',
    );
  }

  const normalizedRoot = path.resolve(bookRoot);
  const candidate = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(normalizedRoot, targetPath);

  if (!isPathInside(normalizedRoot, candidate)) {
    throw new NovelError(
      'PATH_ESCAPE',
      EXIT_CLI_ARG_ERROR,
      `Path "${targetPath}" escapes Book Workspace boundary "${normalizedRoot}"`,
      { bookRoot: normalizedRoot, targetPath },
    );
  }

  // Also guard against symlink escapes when parts of the path exist on disk.
  const realRoot = resolveRealAncestor(normalizedRoot);
  const realCandidate = resolveRealAncestor(candidate);
  if (!isPathInside(realRoot, realCandidate)) {
    throw new NovelError(
      'PATH_ESCAPE',
      EXIT_CLI_ARG_ERROR,
      `Path "${targetPath}" resolves via symlink outside Book Workspace boundary "${realRoot}"`,
      { bookRoot: realRoot, targetPath, resolvedPath: realCandidate },
    );
  }

  return candidate;
}

/**
 * Converts a path inside `bookRoot` to a normalized POSIX-style relative path
 * suitable for deterministic ledger keys (e.g. `outline/book.md`).
 */
export function toBookRelativePath(bookRoot: string, targetPath: string): string {
  const normalizedRoot = path.resolve(bookRoot);
  const safeAbs = resolveWithinBookRoot(normalizedRoot, targetPath);
  return path.relative(normalizedRoot, safeAbs).split(path.sep).join('/');
}

/**
 * Validates that a domain identifier (chapterId, sceneId, foreshadowId, etc.)
 * is non-empty and free of path traversal / separator characters.
 */
export function assertSafeId(id: string, label: string): string {
  const trimmed = id.trim();
  if (
    trimmed.length === 0 ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    trimmed.includes('\0')
  ) {
    throw new NovelError(
      'INVALID_ID',
      EXIT_CLI_ARG_ERROR,
      `Invalid ${label} "${id}": must be a non-empty identifier without path separators`,
      { [label]: id },
    );
  }
  return trimmed;
}
