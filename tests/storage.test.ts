import fs from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  EXIT_CLI_ARG_ERROR,
  EXIT_SYSTEM_ERROR,
  NovelError,
  acquireWorkspaceLock,
  appendJsonl,
  atomicWriteFile,
  atomicWriteJson,
  parseMarkdownWithFrontmatter,
  readJsonFile,
  readJsonl,
  resolveWithinBookRoot,
  serializeMarkdownWithFrontmatter,
  sha256File,
  sha256String,
  toBookRelativePath,
  withWorkspaceLock,
} from '../src/index.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix = 'novel-test-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('path-guard', () => {
  it('resolves paths inside book root and normalizes relative paths', async () => {
    const root = await makeTempDir();
    const resolved = resolveWithinBookRoot(root, 'outline/book.md');
    expect(resolved).toBe(path.join(root, 'outline', 'book.md'));
    expect(toBookRelativePath(root, resolved)).toBe('outline/book.md');
  });

  it('rejects relative traversal escaping book root with exit code 2', async () => {
    const root = await makeTempDir();
    expect(() => resolveWithinBookRoot(root, '../outside.md')).toThrowError(NovelError);
    try {
      resolveWithinBookRoot(root, '../outside.md');
    } catch (err) {
      expect(err).toBeInstanceOf(NovelError);
      expect((err as NovelError).code).toBe('PATH_ESCAPE');
      expect((err as NovelError).exitCode).toBe(EXIT_CLI_ARG_ERROR);
    }
  });

  it('rejects absolute paths outside book root and null bytes', async () => {
    const root = await makeTempDir();
    expect(() => resolveWithinBookRoot(root, '/etc/passwd')).toThrowError(NovelError);
    expect(() => resolveWithinBookRoot(root, 'outline/\0evil.md')).toThrowError(NovelError);
  });

  it('rejects symlinks pointing outside book root', async () => {
    const root = await makeTempDir('novel-root-');
    const outside = await makeTempDir('novel-outside-');
    const outsideFile = path.join(outside, 'secret.txt');
    await fs.writeFile(outsideFile, 'secret', 'utf8');

    const linkPath = path.join(root, 'escape-link.txt');
    await fs.symlink(outsideFile, linkPath);

    expect(() => resolveWithinBookRoot(root, 'escape-link.txt')).toThrowError(NovelError);
  });
});

describe('atomic-fs & hashing', () => {
  it('atomically writes files without leaving temp artifacts and hashes accurately', async () => {
    const root = await makeTempDir();
    const target = path.join(root, 'nested', 'ledger.json');
    await atomicWriteJson(target, { ok: true, count: 3 });

    const entries = await fs.readdir(path.join(root, 'nested'));
    expect(entries).toEqual(['ledger.json']);

    const schema = z.object({ ok: z.boolean(), count: z.number() });
    const loaded = await readJsonFile(target, schema);
    expect(loaded).toEqual({ ok: true, count: 3 });

    const raw = await fs.readFile(target, 'utf8');
    expect(await sha256File(target)).toBe(sha256String(raw));
  });

  it('overwrites existing files atomically', async () => {
    const root = await makeTempDir();
    const target = path.join(root, 'data.txt');
    await atomicWriteFile(target, 'v1');
    await atomicWriteFile(target, 'v2');
    expect(await fs.readFile(target, 'utf8')).toBe('v2');
  });
});

