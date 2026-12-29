import fs from 'node:fs/promises';
import { EXIT_GATE_BLOCK, NovelError } from '../errors.js';
import type { ContextBudgetConfig } from '../schemas/index.js';
import { resolveWithinBookRoot, WORKSPACE_PATHS } from '../storage/index.js';
import { loadCanon, type CanonStore } from './canon.js';

export async function checkPinnedBudget(
  root: string,
  budget: ContextBudgetConfig,
  store?: CanonStore,
): Promise<string> {
  const { axioms } = store ?? await loadCanon(root);
  const file = WORKSPACE_PATHS.styleGuide;
  const guide = await fs.readFile(resolveWithinBookRoot(root, file), 'utf8').catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return '';
    throw err;
  });
  const styleGuide = guide.replace(/\r\n?/g, '\n');
  const measurements = [
    {
      paths: axioms.map(a => a.file),
      measured: axioms.reduce((sum, a) => sum + a.eras.reduce((n, era) => n + [...era.content].length, 0), 0),
      limit: budget.maxPinnedAxiomsChars,
    },
    { paths: [file], measured: [...styleGuide].length, limit: budget.maxStyleGuideChars },
  ];
  const violations = measurements.filter(m => m.measured > m.limit)
    .map(m => ({ ...m, overage: m.measured - m.limit }));
  if (violations.length) {
    const message = violations.map(({ paths, measured, limit, overage }) =>
      `${paths.join(', ')}: measured=${measured}, limit=${limit}, overage=${overage} code points`
    ).join('; ');
    throw new NovelError('PINNED_BUDGET_EXCEEDED', EXIT_GATE_BLOCK, message, violations);
  }
  return styleGuide;
}
