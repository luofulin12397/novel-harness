# Host-Agent-First Deterministic Kernel with Hard Context Budgets and Staged InkOS Craft

Keep `novel-harness` as a zero-LLM, deterministic long-form Book kernel exposed primarily via CLI + Skills so authors can drive planning, drafting, and review directly through their existing subscription Host Agents (OMP, Antigravity, Claude Code, Codex) at zero marginal API cost, while absorbing InkOS's proven craft and safety primitives (L0–L4 `Prewriting Stage` gates, per-Book `Style Guide`, two-phase evidence-readback `Critic` protocol, immutable `Edit Permission` boundaries, and `import-inkos` migration) and enforcing hard size caps on Pinned Axioms and `Style Guide` inside `Context Pack`.

## Considered Options

- **Keep and modify InkOS's built-in multi-agent API pipeline**: preserves Studio's integrated chat UI, but carries multi-genre harness complexity (short fiction, scripts, interactive film, translation) and burns 8–15+ paid API calls per Chapter (~10 RMB/chapter), making 1,000+ chapter works economically prohibitive and unable to use flat-rate subscriptions.
- **Start a brand-new repository from scratch**: clean slate, but duplicates `novel-harness`'s already-verified bitemporal Continuity State, Foreshadowing ledger, Read-Set impact analysis, Context Pack, and atomic filesystem primitives.
- **Evolve `novel-harness` as a Host-Agent-First deterministic kernel + thin Phase 2 adapters (chosen)**: eliminates pay-per-token API lock-in, cuts per-chapter drafting to a default 3-step loop (with strict 4-step Critic/Archivist isolation available on demand), prevents rule-book bloat from suffocating prose via hard `lint` budgets, and keeps any future read-only Web workbench or headless CLI `Execution Adapter` cleanly decoupled from the kernel.

## Consequences

- Core `novel-harness` commands never call an LLM API directly; all creative reasoning runs inside the author's chosen Host Agent (or an optional Phase 2 `Execution Adapter`).
- `novel lint` enforces hard size caps on Pinned Axioms and `Style Guide` so verbose worldbuilding details remain in retrievable Canon rather than turning drafting into compliance checklists.
- Existing InkOS works (such as `《桥》`) can migrate into `novel-harness` via an explicit `import-inkos` command rather than maintaining dual storage formats.
- Phase 1 ships the complete CLI + Skill authoring loop first; a lightweight read-only Web workbench and headless `Execution Adapter` follow in Phase 2 without coupling chat state into the kernel.
