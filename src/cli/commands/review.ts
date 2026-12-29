import type { Command } from 'commander';
import { reviewChapter } from '../../domain/review.js';
import { writeSuccess, type CliIo, type GlobalCliOptions } from '../output.js';

export function registerReviewCommand(program: Command, io: CliIo) {
  const review = program
    .command('review')
    .description('Read back chapter evidence and finalize a staged review');
  for (const action of ['record', 'finalize', 'status', 'revoke'] as const) {
    const command = review.command(action).requiredOption('--chapter <id>', 'Chapter ID');
    if (action === 'record' || action === 'finalize')
      command.option('--round <n>', 'Review round, defaults to current');
    if (action === 'record')
      command
        .requiredOption('--dimension <name>', 'consistency, reader or delta')
        .requiredOption('--severity <level>', 'blocking, warning or info')
        .requiredOption('--message <text>', 'Finding')
        .option('--quote <text>', 'Unique verbatim excerpt')
        .option('--lines <start-end>', 'LF body, inclusive, from 1');
    if (action === 'finalize')
      command.requiredOption('--complete <list>', 'Explicit completion: consistency,reader,delta');
    if (action === 'revoke')
      command
        .requiredOption('--id <finding>', 'Recorded finding ID')
        .requiredOption('--reason <text>', 'Reason for revocation')
        .option('--actor <name>', 'Reviewer');
    command.action(async (options: Parameters<typeof reviewChapter>[2], cmd: Command) => {
      const globals = cmd.optsWithGlobals<GlobalCliOptions>();
      const result = await reviewChapter(globals.book ?? process.cwd(), action, options);
      writeSuccess(io, Boolean(globals.json), result, (r) => JSON.stringify(r, null, 2));
    });
  }
}
