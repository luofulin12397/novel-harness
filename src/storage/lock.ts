import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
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
  pidScope?: string;
  acquiredAt: string;
}

const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_STALE_MS = 30_000;
const DEFAULT_RETRY_INTERVAL_MS = 50;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// 同名容器未必共享 PID 空间。无法确认当前命名空间时，保留旧锁等待人工核对。
async function localPidScope(): Promise<string | undefined> {
  if (process.platform !== 'linux') return process.platform;
  try {
    const boot = await fs.readFile('/proc/sys/kernel/random/boot_id', 'utf8');
    const namespace = await fs.readlink('/proc/self/ns/pid');
    return `linux:${boot.trim()}:${namespace}`;
  } catch {
    return undefined;
  }
}

async function recoverAbandonedLock(lockPath: string, staleMs: number, pidScope?: string): Promise<boolean> {
  if (!pidScope) return false;
  try {
    if (Date.now() - (await fs.stat(lockPath)).mtimeMs < staleMs) return false;
    const raw = await fs.readFile(lockPath, 'utf8');
    const owner = JSON.parse(raw) as LockPayload;
    if (owner.hostname !== os.hostname() || owner.pidScope !== pidScope ||
        !Number.isSafeInteger(owner.pid) || owner.pid <= 0 ||
        typeof owner.token !== 'string' || !/^[a-f0-9]{24}$/.test(owner.token)) return false;

    // 时间只决定何时检查。只有明确得知进程不存在，才允许回收。
    try {
      process.kill(owner.pid, 0);
      return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return false;
    }

    // 同一代锁只允许一个进程回收。拿到回收权后重读，避免删掉其他进程刚取得的新锁。
    const guard = `${lockPath}.recover-${owner.token}`;
    await fs.mkdir(guard);
    try {
      if (await fs.readFile(lockPath, 'utf8') !== raw) return false;
      await fs.unlink(lockPath);
      return true;
    } finally {
      await fs.rmdir(guard);
    }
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
    pidScope: await localPidScope(),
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

      if (await recoverAbandonedLock(lockPath, staleMs, payload.pidScope)) continue;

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
