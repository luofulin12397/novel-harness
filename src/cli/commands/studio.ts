import type { Command } from 'commander';
import { startStudioServer } from '../../studio/server.js';
import type { CliIo, GlobalCliOptions } from '../output.js';

export function registerStudioCommand(program: Command, io: CliIo): void {
  program
    .command('studio')
    .description('Launch the local read-only Novel Studio web reader & dashboard (zero LLM calls)')
    .option('--port <number>', 'Port to listen on', '4567')
    .option('--host <address>', 'Host address to bind', '127.0.0.1')
    .action(async (options: { port?: string; host?: string }, cmd: Command) => {
      const globals = cmd.optsWithGlobals<GlobalCliOptions>();
      const bookRoot = globals.book ?? process.cwd();
      const port = Number.parseInt(options.port ?? '4567', 10);
      const host = options.host ?? '127.0.0.1';

      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new Error(`Invalid port: ${options.port}`);
      }

      const running = await startStudioServer({ bookRoot, port, host });
      io.stdout(`Novel Studio running at ${running.url}\n`);
      io.stdout(`Reading workspace: ${running.url}/studio/\n`);
      io.stdout(`Watching book workspace: ${bookRoot}\n`);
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
