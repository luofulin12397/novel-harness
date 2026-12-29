import type { Command } from 'commander';
import { isNovelError, EXIT_VALIDATION_ERROR } from '../../errors.js';
import { importInkos, reconcile } from '../../domain/import-inkos.js';
import { CliHandledError, writeSuccess, type CliIo, type GlobalCliOptions } from '../output.js';

export function registerInkos(program: Command, io: CliIo) {
  program
    .command('import-inkos <source-dir>')
    .description('Preserve an InkOS work in a new sibling workspace')
    .option('--out <book-dir>', 'Unused destination under an existing directory')
    .action(async (input: string, options: { out?: string }, cmd: Command) => {
      const json = Boolean(cmd.optsWithGlobals<GlobalCliOptions>().json);
      try {
        const result = await importInkos(input, options.out);
        writeSuccess(io, json, result, (r) =>
          [
            r.status + ' ' + r.bookPath,
            r.chapters.length + ' chapters, ' + r.facts + ' facts, ' + r.hooks + ' hooks',
            ...r.conflicts,
            ...r.budgetOverages.map((b) => JSON.stringify(b)),
            String(r.reconcile),
          ].join('\n'),
        );
      } catch (e) {
        const error = isNovelError(e)
          ? e.toJSON()
          : {
              code: 'IMPORT_FAILED',
              message: e instanceof Error ? e.message : String(e),
              exitCode: EXIT_VALIDATION_ERROR,
            };
        if (json) io.stdout(JSON.stringify({ ok: false, status: 'not_published', error }) + '\n');
        else io.stderr('not_published [' + error.code + '] ' + error.message + '\n');
        throw new CliHandledError(error.exitCode);
      }
    });

  program
    .command('reconcile-inkos')
    .description(
      'Confirm the preserved current snapshot after checking conflicts and slimming pinned content',
    )
    .requiredOption('--adopt <baseline>', 'Verified projection: current')
    .requiredOption('--reason <text>', 'Author justification')
    .requiredOption('--through-order-key <key>', 'Last Story Time covered by the imported snapshot')
    .action(async (options: Parameters<typeof reconcile>[1], cmd: Command) => {
      const globals = cmd.optsWithGlobals<GlobalCliOptions>();
      const result = await reconcile(globals.book ?? process.cwd(), options);
      writeSuccess(io, Boolean(globals.json), result, (r) => r.status);
    });
}
