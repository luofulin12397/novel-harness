import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseProseBlocks, resolveByteSelection } from '../apps/studio/annotations-core.js';
import { sha256String } from '../src/storage/index.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { materializeWorkspaceContinuityState } from '../src/domain/continuity.js';
import { getWorkspaceStatus } from '../src/domain/status.js';
import type { ChapterOutline, CommittedSceneDelta, StateMutation } from '../src/schemas/index.js';
import { parseMarkdownWithFrontmatter } from '../src/storage/markdown.js';
import { readEditorNotes, writeEditorNotes } from '../src/studio/notes.js';
import { countProseWords } from '../src/domain/lint.js';
import { getBuiltinGenreProfile } from '../src/domain/profiles.js';
import { buildStudioSnapshot } from '../src/studio/snapshot.js';
import { startStudioServer } from '../src/studio/server.js';

describe('novel studio', () => {
  let sampleBook: string;
  beforeEach(async () => {
    sampleBook = await fs.mkdtemp(path.join(os.tmpdir(), 'novel-studio-'));
    await fs.cp(path.resolve('examples/demo-book'), sampleBook, { recursive: true });
    await fs.writeFile(path.join(sampleBook, 'cast.md'), '### Lin Shen\n');
  });
  afterEach(async () => {
    await fs.rm(sampleBook, { recursive: true, force: true });
  });

  it('shows planning, audit and health data before the first scene is committed', async () => {
    const plant = {
      seq: 1, foreshadowId: 'fs-bell', op: 'plant', chapterId: 'ch-001',
      storyTime: { era: 'era2', day: 1, slot: 1, orderKey: 'era2:d01:s01' },
      origin: 'prose', description: 'Brass bell',
    };
    await fs.writeFile(path.join(sampleBook, '.novel/foreshadow/events.jsonl'), JSON.stringify(plant) + '\n');
    const snap = await buildStudioSnapshot(sampleBook);
    expect(snap.book.title).toContain('The Brass Bell');
    expect(snap.chapters.length).toBeGreaterThanOrEqual(3);
    expect(snap.chapters[0]?.deltas).toEqual([]);
    expect(snap.stateTimeline.length).toBe(snap.chapters.length);
    expect(snap.parts.length).toBe(1);
    expect(snap.events.length).toBe(3);
    expect(snap.entities.length).toBeGreaterThanOrEqual(5);
    expect(snap.plannedCast[0]?.entityId).toBe('char:lin');
    expect(snap.foreshadows[0]?.events).toEqual([plant]);
    expect(snap.stateTimeline.every(point => point.asOfStoryTime === '开局')).toBe(true);
    expect(snap.audit.length).toBeGreaterThan(0);
    expect(snap.health.dirty).toEqual([]);
    expect(snap.rules.axioms.chars).toBeLessThanOrEqual(snap.rules.axioms.limit);
    expect(snap.rules.styleGuide.chars).toBeLessThanOrEqual(snap.rules.styleGuide.limit);

    // Pin single source of truth: Studio word count matches canonical lint countProseWords
    const ch1 = snap.chapters[0];
    expect(ch1?.wordCount).toBe(countProseWords(parseMarkdownWithFrontmatter(ch1!.prose).body));
    expect(getBuiltinGenreProfile('mystery-mid').style.aiCliches).toContain('总而言之');
  });

  it('matches kernel state through a flashback and keeps notes separate from facts and gates', async () => {
    const dir = path.join(sampleBook, '.novel/state/scenes');
    await fs.mkdir(dir, { recursive: true });
    const characterId = 'char:lin';
    const propositionId = 'prop:bell';
    const itemId = 'item:brass-bell';
    const evidenceQuote = 'The bell';
    const belief = { type: 'epistemic.belief', holderId: characterId, propositionId,
      stance: 'suspects', truthValue: true, evidenceQuote } as const;
    const mutations: StateMutation[][] = [
      [
        { type: 'character.location', characterId, location: 'loc:pier-nine', evidenceQuote },
        { type: 'character.possession.add', characterId, itemId, evidenceQuote },
        belief,
        { ...belief, aboutHolderId: 'char:su' },
      ],
      [
        { type: 'character.status', characterId: 'char:su', alive: false, evidenceQuote },
        { type: 'character.possession.remove', characterId, itemId, evidenceQuote },
      ],
      [
        { type: 'character.status', characterId: 'char:su', alive: true, evidenceQuote },
        { type: 'character.location', characterId, location: 'loc:old-wharf', evidenceQuote },
        { type: 'epistemic.reader_knows', propositionId, knows: true, evidenceQuote },
      ],
      [{ type: 'character.location', characterId, location: 'loc:ledger-vault', evidenceQuote }],
    ];
    const scenes: CommittedSceneDelta[] = [];
    for (const [i, changes] of mutations.entries()) {
      const chapterId = `ch-00${i + 1}`;
      const raw = await fs.readFile(path.join(sampleBook, 'outline/chapters', chapterId + '.md'), 'utf8');
      const scene = parseMarkdownWithFrontmatter<ChapterOutline>(raw).frontmatter.scenes[0]!;
      const delta = {
        chapterId, sceneId: scene.id, storyTime: scene.storyTime, mutations: changes,
        committedAt: '2026-01-01T00:00:00Z', readSet: [],
      };
      scenes.push(delta);
      await fs.writeFile(path.join(dir, scene.id + '.json'), JSON.stringify(delta));
    }

    const gateFile = path.join(sampleBook, '.novel/gates.json');
    const ledger = JSON.parse(await fs.readFile(gateFile, 'utf8'));
    ledger.gates['ch-001'] = {
      targetId: 'ch-001', targetType: 'chapter', status: 'staged', updatedAt: scenes[0]!.committedAt,
    };
    await fs.writeFile(gateFile, JSON.stringify(ledger));
    const before = await buildStudioSnapshot(sampleBook);
    expect(before.chapters[0]?.gate?.status).toBe('staged');
    const keys = ['era2:d01:s01', 'era2:d01:s02', 'era2:d01:s02', 'era2:d01:s03'];
    expect(before.stateTimeline.map(p => p.asOfStoryTime)).toEqual(keys);
    for (const [i, point] of before.stateTimeline.entries()) {
      const state = await materializeWorkspaceContinuityState(sampleBook, {
        asOfOrderKey: keys[i], excludeSceneIds: new Set(scenes.slice(i + 1).map(s => s.sceneId)),
      });
      expect(point.characters).toEqual(Object.fromEntries(Object.entries(state.characters)
        .map(([id, c]) => [id, { alive: c.alive, location: c.location ?? null, possessions: c.possessions }])));
      expect(point.beliefs).toEqual(state.epistemic.beliefs);
      expect(point.readerKnows).toEqual(state.epistemic.readerKnows);
    }
    expect(before.stateTimeline[1]?.readerKnows).toEqual([]);
    expect(before.stateTimeline[2]?.readerKnows).toEqual([propositionId]);
    expect(before.stateTimeline[2]?.characters['char:su']?.alive).toBe(false);
    expect(before.stateTimeline[2]?.characters[characterId]?.location).toBe('loc:pier-nine');

    const gates = (await getWorkspaceStatus(sampleBook)).gates;
    const facts = await materializeWorkspaceContinuityState(sampleBook);
    await writeEditorNotes(sampleBook, [{
      id: 'note-1', chapterId: 'ch-003', quote: '', note: '核实闪回', status: 'open',
      createdAt: '2026-01-02T00:00:00Z',
    }]);
    const after = await buildStudioSnapshot(sampleBook);
    expect(after.stats.openNoteCount).toBe(1);
    expect(after.stateTimeline).toEqual(before.stateTimeline);
    expect(after.chapters).toEqual(before.chapters);
    expect(JSON.parse(await fs.readFile(gateFile, 'utf8'))).toEqual(ledger);
    expect(await materializeWorkspaceContinuityState(sampleBook)).toEqual(facts);
    expect((await getWorkspaceStatus(sampleBook)).gates).toEqual(gates);
  });

  it('maps the second occurrence and multiline DOM offsets back to exact Markdown bytes', () => {
    const prose = '# 标题\r\n\r\n重复\r\n\r\n重复🐋\r\n中段';
    const baselineHash = sha256String(prose);
    const paragraphs = parseProseBlocks(prose);
    expect(paragraphs).toHaveLength(2);
    const secondRun = paragraphs[1]!.runs[0]!;
    expect(secondRun.text).toBe('重复🐋\r\n中段');
    const result = resolveByteSelection(
      prose,
      secondRun.offset,
      secondRun.offset + secondRun.text.length,
      baselineHash,
    );
    expect(result).toBeDefined();
    expect(result!.quote).toBe('重复🐋\r\n中段');
    expect(result!.selection).toEqual({
      baselineHash,
      start: Buffer.byteLength(prose.slice(0, prose.lastIndexOf('重复'))),
      end: Buffer.byteLength(prose),
    });
  });

  it('saves only a versioned working copy and rejects stale windows and foreign requests', async () => {
    const studio = await startStudioServer({ bookRoot: sampleBook, host: '127.0.0.1', port: 0 });
    try {
      const chapterId = 'ch-001';
      const original = await fs.readFile(path.join(sampleBook, 'chapters/ch-001.md'), 'utf8');
      const snapshot = await (await fetch(studio.url+'/api/snapshot')).json();
      const url = studio.url+'/api/drafts';
      const read = () => fetch(url+'?chapterId='+chapterId).then(r => r.json());
      const headers = { 'X-Novel-Studio': '1', 'X-Novel-Workspace': snapshot.workspaceId };
      const body = { chapterId, baselineHash: sha256String(original), previousDraftHash: null, text: original+'续写🐋' };
      const save = (h: Record<string,string>) => fetch(url,{method:'POST',headers:h,body:JSON.stringify(body)});
      expect((await save({})).status).toBe(403);
      expect((await save({...headers,Origin:'https://example.com'})).status).toBe(403);
      expect((await save({...headers,'X-Novel-Workspace':'wrong'})).status).toBe(409);
      expect(await read()).toBeNull();
      expect((await save(headers)).status).toBe(200);
      expect((await save(headers)).status).toBe(409);
      expect((await read()).text).toBe(body.text);
      expect(await fs.readFile(path.join(sampleBook, 'chapters/ch-001.md'),'utf8')).toBe(original);
      await expect((await fetch(studio.url+'/api/export?format=md')).text()).resolves.not.toContain('续写🐋');
    } finally { await studio.close(); }
  });

  it('anchors ordinary notes to the original without granting permission', async () => {
    const studio = await startStudioServer({ bookRoot: sampleBook, host: '127.0.0.1', port: 0 });
    try {
      const chapterId = 'ch-001';
      const raw = '重复🐋\r\n重复🐋';
      await fs.writeFile(path.join(sampleBook,'chapters/ch-001.md'),raw);
      const selection = { baselineHash: sha256String(raw), start: 12, end: 22 };
      const add = () => fetch(studio.url+'/api/notes', {method:'POST',
        body:JSON.stringify({chapterId,quote:'重复🐋',note:'第二句',selection})});
      const saved = await (await add()).json();
      expect(saved.selection).toEqual(selection);
      expect(saved.grant).toBeUndefined();
      await fs.appendFile(path.join(sampleBook,'chapters/ch-001.md'),'外部更新');
      expect((await add()).status).toBe(400);
      expect(await readEditorNotes(sampleBook)).toHaveLength(1);
    } finally { await studio.close(); }
  });

  it('keeps concurrent note changes from two Studio servers on the same book', async () => {
    const start = () => startStudioServer({ bookRoot: sampleBook, port: 0, host: '127.0.0.1' });
    const [a, b] = await Promise.all([start(), start()]);
    const add = (url: string, note: string) => fetch(url + '/api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chapterId: 'ch-001', note }),
    });
    try {
      const responses = await Promise.all([add(a.url, '核对时间'), add(b.url, '补充伏笔')]);
      expect(responses.map(r => r.status)).toEqual([201, 201]);
      const [first, second] = await Promise.all(responses.map(r => r.json()));
      expect((await readEditorNotes(sampleBook)).map(n => n.id).sort()).toEqual([first.id, second.id].sort());

      const edits = await Promise.all([
        fetch(a.url + '/api/notes/' + first.id, { method: 'PATCH', body: JSON.stringify({ status: 'resolved' }) }),
        fetch(b.url + '/api/notes/' + second.id, { method: 'DELETE' }),
        add(b.url, '检查衔接'),
      ]);
      expect(edits.map(r => r.status)).toEqual([200, 200, 201]);
      const added = await edits[2]!.json();
      expect(await readEditorNotes(sampleBook)).toEqual([added, { ...first, status: 'resolved' }]);
    } finally {
      await Promise.all([a.close(), b.close()]);
    }
  });

  it('serves HTML UI, JSON snapshot, export, and editor notes CRUD over HTTP', async () => {
    const running = await startStudioServer({
      bookRoot: sampleBook,
      port: 0,
      host: '127.0.0.1',
    });

    try {
      const rootRedirect = await fetch(`${running.url}/?book=demo&view=story`, { redirect: 'manual' });
      expect(rootRedirect.status).toBe(302);
      expect(rootRedirect.headers.get('location')).toBe('/studio/?book=demo&view=story');

      const indexRedirect = await fetch(`${running.url}/index.html?view=canon`, { redirect: 'manual' });
      expect(indexRedirect.status).toBe(302);
      expect(indexRedirect.headers.get('location')).toBe('/studio/?view=canon');

      const htmlRes = await fetch(`${running.url}/studio/`);
      expect(htmlRes.status).toBe(200);
      const html = await htmlRes.text();
      expect(html).toContain('Novel Studio');
      expect(html).toContain('/api/export?format=txt');

      const apiRes = await fetch(`${running.url}/api/snapshot`);
      expect(apiRes.status).toBe(200);
      const json = (await apiRes.json()) as { stats: { chapterCount: number } };
      expect(json.stats.chapterCount).toBeGreaterThanOrEqual(3);

      const txtRes = await fetch(`${running.url}/api/export?format=txt`);
      expect(txtRes.status).toBe(200);
      const txt = await txtRes.text();
      expect(txt).toContain('Fog Over Ash Wharf');
      expect(txt).not.toContain('id: ch-001');
      const md = await fetch(`${running.url}/api/export?format=md`);
      expect(md.headers.get('content-type')).toContain('text/markdown');
      expect(await md.text()).toContain('# The Brass Bell of Pier Nine');

      // Notes CRUD
      const createRes = await fetch(`${running.url}/api/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chapterId: 'ch-001', quote: 'Cold tidewater', note: '测试批注' }),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as { id: string; status: string };
      expect(created.status).toBe('open');

      const patchRes = await fetch(`${running.url}/api/notes/${created.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'resolved' }),
      });
      expect(patchRes.status).toBe(200);

      const delRes = await fetch(`${running.url}/api/notes/${created.id}`, { method: 'DELETE' });
      expect(delRes.status).toBe(200);
    } finally {
      await running.close();
    }
  });

  it('supports multi-book shelf listing, non-overwriting creation, and isolated book switching', async () => {
    const shelfDir = await fs.mkdtemp(path.join(os.tmpdir(), 'novel-shelf-'));
    await fs.cp(path.resolve('examples/demo-book'), path.join(shelfDir, 'demo-a'), { recursive: true });
    const running = await startStudioServer({ booksDir: shelfDir, port: 0, host: '127.0.0.1' });
    try {
      const list1 = await (await fetch(`${running.url}/api/books`)).json() as { mode: string; books: Array<{ dirName: string; title: string }> };
      expect(list1.mode).toBe('shelf');
      expect(list1.books.map(b => b.dirName)).toEqual(['demo-a']);

      // Create a second book safely without overwriting demo-a
      const dupRes = await fetch(`${running.url}/api/books`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Novel-Studio': '1' },
        body: JSON.stringify({ title: 'Duplicate', dirName: 'demo-a' }),
      });
      expect(dupRes.status).toBe(409);

      const createRes = await fetch(`${running.url}/api/books`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Novel-Studio': '1' },
        body: JSON.stringify({ title: '长夜将明', dirName: 'long-night' }),
      });
      expect(createRes.status).toBe(201);

      const list2 = await (await fetch(`${running.url}/api/books`)).json() as { books: Array<{ dirName: string }> };
      expect(list2.books.map(b => b.dirName)).toEqual(['demo-a', 'long-night']);

      // Snapshots are isolated per book and path traversal is rejected
      const snapA = await (await fetch(`${running.url}/api/snapshot?book=demo-a`)).json() as { workspaceId: string; book: { title: string } };
      const snapB = await (await fetch(`${running.url}/api/snapshot?book=long-night`)).json() as { workspaceId: string; book: { title: string } };
      expect(snapA.book.title).toContain('The Brass Bell');
      expect(snapB.book.title).toBe('长夜将明');
      expect(snapA.workspaceId).not.toBe(snapB.workspaceId);

      expect((await fetch(`${running.url}/api/snapshot?book=../escape`)).status).toBe(404);
      // Cross-book workspace header mismatch is rejected with 409
      const crossWrite = await fetch(`${running.url}/api/notes?book=long-night`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Novel-Studio': '1', 'X-Novel-Workspace': snapA.workspaceId },
        body: JSON.stringify({ chapterId: 'ch-001', note: 'cross-book' }),
      });
      expect(crossWrite.status).toBe(409);
    } finally {
      await running.close();
      await fs.rm(shelfDir, { recursive: true, force: true });
    }
  });

  it('excludes revoked and stale prior-version findings from active reviewSummary blockers and derives committed from committedDeltaHash', async () => {
    const initial = await buildStudioSnapshot(sampleBook);
    const ch1 = initial.chapters.find((c) => c.id === 'ch-001')!;
    expect(ch1.committed).toBe(Boolean((ch1.gate as { committedDeltaHash?: string } | null)?.committedDeltaHash));

    const realRoot = await fs.realpath(sampleBook);
    const bookBinding = sha256String(JSON.stringify([realRoot, initial.book.id]));
    const baseFinding = {
      book: bookBinding,
      targetType: 'chapter',
      targetId: 'ch-001',
      round: 1,
      requiredDimensions: ['consistency', 'reader', 'delta'],
      dimension: 'consistency',
      excerpt: 'Cold tidewater',
      startLine: 1,
      endLine: 2,
    };

    await fs.mkdir(path.join(sampleBook, '.novel/reviews'), { recursive: true });
    await fs.writeFile(
      path.join(sampleBook, '.novel/reviews/ch-001.json'),
      JSON.stringify({
        round: 1,
        revision: 3,
        receipts: [],
        observations: [
          { ...baseFinding, id: 'f-active-block', contentHash: ch1.baselineHash, severity: 'blocking', message: 'Current blocker' },
          { ...baseFinding, id: 'f-revoked-block', contentHash: ch1.baselineHash, severity: 'blocking', message: 'Revoked blocker' },
          { ...baseFinding, id: 'f-stale-block', contentHash: '0'.repeat(64), severity: 'blocking', message: 'Prior version blocker' },
          { ...baseFinding, id: 'f-active-warn', contentHash: ch1.baselineHash, severity: 'warning', message: 'Current warning' },
        ],
        revocations: [
          { id: 'f-revoked-block', reason: 'Resolved', actor: 'editor', timestamp: new Date().toISOString() },
        ],
        reports: [],
      }),
    );

    const updated = await buildStudioSnapshot(sampleBook);
    const ch1After = updated.chapters.find((c) => c.id === 'ch-001')!;
    expect(ch1After.reviewSummary.activeBlockingCount).toBe(1);
    expect(ch1After.reviewSummary.activeWarningCount).toBe(1);
    expect(ch1After.reviewSummary.staleBlockerCount).toBe(1);
    expect(ch1After.reviewSummary.findings.map((f) => f.id).sort()).toEqual(['f-active-block', 'f-active-warn']);
  });
});
