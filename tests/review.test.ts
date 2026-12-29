import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import {
  acquireWorkspaceLock,
  initBookWorkspace,
  sha256File,
  serializeMarkdownWithFrontmatter as md,
} from '../src/index.js';
import { invoke } from './review-helper.js';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});
const id = 'ch-001';
const finalize = ['review', 'finalize', '--chapter', id, '--complete', 'consistency,reader,delta'];
const record = [
  'review',
  'record',
  '--chapter',
  id,
  '--dimension',
  'reader',
  '--severity',
  'blocking',
  '--message',
  '断裂',
];
const approve = ['gate', 'approve', '--target', id];
const commit = ['stage', 'commit', '--chapter', id];
async function setup(stage = true) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'review-'));
  roots.push(root);
  await initBookWorkspace({ bookRoot: root, title: '审阅' });
  const file = root + '/chapters/' + id + '.md';
  await fs.writeFile(
    file,
    '---\r\nid: ch-001\r\n---\r\n桥头。\r\n回望。\r\n桥头。\r\n' + '他没有说话。'.repeat(500),
  );
  const time = { era: 'now', day: 1, slot: 1, orderKey: 'now:1' };
  const delta = {
    chapterId: id,
    sceneDeltas: [
      {
        sceneId: 'sc-1',
        storyTime: time,
        mutations: [
          {
            type: 'world.fact',
            key: 'bridge',
            value: 1,
            evidenceQuote: '回望。',
          },
        ],
      },
    ],
  };
  const input = root + '/delta.json';
  await fs.writeFile(input, JSON.stringify(delta));
  const cli = (...a: string[]) => invoke(root, ...a);
  const submit = ['stage', 'submit', '--chapter', id, '--file', input];
  if (stage) expect((await cli(...submit)).code).toBe(0);
  const untouched = async () => {
    expect(await fs.readdir(root + '/.novel/state/scenes')).toEqual([]);
    expect(await fs.readdir(root + '/.novel/state/materialized')).toEqual([]);
  };
  return { root, file, cli, submit, time, untouched, input };
}
it('slices LF body lines and rejects ambiguous, invented or inconsistent evidence', async () => {
  const { cli, file, submit } = await setup(false);
  for (const args of [
    ['--lines', '0-2'],
    ['--lines', '2-8'],
    ['--quote', '桥头。'],
    ['--quote', '不存在'],
    ['--lines', '1-1', '--quote', '回望。'],
  ]) {
    expect((await cli(...record, ...args)).data.error.code).toBe('INVALID_EVIDENCE');
  }
  const found = (await cli(...record, '--lines', '1-2')).data;
  expect(found).toMatchObject({
    excerpt: '桥头。\n回望。',
    contentHash: await sha256File(file),
    targetId: id,
    targetType: 'chapter',
    round: 1,
  });
  expect((await cli(...finalize)).code).toBe(4);
  await cli(...submit);
  expect((await cli(...finalize)).data.verdict).toBe('revise');
});
it('rejects external reports, empty completion and unapproved publication', async () => {
  const { root, cli, untouched } = await setup();
  for (const critics of [[], [{ critic: 'reader', passed: true }]]) {
    await fs.writeFile(root + '/pass.json', JSON.stringify({ chapterId: id, passed: true, critics }));
    expect((await cli(...commit, '--critic-report', root + '/pass.json')).data.error.code).toBe(
      'EXTERNAL_REPORT_FORBIDDEN',
    );
  }
  expect((await cli(...commit)).data.error.code).toBe('REVIEW_REQUIRED');
  for (const args of [[], ['--complete', 'reader']])
    expect((await cli('review', 'finalize', '--chapter', id, ...args)).code).not.toBe(0);
  expect((await cli(...finalize)).data.verdict).toBe('pass');
  expect((await cli(...commit)).data.error.code).toBe('APPROVAL_REQUIRED');
  await untouched();
  expect((await cli(...approve)).code).toBe(0);
  await untouched();
  expect((await cli(...commit)).code).toBe(0);
  expect((await cli(...commit)).code).toBe(4);
});
it('keeps blocking across downgrades and rounds, counts one retry per report, audits explicit revocation', async () => {
  const { cli, untouched } = await setup();
  const finding = (await cli(...record, '--quote', '回望。')).data;
  expect((await cli(...finalize, '--findings', '[]')).code).not.toBe(0);
  await cli(...record.slice(0, 7), 'warning', '--message', '轻微', '--quote', '回望。');
  const result = (await cli(...finalize, '--round', '2')).data;
  expect(result.verdict).toBe('revise');
  expect(result.findings).toContainEqual(
    expect.objectContaining({ id: finding.id, severity: 'blocking', excerpt: '回望。' }),
  );
  for (let i = 0; i < 2; i++) expect((await cli(...commit)).data.error.details.retryCount).toBe(1);
  expect((await cli(...approve)).code).toBe(4);
  await untouched();
  const revoke = ['review', 'revoke', '--chapter', id, '--id', finding.id];
  expect((await cli(...revoke)).code).not.toBe(0);
  expect((await cli(...revoke, '--reason', '复核无误')).code).toBe(0);
  expect((await cli(...finalize)).data.verdict).toBe('pass');
  expect((await cli('review', 'status', '--chapter', id)).data.revocations[0].reason).toBe('复核无误');
});
it('binds approval to actual staged bytes and invalidates old approvals on restage', async () => {
  const { cli, root, submit, untouched } = await setup();
  const staged = root + '/.novel/staging/ch-001.delta.json';
  expect((await cli(...finalize)).data.deltaHash).toBe(await sha256File(staged));
  await cli(...approve);
  await fs.appendFile(staged, ' ');
  expect((await cli(...commit)).data.error.code).toBe('DELTA_DRIFT');
  await cli(...submit);
  expect((await cli(...commit)).data.error.code).toBe('REVIEW_REQUIRED');
  await cli(...finalize);
  expect((await cli(...commit)).data.error.code).toBe('APPROVAL_REQUIRED');
  await untouched();
});
it('rejects stale escalations and checks pinned limits before a finding-specific override', async () => {
  const { cli, file, root, untouched } = await setup();
  const finding = (await cli(...record, '--quote', '回望。')).data;
  const r = (await cli(...finalize)).data;
  await cli('gate', 'escalate', '--target', id);
  expect((await cli(...approve)).code).toBe(4);
  const override = [
    ...approve,
    '--actor',
    'author',
    '--reason',
    '有意留白',
    '--review-id',
    r.id,
    '--override',
    finding.id,
  ];
  expect((await cli(...override.slice(0, -1), 'unknown')).code).toBe(4);
  const bytes = await fs.readFile(file);
  await fs.appendFile(file, '改');
  expect((await cli(...override)).code).toBe(4);
  await fs.writeFile(file, bytes);
  await fs.writeFile(root + '/style_guide.md', '超'.repeat(1201));
  expect((await cli(...override)).data.error.code).toBe('PINNED_BUDGET_EXCEEDED');
  await fs.writeFile(root + '/style_guide.md', '');
  await untouched();
  const permission = root + '/.novel/edit-permissions/' + id + '.json';
  await fs.mkdir(path.dirname(permission), { recursive: true });
  await fs.writeFile(permission, '{}');
  expect((await cli(...override)).data.error.code).toBe('EDIT_PERMISSION_REQUIRED');
  await fs.unlink(permission);
  expect((await cli(...override)).code).toBe(0);
  expect((await cli(...commit)).code).toBe(0);
  const gate = (await cli('status')).data.gates[id];
  expect(gate.approval).toMatchObject({
    reviewId: r.id,
    verdict: 'revise',
    actor: 'author',
    reason: '有意留白',
    findingIds: [finding.id],
  });
});
it('detects context drift before submit and after approval', async () => {
  const { root, cli, time, submit, untouched } = await setup(false);
  await fs.writeFile(
    root + '/outline/parts/p.md',
    md({ id: 'p', type: 'part', title: '桥', arcGoal: '问', climax: '回' }, ''),
  );
  await fs.writeFile(
    root + '/outline/events/e.md',
    md(
      {
        id: 'e',
        type: 'event',
        title: '桥',
        partId: 'p',
        preconditions: [],
        postconditions: [],
        scene: { goal: '问', conflict: '不答', outcome: '回' },
        sequel: { reaction: '惊', dilemma: '问', decision: '走' },
      },
      '',
    ),
  );
  await fs.writeFile(
    root + '/outline/chapters/ch-001.md',
    md(
      {
        id,
        type: 'chapter',
        title: '桥',
        eventIds: ['e'],
        pov: '甲',
        hook: '谁',
        scenes: [{ id: 'sc-1', storyTime: time, pov: '甲', location: '桥', eventId: 'e' }],
      },
      '',
    ),
  );
  const build = ['context', 'build', '--chapter', id];
  expect((await cli(...build)).data.dependencyDigest).toMatch(/^[a-f0-9]{64}$/);
  await fs.appendFile(root + '/style_guide.md', '换');
  expect((await cli(...submit)).data.error.code).toBe('CONTEXT_DRIFT');
  await cli(...build);
  await cli(...submit);
  await cli(...finalize);
  await cli(...approve);
  await fs.appendFile(root + '/outline/events/e.md', '修改');
  expect((await cli(...commit)).data.error.code).toBe('CONTEXT_DRIFT');
  await untouched();
});

