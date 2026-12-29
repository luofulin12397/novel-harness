import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { countProseWords } from '../src/domain/lint.js';
import { getBuiltinGenreProfile } from '../src/domain/profiles.js';
import { buildStudioSnapshot } from '../src/studio/snapshot.js';
import { startStudioServer } from '../src/studio/server.js';

describe('novel studio', () => {
  const sampleBook = path.resolve(process.cwd(), 'books/southbound-1991');

  it('builds a complete snapshot with deltas, timeline, health, audit, and planned cast', async () => {
    const snap = await buildStudioSnapshot(sampleBook);
    expect(snap.book.title).toContain('九一南下');
    expect(snap.chapters.length).toBeGreaterThanOrEqual(3);
    expect(snap.chapters[0]?.deltas.length).toBeGreaterThan(0);
    expect(snap.stateTimeline.length).toBe(snap.chapters.length);
    expect(snap.parts.length).toBe(8);
    expect(snap.events.length).toBeGreaterThanOrEqual(6);
    expect(snap.entities.length).toBeGreaterThanOrEqual(5);
    expect(snap.plannedCast.length).toBeGreaterThanOrEqual(7);
    expect(snap.foreshadows.length).toBeGreaterThanOrEqual(2);
    expect(snap.audit.length).toBeGreaterThan(0);
    expect(snap.health.dirty).toEqual([]);
    expect(snap.rules.axioms.chars).toBeLessThanOrEqual(snap.rules.axioms.limit);
    expect(snap.rules.styleGuide.chars).toBeLessThanOrEqual(snap.rules.styleGuide.limit);

    // Pin single source of truth: Studio word count matches canonical lint countProseWords
    const ch1 = snap.chapters[0];
    expect(ch1?.wordCount).toBe(countProseWords(ch1?.prose ?? ''));
    expect(getBuiltinGenreProfile('mystery-mid').style.aiCliches).toContain('总而言之');
  });

  it('serves HTML UI, JSON snapshot, export, and editor notes CRUD over HTTP', async () => {
    const running = await startStudioServer({
      bookRoot: sampleBook,
      port: 0,
      host: '127.0.0.1',
    });

    try {
      const htmlRes = await fetch(`${running.url}/`);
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
      expect(txt).toContain('403次绿皮车');

      // Notes CRUD
      const createRes = await fetch(`${running.url}/api/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chapterId: 'ch-001', quote: '脚底板先冻醒了', note: '测试批注' }),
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
});
