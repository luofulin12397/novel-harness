import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDocument } from 'yaml';
import { z } from 'zod';
import { MCP_TOOLS_META, type McpToolMeta } from '../mcp/tools-meta.js';
import { AuditEntrySchema, BookConfigSchema, GatesLedgerSchema, type BookConfig } from '../schemas/index.js';
import {
  appendJsonl,
  atomicWriteFile,
  parseMarkdownWithFrontmatter,
  pathExists,
  readJsonFile,
  resolveWithinBookRoot,
  sha256String,
  withWorkspaceLock,
  WORKSPACE_PATHS,
} from '../storage/index.js';
import { CommitTransaction } from '../storage/transaction.js';
import { DraftConflict } from './drafts.js';

export interface RepoSkillInfo {
  dirName: string;
  name: string;
  description: string;
}

export interface StudioCapabilities {
  mcp: {
    serverName: string;
    tools: readonly McpToolMeta[];
    commands: {
      host: string;
      container: string;
    };
  };
  skillsLabel: string;
  skills: RepoSkillInfo[];
}

export class ConfigImpactConflict extends DraftConflict {
  readonly impactedChapters: string[];
  constructor(message: string, impactedChapters: string[]) {
    super(message);
    this.impactedChapters = impactedChapters;
  }
}

export const BookConfigPatchSchema = z.object({
  expectedHash: z.string().regex(/^[a-f0-9]{64}$/),
  acknowledgedImpact: z.array(z.string()).optional(),
  patch: z
    .object({
      title: z.string().trim().min(1).max(120).optional(),
      author: z.string().trim().max(120).optional(),
      targetChapters: z.number().int().positive().max(10000).nullable().optional(),
      contextBudget: z
        .object({
          defaultTokens: z.number().int().positive().max(200000).optional(),
        })
        .strict()
        .optional(),
    })
    .strict(),
}).strict();

function repoRootDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '../..');
}

async function scanRepoSkills(): Promise<RepoSkillInfo[]> {
  const skillsDir = path.join(repoRootDir(), 'skills');
  try {
    const entries = await fs.readdir(skillsDir, { withFileTypes: true });
    const skills: RepoSkillInfo[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skillFile = path.join(skillsDir, entry.name, 'SKILL.md');
      try {
        const raw = await fs.readFile(skillFile, 'utf8');
        const parsed = parseMarkdownWithFrontmatter<Record<string, unknown>>(raw, undefined, skillFile);
        const fm = parsed.frontmatter;
        skills.push({
          dirName: entry.name,
          name: typeof fm.name === 'string' && fm.name.trim() ? fm.name.trim() : entry.name,
          description: typeof fm.description === 'string' ? fm.description.trim() : '',
        });
      } catch {
        // Ignore directories without valid SKILL.md
      }
    }
    skills.sort((a, b) => a.dirName.localeCompare(b.dirName));
    return skills;
  } catch {
    return [];
  }
}

export async function getStudioCapabilities(bookRoot: string): Promise<StudioCapabilities> {
  const resolvedRoot = path.resolve(bookRoot);
  const bookFolderName = path.basename(resolvedRoot);
  const skills = await scanRepoSkills();
  return {
    mcp: {
      serverName: 'novel-harness',
      tools: MCP_TOOLS_META,
      commands: {
        host: `novel mcp --book "${resolvedRoot}"`,
        container: `novel mcp --book "/workspace/books/${bookFolderName}"`,
      },
    },
    skillsLabel: '仓库提供的技能',
    skills,
  };
}

export async function listImpactedChapters(bookRoot: string): Promise<string[]> {
  const gatesPath = resolveWithinBookRoot(bookRoot, WORKSPACE_PATHS.gates);
  if (!(await pathExists(gatesPath))) return [];
  const ledger = await readJsonFile(gatesPath, GatesLedgerSchema);
  const impacted: string[] = [];
  for (const [key, gate] of Object.entries(ledger.gates)) {
    if (key.startsWith('prewrite:')) continue;
    const isStaged = gate.status === 'staged';
    const isApprovedUncommitted = gate.status === 'approved' && !gate.committedDeltaHash;
    if (isStaged || isApprovedUncommitted) {
      impacted.push(key);
    }
  }
  impacted.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return impacted;
}

