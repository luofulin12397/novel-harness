import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import {
  approveGate, initBookWorkspace, lintChapter, serializeMarkdownWithFrontmatter as md, stageCommit, stageSubmit,
} from '../src/index.js';
import { invoke, signOff } from './review-helper.js';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});

const time = (day: number) => ({ era: 'era1991', day, slot: 1, orderKey: 'era1991:d0' + day + ':s01' });
const part = {
  id: 'part-01', type: 'part', title: '绿皮车与阴阳单', arcGoal: '口岸破局',
  climax: '年底暴雪抢运战', minChapters: 180, maxChapters: 220, events: ['ev-004', 'ev-005'],
};

async function setup(suggestion?: string | number, postconditions: string[] = []) {
  const bookRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'guardrails-'));
  roots.push(bookRoot);
  await initBookWorkspace({ bookRoot, title: '口岸' });
  const write = (file: string, data: object) =>
    fs.writeFile(path.join(bookRoot, 'outline', file + '.md'), md(data, ''));
  await write('book', { id: 'book', type: 'book', title: '口岸', parts: [part.id] });
  await write('parts/part-01', part);
  for (const id of part.events) {
    await write('events/' + id, {
      id, type: 'event', partId: part.id, title: id, preconditions: [], postconditions,
      scene: { goal: '试单', conflict: '拦车', outcome: '放行' },
      sequel: { reaction: '清点', dilemma: '亏损', decision: '再跑' },
      storyTime: time(id === 'ev-004' ? 3 : 7),
      ...(id === 'ev-005' && suggestion !== undefined ? { suggestedChapters: suggestion } : {}),
    });
  }

  await approveGate({ bookRoot, targetId: 'book' });

  async function stage(chapterId: string, day: number, opts: {
    unplanned?: boolean; flashback?: boolean; complete?: boolean; actualDay?: number; eventId?: string;
  } = {}) {
    const eventId = opts.eventId ?? 'ev-005';
    const scenes = [1, 2].map(n => ({
      id: chapterId + '-s' + n, storyTime: time(day), eventId, location: 'station', pov: 'chen',
      ...(opts.flashback ? { isFlashback: true } : {}),
    }));
    if (!opts.unplanned) await write('chapters/' + chapterId, {
      id: chapterId, type: 'chapter', title: chapterId, pov: 'chen', hook: '雪', eventIds: [eventId], scenes,
    });
    await fs.writeFile(path.join(bookRoot, 'chapters', chapterId + '.md'), '雪'.repeat(2600));
    const deltaFilePath = path.join(bookRoot, 'delta.json');
    await fs.writeFile(deltaFilePath, JSON.stringify({
      chapterId, summary: '点货', completedEventIds: opts.complete ? [eventId] : [],
      sceneDeltas: scenes.map(s => ({ sceneId: s.id, eventId, storyTime: time(opts.actualDay ?? day) })),
    }));
    await stageSubmit({ bookRoot, chapterId, deltaFilePath });
    return lintChapter(bookRoot, { chapterId });
  }

  async function commit(chapterId: string) {
    await signOff(bookRoot, chapterId);
    await stageCommit({ bookRoot, chapterId });
  }
  async function pack(chapterId: string) {
    const { code, data } = await invoke(bookRoot, 'context', 'build', '--chapter', chapterId);
    expect(code, JSON.stringify(data.error)).toBe(0);
    return data.pack;
  }
  return { bookRoot, stage, commit, pack };
}

it.each([[2, 2], [3, 2], [2, 3]])('rejects regressions in plan day %i or staged day %i', async (day, actualDay) => {
  const { stage, commit } = await setup();
  await stage('ch-007', 3, { eventId: 'ev-004' });
  await commit('ch-007');
  const result = await stage('ch-008', day, { actualDay });
  expect(result.ok).toBe(false);
  expect(result.errors.map(e => e.code)).toContain('STORY_TIME_REGRESSION');
});

