---
name: novel-planner
description: Plan a book, its Canon, rolling Part budgets, Event chains and chapter outlines for author review through the shared prewriting Gates.
---

# Plan the next approved slice

The subscription Host Agent creates planning artifacts. The zero-LLM CLI validates their structure and binds approvals to versions. Never edit `.novel/` directly or grant yourself approval. For a new Book or Part, follow the [L0–L4 prewriting workshop](../novel-orchestrator/references/prewriting.md). Carry fixed constraints into chapter plans and leave scene choices open. Revisit dependent future beats when the prose changes a premise.

The default 3-step loop builds context, drafts and combines staging with evidence review and commit. Critic/Archivist independence is reduced. Strict 4-step mode splits extraction from isolated Critic review. Give the Drafter a current chapter slice and keep private plans out of the reader pass.

## Workspace Files You Own

### 1. Four-Level Outline (`outline/`)

- **`outline/book.md`** (`BookOutlineSchema`):
  - Required frontmatter: `id: book`, `type: book`, `title`, `parts: [part-01, ...]`
  - Optional: `premise`, `theme`, `targetWordCount`
- **`outline/parts/part-XX.md`** (`PartOutlineSchema`):
  - Required frontmatter: `id`, `type: part`, `title`, `arcGoal`, `climax`
  - For L3 add `minChapters` and `maxChapters`. Supply ordered `events` when expanding this Part.
- **`outline/events/ev-XXX.md`** (`EventOutlineSchema`):
  - Required frontmatter: `id`, `type: event`, `partId`, `title`, `preconditions: [...]`, `postconditions: [...]`
  - Optional: `turn`, `consequence`, `pacingBeat`, `suggestedChapters` (positive integer or range string), `storyTime`, `participants: [...]`, `locations: [...]`
  - When `Genre Profile` sets `pacing.sceneSequelRequired: true`, **both** `scene` (`goal`, `conflict`, `outcome`) and `sequel` (`reaction`, `dilemma`, `decision`) are required.
  - Machine-checkable condition syntax for `preconditions` / `postconditions`:
    - `character:<charId>.location=<locId>`
    - `character:<charId>.has=<itemId>`
    - `character:<charId>.alive=true|false`
    - `character:<charId>.status=<status>`
    - `epistemic:<holderId>.<propositionId>=believes_true|believes_false|suspects|unaware`
    - `reader_knows:<propositionId>`
    - `world:<key>=<value>`
- **`outline/chapters/ch-XXX.md`** (`ChapterOutlineSchema`):
  - Required frontmatter: `id`, `type: chapter`, `title`, `eventIds: [...]` (supports M:N mapping across Events and Chapters), `pov`, `hook`, `scenes: [...]`
  - Each item in `scenes[]` requires: `id`, `storyTime: { era, day, slot, orderKey }`, `location`, `pov`; optional `title`, `eventId`, `summary`, `entities: [...]`.
  - **Emotional curve & payoff cadence**: Note each chapter's emotional beat (`pressure / buildup / release / hook`) in the outline body so every 3–5 chapters lands a tangible reversal, leverage shift, or earned payoff instead of unbroken pressure or flat deferral.
  - **Deal mechanics & anti-formula pacing**: For any business, contract, or leverage scene, answer five ledger questions in the outline (who holds the goods, who has signing authority, who fronts the cash, who can walk away, and who eats the loss on refusal). Never resolve more than two consecutive crises with the same rescue mechanism (such as higher authority arriving at the door); rotate to trade-offs, self-inflicted opponent fractures, or costly concessions. Vary chapter title patterns and close on a concrete next-chapter problem rather than omniscient foreshadowing teasers.

### 2. Canon (`canon/`)

- **Pinned Axioms (`canon/axioms/*.md`)**:
  - Timeless, inviolable world laws that are **never** evicted from a `Context Pack`.
  - Frontmatter: `id`, `type: axiom`, `pinned: true`, `name`, `aliases: [...]`, `links: [...]`.
- **Era-Versioned Entities (`canon/entities/*.md`)**:
  - `type`: `character | faction | location | item | rule`
  - Frontmatter: `id`, `type`, `name`, `aliases: [...]`, `links: [...]`, and optional `eras: [{ id, validFromStoryTime?, validUntilStoryTime?, content }]` so flashbacks retrieve historical Canon without spoilers.

## Validate and hand off

Set targetChapters separately from targetWordCount in book.yaml. Keep pinned Axioms together within 1500 Unicode code points and style_guide.md within 1200 by default, counting whitespace and headings after LF normalization. Ask the author to condense overages. Never silently truncate or increase caps.

```bash
novel prewrite status --json
novel outline validate --scope chapter --json
novel lint --json
novel foreshadow list --as-of ch-006 --json
```

Repair broken references. With author agreement, use `novel foreshadow schedule --id "$THREAD" --event "$EVENT" --json` or `novel foreshadow demote --id "$THREAD" --motif "$MOTIF" --json`. Keep Story Time separate from delivery order. Limit chapter eventIds to events on the page. Treat boundary hints as advisory and prepare the next wave without moving the active pointer. Re-record stale dependencies in order.

## Revision boundaries

A plan change never grants prose access. Hand the writer's scope to the author for `novel edit-permission lock --chapter ch-006 --baseline-hash "$HASH" --ranges @ranges.json --actor "$AUTHOR" --reason "$RATIONALE" --json`. Use original UTF-8 half-open byte intervals and a separate candidate. The reviewer records real evidence with `novel review record --chapter ch-006 --dimension consistency --severity warning --message "$ISSUE" --quote "$QUOTE" --json`, checks the excerpt and uses `novel review revoke --chapter ch-006 --id "$FINDING" --actor "$REVIEWER" --reason "$RATIONALE" --json` only for checked corrections. The coordinator runs `novel review finalize --chapter ch-006 --complete consistency,reader,delta --json` after reviewing the staged Delta.
