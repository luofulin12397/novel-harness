import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildStudioSnapshot } from '../src/studio/snapshot.js';
import { startStudioServer } from '../src/studio/server.js';

describe('novel studio', () => {
  const sampleBook = path.resolve(process.cwd(), 'books/southbound-1991');

  it('builds a complete snapshot for southbound-1991', async () => {
    const snap = await buildStudioSnapshot(sampleBook);
    expect(snap.book.title).toContain('九一南下');
    expect(snap.chapters.length).toBeGreaterThanOrEqual(3);
    expect(snap.parts.length).toBe(8);
    expect(snap.events.length).toBeGreaterThanOrEqual(6);
    expect(snap.entities.length).toBeGreaterThanOrEqual(5);
    expect(snap.foreshadows.length).toBeGreaterThanOrEqual(2);
    expect(snap.rules.axioms.chars).toBeLessThanOrEqual(snap.rules.axioms.limit);
    expect(snap.rules.styleGuide.chars).toBeLessThanOrEqual(snap.rules.styleGuide.limit);
  });

  it('serves HTML UI and JSON snapshot over HTTP', async () => {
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
      expect(html).toContain('/api/snapshot');

      const apiRes = await fetch(`${running.url}/api/snapshot`);
      expect(apiRes.status).toBe(200);
      const json = (await apiRes.json()) as { stats: { chapterCount: number } };
      expect(json.stats.chapterCount).toBeGreaterThanOrEqual(3);
    } finally {
      await running.close();
    }
  });
});
