# ADR 0006: Three-Layer Multi-Agent Editorial Studio

- **Status**: Accepted
- **Date**: 2026-12-30

## Context

Real-world long-form drafting (10 continuous chapters of a 2,000-chapter book across multiple subscription Host Agents) revealed that `novel-harness` naturally functions as a three-layer editorial studio rather than a single-agent prompt wrapper. Incremental patches accumulated across `skills/` and `src/studio/`, creating context sprawl and duplicated state-replay logic.

## Decision

Formalize `novel-harness` into three strictly separated layers:

1. **Deterministic State Kernel (`src/schemas/`, `src/storage/`, `src/domain/`, `src/cli/`)**:
   - Owns all canonical state, `Story Time` monotonicity (`isFlashback`), Event window guardrails (`EVENT_WINDOW_VIOLATION`), `partGuardrails` / `eventProgress` Context Pack projection, two-phase evidence-readback reviews, byte-exact Edit Permissions, and deterministic Lint (word count, AI clichés, inline code backticks).
   - Zero LLM calls, zero model SDKs, single source of truth for word counts, pinned budgets, and state materialization.
2. **Local Live Editorial Workbench (`src/studio/`)**:
   - Pure local HTTP + SSE projection over workspace files and kernel domain functions (`materializeWorkspaceContinuityState`, `countProseWords`, `measurePinnedBudget`).
   - Supports non-canonical author annotations (`.novel/studio-notes.json`) and TXT/Markdown export without mutating story canon or Gate states.
3. **Multi-Agent Editorial Skills (`skills/`)**:
   - Organized by progressive disclosure (`novel-orchestrator/SKILL.md` as minimal dispatch skeleton pointing to `references/prewriting.md`, `model-routing.md`, `brainstorm.md`, and `revision.md`).
   - Separates routine single-chapter roles (`planner`, `drafter`, `archivist`, `consistency-critic`, `reader-critic`) from periodic cross-family holistic audits (`novel-chief-editor`).
   - Applies positive leading-word craft directives and a strict ratchet: new rules earn their place only when proven against real failure cases or encoded in CLI/Lint.

## Explicit Non-Goals

- Never embed LLM API clients, prompt templates, or prose style generation inside the TypeScript kernel.
- Never add heavy database engines, cloud sync, or multi-user auth to `Novel Studio`.
- Never duplicate domain reducers or word-counting logic inside `src/studio/`.
