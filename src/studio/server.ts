import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { buildExportDocument } from './export.js';
import { readEditorNotes, writeEditorNotes, type StudioEditorNote } from './notes.js';
import { buildStudioSnapshot } from './snapshot.js';
import { renderStudioHtml } from './ui.js';

export interface StudioServerOptions {
  bookRoot: string;
  port: number;
  host: string;
}

export interface RunningStudioServer {
  server: http.Server;
  url: string;
  close: () => Promise<void>;
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

async function readJsonBody<T = Record<string, unknown>>(req: http.IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 1024 * 256) throw new Error('Request body too large');
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return (raw ? JSON.parse(raw) : {}) as T;
}

export async function startStudioServer(options: StudioServerOptions): Promise<RunningStudioServer> {
  const bookRoot = path.resolve(options.bookRoot);
  const sseClients = new Set<http.ServerResponse>();
  const watchers: fs.FSWatcher[] = [];

  let debounceTimer: NodeJS.Timeout | null = null;
  const broadcastChange = () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      const payload = `event: update\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`;
      for (const client of sseClients) {
        try {
          client.write(payload);
        } catch {
          sseClients.delete(client);
        }
      }
    }, 220);
  };

  const watchDirs = [
    bookRoot,
    path.join(bookRoot, 'chapters'),
    path.join(bookRoot, 'outline'),
    path.join(bookRoot, 'outline', 'parts'),
    path.join(bookRoot, 'outline', 'events'),
    path.join(bookRoot, 'outline', 'chapters'),
    path.join(bookRoot, 'canon', 'entities'),
    path.join(bookRoot, 'canon', 'axioms'),
    path.join(bookRoot, '.novel'),
    path.join(bookRoot, '.novel', 'reviews'),
    path.join(bookRoot, '.novel', 'state', 'materialized'),
    path.join(bookRoot, '.novel', 'state', 'scenes'),
    path.join(bookRoot, '.novel', 'foreshadow'),
  ];

  for (const dir of watchDirs) {
    if (!fs.existsSync(dir)) continue;
    try {
      const watcher = fs.watch(dir, { persistent: false }, () => {
        broadcastChange();
      });
      watchers.push(watcher);
    } catch {
      // Ignore platforms/directories that cannot be watched
    }
  }

  const html = renderStudioHtml();

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? '/', `http://${options.host}:${options.port}`);

    if (req.method === 'GET' && reqUrl.pathname === '/api/snapshot') {
      try {
        sendJson(res, 200, await buildStudioSnapshot(bookRoot));
      } catch (err) {
        sendJson(res, 500, { error: (err as Error).message });
      }
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/api/export') {
      try {
        const fmt = reqUrl.searchParams.get('format') === 'md' ? 'md' : 'txt';
        const doc = await buildExportDocument(bookRoot, fmt);
        res.writeHead(200, {
          'Content-Type': doc.contentType,
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(doc.filename)}`,
          'Cache-Control': 'no-store',
        });
        res.end(doc.content);
      } catch (err) {
        sendJson(res, 500, { error: (err as Error).message });
      }
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/notes') {
      try {
        const body = await readJsonBody<{ chapterId?: string; quote?: string; note?: string }>(req);
        const chapterId = String(body.chapterId ?? '').trim();
        const noteText = String(body.note ?? '').trim();
        const quote = String(body.quote ?? '').trim();
        if (!chapterId || !noteText) {
          sendJson(res, 400, { error: 'chapterId and note are required' });
          return;
        }
        const notes = await readEditorNotes(bookRoot);
        const created: StudioEditorNote = {
          id: `note-${randomUUID().slice(0, 8)}`,
          chapterId,
          quote,
          note: noteText,
          status: 'open',
          createdAt: new Date().toISOString(),
        };
        notes.unshift(created);
        await writeEditorNotes(bookRoot, notes);
        broadcastChange();
        sendJson(res, 201, created);
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
      }
      return;
    }

    if (req.method === 'PATCH' && reqUrl.pathname.startsWith('/api/notes/')) {
      try {
        const id = decodeURIComponent(reqUrl.pathname.slice('/api/notes/'.length));
        const body = await readJsonBody<{ status?: 'open' | 'resolved' }>(req);
        const notes = await readEditorNotes(bookRoot);
        const target = notes.find((n) => n.id === id);
        if (!target) {
          sendJson(res, 404, { error: 'Note not found' });
          return;
        }
        target.status = body.status === 'resolved' ? 'resolved' : 'open';
        await writeEditorNotes(bookRoot, notes);
        broadcastChange();
        sendJson(res, 200, target);
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
      }
      return;
    }

    if (req.method === 'DELETE' && reqUrl.pathname.startsWith('/api/notes/')) {
      try {
        const id = decodeURIComponent(reqUrl.pathname.slice('/api/notes/'.length));
        const notes = await readEditorNotes(bookRoot);
        await writeEditorNotes(bookRoot, notes.filter((n) => n.id !== id));
        broadcastChange();
        sendJson(res, 200, { ok: true });
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
      }
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(`event: connected\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`);
      sseClients.add(res);
      req.on('close', () => {
        sseClients.delete(res);
      });
      return;
    }

    if (req.method === 'GET' && (reqUrl.pathname === '/' || reqUrl.pathname === '/index.html')) {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(html);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host, () => resolve());
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : options.port;
  const url = `http://${options.host}:${actualPort}`;

  const close = async () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    for (const w of watchers) w.close();
    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  };

  return { server, url, close };
}
