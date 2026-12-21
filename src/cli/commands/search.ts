import type { Command } from 'commander';
import { searchWorkspace } from '../../domain/index.js';
import { writeSuccess, type CliIo, type GlobalCliOptions } from '../output.js';

interface SearchCommandOptions {
  query?: string;
  entity?: string;
}

export function registerSearchCommand(program: Command, io: CliIo): void {
  program
    .command('search')
    .description('Search Canon Axioms, Era-versioned entities, aliases, and Chapter prose')
    .option('-q, --query <query>', 'Keyword or phrase to search for')
    .option('-e, --entity <id>', 'Canon entity ID to look up across Canon and Chapters')
    .action(async (options: SearchCommandOptions, cmd: Command) => {
      const globals = cmd.optsWithGlobals<GlobalCliOptions>();
      const bookRoot = globals.book ?? process.cwd();
      const jsonMode = Boolean(globals.json);

      const result = await searchWorkspace(bookRoot, {
        ...(options.query !== undefined ? { query: options.query } : {}),
        ...(options.entity !== undefined ? { entity: options.entity } : {}),
      });

      writeSuccess(io, jsonMode, result, (res) => {
        if (res.hits.length === 0) {
          return 'No matches found.';
        }
        return res.hits.map((hit) => `${hit.file}:${hit.line}: ${hit.excerpt}`).join('\n');
      });
    });
}
