import type { Command } from 'commander';
import { prewrite } from '../../domain/prewrite.js';
import { writeSuccess, type CliIo, type GlobalCliOptions } from '../output.js';
export function registerPrewrite(program: Command, io: CliIo) {
  const group = program.command('prewrite').description('Plan L0–L4 and prepare rolling Part plans');
  for (const action of ['init', 'status', 'record-stage', 'approve', 'next-part'] as const) {
    const cmd = group.command(action);
    if (action === 'approve' || action === 'record-stage')
      cmd.requiredOption('--stage <id>', 'L0..L4 or a Part ID');
    if (action === 'record-stage' || action === 'next-part')
      cmd
        .option(
          '--file <paths...>',
          'Book-relative artifacts, required for L0..L2. L3 reads Part budgets and L4 reads the first Part events.',
        )
        .option('--verdict <value>', 'pass or revise', 'pass');
    if (action !== 'status' && action !== 'approve') cmd.option('--actor <name>', 'Operator');
    if (action === 'approve')
      cmd
        .requiredOption('--actor <name>', 'Approver')
        .option('--override', 'Accept a revise verdict')
        .option('--reason <text>', 'Override justification');
    if (action === 'next-part')
      cmd.option(
        '--activate',
        'Switch to the approved candidate after rechecking summaries. Without this flag prepare it only.',
      );
    cmd.action(async (options: Parameters<typeof prewrite>[2], command: Command) => {
      const globals = command.optsWithGlobals<GlobalCliOptions>();
      const result = await prewrite(globals.book ?? process.cwd(), action, options);
      writeSuccess(io, Boolean(globals.json), result, (r) => JSON.stringify(r, null, 2));
    });
  }
}
