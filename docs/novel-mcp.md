# Novel MCP 与局部修订

先在仓库根目录执行 `npm ci` 和 `npm run build`。将下列命令分别作为 MCP 客户端的 stdio 启动命令和本地 Studio 启动命令。请替换为同一本书的实际目录。

```powershell
node ./dist/cli/index.js mcp --book ./books/demo
node ./dist/cli/index.js studio --book ./books/demo
```

MCP 不需要 Studio 常驻。客户端使用绝对路径时，命令填 `node`，参数依次为编译后的 `dist/cli/index.js` 路径、`mcp`、`--book`、书籍目录。每本书启动独立进程，标准输出专用于 JSON-RPC。不要用会输出脚本标题的 npm 命令启动 stdio。

## 从作者批注到候选

1. 在 Studio 阅读已提交的章节，选择原文并核对批注框中显示的完整片段。跨段时留意换行和 Markdown 标记。写批注并主动勾选授权。普通批注不授权改写。章节版本变化后需重新选择。
2. 调用 `listEditorNotes` 读取未解决的批注及其 grant，用 `readChapter` 获取完整正文和 baselineHash。将 chapterId、noteId、baselineHash 传入 `lockRevisionPermission`。授权范围只来自作者选区。锁定后需要撤销时在 Studio 拒绝候选，关闭批注不会自动取消活跃授权。
3. 用返回的 permissionId、baselineHash、candidateHash 加 chapterId 调用 `writeRevisionCandidate`。replacements 是完整替换数组，如 `[{"start":3,"end":7,"text":"鲸鱼"}]`。偏移按包含文件头和原始换行的 UTF-8 字节计算，左闭右开。每次都从基线重建，不能把上次候选当基线。
4. 使用最新 candidateHash 调用 `verifyRevisionCandidate`。版本冲突时用 `getRevisionStatus` 重新读取并核对差异。Studio 显示每段变更和完整对照。拒绝操作会清除候选和暂存，可能撤销批准。重新授权须新增一条明确授权的批注。
5. 保留候选后，由协调者按 [修订流程](../skills/novel-orchestrator/references/revision.md) 走暂存、lint、双审、批准和提交。只有提交成功才会替换正文。不要把范围校验通过当作审稿通过。完成后由作者关闭批注。

## 归档交接与独立阅读

给独立读者单独启动一个只读进程。以下命令以已暂存的第六章为例。

```powershell
node ./dist/cli/index.js mcp --book ./books/demo --reader-chapter ch-006
```

这个进程只注册 `getReviewStatus`，空参数即可读取指定章节的待审正文。无法从此连接切换章节、查看批注、读取其他审稿记录或写入。读者把发现、引文和两个版本字段交还协调者，由协调者核对后登记。遇到 `READER_COPY_UNAVAILABLE`，由协调者检查暂存和依赖。这个选项只限制当前 MCP 连接。如果读者同时有终端、文件读取或完整 MCP 连接，仍可能接触其他内容。

Studio 作者选定后，归档员用 `getRevisionStatus` 核对 `valid`、`choiceId` 和 `candidateHash`，从同一响应的 `candidate` 提取状态变化。仅有效且尚未暂存的选择返回选版编号。暂存后核对 `submissionId`，不要重复派单。两个编号均为空不能视为作者同意。没有活跃修订时仍返回 `null`。暂存与提交命令仅由有相应职责的角色执行，详见[审阅候选](studio/reader.md#审阅候选)。

独立读者调用 `getReviewStatus` 时传入 `{"chapterId":"ch-006","view":"reader"}`，或运行 `novel review reader --chapter ch-006 --json`。这两个入口都会先检查暂存、正文和依赖，返回 `chapterId`、去掉文件头的 `body`、完整文件的 `contentHash` 和 `submissionId`。未暂存或版本变化会报错。不要根据去掉文件头的正文重新计算哈希。默认的审稿状态查询仍会返回其他审稿记录，不应用作独立阅读输入。

将读稿时的两个版本字段分别作为 `recordReviewFinding` 的 `expectedContentHash` 和 `expectedSubmissionId`。CLI 的 `review record` 和 `review finalize` 对应参数为 `--expected-content-hash` 和 `--expected-submission-id`。旧客户端仍可省略，省略时无法核对读稿时的版本。遇到 `REVIEW_VERSION_CONFLICT` 应重读，不要仅更换编号再提交原结论。即使没有意见，协调者也需核对两位审稿人返回的版本。

Studio 选版暂存后，协调者还需通过 CLI [登记两份独立审稿回执](../skills/novel-orchestrator/references/revision.md)。MCP 没有登记完成、批准或提交工具。普通审稿状态包含回执中的会话标识，请只使用非敏感编号。独立读者继续使用 `view=reader`。

## 选区与并发写入

Studio 从快照读取章节的 `baselineHash`。授权时向 `POST /api/notes` 传入 `selection: { baselineHash, start, end }` 和原文 `quote`。服务端按原稿的 UTF-8 字节核对版本、左右边界和引文，保留首尾空白，不允许切开 CRLF 或复合字符。相同句子可按位置区分。旧客户端省略 selection 时，统一换行后必须能唯一匹配引文。

同一本书的批注新增、更新、删除和修订授权共用工作区锁。MCP 获得锁后再检查批注是否仍开放。无法解析批注文件时会报错并停止写入，避免用空列表覆盖原文件。

锁满 30 秒后才开始检查持有者。只有主机、进程标识范围匹配且确认原进程已退出时，程序才自动回收锁。Linux 还核对启动标识和 PID 命名空间。遇到 `LOCK_TIMEOUT` 先确认是否有正在运行的写入。旧版锁、其他主机或容器留下的锁、残缺锁可能需要人工核查，不能仅按文件时间删除。升级后应让所有写入进程使用同一新版构建。

## 工具和权限

- 只读工具为 `getBookStatus`、`listEditorNotes`、`readChapter`、`getReviewStatus`、`getRevisionStatus`。
- `buildChapterContext` 需要有效章纲，会写依赖摘要凭据。锁定、写入和验证使用上述三个修订工具。`recordReviewFinding` 接受 chapterId、dimension、severity、message 和原文 quote 或正文行号 lines，新增问题会使既有批准失效。
- 仅对可信本地用户开放 Studio 和书籍目录。Studio 默认绑定回环地址。拥有本机文件写权限或直接访问 Studio 管理接口的进程仍能操作工作区。MCP 工具限制不提供操作系统权限隔离，也不阻止读者审稿人通过其他工具读到剧透。
- 执行 `npm run build` 后用 `npm test -- tests/mcp.test.ts` 验证实际子进程、授权与差异、版本冲突和原有提交门禁。
