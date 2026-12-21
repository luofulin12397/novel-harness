# MVP 实现规格：自动小说生成 CLI Harness 与 PI Agent 编排层

> **状态**：待确认（Proposed）  
> **术语依据**：[CONTEXT.md](../../CONTEXT.md)  
> **架构决策依据**：[ADR-0001](../adr/0001-pi-agent-runtime-cli-harness.md)、[ADR-0002](../adr/0002-deterministic-context-pack-over-rag.md)、[ADR-0003](../adr/0003-bitemporal-event-sourced-continuity.md)、[ADR-0004](../adr/0004-staged-archivist-commit-and-escalation-gate.md)  
> **说明**：当前仓库尚无代码文件，本文所有目录、命令、类型与字段均为**拟议名称**，编码前需确认。

---

## 1. 目标与范围

### 目标
交付一套可独立安装的 TypeScript CLI（拟议命令名 `novel`）及配套 PI Agent Skills，作为通用小说生成引擎的 **AI Harness**：PI Agent 负责模型运行时与多角色 Subagent 编排，CLI 负责确定性状态机、Zod Schema 校验、双阶段 `Context Pack` 装配、双时态 `Continuity State` 与事件溯源 `Foreshadowing` 账本管理。

### 范围内（MVP 垂直切片）
1. **Book Workspace 管理**：初始化独立作品目录，加载可插拔 `Genre Profile`（MVP 内置 1 套通用悬疑/剧情中篇 Profile）。
2. **四层大纲管理**：`Book → Part → Event（含 Scene & Sequel 要素）→ Chapter/Scene`（M:N 解耦），每层受 `Gate` 审批管控。
3. **双时态设定与连续性账本**：
   - `Canon`：区分常驻全局红线（Pinned Axioms）与按 `Story Time / Era` 版本化的设定。
   - `Continuity State`：按 `Story Time`（Scene 粒度）演进，含角色状态、道具、关系与命题式 `Epistemic State`（`beliefs` + `reader_knows`）。
   - `Foreshadowing`：事件溯源日志（锚定 `Part / Event ID`，支持 `unscheduled` 即兴伏笔分流、`reverse_reveal` 与 `orphaned` 检测）+ 轻量 `Callback` 索引。
4. **两阶段确定性 `Context Pack` 与检索**：
   - 阶段 1（Drafter）：常驻 Axioms + 大纲实体 2 跳 Canon/状态切片 + 活跃伏笔 + 分层摘要（带硬 token 预算上限）。
   - 阶段 2（Critic）：扫描草稿正文提及的全部实体/别名，动态扩展 Canon 与状态切片供 L2 Consistency Critic 审校。
   - CLI 提供按实体/关键词全文反查原文命令。
5. **事务型单章生产闭环与内容哈希溯源**：
   - `Staging State Delta`（含 `evidence_quote` 原文引用与 `Read-Set`）→ L1 硬校验 → L2 Critics 审校与抽核 → 原子 `commit` → L3 可配置 `Gate`（含双 Critic 死锁强制升级 `Escalation Gate`）。
   - 所有 Markdown 正文与 Canon 的 SHA-256 哈希写入账本，人工直接改写 Markdown 自动标 `dirty` 并阻断下游装配。
   - 上游修改基于 `Read-Set` 与事件流计算精准 `stale` 影响集。
6. **PI Agent Skills 模板与样书验证**：
   - 配套总编编排与 5 角色 Subagent Skill（`Planner`、`Drafter`、`Consistency Critic`、`Reader Critic`、`Archivist`）。
   - `examples/demo-book/` 样书目录，用于跑通 3~5 章完整闭环。

### 范围外（MVP 不做）
- Web UI / 可视化编辑器 / 多用户 SaaS。
- 向量数据库 RAG 与本地语义嵌入同义改写插件（留作未来 Critic 可选扩展）。
- 跨章节自动重写修补（MVP 精准标脏并输出冲突报告，由人/总编决定重生成或局部修改）。
- 多套细分商业网文 Profile（MVP 先交付 1 套标准 Profile 跑通配置机制）。

