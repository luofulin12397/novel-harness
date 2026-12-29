import type { Command } from 'commander';
import { lintBook, lintChapter } from '../../domain/index.js';
import { EXIT_VALIDATION_ERROR } from '../../errors.js';
import {
  CliHandledError,
  writeSuccess,
  type CliIo,
  type GlobalCliOptions,
} from '../output.js';

interface LintCliOptions {
  chapter?: string;
}

export function registerLintCommand(program: Command, io: CliIo): void {
  program
    .command('lint')
    .description('Check Book structure and pinned budgets, or lint a staged Chapter with --chapter')
    .option('--chapter <id>', 'Target Chapter ID (e.g. ch-003)')
    .action(async (options: LintCliOptions, cmd: Command) => {
      const globals = cmd.optsWithGlobals<GlobalCliOptions>();
      const bookRoot = globals.book ?? process.cwd();
      const jsonMode = Boolean(globals.json);

      const result = options.chapter === undefined
        ? await lintBook(bookRoot)
        : await lintChapter(bookRoot, { chapterId: options.chapter });
      const subject = 'chapterId' in result ? `Chapter ${result.chapterId}` : 'Book';

      if (result.ok) {
        writeSuccess(io, jsonMode, result, (res) => {
          const lines = [
            'chapterId' in res ? `L1 Lint passed for Chapter ${res.chapterId} (words: ${res.wordCount}, target: ${res.targetWords[0]}..${res.targetWords[1]}).` : 'Book lint passed.',
          ];
          if (res.warnings.length > 0) {
            lines.push(`Warnings (${res.warnings.length}):`);
            for (const w of res.warnings) {
              const loc = w.path ? `${w.path}: ` : '';
              lines.push(`  - [${w.code}] ${loc}${w.message}`);
            }
          }
          return lines.join('\n');
        });
        return;
      }

      if (jsonMode) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        const lines = [
          `Lint failed for ${subject} with ${result.errors.length} error(s) and ${result.warnings.length} warning(s):`,
          ...result.errors.map((err) => {
            const loc = err.path ? `${err.path}: ` : '';
            return `  - [ERROR:${err.code}] ${loc}${err.message}`;
          }),
          ...result.warnings.map((w) => {
            const loc = w.path ? `${w.path}: ` : '';
            return `  - [WARN:${w.code}] ${loc}${w.message}`;
          }),
        ];
        io.stderr(`${lines.join('\n')}\n`);
      }

      throw new CliHandledError(EXIT_VALIDATION_ERROR);
    });
}
