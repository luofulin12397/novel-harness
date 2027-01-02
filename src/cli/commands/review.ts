import type { Command } from 'commander';
import { readStagedProse, reviewChapter } from '../../domain/review.js';
import { writeSuccess, type CliIo, type GlobalCliOptions } from '../output.js';

export function registerReviewCommand(program: Command, io: CliIo) {
  const review = program
    .command('review')
    .description('Read back chapter evidence and finalize a staged review');
  review.command('reader').description('Read only staged prose and version identifiers')
    .requiredOption('--chapter <id>', 'Chapter ID')
    .action(async (options: {chapter:string}, cmd: Command) => {
      const globals = cmd.optsWithGlobals<GlobalCliOptions>();
      const copy = await readStagedProse(globals.book ?? process.cwd(),options.chapter);
      writeSuccess(io,Boolean(globals.json),copy,r => JSON.stringify(r,null,2));
    });
  for (const action of ['record', 'acknowledge', 'finalize', 'status', 'revoke'] as const) {
    const command = review.command(action).requiredOption('--chapter <id>', 'Chapter ID');
    if (action === 'acknowledge')
      command.description('Record a completed Studio review from an independent critic session')
        .requiredOption('--role <name>', 'reader or consistency (including delta)')
        .requiredOption('--session-id <id>', 'Critic session ID')
        .option('--round <n>', 'Round at dispatch, required after round one')
        .requiredOption('--expected-content-hash <hash>', 'Content hash from the reviewed copy')
        .requiredOption('--expected-submission-id <id>', 'Submission ID from the reviewed copy');
    if (action === 'record' || action === 'finalize')
      command.option('--round <n>', 'Review round, defaults to current')
        .option('--expected-content-hash <hash>', 'Content hash from the reviewed copy')
        .option('--expected-submission-id <id>', 'Submission ID from the reviewed copy');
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
