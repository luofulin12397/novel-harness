import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { buildExportDocument } from './export.js';
import { locateSelection, readEditorNotes, selectionGrant, writeEditorNotes, type StudioEditorNote } from './notes.js';
import { DraftConflict, listHistory, previewHistory, readDraft, restoreHistory, saveDraft } from './drafts.js';
import { cancelTask, listTasks, reconcileTask, startTask, TaskConflict } from './tasks.js';
import { sha256String } from '../storage/hash.js';
import { editPermission, revisionStatus } from '../domain/edit-permission.js';
import { withWorkspaceLock } from '../storage/lock.js';
import { z } from 'zod';
import { buildStudioSnapshot } from './snapshot.js';
import { renderStudioHtml } from './ui.js';
import { generateCandidate, reviewPreview, selectCandidate, rejectCandidate } from './review.js';
import { prepareHandoff, receiveHandoff } from './handoff.js';

const studioActions = new Map<string, (root: string, input: unknown) => Promise<unknown>>([
  ['POST /api/review/receive', receiveHandoff],
  ['POST /api/review/generate', generateCandidate],
  ['POST /api/review/select', selectCandidate],
  ['POST /api/review/reject', rejectCandidate],
  ['POST /api/tasks', startTask],
  ['POST /api/tasks/cancel', cancelTask],
  ['POST /api/tasks/reconcile', reconcileTask],
  ['POST /api/history/restore', restoreHistory],
]);

export interface StudioServerOptions {
  pilot?: {
    binding: { taskId: string; noteId: string; chapterId: string; editable?: boolean };
    start: (noteId: string, handoffId?: string) => Promise<unknown>;
    status: () => Promise<unknown>;
  };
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

async function readJsonBody<T = Record<string, unknown>>(req: http.IncomingMessage, limit = 1024 * 256): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > limit) throw new Error('Request body too large');
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return (raw ? JSON.parse(raw) : {}) as T;
}

