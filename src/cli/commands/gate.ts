import type { Command } from 'commander';
import { approveGate, escalateGate } from '../../domain/index.js';
import { writeSuccess, type CliIo, type GlobalCliOptions } from '../output.js';

interface GateCommandOptions {
  target: string;
  note?: string;
}

export function registerGateCommand(program: Command, io: CliIo): void {
  const gate = program
    .command('gate')
    .description('Manage Gate approval and escalation state transitions');

  gate
    .command('approve')
    .description('Approve a validated Gate target and record SHA-256 content hashes')
    .requiredOption('--target <id>', 'Target ID (Book, Part, Event, or Chapter ID)')
    .option('--note <text>', 'Optional approval note recorded in gates ledger and audit log')
    .action(async (options: GateCommandOptions, cmd: Command) => {
      const globals = cmd.optsWithGlobals<GlobalCliOptions>();
      const bookRoot = globals.book ?? process.cwd();
      const jsonMode = Boolean(globals.json);

      const result = await approveGate({
        bookRoot,
        targetId: options.target,
        note: options.note,
      });

      writeSuccess(io, jsonMode, result, (res) => {
        const hashLines = Object.entries(res.sourceHashes).map(
          ([file, hash]) => `  - ${file}: ${hash}`,
        );
        return [
          `Approved [${res.targetType}] ${res.target}: ${res.previousStatus} -> ${res.status}`,
          ...(res.note ? [`Note: ${res.note}`] : []),
          ...(hashLines.length > 0 ? ['Recorded SHA-256 hashes:', ...hashLines] : []),
        ].join('\n');
      });
    });

  gate
    .command('escalate')
    .description('Escalate a Gate target for human review')
    .requiredOption('--target <id>', 'Target ID (Book, Part, Event, or Chapter ID)')
    .option('--note <text>', 'Optional escalation reason recorded in gates ledger and audit log')
    .action(async (options: GateCommandOptions, cmd: Command) => {
      const globals = cmd.optsWithGlobals<GlobalCliOptions>();
      const bookRoot = globals.book ?? process.cwd();
      const jsonMode = Boolean(globals.json);

      const result = await escalateGate({
        bookRoot,
        targetId: options.target,
        note: options.note,
      });

      writeSuccess(io, jsonMode, result, (res) =>
        [
          `Escalated [${res.targetType}] ${res.target}: ${res.previousStatus} -> ${res.status}`,
          ...(res.note ? [`Note: ${res.note}`] : []),
        ].join('\n'),
      );
    });
}
