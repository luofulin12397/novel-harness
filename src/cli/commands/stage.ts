import type { Command } from 'commander';
import { stageCommit, stageDiscard, stageSubmit } from '../../domain/index.js';
import { writeSuccess, type CliIo, type GlobalCliOptions } from '../output.js';

interface StageSubmitCliOptions {
  choice?: string;
  chapter: string;
  file: string;
  dependencyDigest?: string;
}

interface StageDiscardCliOptions {
  chapter: string;
}

interface StageCommitCliOptions {
  chapter: string;
  criticReport?: string;
}

export function registerStageCommand(program: Command, io: CliIo): void {
  const stage = program
    .command('stage')
    .description('Manage transactional Archivist Staging State Deltas');

  stage
    .command('submit')
    .description('Validate and stage an evidence-backed State Delta for a Chapter')
    .requiredOption('--chapter <id>', 'Chapter ID (e.g. ch-001)')
    .option('--dependency-digest <hash>', 'Context Pack dependency digest')
    .option('--choice <id>', 'Exact Studio selection ID for this revision')
    .requiredOption('--file <delta.json>', 'Path to the State Delta JSON file')
    .action(async (options: StageSubmitCliOptions, cmd: Command) => {
      const globals = cmd.optsWithGlobals<GlobalCliOptions>();
      const bookRoot = globals.book ?? process.cwd();
      const jsonMode = Boolean(globals.json);

      const result = await stageSubmit({
        bookRoot,
        chapterId: options.chapter,
        deltaFilePath: options.file,
        choiceId: options.choice,
        dependencyDigest: options.dependencyDigest,
      });

      writeSuccess(io, jsonMode, result, (res) => {
        const lines = [
          `Staged State Delta for ${res.chapterId} -> ${res.stagingPath}`,
          `Submission: ${res.submission.id}`,
          `Scenes: ${res.sceneCount}, Mutations: ${res.mutationCount}, Read-Set: ${res.readSetCount}`,
        ];
        if (res.warnings.length > 0) {
          lines.push(`Warnings: ${res.warnings.join('; ')}`);
        }
        return lines.join('\n');
      });
    });

  stage
    .command('discard')
    .description('Discard an uncommitted Staging State Delta with zero ledger side effects')
    .requiredOption('--chapter <id>', 'Chapter ID (e.g. ch-001)')
    .action(async (options: StageDiscardCliOptions, cmd: Command) => {
      const globals = cmd.optsWithGlobals<GlobalCliOptions>();
      const bookRoot = globals.book ?? process.cwd();
      const jsonMode = Boolean(globals.json);

      const result = await stageDiscard({
        bookRoot,
        chapterId: options.chapter,
      });

      writeSuccess(io, jsonMode, result, (res) =>
        res.existed
          ? `Discarded Staging State Delta for ${res.chapterId}`
          : `No Staging State Delta found for ${res.chapterId} (already clean)`,
      );
    });

  stage
    .command('commit')
    .description('Atomically commit a verified Staging State Delta into Continuity State')
    .requiredOption('--chapter <id>', 'Chapter ID (e.g. ch-001)')
    .option('--critic-report <file>', 'Unsupported. Use review finalize instead')
    .action(async (options: StageCommitCliOptions, cmd: Command) => {
      const globals = cmd.optsWithGlobals<GlobalCliOptions>();
      const bookRoot = globals.book ?? process.cwd();
      const jsonMode = Boolean(globals.json);

      const result = await stageCommit({
        bookRoot,
        chapterId: options.chapter,
        criticReportPath: options.criticReport,
      });

      writeSuccess(io, jsonMode, result, (res) =>
        [
          `Committed Chapter ${res.chapterId} (${res.committedScenes.length} scene(s): ${res.committedScenes.join(', ')})`,
          `Gate status: ${res.status}`,
          `Delta hash: ${res.committedDeltaHash}`,
          ...(res.staleImpacted.length > 0
            ? [
                `Stale impacted chapters: ${res.staleImpacted.join(', ')}`,
                ...res.staleConflicts.map((item) => `  - ${item.chapterId}: ${item.conflict.summary}`),
              ]
            : []),
        ].join('\n'),
      );
    });
}
