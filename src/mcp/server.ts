import fs from 'node:fs/promises';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { buildContextPack, getWorkspaceStatus, reviewChapter } from '../domain/index.js';
import { editPermission } from '../domain/edit-permission.js';
import { revisionHandoff } from '../studio/review.js';
import { readStagedProse } from '../domain/review.js';
import { replacementsSchema } from '../domain/edit-ranges.js';
import { assertValidWorkspace, resolveWithinBookRoot, sha256String } from '../storage/index.js';
import { readEditorNotes } from '../studio/notes.js';
import { isNovelError } from '../errors.js';
import { getMcpToolMeta, type McpToolName } from './tools-meta.js';

const chapterId = z.string().regex(/^[a-zA-Z0-9_-]+$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const version = { chapterId, permissionId: z.string().uuid(), baselineHash: hash, candidateHash: hash };

function receipt(result: Awaited<ReturnType<typeof editPermission>>) {
  const { permissionId, baselineHash, ranges, contentHash, verified } = result;
  return { permissionId, baselineHash, ranges, candidateHash: contentHash ?? baselineHash, verified };
}

export async function createNovelMcp(book: string, readerChapter?: string) {
  const root = await fs.realpath(book);
  await assertValidWorkspace(root);
  const server = new McpServer({ name: 'novel-harness', version: '0.1.0' });

  function tool<S extends z.ZodRawShape>(
    name: string, description: string, readOnlyHint: boolean, shape: S,
    run: (input: z.output<z.ZodObject<S>>) => Promise<unknown>,
  ) {
    const inputSchema = z.object(shape).strict();
    server.registerTool(name, {
      description, inputSchema, annotations: { readOnlyHint, openWorldHint: false },
    }, async (input) => {
      try {
        const data = await run(input);
        return { content: [{ type: 'text', text: JSON.stringify(data) }] };
      } catch (error) {
        const message = isNovelError(error) ? error.code + ': ' + error.message :
          error instanceof Error ? error.message : 'Operation failed';
        return { isError: true, content: [{ type: 'text', text: message }] };
      }
    });
  }

  // 单章读者进程不注册通用工具。校验失败时也不返回可能包含设定或文件内容的错误详情。
  if (readerChapter !== undefined) {
    const id = chapterId.parse(readerChapter);
    tool('getReviewStatus', '只读取指定章节的已暂存正文及版本编号。', true,
      {chapterId:z.literal(id).optional(),view:z.literal('reader').optional()}, async () => {
        try { return await readStagedProse(root,id); }
        catch { throw new Error('READER_COPY_UNAVAILABLE: 请协调者核对暂存及依赖。'); }
      });
    return server;
  }

  function registerNamedTool<S extends z.ZodRawShape>(
    name: McpToolName,
    shape: S,
    run: (input: z.output<z.ZodObject<S>>) => Promise<unknown>,
  ) {
    const meta = getMcpToolMeta(name);
    tool(meta.name, meta.description, meta.readOnly, shape, run);
  }

  registerNamedTool('getBookStatus', {}, () => getWorkspaceStatus(root));
  registerNamedTool('listEditorNotes', {}, () => readEditorNotes(root));
  registerNamedTool('readChapter', { chapterId }, async ({ chapterId }) => {
    const bytes = await fs.readFile(resolveWithinBookRoot(root, 'chapters/' + chapterId + '.md'));
    return { chapterId, text: bytes.toString('utf8'), baselineHash: sha256String(bytes) };
  });
  registerNamedTool('getReviewStatus', { chapterId, view: z.enum(['reader','status']).optional() },
    ({ chapterId, view }) => view === 'reader' ? readStagedProse(root,chapterId)
      : reviewChapter(root, 'status', { chapter: chapterId }));
  registerNamedTool('getRevisionStatus', { chapterId }, ({ chapterId }) => revisionHandoff(root, chapterId));

  registerNamedTool('buildChapterContext', { chapterId },
    ({ chapterId }) => buildContextPack(root, { chapterId }));
  registerNamedTool('lockRevisionPermission', { chapterId, noteId: z.string().min(1), baselineHash: hash }, async ({ chapterId, noteId, baselineHash }) => {
    return receipt(await editPermission(root, 'lock', async () => {
      const note = (await readEditorNotes(root)).find(n => n.id === noteId && n.chapterId === chapterId);
      if (!note?.grant || note.status !== 'open' || note.grant.baselineHash !== baselineHash)
        throw new Error('EDIT_PERMISSION_REQUIRED: missing or stale author grant');
      return {
        chapter: chapterId, baselineHash, ranges: note.grant.ranges, reauthorize: note.grant.reauthorize,
        actor: 'studio-author', reason: noteId + ' ' + note.note,
      };
    }));
  });
  registerNamedTool('writeRevisionCandidate', { ...version, replacements: replacementsSchema.min(1) }, async ({ chapterId, ...options }) =>
    receipt(await editPermission(root, 'write', { chapter: chapterId, ...options })));
  registerNamedTool('verifyRevisionCandidate', version, async ({ chapterId, ...options }) =>
    receipt(await editPermission(root, 'verify', { chapter: chapterId, ...options })));
  registerNamedTool('recordReviewFinding', {
    expectedContentHash: hash.optional(), expectedSubmissionId: z.string().uuid().nullable().optional(),
    chapterId, dimension: z.enum(['reader', 'consistency', 'delta']),
    severity: z.enum(['blocking', 'warning', 'info']), message: z.string().trim().min(1),
    quote: z.string().optional(), lines: z.string().optional(),
  }, ({ chapterId, ...options }) => reviewChapter(root, 'record', { chapter: chapterId, ...options }));
  return server;
}

export async function startMcp(book: string, readerChapter?: string) {
  const server = await createNovelMcp(book, readerChapter);
  await server.connect(new StdioServerTransport());
}
