import fs from 'node:fs/promises';
import { EXIT_GATE_BLOCK, NovelError } from '../errors.js';
import type { ContextBudgetConfig } from '../schemas/index.js';
import { resolveWithinBookRoot, WORKSPACE_PATHS } from '../storage/index.js';
import { loadCanon, type CanonStore } from './canon.js';

export interface PinnedBudgetMeasurement {
  styleGuide: string;
  axiomsChars: number;
  axiomsLimit: number;
  styleChars: number;
  styleLimit: number;
  violations: Array<{ paths: string[]; measured: number; limit: number; overage: number }>;
}

export async function measurePinnedBudget(
  root: string,
  budget: ContextBudgetConfig,
  store?: CanonStore,
): Promise<PinnedBudgetMeasurement> {
  const { axioms } = store ?? await loadCanon(root);
  const file = WORKSPACE_PATHS.styleGuide;
  const guide = await fs.readFile(resolveWithinBookRoot(root, file), 'utf8').catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return '';
    throw err;
  });
  const styleGuide = guide.replace(/\r\n?/g, '\n');
  const axiomsChars = axioms.reduce((sum, a) => sum + a.eras.reduce((n, era) => n + [...era.content].length, 0), 0);
  const styleChars = [...styleGuide].length;
  const measurements = [
    { paths: axioms.map((a) => a.file), measured: axiomsChars, limit: budget.maxPinnedAxiomsChars },
    { paths: [file], measured: styleChars, limit: budget.maxStyleGuideChars },
  ];
  const violations = measurements
    .filter((m) => m.measured > m.limit)
    .map((m) => ({ ...m, overage: m.measured - m.limit }));

  return {
    styleGuide,
    axiomsChars,
    axiomsLimit: budget.maxPinnedAxiomsChars,
    styleChars,
    styleLimit: budget.maxStyleGuideChars,
    violations,
  };
}

export async function checkPinnedBudget(
  root: string,
  budget: ContextBudgetConfig,
  store?: CanonStore,
): Promise<string> {
  const measured = await measurePinnedBudget(root, budget, store);
  if (measured.violations.length) {
    const message = measured.violations
      .map(({ paths, measured: m, limit, overage }) =>
        `${paths.join(', ')}: measured=${m}, limit=${limit}, overage=${overage} code points`,
      )
      .join('; ');
    throw new NovelError('PINNED_BUDGET_EXCEEDED', EXIT_GATE_BLOCK, message, measured.violations);
  }
  return measured.styleGuide;
}
