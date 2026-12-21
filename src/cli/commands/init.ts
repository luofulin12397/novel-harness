import type { Command } from 'commander';
import { DEFAULT_PROFILE_NAME, initBookWorkspace } from '../../domain/index.js';
import { writeSuccess, type CliIo, type GlobalCliOptions } from '../output.js';

interface InitCommandOptions {
  title: string;
  profile?: string;
  force?: boolean;
}

export function registerInitCommand(program: Command, io: CliIo): void {
  program
    .command('init')
    .description('Initialize a new Book Workspace with default Genre Profile and ledgers')
    .requiredOption('--title <name>', 'Title of the Book')
    .option('--profile <name>', 'Built-in Genre Profile name', DEFAULT_PROFILE_NAME)
    .option('--force', 'Initialize even if the target directory is not empty', false)
    .action(async (options: InitCommandOptions, cmd: Command) => {
      const globals = cmd.optsWithGlobals<GlobalCliOptions>();
      const bookRoot = globals.book ?? process.cwd();
      const jsonMode = Boolean(globals.json);

      const result = await initBookWorkspace({
        bookRoot,
        title: options.title,
        profile: options.profile,
        force: options.force,
      });

      writeSuccess(io, jsonMode, result, (res) => {
        const lines = [
          `Initialized Book Workspace: ${res.title} (${res.bookId})`,
          `Path: ${res.bookPath}`,
          `Genre Profile: ${res.profile}`,
          `Created ${res.createdFiles.length} files.`,
        ];
        return lines.join('\n');
      });
    });
}