describe('workspace lock', () => {
  it('blocks concurrent acquisition until timeout and releases cleanly', async () => {
    const root = await makeTempDir();
    const lock1 = await acquireWorkspaceLock(root, { timeoutMs: 200 });

    await expect(
      acquireWorkspaceLock(root, { timeoutMs: 120, retryIntervalMs: 20 }),
    ).rejects.toMatchObject({
      code: 'LOCK_TIMEOUT',
      exitCode: EXIT_SYSTEM_ERROR,
    });

    await lock1.release();

    const result = await withWorkspaceLock(root, async () => 'acquired');
    expect(result).toBe('acquired');
  });

  it('does not evict a live writer even after the stale threshold', async () => {
    const root = await makeTempDir();
    const owner = await acquireWorkspaceLock(root);
    const past = new Date(Date.now() - 60_000);
    await fs.utimes(owner.lockPath, past, past);
    try {
      await expect(acquireWorkspaceLock(root, { timeoutMs: 0 })).rejects.toMatchObject({ code: 'LOCK_TIMEOUT' });
      expect(JSON.parse(await fs.readFile(owner.lockPath, 'utf8')).token).toBe(owner.token);
    } finally {
      await owner.release();
    }
  });

  it('keeps foreign, incomplete and unidentifiable locks intact', async () => {
    const root = await makeTempDir();
    const { lockPath } = await acquireWorkspaceLock(root);
    const data = JSON.parse(await fs.readFile(lockPath, 'utf8'));
    const child = spawnSync(process.execPath, ['-e', '']);
    expect(child.status).toBe(0);
    for (const raw of [
      '', '{"token":"stale"}\n',
      JSON.stringify({ ...data, pid: child.pid, hostname: 'other-' + os.hostname() }),
      JSON.stringify({ ...data, pid: child.pid, pidScope: 'different-namespace' }),
    ]) {
      await fs.writeFile(lockPath, raw);
      await expect(acquireWorkspaceLock(root, { staleMs: 0, timeoutMs: 0 })).rejects.toMatchObject({ code: 'LOCK_TIMEOUT' });
      expect(await fs.readFile(lockPath, 'utf8')).toBe(raw);
    }
  });

  it('recovers from stale lock files only once when the local owner has exited', async () => {
    const root = await makeTempDir();
    const former = await acquireWorkspaceLock(root);
    const { lockPath } = former;
    const data = JSON.parse(await fs.readFile(lockPath, 'utf8'));
    const child = spawnSync(process.execPath, ['-e', '']);
    expect(child.status).toBe(0);
    await fs.writeFile(lockPath, JSON.stringify({ ...data, pid: child.pid }));

    const past = new Date(Date.now() - 60_000);
    await fs.utimes(lockPath, past, past);

    const contenders = await Promise.allSettled(Array.from({ length: 5 }, () =>
      acquireWorkspaceLock(root, { staleMs: 1000, timeoutMs: 200, retryIntervalMs: 10 })));
    const owners = contenders.filter(r => r.status === 'fulfilled');
    expect(owners).toHaveLength(1);
    for (const r of contenders) {
      if (r.status === 'rejected') expect(r.reason.code).toBe('LOCK_TIMEOUT');
    }
    await former.release();
    expect(JSON.parse(await fs.readFile(lockPath, 'utf8')).token).toBe(owners[0]!.value.token);
    await owners[0]!.value.release();
    expect(await withWorkspaceLock(root, async () => 'recovered')).toBe('recovered');
  });
});

describe('jsonl & markdown helpers', () => {
  it('appends and reads validated JSONL records', async () => {
    const root = await makeTempDir();
    const file = path.join(root, 'events.jsonl');
    const ItemSchema = z.object({ id: z.number(), name: z.string() });

    expect(await readJsonl(file, ItemSchema)).toEqual([]);

    await appendJsonl(file, { id: 1, name: 'first' }, ItemSchema);
    await appendJsonl(file, { id: 2, name: 'second' }, ItemSchema);

    expect(await readJsonl(file, ItemSchema)).toEqual([
      { id: 1, name: 'first' },
      { id: 2, name: 'second' },
    ]);
  });

  it('parses and serializes Markdown with YAML frontmatter', () => {
    const schema = z.object({ id: z.string(), title: z.string() });
    const md = serializeMarkdownWithFrontmatter(
      { id: 'book', title: 'Midnight Harbor' },
      '# Midnight Harbor\n\nBody text.\n',
    );
    const parsed = parseMarkdownWithFrontmatter(md, schema);
    expect(parsed.hasFrontmatter).toBe(true);
    expect(parsed.frontmatter).toEqual({ id: 'book', title: 'Midnight Harbor' });
    expect(parsed.body).toContain('# Midnight Harbor');
  });
});
