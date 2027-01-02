import fs from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';
import { startStudioServer } from '../../studio/server.js';
import type { CliIo, GlobalCliOptions } from '../output.js';

export function registerStudioCommand(program: Command, io: CliIo): void {
  program
    .command('studio')
    .description('Launch Novel Studio web reader & dashboard (single book or multi-book shelf)')
    .option('--books-dir <path>', 'Directory containing multiple Book Workspaces (shelf mode)')
    .option('--port <number>', 'Port to listen on', '4567')
    .option('--host <address>', 'Host address to bind', '127.0.0.1')
    .action(async (options: { booksDir?: string; port?: string; host?: string }, cmd: Command) => {
      const globals = cmd.optsWithGlobals<GlobalCliOptions>();
      const port = Number.parseInt(options.port ?? '4567', 10);
      const host = options.host ?? '127.0.0.1';

      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new Error(`Invalid port: ${options.port}`);
      }

      const explicitBook = program.getOptionValueSource('book') === 'cli';
      let serverOpts: { bookRoot?: string; booksDir?: string; port: number; host: string };
      let label: string;

      if (options.booksDir) {
        const booksDir = path.resolve(options.booksDir);
        fs.mkdirSync(booksDir, { recursive: true });
        serverOpts = { booksDir, port, host };
        label = `books shelf: ${booksDir}`;
      } else if (explicitBook) {
        const bookRoot = path.resolve(globals.book ?? process.cwd());
        serverOpts = { bookRoot, port, host };
        label = `book workspace: ${bookRoot}`;
      } else if (fs.existsSync(path.join(process.cwd(), 'book.yaml'))) {
        const bookRoot = process.cwd();
        serverOpts = { bookRoot, port, host };
        label = `book workspace: ${bookRoot}`;
      } else {
        const booksDir = path.resolve(process.cwd(), 'books');
        fs.mkdirSync(booksDir, { recursive: true });
        serverOpts = { booksDir, port, host };
        label = `books shelf: ${booksDir}`;
      }

      const running = await startStudioServer(serverOpts);
      io.stdout(`Novel Studio running at ${running.url}/studio/\n`);
      io.stdout(`Watching ${label}\n`);
      io.stdout('Press Ctrl+C to stop.\n');

      await new Promise<void>((resolve) => {
        const shutdown = () => {
          running.close().finally(() => resolve());
        };
        process.once('SIGINT', shutdown);
        process.once('SIGTERM', shutdown);
      });
    });
}
