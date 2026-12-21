import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EXIT_SYSTEM_ERROR, NovelError } from '../errors.js';
import { resolveWithinBookRoot } from './path-guard.js';

export interface WorkspaceLockOptions {
  timeoutMs?: number;
  staleMs?: number;
  retryIntervalMs?: number;
}

export interface WorkspaceLock {
  lockPath: string;
  token: string;
  release(): Promise<void>;
}

interface LockPayload {
  token: string;
  pid: number;
  hostname: string;
  acquiredAt: string;
}

const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_STALE_MS = 30_000;
const DEFAULT_RETRY_INTERVAL_MS = 50;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function isLockStale(lockPath: string, staleMs: number): Promise<boolean> {
  try {
    const stat = await fs.stat(lockPath);
    const ageMs = Date.now() - stat.mtimeMs;
    return ageMs >= staleMs;
  } catch {
    return false;
  }
}

export async function acquireWorkspaceLock(
  bookRoot: string,
  options: WorkspaceLockOptions = {},
): Promise<WorkspaceLock> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS;
  const retryIntervalMs = options.retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS;

  const novelDir = resolveWithinBookRoot(bookRoot, '.novel');
  const lockPath = resolveWithinBookRoot(bookRoot, '.novel/.lock');
  await fs.mkdir(novelDir, { recursive: true });

  const token = crypto.randomBytes(12).toString('hex');
  const payload: LockPayload = {
    token,
    pid: process.pid,
    hostname: os.hostname(),
    acquiredAt: new Date().toISOString(),
  };
  const body = `${JSON.stringify(payload)}\n`;

  const deadline = Date.now() + timeoutMs;

  while (true) {
    try {
      const handle = await fs.open(lockPath, 'wx', 0o600);
      try {
        await handle.writeFile(body, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }

      let released = false;
      return {
        lockPath,
        token,
        async release(): Promise<void> {
          if (released) return;
          released = true;
          try {
            const raw = await fs.readFile(lockPath, 'utf8');
            const current = JSON.parse(raw) as Partial<LockPayload>;
            if (current.token === token) {
              await fs.unlink(lockPath);
            }
          } catch {
            // Lock already removed or unreadable; nothing left to release.
          }
        },
      };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') {
        throw new NovelError(
          'LOCK_ERROR',
          EXIT_SYSTEM_ERROR,
          `Failed to acquire workspace lock at "${lockPath}": ${(err as Error).message}`,
        );
      }

      if (await isLockStale(lockPath, staleMs)) {
        try {
          await fs.unlink(lockPath);
          continue;
        } catch {
          // Another process may have already removed or replaced it; retry.
        }
      }

      if (Date.now() >= deadline) {
        throw new NovelError(
          'LOCK_TIMEOUT',
          EXIT_SYSTEM_ERROR,
          `Timed out after ${timeoutMs}ms waiting for Book Workspace lock at "${lockPath}"`,
          { lockPath, timeoutMs },
        );
      }

      await sleep(retryIntervalMs);
    }
  }
}

export async function withWorkspaceLock<T>(
  bookRoot: string,
  fn: () => Promise<T>,
  options?: WorkspaceLockOptions,
): Promise<T> {
  const lock = await acquireWorkspaceLock(bookRoot, options);
  try {
    return await fn();
  } finally {
    await lock.release();
  }
}
