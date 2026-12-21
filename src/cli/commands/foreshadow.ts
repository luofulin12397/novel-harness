import type { Command } from 'commander';
import {
  demoteForeshadow,
  listForeshadowing,
  scheduleForeshadow,
  type ForeshadowThread,
} from '../../domain/index.js';
import { writeSuccess, type CliIo, type GlobalCliOptions } from '../output.js';

interface ForeshadowListCliOptions {
  asOf?: string;
  all?: boolean;
}

interface ForeshadowScheduleCliOptions {
  id: string;
  part?: string;
  event?: string;
}

interface ForeshadowDemoteCliOptions {
  id: string;
  motif?: string;
}

function formatAnchor(thread: ForeshadowThread): string {
  const parts: string[] = [];
  if (thread.targetAnchor?.partId) {
    parts.push(`part=${thread.targetAnchor.partId}`);
  }
  if (thread.targetAnchor?.eventId) {
    parts.push(`event=${thread.targetAnchor.eventId}`);
  }
  return parts.length > 0 ? parts.join(', ') : 'unanchored';
}

export function registerForeshadowCommand(program: Command, io: CliIo): void {
  const foreshadow = program
    .command('foreshadow')
    .description('Inspect and manage the event-sourced Foreshadowing & Callback ledger');

  foreshadow
    .command('list')
    .description('Replay and list Foreshadowing threads (optionally as of a historical Chapter)')
    .option('--as-of <chapterId>', 'Replay event log up to the specified Chapter ID')
    .option('--all', 'Include retracted threads in output', false)
    .action(async (options: ForeshadowListCliOptions, cmd: Command) => {
      const globals = cmd.optsWithGlobals<GlobalCliOptions>();
      const bookRoot = globals.book ?? process.cwd();
      const jsonMode = Boolean(globals.json);

      const result = await listForeshadowing({
        bookRoot,
        ...(options.asOf !== undefined ? { asOfChapterId: options.asOf } : {}),
        includeRetracted: Boolean(options.all),
      });

      writeSuccess(io, jsonMode, result, (res) => {
        const header = res.asOf
          ? `Foreshadowing threads (as of ${res.asOf}): ${res.counts.total} total, ${res.counts.active} active, ${res.counts.unscheduled} unscheduled, ${res.counts.orphaned} orphaned`
          : `Foreshadowing threads: ${res.counts.total} total, ${res.counts.active} active, ${res.counts.unscheduled} unscheduled, ${res.counts.orphaned} orphaned`;

        if (res.items.length === 0) {
          return `${header}\n(none)`;
        }

        const lines = [header];
        for (const item of res.items) {
          const modeTag = item.revealMode === 'reverse_reveal' ? ' [reverse_reveal]' : '';
          const orphanTag = item.orphanedReason ? ` — ${item.orphanedReason}` : '';
          lines.push(
            `  - ${item.foreshadowId} [${item.status}]${modeTag} (${formatAnchor(item)}): ${item.description}${orphanTag}`,
          );
        }
        return lines.join('\n');
      });
    });

  foreshadow
    .command('schedule')
    .description('Anchor an unscheduled or active Foreshadowing thread to a Part or Event ID')
    .requiredOption('--id <fid>', 'Foreshadowing thread ID (e.g. fs-001)')
    .option('--part <pid>', 'Target Part ID anchor (e.g. part-01)')
    .option('--event <eid>', 'Target Event ID anchor (e.g. ev-006)')
    .action(async (options: ForeshadowScheduleCliOptions, cmd: Command) => {
      const globals = cmd.optsWithGlobals<GlobalCliOptions>();
      const bookRoot = globals.book ?? process.cwd();
      const jsonMode = Boolean(globals.json);

      const result = await scheduleForeshadow({
        bookRoot,
        foreshadowId: options.id,
        ...(options.part !== undefined ? { partId: options.part } : {}),
        ...(options.event !== undefined ? { eventId: options.event } : {}),
      });

      writeSuccess(io, jsonMode, result, (res) =>
        `Scheduled Foreshadowing ${res.updated.foreshadowId} -> status=${res.updated.status} (${formatAnchor(res.updated)})`,
      );
    });

  foreshadow
    .command('demote')
    .description('Demote a Foreshadowing thread into a lightweight Callback entry')
    .requiredOption('--id <fid>', 'Foreshadowing thread ID (e.g. fs-001)')
    .option('--motif <motif>', 'Optional recurring motif label for the Callback')
    .action(async (options: ForeshadowDemoteCliOptions, cmd: Command) => {
      const globals = cmd.optsWithGlobals<GlobalCliOptions>();
      const bookRoot = globals.book ?? process.cwd();
      const jsonMode = Boolean(globals.json);

      const result = await demoteForeshadow({
        bookRoot,
        foreshadowId: options.id,
        ...(options.motif !== undefined ? { motif: options.motif } : {}),
      });

      writeSuccess(io, jsonMode, result, (res) =>
        `Demoted Foreshadowing ${res.updated.foreshadowId} -> Callback ${res.callback.id} (status=${res.updated.status})`,
      );
    });
}