export interface UpdateBookConfigResult {
  config: BookConfig;
  configHash: string;
  impactedChapters: string[];
}

export async function updateBookConfig(
  bookRoot: string,
  input: unknown,
  opts?: {
    appendAudit?: (auditPath: string, entry: z.infer<typeof AuditEntrySchema>) => Promise<void>;
  },
): Promise<UpdateBookConfigResult> {
  const parsed = BookConfigPatchSchema.parse(input);
  const root = path.resolve(bookRoot);
  const bookYamlPath = resolveWithinBookRoot(root, WORKSPACE_PATHS.bookConfig);
  const auditPath = resolveWithinBookRoot(root, WORKSPACE_PATHS.audit);

  return withWorkspaceLock(root, async () => {
    const rawBytes = await fs.readFile(bookYamlPath);
    const currentHash = sha256String(rawBytes);
    if (currentHash !== parsed.expectedHash) {
      throw new DraftConflict('book.yaml 已被其他进程修改，请刷新后重试。');
    }

    const impactedChapters = await listImpactedChapters(root);
    if (impactedChapters.length > 0) {
      const ack = new Set(parsed.acknowledgedImpact ?? []);
      const unacknowledged = impactedChapters.filter((id) => !ack.has(id));
      if (parsed.acknowledgedImpact === undefined || unacknowledged.length > 0) {
        throw new ConfigImpactConflict(
          `当前有未提交的暂存/已过审章节（${impactedChapters.join(', ')}），修改配置前需确认影响范围。`,
          impactedChapters,
        );
      }
    }

    const rawText = rawBytes.toString('utf8');
    const doc = parseDocument(rawText);
    const changedKeys: string[] = [];

    if (parsed.patch.title !== undefined) {
      doc.set('title', parsed.patch.title);
      changedKeys.push('title');
    }
    if (parsed.patch.author !== undefined) {
      if (parsed.patch.author === '') doc.delete('author');
      else doc.set('author', parsed.patch.author);
      changedKeys.push('author');
    }
    if (parsed.patch.targetChapters !== undefined) {
      if (parsed.patch.targetChapters === null) doc.delete('targetChapters');
      else doc.set('targetChapters', parsed.patch.targetChapters);
      changedKeys.push('targetChapters');
    }
    if (parsed.patch.contextBudget?.defaultTokens !== undefined) {
      doc.setIn(['contextBudget', 'defaultTokens'], parsed.patch.contextBudget.defaultTokens);
      changedKeys.push('contextBudget.defaultTokens');
    }

    const validated = BookConfigSchema.parse(doc.toJS());
    const nextYaml = doc.toString();

    const auditEntry = AuditEntrySchema.parse({
      timestamp: new Date().toISOString(),
      actor: 'studio-author',
      action: 'studio.config.update',
      target: 'book.yaml',
      details: {
        changedKeys,
        impactedChapters,
      },
    });

    const tx = new CommitTransaction();
    await tx.snapshot(bookYamlPath, rawBytes);
    await tx.snapshot(auditPath);
    try {
      await atomicWriteFile(bookYamlPath, nextYaml);
      const writeAudit =
        opts?.appendAudit ??
        (async (p: string, entry: z.infer<typeof AuditEntrySchema>) => {
          await appendJsonl(p, entry, AuditEntrySchema);
        });
      await writeAudit(auditPath, auditEntry);
    } catch (err) {
      await tx.rollback();
      throw err;
    }

    return {
      config: validated,
      configHash: sha256String(Buffer.from(nextYaml, 'utf8')),
      impactedChapters,
    };
  });
}
