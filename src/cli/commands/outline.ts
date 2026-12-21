import type { Command } from 'commander';
import { validateOutline, type OutlineValidationScope } from '../../domain/index.js';
import { EXIT_CLI_ARG_ERROR, EXIT_VALIDATION_ERROR, NovelError } from '../../errors.js';
import { OutlineScopeSchema } from '../../schemas/index.js';
import {
  CliHandledError,
  writeSuccess,
  type CliIo,
  type GlobalCliOptions,
} from '../output.js';

interface OutlineValidateOptions {
  scope?: string;
}

export function registerOutlineCommand(program: Command, io: CliIo): void {
  const outline = program
    .command('outline')
    .description('Manage and validate the four-level Book -> Part -> Event -> Chapter/Scene outline');

  outline
    .command('validate')
    .description('Validate outline schemas, Scene & Sequel fields, referential integrity, and Story Time coordinates')
    .option('--scope <scope>', 'Validation scope: book, part, event, or chapter')
    .action(async (options: OutlineValidateOptions, cmd: Command) => {
      const globals = cmd.optsWithGlobals<GlobalCliOptions>();
      const bookRoot = globals.book ?? process.cwd();
      const jsonMode = Boolean(globals.json);

      let scope: OutlineValidationScope = 'all';
      if (options.scope !== undefined) {
        const parsed = OutlineScopeSchema.safeParse(options.scope);
        if (!parsed.success) {
          throw new NovelError(
            'INVALID_SCOPE',
            EXIT_CLI_ARG_ERROR,
            `Invalid --scope "${options.scope}". Expected one of: book, part, event, chapter`,
            { scope: options.scope },
          );
        }
        scope = parsed.data;
      }

      const result = await validateOutline(bookRoot, scope);

      if (result.ok) {
        writeSuccess(io, jsonMode, result, (res) =>
          [
            `Outline validation passed (scope: ${res.scope}).`,
            `Books: ${res.counts.books} | Parts: ${res.counts.parts} | Events: ${res.counts.events} | Chapters: ${res.counts.chapters} | Scenes: ${res.counts.scenes}`,
          ].join('\n'),
        );
        return;
      }

      if (jsonMode) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        const lines = [
          `Outline validation failed (scope: ${result.scope}) with ${result.errors.length} error(s):`,
          ...result.errors.map((err) => {
            const location = err.path ? `${err.file} (${err.path})` : err.file;
            return `  - [${err.code}] ${location}: ${err.message}`;
          }),
        ];
        io.stderr(`${lines.join('\n')}\n`);
      }

      throw new CliHandledError(EXIT_VALIDATION_ERROR);
    });
}