### 成功标准
用 `examples/demo-book/` 跑通 3~5 章真实闭环（含至少 1 次倒叙或 M:N 拆章、1 条伏笔埋设与回收、1 条正文即兴 `unscheduled` 伏笔、1 次人工直接修改第 2 章 Markdown 触发哈希标脏与下游 `Read-Set` 精准 `stale` 告警），且所有 L1/L2/Staging/Commit 自动化测试全绿。

---

## 2. 现状与约束

### 仓库证据
- 现有文件仅包含领域词汇表 [CONTEXT.md](../../CONTEXT.md) 与 4 份架构决策文档（`docs/adr/0001`~`0004`），无既有代码或 `package.json`，当前目录尚未 `git init`。
- 本机运行环境实测：`Node.js v24.21.0`、`npm 11.19.0`（未安装 `pnpm` / `bun` / 全局 `tsc`）。

### 约束
- **零外部服务依赖**：全部状态与正文存于本地 Book Workspace 的 Markdown（YAML Frontmatter）与 JSON/YAML 文件，天然支持 Git。
- **上下文预算硬约束**：Drafter `Context Pack` 必须在配置预算内（默认 `<= 12,000` 估算 tokens），Pinned Axioms 永不被裁剪，超出预算按优先级截断低优先摘要或报错而非静默溢出。
- **确定性与机器可读**：所有 CLI 命令支持 `--json` 输出稳定结构，供 PI Agent 确定性解析；退出码严格区分成功、校验失败与系统错误。
- **单机单写**：Book Workspace 默认单作者/单总编顺序写账本；CLI 通过锁文件防止并发 Subagent 同时改写账本。

### 假设与待决项
- **假设 1**：MVP 使用 `npm` + TypeScript + `zod` + `yaml` + `commander`（或 Node 原生 `parseArgs`）+ `vitest`（或 Node 24 原生 `node:test`）。
- **待决项 1（打包与调用方式）**：开发期通过 `npm run novel -- <cmd>` 或 `npx novel <cmd>` 调用，确认后通过 `npm link` 暴露全局 `novel` 命令给 PI Agent。
- **待决项 2（Token 估算器）**：MVP 阶段是否接受按中英文字符启发式估算 token（中文 ≈ 1.5 char/token，英文 ≈ 4 char/token），避免引入重型 tokenizer 依赖？（建议 MVP 用轻量估算器，预留接口替换）。

---

## 3. 设计

### 3.1 模块与调用流

```mermaid
flowchart TD
    Human["人类作者 / 总编 PI Agent"] --> Gate["Gate 状态机 & 哈希溯源"]
    Gate --> Ctx1["1. CLI context build (Drafter Pack)"]
    Ctx1 --> Drafter["Drafter Subagent (只读 Context Pack)"]
    Drafter --> DraftMD["写入 chapters/chXX.md"]
    DraftMD --> Archivist["Archivist Subagent (独立上下文)"]
    Archivist --> Stage["2. CLI stage submit (Staging Delta + evidence_quote + Read-Set)"]
    Stage --> L1["3. CLI lint (L1 确定性门禁)"]
    L1 -- 失败 --> Drafter
    L1 -- 通过 --> Ctx2["4. CLI context expand-prose (扫描正文全量实体/别名)"]
    Ctx2 --> Critics["L2 Critics 并行 (Consistency 含抽核 Delta / Reader)"]
    Critics -- 打回且重试<=2 --> Discard["CLI stage discard"] --> Drafter
    Critics -- 重试>2 震荡 --> Escalate["强制升级 L3 Escalation Gate"]
    Critics -- 双通过 --> Commit["5. CLI stage commit (原子写入快照/伏笔日志/哈希)"]
    Commit --> L3["L3 Human Gate (按配置暂停或放行)"]
```

**责任边界**：
- **PI Agent（总编 + 5 角色 Subagent）**：负责规划文本、写正文、审校打分、抽取 `Staging Delta`；**禁止直接编辑 `.novel/` 下的结构化账本**。
- **CLI Harness（`novel`）**：拥有全部 `.novel/` 账本的唯一写权限，负责 Schema 校验、哈希核对、上下文裁剪与实体反查、原子提交与脏标记传播。

---

### 3.2 数据与状态（拟议）