it('reads submission evidence only after acquiring the workspace lock', async () => {
  const { root, cli, submit, file } = await setup(false);
  const lock = await acquireWorkspaceLock(root);
  const pending = cli(...submit);
  try {
    await new Promise((resolve) => setTimeout(resolve, 80));
    await fs.writeFile(file, '等待锁期间正文被替换。');
  } finally {
    await lock.release();
  }
  const result = await pending;
  expect(result.data.error.code).toBe('EVIDENCE_QUOTE_NOT_FOUND');
  expect(await fs.readdir(root + '/.novel/staging')).toEqual([]);
});
it('invalidates approval on new evidence and requires fresh sign-off even after withdrawal', async () => {
  const { cli, untouched } = await setup();
  const pass = (await cli(...finalize)).data;
  expect((await cli(...approve)).code).toBe(0);
  const finding = (await cli(...record, '--quote', '回望。')).data;
  expect((await cli(...commit)).data.error.code).toBe('REVIEW_REQUIRED');
  expect(
    (await cli('review', 'revoke', '--chapter', id, '--id', finding.id, '--reason', '复核引用')).code,
  ).toBe(0);
  const next = (await cli(...finalize)).data;
  expect(next.id).not.toEqual(pass.id);
  expect((await cli(...commit)).data.error.code).toBe('APPROVAL_REQUIRED');
  await untouched();
  expect((await cli(...approve, '--review-id', pass.id)).code).toBe(4);
  expect((await cli(...approve, '--review-id', next.id)).code).toBe(0);
  expect((await cli(...commit)).code).toBe(0);
});
it('rejects restricted edits on approval and commit, and discarding drops an unpublished approval', async () => {
  const { root, cli, untouched } = await setup();
  await cli(...finalize);
  const restriction = root + '/.novel/edit-permissions/ch-001.json';
  await fs.mkdir(path.dirname(restriction), { recursive: true });
  await fs.writeFile(restriction, '{}');
  expect((await cli(...approve)).data.error.code).toBe('EDIT_PERMISSION_REQUIRED');
  await fs.unlink(restriction);
  expect((await cli(...approve)).code).toBe(0);
  await fs.writeFile(restriction, '{}');
  expect((await cli(...commit)).data.error.code).toBe('EDIT_PERMISSION_REQUIRED');
  await untouched();
  expect((await cli('stage', 'discard', '--chapter', id)).code).toBe(0);
  expect((await cli('status')).data.gates[id]?.status).not.toBe('approved');
});
it('auto mode still needs a finalized review and rejects stale evidence and report replay', async () => {
  const { root, file, cli, submit, untouched } = await setup(false);
  const config = root + '/book.yaml';
  await fs.writeFile(
    config,
    (await fs.readFile(config, 'utf8')).replace('chapterDraft: manual', 'chapterDraft: auto'),
  );
  await cli(...submit);
  expect((await cli(...commit)).data.error.code).toBe('REVIEW_REQUIRED');
  const first = (await cli(...finalize)).data;
  await fs.appendFile(file, '变');
  expect((await cli(...commit)).data.error.code).toBe('SOURCE_HASH_DRIFT');
  await cli(...submit);
  expect((await cli(...commit)).data.error.code).toBe('REVIEW_REQUIRED');
  await untouched();
  const second = (await cli(...finalize)).data;
  expect(second.contentHash).not.toBe(first.contentHash);
  expect((await cli(...commit)).code).toBe(0);
});

it('does not silently drop unresolved blockers when the prose changes before staging', async () => {
  const { cli, submit, file, untouched } = await setup(false);
  const finding = (await cli(...record, '--quote', '回望。')).data;
  await fs.appendFile(file, '补充');
  await cli(...submit);
  expect((await cli(...finalize, '--round', '2')).data.error.code).toBe('STALE_EVIDENCE');
  expect((await cli(...approve)).code).toBe(4);
  await untouched();
  expect(
    (await cli('review', 'revoke', '--chapter', id, '--id', finding.id, '--reason', '新版本已修复')).code,
  ).toBe(0);
  expect((await cli(...finalize, '--round', '2')).data.verdict).toBe('pass');
});
