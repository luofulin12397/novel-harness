import type { Command } from 'commander';
import { buildContextPack, expandProseContext } from '../../domain/index.js';
import { EXIT_CLI_ARG_ERROR, NovelError } from '../../errors.js';
import { writeSuccess, type CliIo, type GlobalCliOptions } from '../output.js';

interface ContextBuildCliOptions {
  chapter: string;
  budget?: string;
}

interface ContextExpandProseCliOptions {
  chapter: string;
}

function parsePositiveIntOption(raw: string, optionName: string): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new NovelError(
      'INVALID_CLI_OPTION',
      EXIT_CLI_ARG_ERROR,
      `Invalid ${optionName} "${raw}": must be a positive integer`,
      { option: optionName, value: raw },
    );
  }
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new NovelError(
      'INVALID_CLI_OPTION',
      EXIT_CLI_ARG_ERROR,
      `Invalid ${optionName} "${raw}": must be a positive integer`,
      { option: optionName, value: raw },
    );
  }
  return value;
}

export function registerContextCommand(program: Command, io: CliIo): void {
  const context = program
    .command('context')
    .description('Assemble two-stage deterministic Context Packs for Drafter and L2 Consistency Critic');

  context
    .command('build')
    .description('Stage 1: Build a token-budgeted Drafter Context Pack (Pinned Axioms + 2-hop Canon/State + active Foreshadowing + summaries)')
    .requiredOption('--chapter <id>', 'Target Chapter ID (e.g. ch-003)')
    .option('--budget <tokens>', 'Maximum estimated token budget (defaults to book.yaml contextBudget.defaultTokens)')
    .action(async (options: ContextBuildCliOptions, cmd: Command) => {
      const globals = cmd.optsWithGlobals<GlobalCliOptions>();
      const bookRoot = globals.book ?? process.cwd();
      const jsonMode = Boolean(globals.json);

      const budget =
        options.budget !== undefined
          ? parsePositiveIntOption(options.budget, '--budget')
          : undefined;

      const result = await buildContextPack(bookRoot, {
        chapterId: options.chapter,
        ...(budget !== undefined ? { budget } : {}),
      });

      writeSuccess(io, jsonMode, result, (res) => {
        const trimmedLine =
          res.trimmedSections.length > 0
            ? `Trimmed sections: ${res.trimmedSections.join(', ')}`
            : 'Trimmed sections: none';
        return [
          `Context Pack built for Chapter ${res.chapterId} (${res.storyTimeRange.from} -> ${res.storyTimeRange.to})`,
          'Dependency digest: ' + res.dependencyDigest,
          `Tokens: ${res.tokenEstimate} / ${res.tokenBudget}`,
          `Pinned Axioms: ${res.pack.pinnedAxioms.length} | Canon Cards: ${res.pack.canonCards.length} | Active Foreshadowing: ${res.pack.activeForeshadowing.length} | Recent Summaries: ${res.pack.summaries.recentChapters.length}`,
          ...(res.pack.boundary ? ['Part boundary ' + JSON.stringify(res.pack.boundary)] : []),
          trimmedLine,
        ].join('\n');
      });
    });

  context
    .command('expand-prose')
    .description('Stage 2: Scan drafted Chapter prose for all Canon entities and aliases, returning Era-appropriate Canon cards and Story-Time Continuity State')
    .requiredOption('--chapter <id>', 'Target Chapter ID (e.g. ch-003)')
    .action(async (options: ContextExpandProseCliOptions, cmd: Command) => {
      const globals = cmd.optsWithGlobals<GlobalCliOptions>();
      const bookRoot = globals.book ?? process.cwd();
      const jsonMode = Boolean(globals.json);

      const result = await expandProseContext(bookRoot, {
        chapterId: options.chapter,
      });

      writeSuccess(io, jsonMode, result, (res) => {
        const lines = [
          `Prose context expansion for Chapter ${res.chapterId} (${res.chapterFile})`,
          `Detected entities: ${res.detectedEntities.length} | Canon cards: ${res.extraCanon.length} | State slices: ${res.extraState.length}`,
        ];
        for (const entity of res.detectedEntities) {
          const scopeTag = entity.inOutlineScope ? 'in-outline' : 'omitted-from-outline';
          lines.push(
            `  - ${entity.id} (${entity.type}, ${scopeTag}): matched [${entity.matchedTerms.join(', ')}]`,
          );
        }
        return lines.join('\n');
      });
    });
}