#### Book Workspace 目录结构（与引擎代码分离）
```text
<book-root>/
├── book.yaml                        # Book 元数据、Genre Profile 引用、Gate 配置
├── profile/
│   └── default.yaml                 # 体裁 Profile（字数、钩子规则、禁用词、专属 Schema）
├── outline/
│   ├── book.md                      # L1 总纲（Frontmatter + Markdown）
│   ├── parts/part-01.md             # L2 分部大纲
│   ├── events/ev-001.md             # L3 事件大纲（preconditions, postconditions, Scene & Sequel）
│   └── chapters/ch-001.md           # L4 章节细纲（映射 event_ids, scenes[], pov, hook）
├── canon/
│   ├── axioms/                      # Pinned 全局红线（永不裁剪）
│   └── entities/                    # 角色/地点/势力/器物（支持 era 区块与 aliases）
├── chapters/
│   └── ch-001.md                    # 人类可读正文（带最小 Frontmatter）
└── .novel/                          # CLI 托管的结构化账本（禁止手动修改）
    ├── state/
    │   ├── scenes/sc-001.json       # Scene 级已提交 State Delta（含 Story Time）
    │   └── materialized/            # 按 Story Time 缓存的 Continuity State 快照
    ├── foreshadow/
    │   └── events.jsonl             # 事件溯源伏笔日志（append-only）
    ├── callbacks.json               # 轻量软呼应索引
    ├── staging/
    │   └── ch-001.delta.json        # 未提交的 Staging State Delta
    ├── gates.json                   # 各关卡审批状态 + SHA-256 内容哈希表
    ├── summaries.json               # 分层摘要（book / part / chapter）
    └── audit.jsonl                  # 状态变更与门禁操作审计日志
```

#### 核心数据模型（拟议 Zod Schema 要点）

1. **`StoryTime`**（ADR-0003）：
   - `{ era: string, day: number, slot: number, orderKey: string }`（`orderKey` 为确定性排序键，支持同一天多时段；Scene 声明 `storyTime`，不依赖 `chapterId` 顺序）。
2. **`CanonEntity`**（ADR-0002 / ADR-0003）：
   - `{ id, type: 'axiom' | 'character' | 'faction' | 'location' | 'item' | 'rule', pinned: boolean, name, aliases: string[], links: string[], eras: Array<{ id, validFromStoryTime?: string, validUntilStoryTime?: string, content: string }> }`
3. **`EpistemicFact`**（ADR-0003）：
   - `beliefs: Array<{ holderId: string, propositionId: string, stance: 'believes_true' | 'believes_false' | 'suspects' | 'unaware', truthValue: boolean, aboutHolderId?: string }>`（通过可选 `aboutHolderId` 按需表达“A 知道 B 知道”，避免全矩阵膨胀）。
   - `readerKnows: string[]`（读者已知的 `propositionId` 列表）。
4. **`StateDelta`**（Staging & Committed，ADR-0004）：
   - `{ chapterId, sceneDeltas: Array<{ sceneId, storyTime, mutations: StateMutation[], readSet: FactRef[] }>, foreshadowOps: ForeshadowOp[], callbackAdds: CallbackItem[], summary: string, sourceHashes: Record<string, string> }`
   - 每条 `StateMutation`、`readSet`、`ForeshadowOp` **必须携带** `evidenceQuote: string`（L1 校验该引用片段必须真实存在于对应 `chapters/ch-XXX.md` 正文中，防止 Archivist 凭空捏造）。
5. **`ForeshadowEvent`**（`events.jsonl`，ADR-0003）：
   - `{ seq, foreshadowId, op: 'plan' | 'plant' | 'advance' | 'pay_off' | 'retire' | 'demote_callback' | 'schedule', chapterId, storyTime, origin: 'outline' | 'prose', revealMode: 'forward' | 'reverse_reveal', targetAnchor?: { partId?: string, eventId?: string }, description, evidenceQuote? }`
   - 视图重放至目标 `chapterId` 前生成历史状态；正文即兴埋设默认 `status = 'unscheduled'`；上游 `plant` 所在章重写且不再包含该 `plant` 时，下游 `pay_off` 在重放视图中自动标为 `orphaned`。
