import { afterEach, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import {
  runCli,
  materializeWorkspaceContinuityState,
  serializeMarkdownWithFrontmatter as md,
} from '../src/index.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

async function cli(...args: string[]) {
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

async function put(file: string, value: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, typeof value === 'string' ? value : JSON.stringify(value));
}

async function hashes(root: string) {
  const files: Record<string, string> = {};
  for (const name of await fs.readdir(root, { recursive: true })) {
    const file = path.join(root, name);
    if ((await fs.lstat(file)).isFile())
      files[name] = createHash('sha256')
        .update(await fs.readFile(file))
        .digest('hex');
  }
  return files;
}

async function fixture(n = 5) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inkos-'));
  dirs.push(dir);
  const work = dir + '/桥',
    src = work + '/source',
    out = dir + '/book';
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
  return { dir, work, src, out, book: (...args: string[]) => cli('--book', out, ...args) };
}

it('preserves both projections, raw receipts, attribution and budget diagnostics until explicit adoption', async () => {
  const { work, out, book } = await fixture();
  const before = await hashes(work);
  const result = await cli('import-inkos', work, '--out', out);
  expect(result.code, JSON.stringify(result.data)).toBe(0);
  expect(await hashes(work)).toEqual(before);
  const m = (await book('status')).data.migration;
  expect(m).toMatchObject({
    status: 'preserved_pending_reconciliation',
    facts: 59,
    hooks: 25,
    unanchoredHooks: 20,
    watermarks: { prose: 5, index: 4, manifest: 5, state: 5, summaries: 5 },
  });
  expect(m.conflicts.join(' ')).toMatch(/chapters\/index.json.*degraded.*story\/state\/manifest.json/);
  expect(m.coverageGaps).toEqual(expect.arrayContaining(['Scene', 'evidence_quote', 'Read-Set']));
  expect(m.sources['work.json']).toBe(before['work.json']);
  expect(m.budgetOverages.map((b: { overage: number }) => b.overage)).toEqual([7775, 140]);
  expect(m.chapters[4].targetHash).toBe(before['source/chapters/0005_桥：5.md']);
  expect((await hashes(out))['chapters/ch-005.md']).toBe(m.chapters[4].targetHash);
  expect(Object.keys(m.sources)).toEqual(
    expect.arrayContaining(['story/book_rules.json', 'story/book_rules.md']),
  );
  expect(Object.keys(m.sources).join('|')).not.toMatch(/backup|versions|memory.db|runtime/);
  expect((await book('lint')).code).toBe(3);
  expect((await book('context', 'build', '--chapter', 'ch-006')).data.error.code).toBe('MIGRATION_PENDING');
  const adopt = [
    'reconcile-inkos',
    '--adopt',
    'current',
    '--reason',
    '已核对第五章',
    '--through-order-key',
    't05',
  ];
  expect((await book(...adopt)).code).not.toBe(0);
  await put(out + '/canon/axioms/core.md', '---\nid: axiom:core\ntype: axiom\nname: 核心\n---\n不改历史');
  await put(out + '/style_guide.md', '简洁');
  expect((await book('lint')).code).toBe(3);
  expect((await book(...adopt)).data.status).toBe('ready_to_continue');
  expect((await book('lint')).code).toBe(0);
  const storyTime = { era: 'bridge', day: 6, slot: 1, orderKey: 't06' };
  const scene = { id: 'sc-006', eventId: 'V1-E01', storyTime, pov: '陈默', location: '桥头' };
  await put(
    out + '/outline/chapters/ch-006.md',
    md(
      {
        id: 'ch-006',
        type: 'chapter',
        title: '河',
        eventIds: ['V1-E01'],
        pov: '陈默',
        hook: '谁？',
        scenes: [scene],
      },
      '',
    ),
  );
  const built = await book('context', 'build', '--chapter', 'ch-006');
  expect(built.code, JSON.stringify(built.data.error)).toBe(0);
  const pack = built.data.pack;
  const latestBefore = JSON.parse(await fs.readFile(out + '/.novel/state/materialized/latest.json', 'utf8'));
  expect(latestBefore.inkos.facts).toHaveLength(59);
  expect(pack.outline.events[0].suggestedChapters).toBe('1-3');
  expect(pack.continuitySlice.inkos.facts).toHaveLength(59);
  expect(pack.continuitySlice.worldFacts).toEqual({});
  expect(pack.continuitySlice.inkos.hooks).toHaveLength(25);
  expect((await materializeWorkspaceContinuityState(out, { asOfOrderKey: 't04' })).inkos).toBeUndefined();
  const tight = await book('context', 'build', '--chapter', 'ch-006', '--budget', '1800');
  expect(tight.code).toBe(0);
  expect(tight.data.trimmedSections.some((s: string) => s.startsWith('continuitySlice.inkos'))).toBe(true);
  await put(out + '/chapters/ch-006.md', '他在桥头回望。'.repeat(500));
  await put(out + '/delta.json', {
    chapterId: 'ch-006',
    summary: '回望',
    sceneDeltas: [
      {
        sceneId: scene.id,
        storyTime,
        pov: scene.pov,
        eventId: scene.eventId,
        mutations: [
          { type: 'world.fact', key: 'bridge', value: '第六章新事实', evidenceQuote: '他在桥头回望。' },
        ],
        readSet: [],
      },
    ],
  });
  await put(out + '/review.json', {
    chapterId: 'ch-006',
    passed: true,
    deltaAuditPassed: true,
    critics: [{ critic: 'reader', passed: true, issues: [] }],
  });
  for (const args of [
    ['stage', 'submit', '--file', out + '/delta.json'],
    ['lint'],
    ['stage', 'commit', '--critic-report', out + '/review.json'],
  ]) {
    const r = await book(...args, '--chapter', 'ch-006');
    expect(r.code, JSON.stringify(r.data)).toBe(0);
  }
  const latest = JSON.parse(await fs.readFile(out + '/.novel/state/materialized/latest.json', 'utf8'));
  expect(latest.inkos.facts[0].object).toContain('工友说');
  expect(latest.inkos.hooks).toHaveLength(25);
  expect(latest.worldFacts.bridge).toBe('第六章新事实');
  const historical = await materializeWorkspaceContinuityState(out, { asOfOrderKey: 't05' });
  expect(historical.inkos?.facts).toHaveLength(59);
  expect(historical.worldFacts).toEqual({});
  expect((await book('status')).data.migration.adoption).toMatchObject({
    baseline: 'current',
    reason: '已核对第五章',
    throughOrderKey: 't05',
  });
  expect((await book(...adopt)).code).not.toBe(0);
  const flashback = { ...scene, id: 'sc-007', storyTime: { ...storyTime, orderKey: 't03' } };
  await put(
    out + '/outline/chapters/ch-007.md',
    md(
      {
        id: 'ch-007',
        type: 'chapter',
        title: '回忆',
        eventIds: [scene.eventId],
        hook: '谁',
        pov: scene.pov,
        scenes: [flashback],
      },
      '',
    ),
  );
  const past = await book('context', 'build', '--chapter', 'ch-007');
  expect(past.code).toBe(0);
  expect(past.data.pack.continuitySlice.inkos).toBeUndefined();
  expect((await materializeWorkspaceContinuityState(out)).inkos?.facts).toHaveLength(59);
  await fs.appendFile(out + '/chapters/ch-005.md', '改');
  expect(
    (await book('status')).data.dirty.some((d: { file: string }) => d.file === 'chapters/ch-005.md'),
  ).toBe(true);
});

