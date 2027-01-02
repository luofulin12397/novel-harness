import { registerPrewrite } from './commands/prewrite.js';
import { registerEditPermission } from './commands/edit-permission.js';
import { registerReviewCommand } from './commands/review.js';
import { registerInkos } from './commands/inkos.js';
import { Command } from 'commander';
import { EXIT_OK, type ExitCode } from '../errors.js';
import { registerContextCommand } from './commands/context.js';
import { registerForeshadowCommand } from './commands/foreshadow.js';
import { registerGateCommand } from './commands/gate.js';
import { registerInitCommand } from './commands/init.js';
import { registerLintCommand } from './commands/lint.js';
import { registerOutlineCommand } from './commands/outline.js';
import { registerSearchCommand } from './commands/search.js';
import { registerStageCommand } from './commands/stage.js';
import { registerStatusCommand } from './commands/status.js';
import { registerStudioCommand } from './commands/studio.js';
import { defaultCliIo, handleCliError, type CliIo } from './output.js';

export function createProgram(io: CliIo = defaultCliIo): Command {
  const program = new Command();

  program
    .name('novel')
    .description('Deterministic AI CLI harness for long-form novel generation')
    .version('0.1.0')
    .option('--book <path>', 'Path to the Book Workspace root', process.cwd())
    .option('--json', 'Emit machine-readable JSON output', false)
    .configureOutput({
      writeOut: (str) => io.stdout(str),
      writeErr: (str) => {
        // Suppress Commander's default error output; handleCliError formats it consistently.
        if (!str.startsWith('error:')) {
          io.stderr(str);
        }
      },
    })
    .exitOverride();

  registerInitCommand(program, io);
  registerInkos(program, io);
  registerStatusCommand(program, io);
  registerOutlineCommand(program, io);
  registerGateCommand(program, io);
  registerSearchCommand(program, io);
  registerStageCommand(program, io);
  registerReviewCommand(program, io);
  registerEditPermission(program, io);
  registerPrewrite(program, io);
  registerForeshadowCommand(program, io);
  registerContextCommand(program, io);
  registerLintCommand(program, io);
  registerStudioCommand(program, io);
  program.command('mcp').description('Serve one Book Workspace over MCP stdio')
    .option('--reader-chapter <id>', 'Expose only the staged reader copy of this chapter')
    .action(async (options: {readerChapter?: string}) => {
      if (program.getOptionValueSource('book') !== 'cli') throw new Error('mcp requires --book <path>');
      const { startMcp } = await import('../mcp/server.js');
      await startMcp(program.opts().book, options.readerChapter);
    });

  return program;
}

export async function runCli(
  argv: string[] = process.argv,
  io: CliIo = defaultCliIo,
): Promise<ExitCode> {
  const jsonMode = argv.includes('--json');
  const program = createProgram(io);

  try {
    await program.parseAsync(argv);
    return EXIT_OK;
  } catch (err) {
    return handleCliError(io, jsonMode && program.args[0] !== 'mcp', err);
  }
}