6. **`GateRecord` & 哈希溯源**（ADR-0001）：
   - 每个 `Book / Part / Event / Chapter` 记录 `{ status: 'draft' | 'staged' | 'lint_passed' | 'critic_passed' | 'approved' | 'dirty' | 'stale' | 'escalated', retryCount, sourceHashes, committedDeltaHash?, updatedAt }`。

#### 回滚与脏标记策略
- **草稿被打回**：直接删除 `.novel/staging/<chapterId>.delta.json`，正式账本零污染。
- **人工直接改写 Markdown**：任意读写命令先跑哈希检查；若 `sha256(file) !== gates[id].sourceHashes[file]`，将当前节点置为 `dirty`（撤销 `approved`），阻断下游 `context build`。
- **上游重新提交后的下游标脏**：对比新旧 `StateDelta` 发生变化的 `FactRef` 集合，扫描所有下游已提交章的 `Read-Set` 与 `Event.preconditions` 以及受影响的 `Foreshadowing` 链，仅把真正依赖这些事实的章节标为 `stale` 并输出结构化冲突清单（不盲目全量标脏）。
- **物理回滚**：依托 Book Workspace 的 Git 提交历史 + `.novel/state/scenes/` 与 `events.jsonl` 重放能力，可随时恢复任意节点。

---

### 3.3 接口与事件（CLI 命令契约）

所有命令支持 `--book <path>`（默认当前目录）和 `--json`。

| 命令 | 调用方 | 输入 | 输出（JSON 核心字段） | 幂等/锁语义 | 失败语义（退出码） |
|---|---|---|---|---|---|
| `novel init` | 人类 / 总编 | `--title`, `--profile` | `{ bookPath, createdFiles }` | 非空目录拒绝（除非 `--force`） | `2` 参数/目录冲突 |
| `novel status` | 人类 / 总编 | 无 | `{ dirty[], stale[], unscheduledForeshadow[], gates }` | 只读幂等（自动触发哈希巡检） | `1` 非合法 Workspace |
| `novel outline validate` | 总编 / L1 | `--scope book\|part\|event\|chapter` | `{ ok, errors[] }` | 只读幂等 | `3` 校验不通过 |
| `novel context build` | 总编 → Drafter | `--chapter <id> [--budget 12000]` | `{ chapterId, tokenEstimate, pack }` | 只读幂等；遇 `dirty` 前置阻断 | `4` 上游存在未清理 `dirty` 或预算溢出 |
| `novel context expand-prose` | 总编 → Critic | `--chapter <id>` | `{ detectedEntities[], extraCanon[], extraState[] }` | 只读幂等 | `1` 正文缺失 |
| `novel search` | Drafter / Critic | `--query <q> [--entity <id>]` | `{ hits: Array<{ file, line, excerpt }> }` | 只读幂等 | `0`（无命中返回空数组） |
| `novel stage submit` | Archivist | `--chapter <id> --file <delta.json>` | `{ staged: true, warnings[] }` | 持锁覆写本章 Staging | `3` Schema 或 `evidenceQuote` 校验失败 |
| `novel stage discard` | 总编 | `--chapter <id>` | `{ discarded: true }` | 持锁幂等 | `0` |
| `novel lint` | 总编（L1） | `--chapter <id>` | `{ ok, errors[], warnings[] }` | 只读（校验正文 + Staging Delta + 伏笔 + 禁用词 + 哈希） | `3` L1 未通过 |
| `novel stage commit` | 总编 | `--chapter <id> --critic-report <file>` | `{ committed: true, staleImpacted[] }` | 持锁原子提交（写临时文件后 rename）；需 L1+L2 通过 | `4` 未通过门禁或哈希已过期 |
| `novel gate approve\|escalate` | 人类 / 总编 | `--target <id> [--note]` | `{ target, status }` | 持锁更新 `gates.json` | `4` 非法状态跃迁 |
| `novel foreshadow list\|schedule\|demote` | 人类 / 总编 | `--as-of <chapterId>` 或 `--id <fid> --event <eid>` | `{ items[] }` 或 `{ updated }` | `list` 只读；写操作持锁追加 `events.jsonl` | `3` 非法状态转换 |

#### 非平凡 JSON 示例

