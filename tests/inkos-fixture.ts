import { afterEach } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { runCli } from '../src/index.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

export async function cli(...args: string[]) {
  let output = '';
  const code = await runCli(['node', 'novel', '--json', ...args], {
    stdout: (s) => {
      output += s;
    },
    stderr: (s) => {
      output += s;
    },
  });
  return { code, data: JSON.parse(output) };
}

export async function put(file: string, value: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, typeof value === 'string' ? value : JSON.stringify(value));
}

export async function hashes(root: string) {
  const files: Record<string, string> = {};
  for (const name of await fs.readdir(root, { recursive: true })) {
    const file = path.join(root, name);
    if ((await fs.lstat(file)).isFile())
      files[name.split(path.sep).join('/')] = createHash('sha256')
        .update(await fs.readFile(file))
        .digest('hex');
  }
  return files;
}

export async function workspace() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inkos-'));
  dirs.push(dir);
  const work = dir + '/桥',
    src = work + '/source',
    out = dir + '/book';
  return { dir, work, src, out, book: (...args: string[]) => cli('--book', out, ...args) };
}

export async function fixture(n = 5) {
  const temp = await workspace();
  const { work, src } = temp;
  await put(work + '/work.json', { title: '桥' });
  await put(src + '/book.json', { title: '桥', targetChapters: 1200, chapterWordCount: 3000 });
  const index = Array.from({ length: n }, (_, i) => ({
    number: i + 1,
    title: '桥：' + (i + 1),
    observations: [{ code: 'A1' }],
    pendingStateProjection:
      i === 4
        ? { status: 'degraded', lastAppliedChapter: 4, code: 'STATE_PROJECTION_UNRESOLVED' }
        : undefined,
  }));
  await put(src + '/chapters/index.json', index);
  for (const row of index)
    await put(
      src + '/chapters/000' + row.number + '_' + row.title + '.md',
      '# ' + row.title + '\r\n“原稿！”\r\n',
    );
  const story = src + '/story/';
  await put(story + 'state/manifest.json', { lastAppliedChapter: n });
  await put(story + 'state/chapter_summaries.json', {
    rows: index.map((r) => ({ chapter: r.number, events: r.title })),
  });
  await put(story + 'state/current_state.json', {
    chapter: n,
    facts: Array.from({ length: 59 }, (_, i) => ({
      subject: '陈默',
      predicate: '判断' + i,
      object: '工友说，陈默推知',
      sourceChapter: n,
      validFromChapter: n,
      validUntilChapter: null,
    })),
  });
  await put(story + 'state/hooks.json', {
    hooks: Array.from({ length: 25 }, (_, i) => ({
      hookId: 'H' + i,
      startChapter: i < 20 ? 0 : 1,
      status: i ? 'open' : 'deferred',
      expectedPayoff: '卷九',
    })),
  });
  await put(
    story + 'worldview.md',
    '## Core Axioms\n\n' + '鲸'.repeat(n === 5 ? 9275 : 10) + '\n## Extended Worldbuilding\n## 地理\n桥头',
  );
  await put(story + 'style_guide.md', '🐋'.repeat(n === 5 ? 1340 : 10));
  await put(story + 'book_rules.json', { version: 2 });
  await put(story + 'book_rules.md', '规则');
  await put(story + 'prewriting/state.json', { status: 'finalized', reason: '历史核准' });
  await put(story + 'outline/volume_map.md', '## 第1卷 · 桥\n- **弹性章数预算**：95–105 章\n## 第2卷 · 河');
  await put(story + 'outline/volume-01.md', '## V1-E01 · 桥头\n- **建议章幅**：1-3\n- **关键转折**：回头');
  await put(story + 'roles/主要角色/陈默.md', '# 陈默');
  for (const rel of [
    'chapters/.versions/0001_old.md',
    'story/.backup-x/worldview.md',
    'story/memory.db-wal',
    'story/runtime/bad.json',
  ])
    await put(src + '/' + rel, 'ignored');
  return temp;
}
