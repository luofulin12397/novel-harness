import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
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
        const snapshot = await buildStudioSnapshot(bookRoot);
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify(snapshot));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: (err as Error).message }));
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
