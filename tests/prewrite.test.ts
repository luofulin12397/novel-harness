import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { afterEach, it, expect } from 'vitest';
import { initBookWorkspace, serializeMarkdownWithFrontmatter as md } from '../src/index.js';
import { invoke, signOff } from './review-helper.js';
import { authorizeRevision } from './edit-helper.js';

const roots: string[] = [];
afterEach(async () => {
  for (const r of roots.splice(0)) await fs.rm(r, { recursive: true, force: true });
});
const id = 'ch-001';
const p1 = 'part-01',
  p2 = 'part-02';
const ok = async (p: ReturnType<typeof invoke>) => {
  const r = await p;
  expect(r.code, JSON.stringify(r.data)).toBe(0);
  return r.data;
};
async function setup() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pw-'));
  roots.push(root);
  await initBookWorkspace({ bookRoot: root, title: 'book' });
  const cli = (...args: string[]) => invoke(root, ...args);
  const pw = (...args: string[]) => cli('prewrite', ...args);
  const write = (file: string, data: object) => fs.writeFile(root + '/outline/' + file + '.md', md(data, ''));
  await fs.appendFile(root + '/book.yaml', '\ntargetChapters: 100\n');
  await write('book', { id: 'book', type: 'book', title: 'book', parts: [p1, p2] });
  const events = Array.from({ length: 30 }, (_, i) => 'ev-' + (i + 1));
  const part = (id: string, events: string[], max = 1) =>
    write('parts/' + id, {
      type: 'part',
      id,
      title: id,
      arcGoal: id === p1 ? '开场' : '未来秘密',
      climax: '终',
      minChapters: 1,
      maxChapters: max,
      events,
    });
  const event = (id: string, partId: string) =>
    write('events/' + id, {
      type: 'event',
      id,
      partId,
      title: id,
      preconditions: [],
      postconditions: [],
      scene: { goal: 'a', conflict: 'b', outcome: 'c' },
      sequel: { reaction: 'a', dilemma: 'b', decision: 'c' },
    });
  await part(p1, events);
  await part(p2, []);
  for (const e of events) await event(e, p1);
  const storyTime = { era: 'now', day: 1, slot: 1, orderKey: 't1' };
  const chapter = (eventId: string) =>
    write('chapters/' + id, {
      id,
      type: 'chapter',
      title: id,
      eventIds: [eventId],
      pov: 'lin',
      hook: 'hook',
      scenes: [{ id: 's1', location: 'pier', pov: 'lin', storyTime, eventId }],
    });
  await chapter('ev-30');
  await fs.writeFile(root + '/chapters/' + id + '.md', '桥'.repeat(2600));
  const submit = async (done = true) => {
    await fs.writeFile(
      root + '/delta.json',
      JSON.stringify({
        chapterId: id,
        summary: '桥上',
        completedEventIds: done ? ['ev-30'] : [],
        sceneDeltas: [
          {
            sceneId: 's1',
            storyTime,
            eventId: 'ev-30',
            mutations: [{ type: 'world.fact', key: 'bridge', value: true, evidenceQuote: '桥' }],
          },
        ],
      }),
    );
    return cli('stage', 'submit', '--chapter', id, '--file', root + '/delta.json');
  };
  const commit = () => cli('stage', 'commit', '--chapter', id);
  const build = () => cli('context', 'build', '--chapter', id);
  const record = (stage: string, ...args: string[]) =>
    pw('record-stage', '--stage', stage, ...(stage < 'L3' ? ['--file', stage + '.md'] : []), ...args);
  const approve = (stage: string, ...args: string[]) =>
    pw('approve', '--stage', stage, '--actor', 'author', ...args);
  for (let i = 0; i < 3; i++) await fs.writeFile(root + '/L' + i + '.md', '计划' + i);
  await ok(pw('init'));
  const advance = async (n = 5) => {
    for (let i = 0; i < n; i++) {
      const s = 'L' + i;
      await ok(record(s));
      await ok(approve(s));
    }
  };
  return { root, cli, pw, record, approve, advance, build, submit, commit, part, event, chapter };
}
it('binds approvals to ordered versions, blocks generic approval and audits an explicit quality override', async () => {
  const { root, cli, pw, record, approve, build } = await setup();
  expect((await ok(pw('status'))).gates['prewrite:L0'].status).toBe('draft');
  expect((await build()).code).toBe(4);
  expect((await record('L1')).code).toBe(4);
  await ok(record('L0', '--verdict', 'revise'));
  expect((await approve('L0')).code).toBe(4);
  expect((await record('L0')).code).toBe(4);
  expect((await cli('gate', 'approve', '--target', 'prewrite:L0')).code).not.toBe(0);
  expect((await approve('L0', '--override')).code).not.toBe(0);
  await ok(approve('L0', '--override', '--reason', '保留悬念'));
  await ok(record('L1'));
  await ok(approve('L1'));
  expect((await ok(cli('status'))).gates['prewrite:L0'].prewrite.reason).toBe('保留悬念');
  await ok(record('L0'));
  await ok(approve('L0'));
  expect((await ok(pw('status'))).gates['prewrite:L1'].status).toBe('stale');
  expect(await fs.readFile(root + '/L1.md', 'utf8')).toBe('计划1');
});
it('validates L3 budgets, warns for implausible targets, and refuses a stale override', async () => {
  const { root, advance, record, approve } = await setup();
  await advance(3);
  const file = root + '/outline/parts/part-01.md',
    before = await fs.readFile(file, 'utf8');
  await fs.writeFile(file, before.replace('minChapters: 1', 'minChapters: 2'));
  expect((await record('L3')).code).not.toBe(0);
  await fs.writeFile(file, before);
  expect((await ok(record('L3'))).warnings).toContain('IMPLAUSIBLE_PART_BUDGET');
  await fs.appendFile(file, '改');
  expect((await approve('L3', '--override', '--reason', '跳过')).code).toBe(4);
});
it('derives stale at status, context build and locked commit after an upstream manual edit', async () => {
  const { root, advance, cli, build, submit, commit } = await setup();
  await advance();
  expect((await ok(cli('status'))).prewrite.ready).toBe(true);
  await ok(build());
  await ok(submit());
  await signOff(root, id);
  await fs.appendFile(root + '/L1.md', '变化');
  const state = await ok(cli('status'));
  expect(state.gates['prewrite:L4'].status).toBe('stale');
  expect(state.prewrite.ready).toBe(false);
  for (const result of [await build(), await commit()]) expect(result.data.error.code).toBe('PREWRITE_STALE');
});
it('counts each chapter once, requires explicit completion and keeps historical packs scoped after promotion', async () => {
  const { root, advance, pw, cli, build, submit, commit, part, event, approve, chapter } = await setup();
  await advance();
  await ok(submit(false));
  await signOff(root, id);
  await ok(commit());
  const pack = (await ok(build())).pack;
  expect(pack.outline.events).toHaveLength(1);
  expect(pack.boundary).toMatchObject({
    committedChapters: 1,
    finalEventCompleted: false,
    hints: ['MAX_CHAPTERS_REACHED'],
  });
  await authorizeRevision(root, id);
  await ok(submit());
  await signOff(root, id);
  await ok(commit());
  expect((await ok(cli('status'))).prewrite.boundary).toMatchObject({
    committedChapters: 1,
    finalEventCompleted: true,
    hints: ['MAX_CHAPTERS_REACHED', 'FINAL_EVENT_COMPLETED'],
  });
  await part(p2, ['secret']);
  await event('secret', p2);
  const activate = () => pw('next-part', '--activate');
  await ok(pw('next-part'));
  expect((await activate()).code).toBe(4);
  await ok(approve(p2));
  const file = root + '/.novel/summaries.json',
    saved = await fs.readFile(file, 'utf8');
  await fs.writeFile(file, saved.replace('桥上', '改动'));
  expect((await activate()).code).toBe(4);
  expect((await ok(pw('status'))).activePartId).toBe(p1);
  await fs.writeFile(file, saved);
  const eventPath = root + '/outline/events/secret.md';
  const original = await fs.readFile(eventPath, 'utf8');
  await fs.appendFile(eventPath, '未经审批');
  expect((await activate()).code).toBe(4);
  expect((await ok(pw('status'))).activePartId).toBe(p1);
  await fs.writeFile(eventPath, original);
  const outlinePath = root + '/outline/chapters/' + id + '.md';
  const outline = await fs.readFile(outlinePath, 'utf8');
  await fs.appendFile(outlinePath, '变更章纲');
  expect((await activate()).code).toBe(4);
  expect((await ok(pw('status'))).activePartId).toBe(p1);
  await fs.writeFile(outlinePath, outline);
  await ok(activate());
  expect((await ok(pw('status'))).activePartId).toBe(p2);
  expect((await pw('next-part')).code).toBe(4);
  await authorizeRevision(root, id);
  const history = (await ok(build())).pack;
  expect(history.outline.partId).toBe(p1);
  expect(JSON.stringify(history)).not.toMatch(/未来秘密|part-02|secret/);
  await chapter('secret');
  expect((await build()).code).toBe(4);
});
it('isolates work in progress from a future plan and refuses unrelated completion markers', async () => {
  const { root, advance, cli, pw, build, submit, commit, part, event } = await setup();
  await advance();
  await ok(build());
  await part(p2, ['secret']);
  await event('secret', p2);
  await ok(pw('next-part'));
  await ok(submit(false));
  const file = root + '/delta.json';
  const delta = JSON.parse(await fs.readFile(file, 'utf8'));
  delta.completedEventIds = ['secret'];
  await fs.writeFile(file, JSON.stringify(delta));
  expect((await cli('stage', 'submit', '--chapter', id, '--file', file)).code).toBe(4);
  await signOff(root, id);
  await ok(commit());
  expect((await ok(pw('status'))).boundary.finalEventCompleted).toBe(false);
});
it('a failed quality review cannot publish progress and a stale plan cannot be overridden', async () => {
  const { root, advance, cli, pw, submit, commit, approve } = await setup();
  await advance();
  await ok(submit());
  await ok(
    cli(
      'review',
      'record',
      '--chapter',
      id,
      '--dimension',
      'reader',
      '--severity',
      'blocking',
      '--message',
      '节奏',
      '--lines',
      '1-1',
    ),
  );
  await ok(cli('review', 'finalize', '--chapter', id, '--complete', 'consistency,reader,delta'));
  expect((await commit()).code).toBe(4);
  expect((await ok(pw('status'))).boundary.committedChapters).toBe(0);
  await fs.appendFile(root + '/outline/events/ev-1.md', '修改');
  expect((await ok(cli('status'))).prewrite.ready).toBe(false);
  expect((await approve('L4', '--override', '--reason', '跳过')).code).toBe(4);
});
