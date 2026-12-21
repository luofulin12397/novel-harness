import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createProgram } from '../src/cli/program.js';
import { parseMarkdownWithFrontmatter } from '../src/storage/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const SKILLS_DIR = path.join(REPO_ROOT, 'skills');

const EXPECTED_SKILLS = [
  'novel-orchestrator',
  'novel-planner',
  'novel-drafter',
  'novel-consistency-critic',
  'novel-reader-critic',
  'novel-archivist',
] as const;

function collectRegisteredCliPaths(): Set<string> {
  const program = createProgram();
  const paths = new Set<string>();

  for (const cmd of program.commands) {
    paths.add(cmd.name());
    for (const sub of cmd.commands) {
      paths.add(`${cmd.name()} ${sub.name()}`);
    }
  }

  return paths;
}

describe('PI Agent Skills validation', () => {
  it('contains all 6 required SKILL.md files with valid frontmatter, isolation rules, and real CLI commands', async () => {
    const validCliPaths = collectRegisteredCliPaths();

    for (const skillName of EXPECTED_SKILLS) {
      const skillFile = path.join(SKILLS_DIR, skillName, 'SKILL.md');
      const raw = await fs.readFile(skillFile, 'utf8');
      const parsed = parseMarkdownWithFrontmatter(raw);

      expect(parsed.frontmatter['name']).toBe(skillName);
      expect(typeof parsed.frontmatter['description']).toBe('string');
      expect((parsed.frontmatter['description'] as string).trim().length).toBeGreaterThan(20);

      // Every skill must explicitly forbid direct edits to .novel/
      expect(parsed.body).toMatch(/\.novel\//);
      expect(parsed.body.toLowerCase()).toMatch(/never.*edit.*\.novel\/|never.*read or edit.*\.novel\//);

      // Every referenced `novel <cmd> [subcmd]` invocation must match a real registered CLI command
      const cliMatches = parsed.body.matchAll(/\bnovel\s+([a-z-]+)(?:\s+([a-z-]+))?/g);
      let commandRefCount = 0;

      for (const match of cliMatches) {
        const topCmd = match[1];
        const maybeSub = match[2];
        if (!topCmd || topCmd === 'cli') {
          continue;
        }
        commandRefCount += 1;
        expect(validCliPaths.has(topCmd)).toBe(true);

        if (maybeSub && !maybeSub.startsWith('-')) {
          // If the second token looks like a subcommand (i.e. parent command actually has subcommands),
          // verify the full `parent sub` pair is registered.
          const parentHasSubcommands = [...validCliPaths].some((p) => p.startsWith(`${topCmd} `));
          if (parentHasSubcommands) {
            expect(validCliPaths.has(`${topCmd} ${maybeSub}`)).toBe(true);
          }
        }
      }

      expect(commandRefCount).toBeGreaterThan(0);
    }

    // Verify Critics enforce isolation from Drafter scratchpad
    for (const criticSkill of ['novel-consistency-critic', 'novel-reader-critic']) {
      const raw = await fs.readFile(path.join(SKILLS_DIR, criticSkill, 'SKILL.md'), 'utf8');
      expect(raw.toLowerCase()).toContain('scratchpad');
    }

    // Consistency Critic must reference `novel context expand-prose`
    const consistencyRaw = await fs.readFile(
      path.join(SKILLS_DIR, 'novel-consistency-critic', 'SKILL.md'),
      'utf8',
    );
    expect(consistencyRaw).toContain('novel context expand-prose');

    // Archivist must reference `novel stage submit` and verbatim `evidenceQuote`
    const archivistRaw = await fs.readFile(
      path.join(SKILLS_DIR, 'novel-archivist', 'SKILL.md'),
      'utf8',
    );
    expect(archivistRaw).toContain('novel stage submit');
    expect(archivistRaw).toContain('evidenceQuote');
  });
});