**示例 1：`novel context build --chapter ch-003 --json`（输出节选）**
```json
{
  "chapterId": "ch-003",
  "storyTimeRange": { "from": "era1:d02:s01", "to": "era1:d02:s03" },
  "tokenEstimate": 5420,
  "tokenBudget": 12000,
  "pack": {
    "genreProfile": { "name": "mystery-mid", "targetWords": [2500, 3500], "hookRule": "end_on_tension_or_reveal" },
    "pinnedAxioms": [
      { "id": "axiom:no-teleport", "content": "空间跃迁在任何情况下都会反噬施术者致死。" }
    ],
    "outline": { "bookSummary": "...", "partGoal": "...", "events": ["ev-004"], "chapterPlan": "..." },
    "canonCards": [
      { "id": "char:lin", "era": "era1", "hop": 0, "content": "..." },
      { "id": "rule:guild-oath", "era": "era1", "hop": 2, "content": "..." }
    ],
    "continuitySlice": {
      "characters": { "char:lin": { "location": "dock", "injuries": [], "possessions": ["iron_key"] } },
      "epistemic": {
        "beliefs": [{ "holderId": "char:lin", "propositionId": "prop:fake_alibi", "stance": "believes_true", "truthValue": false }],
        "readerKnows": ["prop:real_killer_glove"]
      }
    },
    "activeForeshadowing": [
      { "id": "fs-001", "status": "planted", "targetAnchor": { "eventId": "ev-006" }, "description": "裂纹铜铃" }
    ],
    "summaries": { "part": "...", "recentChapters": ["ch-001", "ch-002"] }
  }
}
```

**示例 2：`novel lint --chapter ch-003 --json`（失败输出）**
```json
{
  "ok": false,
  "chapterId": "ch-003",
  "errors": [
    {
      "code": "EVIDENCE_QUOTE_NOT_FOUND",
      "path": "sceneDeltas[0].mutations[1]",
      "message": "evidenceQuote \"林深把铜钥匙交给了苏晚\" 未在 chapters/ch-003.md 中找到原句"
    },
    {
      "code": "FORESHADOW_ORPHANED",
      "path": "foreshadowOps[0]",
      "message": "伏笔 fs-002 尝试 pay_off，但其埋设章 ch-001 已重写并移除该埋设"
    }
  ],
  "warnings": [
    {
      "code": "AI_CLICHE_DENSITY",
      "message": "检测到高频套话 \"嘴角勾起一抹弧度\" 出现 2 次（阈值 0）"
    }
  ]
}
```

---

### 3.4 代码变更（拟议引擎仓库结构）

| 文件/模块（拟议） | 变更 | 关键逻辑 |
|---|---|---|
| `package.json`, `tsconfig.json` | 新增 | ESM TypeScript 项目配置，`bin: { "novel": "./dist/cli.js" }`，依赖 `zod`、`yaml`、`commander`。 |
| `src/schemas/` | 新增 | 所有 Zod Schema（`book.ts`, `outline.ts`, `canon.ts`, `state.ts`, `foreshadow.ts`, `gate.ts`），作为唯一权威契约。 |
| `src/storage/` | 新增 | Markdown+Frontmatter 解析器、SHA-256 哈希工具、文件锁与原子写入（temp + rename）、JSONL 追加读取。 |
| `src/domain/continuity.ts` | 新增 | 按 `StoryTime` 物化 `Continuity State`、应用 `Scene` 增量、校验 `Event` 首末章前置/后置条件。 |
| `src/domain/foreshadow.ts` | 新增 | 事件溯源伏笔重放（`asOf(chapterId)`）、`unscheduled`/`orphaned` 与 `reverse_reveal` 状态机。 |
| `src/domain/impact.ts` | 新增 | 基于 `Read-Set`、哈希变更与伏笔依赖计算精准 `dirty` / `stale` 影响集。 |
| `src/domain/context-pack.ts` | 新增 | 阶段 1 预算装配（Pinned Axioms + 2 跳图谱 + 裁剪）与阶段 2 草稿正文全量实体/别名反查。 |
| `src/domain/lint.ts` | 新增 | L1 硬门禁：字数、禁用词/AI 套话、Schema、`evidenceQuote` 原文存在性、伏笔窗口与哈希核验。 |
| `src/cli/` | 新增 | 子命令注册与统一 `--json` / 退出码错误处理。 |
| `skills/novel-orchestrator/`（及 5 个角色 Skill） | 新增 | PI Agent 总编编排流程与 `Planner / Drafter / Consistency Critic / Reader Critic / Archivist` 隔离上下文指引。 |
| `examples/demo-book/` | 新增 | 3~5 章 MVP 验证样书（含完整 Profile、Canon、四层大纲）。 |
| `tests/` | 新增 | 覆盖 7 条 `/interrogate` 缺陷的回归测试套件与端到端 CLI 闭环测试。 |

