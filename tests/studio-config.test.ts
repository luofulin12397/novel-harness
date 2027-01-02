import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MCP_TOOLS_META } from '../src/mcp/tools-meta.js';
import { updateBookConfig } from '../src/studio/config.js';
import { startStudioServer } from '../src/studio/server.js';
import { buildStudioSnapshot } from '../src/studio/snapshot.js';

describe('Studio settings, capabilities & safe book.yaml config', () => {
  let shelfDir: string;
  let bookA: string;
  let bookB: string;

  beforeEach(async () => {
    shelfDir = await fs.mkdtemp(path.join(os.tmpdir(), 'novel-studio-cfg-'));
    bookA = path.join(shelfDir, 'book-a');
    bookB = path.join(shelfDir, 'book-b');
    await fs.cp(path.resolve('examples/demo-book'), bookA, { recursive: true });
    await fs.cp(path.resolve('examples/demo-book'), bookB, { recursive: true });
    // Inject a YAML comment to verify comment preservation on deep merge
    const yamlPath = path.join(bookA, 'book.yaml');
    const raw = await fs.readFile(yamlPath, 'utf8');
    await fs.writeFile(yamlPath, `# keep-this-comment\n${raw}`, 'utf8');
  });

  afterEach(async () => {
    await fs.rm(shelfDir, { recursive: true, force: true });
  });

  it('serves live-scanned capabilities and dynamic MCP tool metadata without hardcoded counts', async () => {
    const running = await startStudioServer({ booksDir: shelfDir, port: 0, host: '127.0.0.1' });
    try {
      const res = await fetch(`${running.url}/api/capabilities?book=book-a`);
      expect(res.status).toBe(200);
      const data = (await res.json()) as {
        mcp: { serverName: string; tools: Array<{ name: string; readOnly: boolean }>; commands: { host: string; container: string } };
        skillsLabel: string;
        skills: Array<{ dirName: string; name: string; description: string }>;
      };
      expect(data.mcp.serverName).toBe('novel-harness');
      expect(data.mcp.tools.map((t) => t.name)).toEqual(MCP_TOOLS_META.map((t) => t.name));
      expect(data.mcp.commands.host).toContain('book-a');
      expect(data.mcp.commands.container).toContain('/workspace/books/book-a');
      expect(data.skillsLabel).toBe('仓库提供的技能');
      expect(data.skills.length).toBeGreaterThan(0);
    } finally {
      await running.close();
    }
  });

  it('enforces explicit ?book=, expectedHash, allowlist, impact acknowledgement, and preserves YAML comments', async () => {
    const running = await startStudioServer({ booksDir: shelfDir, port: 0, host: '127.0.0.1' });
    try {
      const snapA = await buildStudioSnapshot(bookA);
      const headers = {
        'Content-Type': 'application/json',
        'X-Novel-Studio': '1',
        'X-Novel-Workspace': snapA.workspaceId,
      };

      // 1. Missing ?book= in shelf mode -> 400 (never falls back to first book)
      const missingBook = await fetch(`${running.url}/api/book-config`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ expectedHash: snapA.book.configHash, patch: { title: 'New' } }),
      });
      expect(missingBook.status).toBe(400);

      // 2. Forbidden fields rejected with 400
      for (const badPatch of [
        { id: 'hacked' },
        { schemaVersion: 2 },
        { profile: 'other.yaml' },
        { gates: { chapterDraft: 'auto' } },
      ]) {
        const res = await fetch(`${running.url}/api/book-config?book=book-a`, {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ expectedHash: snapA.book.configHash, patch: badPatch }),
        });
        expect(res.status).toBe(400);
      }

      // 3. Stale expectedHash -> 409
      const staleRes = await fetch(`${running.url}/api/book-config?book=book-a`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ expectedHash: '0'.repeat(64), patch: { title: 'Stale' } }),
      });
      expect(staleRes.status).toBe(409);

      // 4. Staged chapter triggers 409 impact acknowledgement, and expanded impact set also triggers 409
      const gatesPath = path.join(bookA, '.novel/gates.json');
      const gatesRaw = JSON.parse(await fs.readFile(gatesPath, 'utf8')) as { gates: Record<string, Record<string, unknown>> };
      gatesRaw.gates['ch-099'] = {
        targetId: 'ch-099',
        targetType: 'chapter',
        status: 'staged',
        retryCount: 0,
        sourceHashes: {},
        updatedAt: new Date().toISOString(),
      };
      await fs.writeFile(gatesPath, JSON.stringify(gatesRaw, null, 2), 'utf8');

      const impactBlocked = await fetch(`${running.url}/api/book-config?book=book-a`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          expectedHash: snapA.book.configHash,
          patch: { title: 'Updated Title', author: '林深', targetChapters: 42, contextBudget: { defaultTokens: 16000 } },
        }),
      });
      expect(impactBlocked.status).toBe(409);
      const impactBody = (await impactBlocked.json()) as { impactedChapters: string[] };
      expect(impactBody.impactedChapters).toContain('ch-099');

      // 5. Valid write with acknowledgedImpact succeeds, preserves comments, and records audit
      const okRes = await fetch(`${running.url}/api/book-config?book=book-a`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          expectedHash: snapA.book.configHash,
          acknowledgedImpact: impactBody.impactedChapters,
          patch: { title: 'Updated Title', author: '林深', targetChapters: 42, contextBudget: { defaultTokens: 16000 } },
        }),
      });
      expect(okRes.status).toBe(200);
      const okBody = (await okRes.json()) as { configHash: string; config: { title: string; author?: string; targetChapters?: number } };
      expect(okBody.config.title).toBe('Updated Title');
      expect(okBody.config.author).toBe('林深');
      expect(okBody.config.targetChapters).toBe(42);

      const savedYaml = await fs.readFile(path.join(bookA, 'book.yaml'), 'utf8');
      expect(savedYaml).toContain('# keep-this-comment');
      expect(savedYaml).toContain('defaultTokens: 16000');

      const audit = await fs.readFile(path.join(bookA, '.novel/audit.jsonl'), 'utf8');
      expect(audit).toContain('studio.config.update');

      // 6. Clearing targetChapters deletes the YAML key instead of writing null
      const clearRes = await fetch(`${running.url}/api/book-config?book=book-a`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          expectedHash: okBody.configHash,
          acknowledgedImpact: impactBody.impactedChapters,
          patch: { targetChapters: null },
        }),
      });
      expect(clearRes.status).toBe(200);
      const clearedYaml = await fs.readFile(path.join(bookA, 'book.yaml'), 'utf8');
      expect(clearedYaml).not.toContain('targetChapters');
    } finally {
      await running.close();
    }
  });

  it('rolls back book.yaml atomically when audit append fails', async () => {
    const snapA = await buildStudioSnapshot(bookA);
    const originalYaml = await fs.readFile(path.join(bookA, 'book.yaml'), 'utf8');

    await expect(
      updateBookConfig(
        bookA,
        {
          expectedHash: snapA.book.configHash,
          patch: { title: 'Should Roll Back' },
        },
        {
          appendAudit: async () => {
            throw new Error('simulated audit disk failure');
          },
        },
      ),
    ).rejects.toThrow('simulated audit disk failure');

    const afterYaml = await fs.readFile(path.join(bookA, 'book.yaml'), 'utf8');
    expect(afterYaml).toBe(originalYaml);
  });
});
