import { expect, it } from 'vitest';
import fs from 'node:fs/promises';
import { materializeWorkspaceContinuityState, serializeMarkdownWithFrontmatter as md } from '../src/index.js';
import { cli, fixture, hashes, put } from './inkos-fixture.js';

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
  for (const args of [
    ['stage', 'submit', '--file', out + '/delta.json', '--chapter', 'ch-006'],
    ['lint', '--chapter', 'ch-006'],
    ['review', 'finalize', '--chapter', 'ch-006', '--complete', 'consistency,reader,delta'],
    ['gate', 'approve', '--target', 'ch-006'],
    ['stage', 'commit', '--chapter', 'ch-006'],
  ]) {
    const r = await book(...args);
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