it('permits explicit flashbacks and retains the mainline watermark', async () => {
  const { stage, commit, pack } = await setup();
  await stage('ch-007', 3, { eventId: 'ev-004' });
  await commit('ch-007');
  expect((await stage('ch-008', 2, { flashback: true })).errors).toEqual([]);
  expect((await pack('ch-008')).outline.chapterPlan.scenes[0].isFlashback).toBe(true);
  await commit('ch-008');
  expect((await stage('ch-009', 2)).errors.map(e => e.code)).toContain('STORY_TIME_REGRESSION');
  expect((await stage('ch-010', 3)).errors).toEqual([]);
});

it.each([false, true])('blocks ch-008 before 16-25, complete=%s', async complete => {
  const { stage, pack } = await setup('16-25');
  const result = await stage('ch-008', 7, { complete });
  expect(result.errors.map(e => e.code)).toContain('EVENT_WINDOW_VIOLATION');
  expect((await pack('ch-008')).eventProgress[0].completionEligible).toBe(false);
});

it('blocks a one-chapter finish even at the end of the window', async () => {
  const { stage } = await setup('16-25');
  const result = await stage('ch-025', 7, { complete: true });
  expect(result.errors.map(e => e.code)).toContain('EVENT_WINDOW_VIOLATION');
});

it.each([undefined, 16, '8-8'])('keeps single chapter suggestions compatible: %s', async suggestion => {
  const { stage, pack } = await setup(suggestion);
  expect((await stage('ch-008', 3, { complete: true })).errors).toEqual([]);
  expect((await pack('ch-008')).eventProgress[0].completionEligible).toBe(true);
});

it('reports part budget, outstanding events and distinct prior chapters via the CLI', async () => {
  const { bookRoot, stage, commit, pack } = await setup('16-25');
  await fs.appendFile(path.join(bookRoot, 'book.yaml'), '\ntargetChapters: 200\n');
  const pw = async (...args: string[]) => {
    const { code, data } = await invoke(bookRoot, 'prewrite', ...args);
    expect(code, JSON.stringify(data)).toBe(0);
  };
  await pw('init');
  for (const level of ['L0', 'L1', 'L2', 'L3', 'L4']) {
    const file = level + '.md';
    if (level < 'L3') await fs.writeFile(path.join(bookRoot, file), level);
    await pw('record-stage', '--stage', level, ...(level < 'L3' ? ['--file', file] : []));
    await pw('approve', '--stage', level, '--actor', 'author');
  }
  await stage('ch-015', 3, { eventId: 'ev-004', complete: true });
  await commit('ch-015');
  expect((await stage('ch-016', 7)).errors).toEqual([]);
  expect((await pack('ch-016')).eventProgress[0].completionEligible).toBe(false);
  await commit('ch-016');
  expect((await stage('ch-017', 7, { complete: true })).errors).toEqual([]);
  const result = await pack('ch-017');
  expect(result.partGuardrails).toEqual({
    id: part.id, title: part.title, minChapters: 180, maxChapters: 220,
    committedChapters: 2, climax: part.climax, remainingEvents: 1,
  });
  expect(result.eventProgress).toEqual([{
    id: 'ev-005', suggestedChapters: '16-25', plannedStoryTime: time(7),
    consumedChapters: 1, completionEligible: true,
  }]);
  expect((await pack('ch-016')).eventProgress[0].consumedChapters).toBe(0);
});

it('also checks staged mainline scenes when there is no chapter outline', async () => {
  const { stage, commit } = await setup();
  await stage('ch-007', 3);
  await commit('ch-007');
  const result = await stage('ch-008', 2, { unplanned: true });
  expect(result.errors.map(e => e.code)).toContain('STORY_TIME_REGRESSION');
});

it('checks ranged postconditions on explicit completion, not the rolling outline tail', async () => {
  const { stage, commit } = await setup('16-25', ['world:first_bucket=true']);
  expect((await stage('ch-016', 7)).errors).toEqual([]);
  await commit('ch-016');
  const result = await stage('ch-017', 7, { complete: true });
  expect(result.errors.map(e => e.code)).toContain('EVENT_POSTCONDITION_FAILED');
});