export async function startStudioServer(options: StudioServerOptions): Promise<RunningStudioServer> {
  const bookRoot = path.resolve(options.bookRoot);
  const workspaceId = sha256String(bookRoot);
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
  ];

  for (const dir of watchDirs) {
    if (!fs.existsSync(dir)) continue;
    try {
      // 从常驻目录递归监听，覆盖运行中首次创建的授权和按章节分层的候选。
      const recursive = dir === path.join(bookRoot, '.novel');
      const watcher = fs.watch(dir, { persistent: false, recursive }, (_, file) => {
        if (recursive && file === '.lock') return;
        broadcastChange();
      });
      watcher.on('error', () => watcher.close());
      watchers.push(watcher);
    } catch {
      // Ignore platforms/directories that cannot be watched
    }
  }

  const html = renderStudioHtml();
  // 只开放构建产物清单，书稿目录和任意 URL 均不能成为静态文件路径。
  const readerFiles = new Map<string, readonly [string, string]>([
    ['/studio/', ['index.html', 'text/html']],
    ['/studio/reader.js', ['reader.js', 'text/javascript']],
    ['/studio/reader.css', ['reader.css', 'text/css']],
    ['/studio/lab/', ['lab/index.html', 'text/html']],
    ['/studio/lab/lab.css', ['lab/lab.css', 'text/css']],
    ['/studio/lab/anchor.js', ['lab/anchor.js', 'text/javascript']],
    ['/studio/lab/editor.js', ['lab/editor.js', 'text/javascript']],
  ] as const);

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? '/', `http://${options.host}:${options.port}`);

    if (req.method === 'GET' && reqUrl.pathname === '/studio') {
      res.writeHead(302, { Location: '/studio/' });
      res.end();
      return;
    }
    const asset = readerFiles.get(reqUrl.pathname);
    if (req.method === 'GET' && asset) {
      try {
        const bytes = await fs.promises.readFile(new URL('../../dist/studio-v2/' + asset[0], import.meta.url));
        res.writeHead(200, { 'Content-Type': asset[1] + '; charset=utf-8', 'Cache-Control': 'no-cache',
          'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'" });
        res.end(bytes);
      } catch {
        res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('新版工作台未构建，请执行 npm run build:studio。旧版入口为 /');
      }
      return;
    }

    if (req.method !== 'GET' && req.headers.origin && req.headers.origin !== 'http://' + req.headers.host) {
      sendJson(res, 403, { error: 'Cross-origin writes are not allowed' });
      return;
    }

    // 同一端口可能已换书，防止旧页面把同名章节的工作稿写入另一工作区。
    if (req.headers['x-novel-workspace'] !== undefined && req.headers['x-novel-workspace'] !== workspaceId) {
      sendJson(res, 409, { error: '工作区已切换，请刷新页面。' });
      return;
    }
    if (reqUrl.pathname.startsWith('/api/tasks') || reqUrl.pathname.startsWith('/api/history') ||
        reqUrl.pathname.startsWith('/api/review')) {
      if (!req.headers['x-novel-workspace'] || (req.method !== 'GET' && req.headers['x-novel-studio'] !== '1')) {
        sendJson(res, 403, { error: '缺少工作区确认，请刷新工作台。' });
        return;
      }
      try {
        const route = req.method + ' ' + reqUrl.pathname;
        if (reqUrl.pathname === '/api/tasks/pilot') {
          const pilot = options.pilot;
          if (!pilot || options.host !== '127.0.0.1') {
            sendJson(res,404,{error:'本工作区未启用订阅演示。'});
            return;
          }
          const host = '127.0.0.1:'+req.socket.localPort;
          if (req.headers.host !== host || (req.method !== 'GET' && req.headers.origin !== 'http://'+host)) {
            sendJson(res,403,{error:'仅允许本机演示页操作。'});
            return;
          }
          if (req.method === 'GET') sendJson(res,200,await pilot.status());
          else if (req.method === 'POST') {
            const schema = z.object({taskId:z.string(),noteId:z.string().min(1)}).strict();
            const body = await readJsonBody(req);
            const input = pilot.binding.editable
              ? schema.extend({handoffId:z.string().regex(/^[a-f0-9]{64}$/)}).parse(body)
              : {...schema.parse(body),handoffId:undefined};
            if (input.taskId !== pilot.binding.taskId || (!pilot.binding.editable && input.noteId !== pilot.binding.noteId))
              throw new TaskConflict('请核对当前演示任务。');
            sendJson(res,202,await pilot.start(input.noteId,input.handoffId));
          } else sendJson(res,405,{error:'不支持此操作。'});
        } else if (route === 'POST /api/review/handoff') {
          sendJson(res, 200, await prepareHandoff(bookRoot, await readJsonBody(req)));
        } else if (route === 'GET /api/review') {
          sendJson(res, 200, await reviewPreview(bookRoot, reqUrl.searchParams.get('chapterId') ?? ''));
        } else if (route === 'GET /api/history') {
          sendJson(res, 200, await listHistory(bookRoot, reqUrl.searchParams.get('chapterId') ?? ''));
        } else if (route === 'GET /api/tasks') {
          sendJson(res, 200, await listTasks(bookRoot));
        } else if (route === 'POST /api/history/preview') {
          sendJson(res, 200, await previewHistory(bookRoot, await readJsonBody(req)));
        } else {
          const action = studioActions.get(route);
          if (!action) { sendJson(res, 404, { error: '操作不存在。' }); return; }
          const result = await action(bookRoot, await readJsonBody(req));
          broadcastChange();
          sendJson(res, 200, result);
        }
      } catch (err) {
        const conflict = err instanceof DraftConflict || err instanceof TaskConflict;
        sendJson(res, conflict ? 409 : 400, { error: (err as Error).message });
      }
      return;
    }
    if (reqUrl.pathname === '/api/drafts' && (req.method === 'GET' || req.method === 'POST')) {
      try {
        if (req.method === 'GET') {
          sendJson(res, 200, await readDraft(bookRoot, reqUrl.searchParams.get('chapterId') ?? ''));
        } else {
          if (req.headers['x-novel-studio'] !== '1' || !req.headers['x-novel-workspace']) {
            sendJson(res, 403, { error: '缺少工作区确认。' });
            return;
          }
          const draft = await saveDraft(bookRoot, await readJsonBody(req, 4 * 1024 * 1024));
          broadcastChange();
          sendJson(res, 200, draft);
        }
      } catch (err) {
        sendJson(res, err instanceof DraftConflict ? 409 : 400, { error: (err as Error).message });
      }
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/api/revisions') {
      try {
        sendJson(res, 200, await revisionStatus(bookRoot, reqUrl.searchParams.get('chapterId') ?? ''));
      } catch (err) {
        sendJson(res, 409, { error: (err as Error).message });
      }
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/revisions/reject') {
      try {
        if (req.headers['x-novel-studio'] !== '1') throw new Error('Studio confirmation required');
        const input = z.object({
          chapterId: z.string().min(1), permissionId: z.string().uuid(),
          baselineHash: z.string().regex(/^[a-f0-9]{64}$/), candidateHash: z.string().regex(/^[a-f0-9]{64}$/),
        }).strict().parse(await readJsonBody(req));
        await editPermission(bookRoot, 'clear', {
          chapter: input.chapterId, permissionId: input.permissionId, baselineHash: input.baselineHash,
          candidateHash: input.candidateHash, actor: 'studio-author', reason: '作者拒绝候选修订',
        });
        broadcastChange();
        sendJson(res, 200, { ok: true });
      } catch (err) {
        sendJson(res, 409, { error: (err as Error).message });
      }
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/api/snapshot') {
      try {
        const snapshot = await buildStudioSnapshot(bookRoot);
        if (options.pilot) snapshot.pilot = options.pilot.binding;
        sendJson(res, 200, snapshot);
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
        const body = await readJsonBody<{ chapterId?: string; quote?: string; note?: string; authorize?: boolean; selection?: unknown }>(req);
        const chapterId = String(body.chapterId ?? '').trim();
        const noteText = String(body.note ?? '').trim();
        const quote = String(body.quote ?? '');
        if (!chapterId || !noteText) {
          sendJson(res, 400, { error: 'chapterId and note are required' });
          return;
        }
        const created: StudioEditorNote = {
          id: `note-${randomUUID().slice(0, 8)}`,
          chapterId,
          quote,
          note: noteText,
          status: 'open',
          createdAt: new Date().toISOString(),
        };
        // 批注整表写回，必须在同一把书锁内读取、核对授权并保存。
        await withWorkspaceLock(bookRoot, async () => {
          const notes = await readEditorNotes(bookRoot);
          if (body.authorize === true) {
            if (req.headers['x-novel-studio'] !== '1') throw new Error('Studio confirmation required');
            created.grant = await selectionGrant(bookRoot, chapterId, quote, body.selection);
          } else if (body.selection !== undefined) {
            created.selection = await locateSelection(bookRoot, chapterId, quote, body.selection);
          }
          notes.unshift(created);
          await writeEditorNotes(bookRoot, notes);
        });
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
        const target = await withWorkspaceLock(bookRoot, async () => {
          const notes = await readEditorNotes(bookRoot);
          const note = notes.find((n) => n.id === id);
          if (!note) return;
          note.status = body.status === 'resolved' ? 'resolved' : 'open';
          await writeEditorNotes(bookRoot, notes);
          return note;
        });
        if (!target) {
          sendJson(res, 404, { error: 'Note not found' });
          return;
        }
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
        await withWorkspaceLock(bookRoot, async () => {
          const notes = await readEditorNotes(bookRoot);
          await writeEditorNotes(bookRoot, notes.filter((n) => n.id !== id));
        });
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
