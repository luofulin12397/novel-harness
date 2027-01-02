import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { buildExportDocument } from './export.js';
import { locateSelection, readEditorNotes, selectionGrant, writeEditorNotes, type StudioEditorNote } from './notes.js';
import { DraftConflict, listHistory, previewHistory, readDraft, restoreHistory, saveDraft } from './drafts.js';
import { sha256String } from '../storage/hash.js';
import { editPermission, revisionStatus } from '../domain/edit-permission.js';
import { initBookWorkspace } from '../domain/workspace-init.js';
import { withWorkspaceLock } from '../storage/lock.js';
import { z } from 'zod';
import { buildStudioSnapshot } from './snapshot.js';
import { renderStudioHtml } from './ui.js';
import { generateCandidate, reviewPreview, selectCandidate, rejectCandidate } from './review.js';
import { prepareHandoff, receiveHandoff } from './handoff.js';
import { ConfigImpactConflict, getStudioCapabilities, updateBookConfig } from './config.js';

export interface StudioShelfBook {
  dirName: string;
  id: string;
  title: string;
  chapterCount: number;
}

const studioActions = new Map<string, (root: string, input: unknown) => Promise<unknown>>([
  ['POST /api/review/receive', receiveHandoff],
  ['POST /api/review/generate', generateCandidate],
  ['POST /api/review/select', selectCandidate],
  ['POST /api/review/reject', rejectCandidate],
  ['POST /api/history/restore', restoreHistory],
]);

export interface StudioServerOptions {
  pilot?: {
    binding: { taskId: string; noteId: string; chapterId: string; editable?: boolean };
    start: (noteId: string, handoffId?: string) => Promise<unknown>;
    status: () => Promise<unknown>;
  };
  bookRoot?: string;
  booksDir?: string;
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

const SAFE_BOOK_DIR = /^[a-zA-Z0-9_-]+$/;

async function inspectBookMeta(root: string, dirName: string): Promise<StudioShelfBook | null> {
  const yamlPath = path.join(root, 'book.yaml');
  try {
    const raw = await fs.promises.readFile(yamlPath, 'utf8');
    const parsed = parseYaml(raw) as { id?: unknown; title?: unknown } | null;
    if (!parsed || typeof parsed !== 'object') return null;
    let chapterCount = 0;
    try {
      const chEntries = await fs.promises.readdir(path.join(root, 'chapters'));
      chapterCount = chEntries.filter((f) => f.endsWith('.md')).length;
    } catch {
      // chapters dir may not exist yet
    }
    return {
      dirName,
      id: typeof parsed.id === 'string' && parsed.id.trim() ? parsed.id.trim() : dirName,
      title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim() : dirName,
      chapterCount,
    };
  } catch {
    return null;
  }
}

async function listShelfBooks(booksDir: string): Promise<StudioShelfBook[]> {
  try {
    const entries = await fs.promises.readdir(booksDir, { withFileTypes: true });
    const books: StudioShelfBook[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !SAFE_BOOK_DIR.test(entry.name)) continue;
      const meta = await inspectBookMeta(path.join(booksDir, entry.name), entry.name);
      if (meta) books.push(meta);
    }
    books.sort((a, b) => a.dirName.localeCompare(b.dirName));
    return books;
  } catch {
    return [];
  }
}

function slugifyDirName(title: string): string {
  const ascii = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (ascii.length >= 2) return ascii.slice(0, 48);
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  return `book-${stamp}`;
}

