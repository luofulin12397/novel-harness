import type { Command } from 'commander';
import { getWorkspaceStatus } from '../../domain/index.js';
import { writeSuccess, type CliIo, type GlobalCliOptions } from '../output.js';

export function registerStatusCommand(program: Command, io: CliIo): void {
  program
    .command('status')
    .description('Inspect tracked Markdown hashes, dirty/stale states, foreshadowing, and Gates')
    .action(async (_options: Record<string, unknown>, cmd: Command) => {
      const globals = cmd.optsWithGlobals<GlobalCliOptions>();
      const bookRoot = globals.book ?? process.cwd();
      const jsonMode = Boolean(globals.json);

      const result = await getWorkspaceStatus(bookRoot);

      writeSuccess(io, jsonMode, result, (res) => {
        const gateEntries = Object.values(res.gates);
        const lines = [
          `Book: ${res.title} (${res.bookId})`,
          `Path: ${res.bookPath}`,
          `Profile: ${res.profile}`,
          `Dirty: ${res.dirty.length} | Stale: ${res.stale.length} | Unscheduled Foreshadowing: ${res.unscheduledForeshadow.length}`,
          ...(res.migration ? [
            'InkOS: ' + res.migration.status + ' (' + res.migration.facts + ' facts, ' + res.migration.hooks + ' hooks)',
            JSON.stringify(res.migration.watermarks),
            'Coverage gaps: ' + res.migration.coverageGaps.join(', '),
            res.migration.unanchoredHooks + ' hooks without a planted chapter',
            ...(res.migration.adoption
              ? ['Adopted current through ' + res.migration.adoption.throughOrderKey + ' — ' + res.migration.adoption.reason]
              : [...res.migration.conflicts, ...res.migration.budgetOverages.map(b => JSON.stringify(b)), res.migration.reconcile]),
          ] : []),
          ...Object.entries(res.baselines ?? {}).map(([id, head]) =>
            'Baseline ' + id + ' ' + head.hash + (head.cancelled ? ' cancelled ' + head.cancelled : ''),
          ),
          ...(res.prewrite ? ['Prewrite ' + JSON.stringify(res.prewrite)] : []),
          'Gates:',
          ...gateEntries.map((g) => `  - [${g.targetType}] ${g.targetId}: ${g.status}`),
        ];
        return lines.join('\n');
      });
    });
}
