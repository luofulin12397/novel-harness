export interface McpToolMeta {
  name: string;
  description: string;
  readOnly: boolean;
}

export const MCP_TOOLS_META = [
  { name: 'getBookStatus', description: '查看当前书籍进度和门禁。', readOnly: true },
  { name: 'listEditorNotes', description: '列出作者批注及选区授权。', readOnly: true },
  { name: 'readChapter', description: '读取正式章节完整 Markdown 和 SHA-256，偏移按 UTF-8 字节计算。', readOnly: true },
  { name: 'getReviewStatus', description: '默认查看审稿记录。独立读者使用 view=reader，只读取已暂存正文与版本编号。', readOnly: true },
  { name: 'getRevisionStatus', description: '读取授权、候选、差异、待暂存的 choiceId 和已暂存的 submissionId。无活跃修订时返回 null。', readOnly: true },
  { name: 'buildChapterContext', description: '构建创作上下文并写入依赖摘要凭据。', readOnly: false },
  { name: 'lockRevisionPermission', description: '仅使用 Studio 作者已明确授权的未解决批注锁定选区。', readOnly: false },
  { name: 'writeRevisionCandidate', description: '按完整基线的 UTF-8 半开字节区间替换，提交全量替换列表。仅写候选。', readOnly: false },
  { name: 'verifyRevisionCandidate', description: '核验授权、版本、保护区及候选内容。', readOnly: false },
  { name: 'recordReviewFinding', description: '登记意见会撤销旧批准。提供唯一引文或行号，并用读稿时的 expectedContentHash 和 expectedSubmissionId 防止错版。', readOnly: false },
] as const satisfies readonly McpToolMeta[];

export type McpToolName = (typeof MCP_TOOLS_META)[number]['name'];

const metaByName = new Map<McpToolName, McpToolMeta>(
  MCP_TOOLS_META.map((item) => [item.name, item]),
);

export function getMcpToolMeta(name: McpToolName): McpToolMeta {
  return metaByName.get(name)!;
}
