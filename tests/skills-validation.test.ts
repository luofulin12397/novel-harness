import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createProgram } from '../src/cli/program.js';
import { parseMarkdownWithFrontmatter } from '../src/storage/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const SKILLS_DIR = path.join(REPO_ROOT, 'skills');

const CORE_SKILLS = [
  'novel-orchestrator',
  'novel-planner',
  'novel-drafter',
  'novel-consistency-critic',
  'novel-reader-critic',
  'novel-archivist',
] as const;

const ALL_SKILLS = [...CORE_SKILLS, 'novel-chief-editor'] as const;

// Parse the documented argv with Commander itself. Replace leaf actions so examples
// cannot write a workspace, even if a new subcommand is registered later.
async function validate(example: string) {
  const program = createProgram({ stdout: () => {}, stderr: () => {} });
  let selected = false;
  function visit(cmd: typeof program) {
    cmd.exitOverride().allowExcessArguments(false);
    if (cmd.commands.length) cmd.commands.forEach(visit);
    else
      cmd.action(() => {
        selected = true;
      });
  }
  visit(program);
  const args = example
    .match(/"[^"]*"|'[^']*'|[^\s]+/g)!
    .slice(1)
    .map((s) => s.replace(/^(['"])(.*)\1$/, '$2'));
  if (args.some((arg) => arg.startsWith('--critic-report')))
    throw Error('External reports cannot authorize commit');
  await program.parseAsync(args, { from: 'user' });
  if (!selected) throw Error('Expected a leaf command');
}
const reference = 'novel-orchestrator/references/prewriting.md';
const extraReferences = [
  'novel-orchestrator/references/revision.md',
];
describe('Host-Agent CLI contracts', () => {
  it('covers the installed skills and the workflow reference', async () => {
    const installed = (await fs.readdir(SKILLS_DIR, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
    expect(installed.sort()).toEqual([...ALL_SKILLS].sort());
    const ref = await fs.readFile(path.join(SKILLS_DIR, reference), 'utf8');
    for (const action of ['init', 'record-stage', 'approve', 'status', 'next-part'])
      expect(ref).toContain('novel prewrite ' + action);
  });
  it.each(CORE_SKILLS)('%s preserves workflow, ownership and isolation', async (name) => {
    const raw = await fs.readFile(path.join(SKILLS_DIR, name, 'SKILL.md'), 'utf8');
    const { frontmatter, body } = parseMarkdownWithFrontmatter(raw);
    expect(frontmatter.name).toBe(name);
    expect(frontmatter.description).toEqual(expect.any(String));
    expect(String(frontmatter.description).trim().length).toBeGreaterThan(20);
    for (const term of [
      'zero-LLM',
      'subscription',
      '3-step',
      '4-step',
      'L0–L4',
      'novel review record',
      'novel review finalize',
      'novel review revoke',
      'novel edit-permission',
      'prewriting.md',
    ])
      expect(body).toContain(term);
    expect(body).toMatch(/never.*edit.*\.novel\//i);
    expect(body).toMatch(/independen/i);
    if (name.endsWith('-critic')) expect(body).toContain('scratchpad');
    if (name === 'novel-consistency-critic') expect(body).toContain('novel context expand-prose');
    if (name === 'novel-archivist') {
      expect(body).toContain('novel stage submit');
      expect(body).toContain('evidenceQuote');
    }
    const link = body.match(/\]\(([^)]+prewriting\.md)\)/)?.[1];
    expect(path.resolve(SKILLS_DIR, name, link ?? '')).toBe(path.join(SKILLS_DIR, reference));
  });
  it('novel-chief-editor preserves read-only holistic audit contract', async () => {
    const raw = await fs.readFile(path.join(SKILLS_DIR, 'novel-chief-editor/SKILL.md'), 'utf8');
    const { frontmatter, body } = parseMarkdownWithFrontmatter(raw);
    expect(frontmatter.name).toBe('novel-chief-editor');
    expect(String(frontmatter.description).trim().length).toBeGreaterThan(20);
    expect(body).toMatch(/never modify/i);
    expect(body).toContain('novel status --json');
  });
  it.each([...ALL_SKILLS.map((s) => s + '/SKILL.md'), reference, ...extraReferences])(
    'parses every invocation in %s',
    async (file) => {
      const raw = await fs.readFile(path.join(SKILLS_DIR, file), 'utf8');
      const lines = raw.replace(/\\\r?\n\s*/g, ' ').split(/\r?\n/);
      let count = 0;
      for (const [index, line] of lines.entries()) {
        for (const match of line.matchAll(/\bnovel[ \t]+[^\x60\n]+/g)) {
          const command = match[0].trim();
          try {
            await validate(command);
          } catch (err) {
            throw Error(file + ' line ' + (index + 1) + ' ' + command + ' ' + err);
          }
          count++;
        }
      }
      expect(count).toBeGreaterThan(0);
    },
  );
  it.each([
    'novel unknown',
    'novel stage invented',
    'novel status --unknown',
    'novel --json review finalize --chapter ch-006 --complete delta --quote wrong',
    'novel stage submit --chapter ch-006',
    'novel stage commit --chapter ch-006 --critic-report x',
  ])('rejects drift in %s', async (command) => {
    await expect(validate(command)).rejects.toThrow();
  });
});