---

## 4. 安全与可观察性

- **文件范围与防越权**：CLI 所有路径解析必须校验落在 `<book-root>` 内（防止路径穿越）；写操作仅限 `.novel/` 与 `novel init` 模板，绝不静默改写人类正在编辑的正文 Markdown。
- **输入校验与错误处理**：所有外部文件（Markdown Frontmatter、Archivist 提交的 JSON、Profile YAML）在 CLI 入口统一经 Zod 解析；退出码标准化：`0` 成功、`1` 系统/文件错误、`2` CLI 参数错误、`3` L1/Schema 校验失败、`4` 状态机/门禁/哈希阻断。
- **审计与可观察性**：每次 `stage submit / discard / commit`、`gate approve / escalate`、`foreshadow` 变更均追加一条结构化记录到 `.novel/audit.jsonl`（含时间戳、操作者、章节、输入输出哈希与原因），方便事后追溯任何一次状态跃迁或 Critic 震荡升级。

---

## 5. 验收与验证

- [ ] **正常路径**：`novel init` → 写完四层大纲并通过 `outline validate` → `context build` 生成预算内 `Context Pack` → 起草正文 → `stage submit` → `lint` 通过 → `context expand-prose` → `stage commit` → `gate approve` 全链路跑通。
- [ ] **边界与防漂移（覆盖 `/interrogate` 缺陷 1、4、6）**：
  - [ ] 200 章规模合成数据压测下，`context build` 严格控制在预算内且 Pinned Axioms 100% 在场。
  - [ ] 正文提及大纲未列的实体或别名时，`context expand-prose` 100% 召回对应 Canon 与状态卡片。
  - [ ] 人工直接编辑已审批的 `ch-002.md` 后，`novel status` 立即标 `dirty` 并阻断 `ch-003` 的 `context build`。
  - [ ] 同一地点在 `era1` 与 `era2` 有不同 Canon 描述时，倒叙回 `era1` 只收到 `era1` 文本，无剧透与矛盾。
- [ ] **错误与恢复（覆盖 `/interrogate` 缺陷 5）**：
  - [ ] Archivist 提交伪造的 `evidenceQuote` 时，`stage submit` / `lint` 明确报错拒绝，正式账本零变更。
  - [ ] L2 打回草稿后执行 `stage discard`，快照与伏笔日志保持回退前原样。
  - [ ] 模拟双 Critic 连续 2 次失败后，CLI 将该章状态转入 `escalated`（强制人工 Gate），即使自动模式也拒绝静默提交。
- [ ] **状态机与双时态（覆盖 `/interrogate` 缺陷 2、3、7）**：
  - [ ] 倒叙章读取历史 `StoryTime` 快照，提交后不破坏现代时间线；1 Event 拆 2 章不误报前置条件失败。
  - [ ] 回溯重写第 2 章后，按 `asOf(ch-003)` 重放伏笔视图不含第 5 章未来伏笔且不丢失已埋伏笔；移除埋设后下游 `pay_off` 标 `orphaned`。
  - [ ] 上游修改某道具归属时，仅 `Read-Set` 或前置条件引用该道具的章节被标 `stale`（而非全量标脏）。
  - [ ] 正文即兴埋设伏笔以 `unscheduled` 入账，可通过 `foreshadow schedule` 锚定到 Event 或 `demote` 为 Callback。
- [ ] **自动化测试与手工验证**：
  - [ ] 自动化单测 + 集成测试覆盖全部 CLI 命令与上述回归用例，测试全绿。
  - [ ] 在 `examples/demo-book/` 上配合 PI Agent Skills 手工跑通 3~5 章端到端创作闭环，确认真实生成体验与校验闭环无断点。
