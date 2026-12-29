import fs from 'node:fs/promises';
import type { Command } from 'commander';
import { EXIT_CLI_ARG_ERROR, NovelError } from '../../errors.js';
import { editPermission, type EditOptions } from '../../domain/edit-permission.js';
import { writeSuccess, type CliIo, type GlobalCliOptions } from '../output.js';

async function load(value: string | undefined) {
  if (value === undefined) return;
  try {
    return JSON.parse(value.startsWith('@') ? await fs.readFile(value.slice(1), 'utf8') : value);
  } catch {
    throw new NovelError('INVALID_EDIT_INPUT', EXIT_CLI_ARG_ERROR, 'Provide JSON or @path to a JSON file');
  }
}
export function registerEditPermission(program: Command, io: CliIo) {
  const edit = program
    .command('edit-permission')
    .description('Authorize byte-exact revisions of committed chapters');
  for (const action of ['lock', 'narrow', 'verify', 'clear'] as const) {
    const cmd = edit.command(action).requiredOption('--chapter <id>', 'Committed chapter ID');
    if (action === 'lock' || action === 'clear')
      cmd
        .requiredOption('--actor <name>', 'Author')
        .requiredOption('--reason <text>', 'Authorization or cancellation reason');
    if (action === 'lock')
      cmd
        .requiredOption('--baseline-hash <sha256>', 'Committed chapter hash from status')
        .option('--reauthorize <id>', 'Acknowledge a cancelled permission ID');
    if (action === 'lock' || action === 'narrow')
      cmd.requiredOption(
        '--ranges <json>',
        '[[start,end],...] or @file, zero-based UTF-8 byte offsets including Markdown frontmatter, end excluded',
      );
    if (action === 'narrow' || action === 'verify')
      cmd.option(
        '--replacements <json>',
        '[{start,end,text},...] or @file relative to original bytes. Withdrawn bytes must match the original.',
      );
    cmd.action(
      async (options: EditOptions & { ranges?: string; replacements?: string }, command: Command) => {
        const globals = command.optsWithGlobals<GlobalCliOptions>();
        const result = await editPermission(globals.book ?? process.cwd(), action, {
          ...options,
          ranges: await load(options.ranges),
          replacements: await load(options.replacements),
        });
        writeSuccess(io, Boolean(globals.json), result, (r) => JSON.stringify(r, null, 2));
      },
    );
  }
}
