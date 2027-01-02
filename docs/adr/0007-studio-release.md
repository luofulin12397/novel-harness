# ADR 0007 · Novel Studio 2.0 首版的本机工作台与订阅执行适配器

**状态为提案**，2027-01-01。作者已确认[首版产品范围](../studio/vision.md#首版交付范围)。以下模块、存储和接口供实现验证，未替换旧工作台。

## 决策与约束

从已有书籍的一条作者批注开始，完成派单、局部修订、审阅和可追溯提交。遵循 [ADR 0004](0004-staged-archivist-commit-and-escalation-gate.md) 的暂存与审核、[ADR 0005](0005-host-agent-first-subscription-kernel.md) 的订阅优先和 [ADR 0006](0006-multi-agent-editorial-studio.md) 的三层职责。内核和工作台保持零模型调用。首版不引入新的编排框架、重量级数据库、桌面打包或通用工作流编辑器。

| 部署方案 | 关闭网页 | Docker 停止 | 代价与取舍 |
| --- | --- | --- | --- |
| 浏览器直接驱动智能体 | 请求丢失后缺少持久派单依据 | 基本阅读可用 | 初期代码少，但会将运行权限和重试责任推给页面，放弃 |
| 整套工作台放在容器 | 取决于容器服务 | 读写和导出也中断 | 路径统一，但无法满足离线创作，暂缓 |
| **本机 Node 服务管理任务，按需连接订阅执行器** | 只要服务与执行器仍在运行即可独立推进，须实测 | 可读写工作稿、批注、查资料和历史、导出 | 增加任务记录与跨环境核对，推荐 |

## 模块与数据归属

```mermaid
flowchart LR
  UI["新旧工作台"] -->|HTTP| S["本机 Studio 服务"]
  S -->|SSE 刷新提示| UI
  S --> D["工作稿、批注、任务记录"]
  S -->|受控查询与候选操作| K["确定性内核"]
  S --> A["Execution Adapter"]
  A --> H["订阅 Host Agent 与 Skills"]
  H -->|角色受限| M["单书 Novel MCP"]
  M --> K
  H -->|仅授权总编排| C["现有 CLI"]
  C --> K
  K --> W["正式正文、Gate、状态与审计"]
```

| 位置 | 唯一职责 | 不得承担 |
| --- | --- | --- |
| 新增 `apps/studio/` | Vue 3、TypeScript、Vite、Pinia 验证三栏、纸页、夜航和任务面板。缓存当前视图、未保存输入与阅读位置 | 持有凭据、直接访问文件、根据前端状态判定批准 |
| 现有 `src/studio/` | 旧页面与新版共用回环 HTTP、快照、批注、差异、导出与 SSE。新功能分模块放入同一服务 | 启动时依赖 Docker、绕开内核改正文或 Gate |
| 本机任务模块，拟放 `src/studio/tasks/` | 记录作者指令、版本、执行标识与最后一次观察。首版与 Studio 同进程，关闭服务后不承诺持续调度 | 将派单成功解释为候选已生成或正文已提交 |
| 独立 Execution Adapter，拟放 `src/execution/` | 对接一种实测可用的订阅通道，封装运行端能力、路径映射和状态查询 | 自建模型路由、透传任意 shell、静默付费降级 |
| `skills/`、`src/mcp/`、`src/cli/` | 既有角色分工、单书受控工具、协调者提交入口 | 给普通智能体增加批准、提交或任意文件写入工具 |
| `src/domain/`、`src/storage/` | 维护 Edit Permission、State Delta、Gate、审核、依赖、原子写入与事务 | 依赖浏览器或具体模型 SDK |

工作台可写非正式数据，也可调用已有受限候选操作。书中事实与 Gate 的变化只能由现有内核流程产生。角色模板无法独立阻止文件写入，需在运行端验证文件权限、工具可见范围与审稿信息隔离。不能隔离时保持人工交接，不开放自动派单。每书仅一名总编排负责最终提交。

## 首版接口草图

已有入口为 `/api/snapshot`、`/api/events`、`/api/notes`、`/api/revisions`、`/api/revisions/reject` 和 `/api/export`。沿用单书进程绑定。新增写操作须验证本机来源和 Studio 请求头，严格校验输入。工作区由服务端绑定，不从请求接收路径、终端命令或任意模型名。

以下是拟议的应用接口。字段用现有 SHA-256 版本和 UTF-8 半开字节区间。命名与文件落点仍可在任务卡中调整。

```ts
type Version = { chapterId: string, baselineHash: string }
type Candidate = Version & { permissionId: string, candidateHash: string }
type Dispatch = Version & { noteId: string, requestId: string }
type DraftSave = Version & { previousDraftHash: string | null, edits: Replacement[] }
type Replacement = { start: number, end: number, text: string }
type RunRef = { adapter: string, sessionId: string, runId?: string }
interface ExecutionAdapter {
  start(taskId: string, command: Dispatch): Promise<RunRef>
  inspect(ref: RunRef): Promise<RunObservation>
  cancel?(ref: RunRef): Promise<RunObservation>
  resume?(ref: RunRef): Promise<RunObservation>
}
type RunObservation = { state: 'running' | 'stopped' | 'finished' | 'failed' | 'unknown', observedAt: string }
```

| 拟新增操作 | 成功结果 | 冲突或故障 |
| --- | --- | --- |
| 保存工作稿、列历史、预览恢复、确认恢复 | 工作稿新哈希、备份标识及影响说明 | 与原稿或上次工作稿不符时返回冲突，保留双方 |
| 创建任务、查询任务、请求取消 | 返回任务 ID、运行能力和核对后的进度 | 同键异参拒绝，不支持取消时明确告知 |
| 接受候选送审 | 返回绑定 Candidate 的送审记录 | 授权、原文或候选已变化时拒绝，不自动选择较新版本 |

## 书稿、备份与版本

1. 打开已提交章节时，以原始 Markdown 和基线哈希为依据。编辑器需用真实输入法验证无损往返。TipTap 不通过时先用源码编辑与独立阅读。保留未修改区间的字节、BOM、换行和尾空格。
2. “保存工作稿”只保存独立副本。建议将工作稿、历史和任务分别放在书内新增的 `.novel/studio/` 子目录。先核对索引、导出、备份和智能体可见范围。文件名仅由服务端生成。锁内核对基线和上一工作稿版本，首次编辑以原文为坐标，后续以对应工作稿为坐标。备份和校验成功后才原子替换。写入失败保留旧版本。未提交的章节首版仅保存工作稿，不套用已提交章节的修订流程。
3. 批注沿用 `.novel/studio-notes.json`。移动显示位置不能续授权。对工作稿的修改先展示相对正式原文的差异，作者确认范围后生成受控候选，不能自动获得整章权限。若本章已有智能体候选，先并排核对，禁止静默合并。
4. 恢复工作稿前也备份当前版本。恢复已提交内容时先展示历史差异，再通过新的候选和审核流程落地。依据 State Delta 与 Read-Set 评估后章影响。缺少新 Delta 时标为待分析，禁止宣称无影响。禁止直接复制旧 Gate 或覆盖审计。正式提交前留存可验证的历史凭据，事务失败演练必须涵盖正文、状态与审计。

## 派单与中断恢复

任务记录拟按工作区隔离，以本机规范化根目录关联独立工作区标识。书名、书籍 ID 和章节哈希相同也不能复用另一工作区的会话。移动或复制书籍后先核对绑定。记录 taskId、requestId、指令摘要、书章、批注、基线、可选授权与候选版本、执行标识、状态、时间和脱敏错误。任务信息不能代替正式审计。

1. 锁内按工作区和 requestId 查重并落盘。相同请求返回原任务，同一授权存在进行中或待核对任务时阻止第二次派单。先登记“派发中”，释放书锁再调用执行器。禁止持锁等待模型或网络。
2. 运行端确认后记录 RunRef。若已发送却丢失回执，标为“待核对”，按任务号核对运行端，无法证明未执行时不自动重派。暂停、取消和重试分别展示请求与确认结果。取消运行不清除候选，也不撤销批准。
3. SSE 只提示重新读取。重连依次核对工作区、任务、运行端、`revisionStatus` 与内核审计。执行完成但没有有效候选时提示核查。候选有效但运行端未知时可以查看差异，不能推断任务结束。提交回执丢失时核查 submission 与审计，禁止盲目再提交。
4. 进程退出、容器重启和主机停机分别处理。旧版或外部锁不得按年龄强删。任务未知时暂停自动动作，展示书、章、最后事件、候选和核对入口。网页关闭后继续执行仍待真实订阅验证。

## 从作者决定到正式提交

- **拒绝**沿用现有清除操作。先显示候选、暂存与可能失效的批准，确认后锁内核对版本。
- **接受送审**只记录作者选中的 Candidate。由 Archivist 对该版本提取 State Delta。现有 `stageSubmit` 取锁后读取当时的章节快照，首版需在该临界区核对预期授权、基线和候选哈希，再关联 submission ID、deltaHash 和 dependencyDigest。若候选已换版，退回差异页重新确认。
- **提交到本书**继续执行 lint、上下文隔离的双审、证据回读和 Gate 批准。协调者经 CLI 调用 `stageCommit`，复用依赖校验、影响分析与事务。新增审稿意见导致旧批准失效。仅有内核提交凭据时展示“已提交”。对外发布不在首版范围。

## 交付顺序与退出条件

先用真实示例书打通三栏阅读。编辑器和运行端可并行试验。随后完成工作稿、批注、备份恢复，再接任务记录、真实派发及版本绑定送审。新旧入口并存，关闭新版不能抹掉待核对任务。

验收必须分别记录真实浏览器、真实订阅和 Windows 与 Docker 共享目录的结果。现有 Windows 原型证明本机候选恢复、锁竞争和外部变更检测，尚未证明跨容器互斥、运行端续跑或输入法兼容性。以上任何关键验证缺失时，仅报告已完成的局部能力。
