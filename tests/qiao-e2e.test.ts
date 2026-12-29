import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import {
  serializeMarkdownWithFrontmatter as md,
  sha256File,
  materializeWorkspaceContinuityState,
} from '../src/index.js';
import { cli, fixture, workspace, hashes, put } from './inkos-fixture.js';

const local = process.env.QIAO_WORK ?? fileURLToPath(new URL('../测试/works/桥/', import.meta.url));
const id = 'ch-006';
async function journey(real: boolean) {
  const { work, out, book } = real ? await workspace() : await fixture();
  const original = real ? await hashes(local) : undefined;
  if (real) await fs.cp(local, work, { recursive: true });
  const before = await hashes(work);
  if (original) expect(before).toEqual(original);
  async function ok(p: ReturnType<typeof cli>) {
    const result = await p;
    expect(result.code, JSON.stringify(result.data.error ?? result.data.errors)).toBe(0);
    return result.data;
  }
  const receipt = await ok(cli('import-inkos', work, '--out', out));
  expect(receipt.status).toBe('preserved_pending_reconciliation');
  const migration = (await ok(book('status'))).migration;
  expect(migration).toMatchObject({
    facts: 59,
    hooks: 25,
    unanchoredHooks: 20,
    watermarks: { prose: 5, index: 4, state: 5, manifest: 5, summaries: 5 },
  });
  expect(migration.conflicts.join(' ')).toMatch(/degraded.*manifest/);
  expect(migration.budgetOverages.map((b: { overage: number }) => b.overage)).toEqual([7775, 140]);
  expect(migration.chapters).toHaveLength(5);
  const build = () => book('context', 'build', '--chapter', id);
  expect((await build()).data.error.code).toBe('MIGRATION_PENDING');
  const summaries = JSON.parse(
    await fs.readFile(work + '/source/story/state/chapter_summaries.json', 'utf8'),
  );
  expect(summaries.rows.at(-1).chapter).toBe(5);
  if (real) {
    expect(migration.planning).toMatchObject({ parts: 12, events: 30 });
    const projection = JSON.parse(await fs.readFile(work + '/source/story/state/current_state.json', 'utf8'));
    expect(
      projection.facts.some(
        (f: { sourceChapter: number; object: string }) =>
          f.sourceChapter === 5 && f.object.includes('谁的字都得有人先按上去'),
      ),
    ).toBe(true);
    expect(summaries.rows.at(-1).events).toContain('周德海');
    expect(await fs.readFile(out + '/chapters/ch-005.md', 'utf8')).toContain('先跟我跑一趟');
  }
  const adopt = [
    'reconcile-inkos',
    '--adopt',
    'current',
    '--through-order-key',
    't05',
    '--reason',
    '核对第五章正文、摘要和当前投影，保留索引降级记录，以第五章末为界',
  ];
  expect((await book(...adopt)).code).not.toBe(0);
  await put(
    out + '/canon/axioms/core.md',
    md(
      { id: 'axiom:core', name: '桥', type: 'axiom', pinned: true },
      '陈默只带回二十年经历。判断不能代替资质，口述不能代替签字。每个断言须有当年可查的出处。',
    ),
  );
  await put(out + '/style_guide.md', '用青石镇的物价、称呼和动作写人情。陈默心里三十八，开口十八。');
  expect((await ok(book(...adopt))).status).toBe('ready_to_continue');
  expect((await ok(book('lint'))).ok).toBe(true);
  const eventId = real ? 'V1-E04' : 'V1-E01';
  const storyTime = { era: '2003', day: 6, slot: 1, orderKey: 't06' };
  const scene = {
    id: 'sc-006',
    storyTime,
    eventId,
    pov: '陈默',
    location: '青石镇复印店',
    summary: '周德海让陈默签收复印件，陈默坚持在签名旁注明份数和用途。',
  };
  await put(
    out + '/outline/chapters/ch-006.md',
    md(
      {
        id,
        type: 'chapter',
        title: '只收两张',
        pov: scene.pov,
        hook: '周德海肯不肯给外甥签收？',
        eventIds: [eventId],
        scenes: [scene],
      },
      '承接第五章上车，区分签收与签字担责。',
    ),
  );
  const initial = await ok(build());
  expect(initial.pack.outline.events.map((e: { id: string }) => e.id)).toEqual([eventId]);
  expect(initial.pack.styleGuide).toContain('青石镇');
  expect(initial.pack.continuitySlice.inkos.facts.length).toBeGreaterThan(0);
  const file = out + '/chapters/ch-006.md';
  const prose = await fs.readFile(new URL('./fixtures/qiao-ch006.md', import.meta.url), 'utf8');
  const quote = '陈默在自己的名字前面添了七个字，收到复印件两张。';
  const publish = async (digest: string, round: string, evidence: string) => {
    const delta = out + '/delta.json';
    await put(delta, {
      chapterId: id,
      summary: '陈默签收两张复印件，没有替父亲担责。',
      sceneDeltas: [
        {
          sceneId: scene.id,
          eventId,
          storyTime,
          pov: scene.pov,
          mutations: [{ type: 'world.fact', key: 'receipt', value: 2, evidenceQuote: evidence }],
          readSet: [],
        },
      ],
    });
    const staged = await ok(
      book('stage', 'submit', '--chapter', id, '--file', delta, '--dependency-digest', digest),
    );
    expect((await ok(book('lint', '--chapter', id))).ok).toBe(true);
    await ok(book('context', 'expand-prose', '--chapter', id));
    const f = await ok(
      book(
        'review',
        'record',
        '--chapter',
        id,
        '--round',
        round,
        '--dimension',
        'delta',
        '--severity',
        'info',
        '--message',
        '仅确认签收数量',
        '--quote',
        evidence,
      ),
    );
    expect(f.excerpt).toBe(evidence);
    const report = await ok(
      book('review', 'finalize', '--chapter', id, '--round', round, '--complete', 'consistency,reader,delta'),
    );
    expect(report.dependencyDigest).toBe(digest);
    expect(report.deltaHash).toBe(await sha256File(out + '/' + staged.stagingPath));
    expect(report.verdict).toBe('pass');
    expect(report.findings.map((x: { id: string }) => x.id)).toEqual([f.id]);
    await ok(book('gate', 'approve', '--target', id, '--review-id', report.id, '--actor', '测试作者'));
    const committed = await ok(book('stage', 'commit', '--chapter', id));
    expect(committed.contentHash).toBe(await sha256File(file));
    expect(committed.contentHash).toBe(report.contentHash);
    return committed.contentHash;
  };
  await put(file, prose);
  const first = await publish(initial.dependencyDigest, '1', quote);
  const bytes = Buffer.from(prose);
  const start = bytes.indexOf(quote),
    end = start + Buffer.byteLength(quote);
  expect(start).toBeGreaterThan(0);
  const lock = await ok(
    book(
      'edit-permission',
      'lock',
      '--chapter',
      id,
      '--baseline-hash',
      first,
      '--ranges',
      JSON.stringify([[start, end]]),
      '--actor',
      '测试作者',
      '--reason',
      '细化签收动作',
    ),
  );
  const pack = await ok(build());
  const text = '陈默把笔尖挪到名字前头，一笔一画补上了“收到复印件两张”。';
  const revised = Buffer.concat([bytes.subarray(0, start), Buffer.from(text), bytes.subarray(end)]);
  await fs.writeFile(lock.candidatePath, revised);
  await ok(
    book(
      'edit-permission',
      'verify',
      '--chapter',
      id,
      '--replacements',
      JSON.stringify([{ start, end, text }]),
    ),
  );
  expect(await sha256File(file)).toBe(first);
  expect(await publish(pack.dependencyDigest, '2', text)).not.toBe(first);
  expect(await fs.readFile(file)).toEqual(revised);
  expect(await fs.readFile(lock.baselinePath)).toEqual(bytes);
  expect((await book('edit-permission', 'verify', '--chapter', id)).code).toBe(4);
  const latest = await materializeWorkspaceContinuityState(out);
  expect(latest.inkos?.facts).toHaveLength(59);
  expect(latest.inkos?.hooks).toHaveLength(25);
  expect(latest.worldFacts.receipt).toBe(2);
  expect((await materializeWorkspaceContinuityState(out, { asOfOrderKey: 't05' })).worldFacts).toEqual({});
  for (const chapter of migration.chapters) {
    const sourceHash = before['source/' + chapter.source];
    expect(chapter.sourceHash).toBe(sourceHash);
    expect(chapter.targetHash).toBe(sourceHash);
    expect(await sha256File(out + '/' + chapter.target)).toBe(sourceHash);
  }
  expect(await hashes(work)).toEqual(before);
  if (original) expect(await hashes(local)).toEqual(original);
}
it(
  'runs the portable five-chapter InkOS fixture through publication and byte revision',
  () => journey(false),
  30000,
);
it.runIf(process.env.QIAO_WORK !== undefined || existsSync(local))(
  'accepts the unmodified five-chapter 《桥》 work through two Chapter 6 commits',
  () => journey(true),
  30000,
);