export async function startStudioServer(options: StudioServerOptions): Promise<RunningStudioServer> {
  const shelfMode = Boolean(options.booksDir);
  const booksDir = options.booksDir ? path.resolve(options.booksDir) : null;
  const singleBookRoot = options.bookRoot ? path.resolve(options.bookRoot) : null;
  if (!booksDir && !singleBookRoot) {
    throw new Error('Studio server requires either bookRoot or booksDir');
  }
  const sseClients = new Set<http.ServerResponse>();
  const watchers = new Map<string, fs.FSWatcher>();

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

  const watchDirOnce = (dir: string, recursive: boolean) => {
    const key = `${recursive ? 'R:' : 'S:'}${dir}`;
    if (watchers.has(key) || !fs.existsSync(dir)) return;
    try {
      const watcher = fs.watch(dir, { persistent: false, recursive }, (_, file) => {
        if (recursive && file === '.lock') return;
        broadcastChange();
      });
      watcher.on('error', () => {
        watcher.close();
        watchers.delete(key);
      });
      watchers.set(key, watcher);
    } catch {
      // Ignore platforms/directories that cannot be watched
    }
  };

  const watchBook = (root: string) => {
    const dirs = [
      root,
      path.join(root, 'chapters'),
      path.join(root, 'outline'),
      path.join(root, 'outline', 'parts'),
      path.join(root, 'outline', 'events'),
      path.join(root, 'outline', 'chapters'),
      path.join(root, 'canon', 'entities'),
      path.join(root, 'canon', 'axioms'),
      path.join(root, '.novel'),
    ];
    for (const dir of dirs) {
      watchDirOnce(dir, dir === path.join(root, '.novel'));
    }
  };

  if (singleBookRoot) {
    watchBook(singleBookRoot);
  }
  if (booksDir) {
    await fs.promises.mkdir(booksDir, { recursive: true });
    watchDirOnce(booksDir, false);
    for (const book of await listShelfBooks(booksDir)) {
      watchBook(path.join(booksDir, book.dirName));
    }
  }

  async function resolveBookRoot(reqUrl: URL): Promise<string | null> {
    if (!shelfMode || !booksDir) return singleBookRoot;
    const requested = reqUrl.searchParams.get('book')?.trim() ?? '';
    if (requested) {
      if (!SAFE_BOOK_DIR.test(requested)) {
        throw new Error('无效的书籍标识。');
      }
      const candidate = path.resolve(booksDir, requested);
      const rel = path.relative(booksDir, candidate);
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new Error('非法书籍路径。');
      }
      if (!fs.existsSync(path.join(candidate, 'book.yaml'))) {
        throw new Error(`未找到书籍：${requested}`);
      }
      watchBook(candidate);
      return candidate;
    }
    const books = await listShelfBooks(booksDir);
    if (!books.length) return null;
    const first = path.join(booksDir, books[0]!.dirName);
    watchBook(first);
    return first;
  }

  const html = renderStudioHtml();
  // 只开放构建产物清单，书稿目录和任意 URL 均不能成为静态文件路径。
  const readerFiles = new Map<string, readonly [string, string]>([
    ['/studio/', ['index.html', 'text/html']],
    ['/studio/reader.js', ['reader.js', 'text/javascript']],
    ['/studio/reader.css', ['reader.css', 'text/css']],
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

    if (req.method === 'GET' && reqUrl.pathname === '/api/books') {
      try {
        if (shelfMode && booksDir) {
          const books = await listShelfBooks(booksDir);
          sendJson(res, 200, { mode: 'shelf', books });
        } else if (singleBookRoot) {
          const meta = await inspectBookMeta(singleBookRoot, path.basename(singleBookRoot));
          sendJson(res, 200, { mode: 'single', books: meta ? [meta] : [] });
        }
      } catch (err) {
        sendJson(res, 500, { error: (err as Error).message });
      }
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/books') {
      if (!shelfMode || !booksDir) {
        sendJson(res, 403, { error: '当前为单书模式，请使用 novel studio --books-dir ./books 启动多书书架。' });
        return;
      }
      if (req.headers['x-novel-studio'] !== '1') {
        sendJson(res, 403, { error: 'Studio confirmation required' });
        return;
      }
      try {
        const body = z.object({
          title: z.string().trim().min(1).max(120),
          dirName: z.string().trim().regex(SAFE_BOOK_DIR).max(64).optional(),
          profile: z.string().trim().min(1).max(64).optional(),
        }).strict().parse(await readJsonBody(req));
        const dirName = body.dirName || slugifyDirName(body.title);
        const target = path.resolve(booksDir, dirName);
        const rel = path.relative(booksDir, target);
        if (rel.startsWith('..') || path.isAbsolute(rel)) {
          sendJson(res, 400, { error: '非法书籍目录名。' });
          return;
        }
        if (fs.existsSync(target)) {
          sendJson(res, 409, { error: `目录 "${dirName}" 已存在，不会覆盖旧书，请换一个目录名。` });
          return;
        }
        const created = await initBookWorkspace({ bookRoot: target, title: body.title, profile: body.profile });
        watchBook(target);
        broadcastChange();
        sendJson(res, 201, { dirName, id: created.bookId, title: created.title, chapterCount: 0 });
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
      const studioV2Index = new URL('../../dist/studio-v2/index.html', import.meta.url);
      if (fs.existsSync(studioV2Index)) {
        const search = reqUrl.search || '';
        res.writeHead(302, { Location: `/studio/${search}` });
        res.end();
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(html);
      return;
    }

    if (req.method === 'PATCH' && reqUrl.pathname === '/api/book-config' && shelfMode && !reqUrl.searchParams.get('book')?.trim()) {
      sendJson(res, 400, { error: '多书架模式下修改配置必须明确指定 ?book=<dirName>。' });
      return;
    }

    let bookRoot: string | null = null;
    try {
      bookRoot = await resolveBookRoot(reqUrl);
    } catch (err) {
      sendJson(res, 404, { error: (err as Error).message });
      return;
    }
    if (!bookRoot) {
      if (req.method === 'GET' && reqUrl.pathname === '/api/snapshot') {
        sendJson(res, 200, { emptyShelf: true, booksDir });
        return;
      }
      sendJson(res, 404, { error: '书架为空，请先新建一部小说。' });
      return;
    }
    const workspaceId = sha256String(bookRoot);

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
              throw new DraftConflict('请核对当前演示任务。');
            sendJson(res,202,await pilot.start(input.noteId,input.handoffId));
          } else sendJson(res,405,{error:'不支持此操作。'});
        } else if (route === 'POST /api/review/handoff') {
          sendJson(res, 200, await prepareHandoff(bookRoot, await readJsonBody(req)));
        } else if (route === 'GET /api/review') {
          sendJson(res, 200, await reviewPreview(bookRoot, reqUrl.searchParams.get('chapterId') ?? ''));
        } else if (route === 'GET /api/history') {
          sendJson(res, 200, await listHistory(bookRoot, reqUrl.searchParams.get('chapterId') ?? ''));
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
        const conflict = err instanceof DraftConflict;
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

    if (req.method === 'GET' && reqUrl.pathname === '/api/capabilities') {
      try {
        sendJson(res, 200, await getStudioCapabilities(bookRoot));
      } catch (err) {
        sendJson(res, 500, { error: (err as Error).message });
      }
      return;
    }

    if (req.method === 'PATCH' && reqUrl.pathname === '/api/book-config') {
      if (shelfMode && !reqUrl.searchParams.get('book')?.trim()) {
        sendJson(res, 400, { error: '多书架模式下修改配置必须明确指定 ?book=<dirName>。' });
        return;
      }
      if (req.headers['x-novel-studio'] !== '1' || !req.headers['x-novel-workspace']) {
        sendJson(res, 403, { error: '缺少工作区确认，请刷新工作台。' });
        return;
      }
      try {
        const result = await updateBookConfig(bookRoot, await readJsonBody(req));
        broadcastChange();
        sendJson(res, 200, result);
      } catch (err) {
        if (err instanceof ConfigImpactConflict) {
          sendJson(res, 409, { error: err.message, impactedChapters: err.impactedChapters });
        } else if (err instanceof DraftConflict) {
          sendJson(res, 409, { error: err.message });
        } else {
          sendJson(res, 400, { error: (err as Error).message });
        }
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
    for (const w of watchers.values()) w.close();
    watchers.clear();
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