it('accepts a clean direct four-chapter source and refuses repeat imports', async () => {
  const { src, out, book } = await fixture(4);
  const args = ['import-inkos', src, '--out', out];
  expect((await cli(...args)).data.status).toBe('ready_to_continue');
  expect((await book('lint')).code).toBe(0);
  expect((await book('status')).data.migration.planning).toMatchObject({ parts: 2, events: 1, roles: 1 });
  expect((await book('status')).data.gates.book.status).toBe('draft');
  expect(await fs.readFile(out + '/.novel/foreshadow/events.jsonl', 'utf8')).toBe('');
  expect((await materializeWorkspaceContinuityState(out, { asOfOrderKey: 'past' })).inkos).toBeUndefined();
  const before = await hashes(out);
  expect((await cli(...args)).data.status).toBe('not_published');
  expect(await hashes(out)).toEqual(before);
});

it('rejects overlap, symlinks, occupied targets and ambiguous candidates without writes', async () => {
  const { dir, src, work, out } = await fixture();
  await fs.symlink(work, dir + '/alias');
  await fs.symlink(dir + '/missing', out);
  const before = await hashes(work);
  for (const dest of [src + '/nested', work + '/..copy', dir + '/alias/book', work + '/sibling', out, dir]) {
    expect((await cli('import-inkos', src, '--out', dest)).data.status).toBe('not_published');
  }
  expect(await hashes(work)).toEqual(before);
  await put(work + '/book.json', { title: 'two' });
  expect((await cli('import-inkos', work, '--out', dir + '/other')).data.status).toBe('not_published');
});

it('cleans interrupted builds when the source changes before publication', async () => {
  const { dir, work, src, out } = await fixture();
  const controller = new AbortController();
  const watch = fs.watch(dir, { signal: controller.signal });
  const change = (async () => {
    for await (const e of watch) {
      if (e.filename?.includes('.tmp-')) {
        await put(src + '/story/book_rules.md', '外部修改');
        return;
      }
    }
  })();
  try {
    const result = await cli('import-inkos', work, '--out', out);
    expect(result.data.status).toBe('not_published');
    expect(result.data.error.code).toBe('SOURCE_CHANGED');
    await change;
    expect(await fs.readdir(dir)).toEqual(['桥']);
  } finally {
    controller.abort();
    await change.catch(() => undefined);
  }
});

it('rejects linked assets, duplicate roles, chapter gaps and title conflicts before publication', async () => {
  const { dir, src, out } = await fixture(4);
  const run = () => cli('import-inkos', src, '--out', out);
  const role = src + '/story/roles/次要角色/陈默.md';
  await put(role, '# 陈默');
  expect((await run()).data.error.code).toBe('DUPLICATE_ROLE');
  await fs.unlink(role);
  await fs.symlink(src + '/story/book_rules.md', role);
  expect((await run()).data.status).toBe('not_published');
  await fs.unlink(role);
  const ch = src + '/chapters/0004_桥：4.md';
  await fs.rename(ch, src + '/chapters/0004_不符.md');
  expect((await run()).data.error.code).toBe('INDEX_MISMATCH');
  await fs.unlink(src + '/chapters/0004_不符.md');
  expect((await run()).data.error.code).toBe('CHAPTER_GAP');
  expect(await fs.readdir(dir)).toEqual(['桥']);
});

it('retains strict Scene/Sequel validation for new events after import', async () => {
  const { src, out, book } = await fixture(4);
  expect((await cli('import-inkos', src, '--out', out)).code).toBe(0);
  await put(
    out + '/outline/events/new.md',
    md(
      {
        id: 'new',
        type: 'event',
        title: '新事件',
        partId: 'part-01',
        preconditions: [],
        postconditions: [],
      },
      '',
    ),
  );
  expect((await book('lint')).code).toBe(3);
});
