---
name: novel-orchestrator
description: Coordinate subscription-host planning, drafting, evidence review, approval, publication and localized revisions in an existing or new Book Workspace.
---

# Run a chapter transaction

OMP, Antigravity, Claude Code or Codex supplies the subscription Host Agent. The zero-LLM CLI reads files, computes hashes, validates evidence and publishes state. The host writes prose, makes judgments and arranges isolation. No model API key or model call is needed by the CLI.

Run examples from the Book root. Substitute real paths, chapter IDs, hashes and operator names. Never edit `.novel/` ledgers directly. The only writable artifact there for a writer is the exact candidate returned by a granted lock. Keep temporary Delta and replacement files outside the ledger.

## Check readiness

- Start with `novel status --json` and `novel lint --json`. Inspect migration, dirty sources, stale dependencies and Gate states. Stop on nonzero exit. Codes 1, 2, 3 and 4 indicate system, argument, validation and Gate failures respectively.
- Never pre-generate the next chapter's outline as a side effect of committing the current chapter. Before drafting any existing `outline/chapters/ch-XXX.md`, re-verify its `storyTime`, `eventIds`, and `partGuardrails` against the latest committed chapter and Context Pack output.
- If `.novel/studio-notes.json` exists, inspect any `open` author annotations from Novel Studio and route them to the Planner or Drafter before starting the next chapter or revision.
- **Periodic arc audit (every 10 chapters or Event-arc milestone)**: Dispatch an independent (ideally cross-family or heterogeneous) Chief Editor pass over the last 10 committed chapters plus core Canon/Cast/Arc files to audit cross-chapter continuity, cash and document-copy ledgers, recurring AI tics and rescue formulas, character depth, and macro pacing against the Part chapter budget before opening the next wave.
- For new books follow [L0–L4 prewriting](references/prewriting.md). Keep existing books on their current workflow unless the author opts in. A prewriting level is separate from a chapter lint or review pass.
- For InkOS, preserve the source with `novel import-inkos "$WORK" --out "$NEW_BOOK" --json`. Change to the published copy. A pending reconciliation blocks continuation. Compare index, prose, manifest, facts and summaries. Have the author condense over-budget pinned documents on the copy, retaining the originals. Only after author confirmation use `novel reconcile-inkos --adopt current --through-order-key "$LAST_KEY" --reason "$RATIONALE" --json`. Check book lint again. Imported observations carry no local approval.

## Default 3-step loop

1. Build with `novel context build --chapter ch-006 --json`. Save dependencyDigest and the returned pack. Confirm the chapter event slice and inspect boundary hints. Give the Drafter only the approved input.
2. Draft one new chapter or a permitted candidate. Verify any candidate before reading it back. Keep the Drafter scratchpad out of later passes.
3. Run the post-draft expansion. Have the Archivist stage the Delta, then lint. Compare the actual staged Delta with the same prose before claiming an audit pass. Gather consistency, reader and delta findings, finalize, handle approval, then commit. The shared turn reduces Critic/Archivist independence. Say so in the handoff.

## Strict 4-step loop

For a climax or Part ending, use the same first two steps. In step 3 give an isolated Archivist the prose and expanded view to extract and stage evidence. In step 4 run isolated Critics in fresh contexts without the extraction rationale. Only the consistency reviewer sees the staged Delta and expanded Canon. Give the reader reviewer prior reader-visible information and prose. Collect both results before finalization. If the host cannot isolate passes, disclose that limitation and obtain the author's choice before using the default workflow.

## Role-based model routing and brainstorming

When the Host Agent supports per-subagent model selection, assign distinct roles to matching models so prose stays tonally consistent while ideation and critique benefit from cognitive diversity (omit or fall back to `inherit` if a model slug is unavailable on the host):

- **Drafter (main prose voice)**: Keep one consistent Chinese web-fiction voice across normal chapters (`Gemini Helium (Medium)` by default; optionally step up to `Gemini Neon (Medium)` for Part climaxes) so chapter-to-chapter tone never fractures.
- **Planner Brainstorm (key turns, climaxes, or every 3–5 chapters)**: Before locking `outline/chapters/ch-XXX.md`, spawn two lightweight parallel advisors with different lenses and synthesize the strongest beats into the chapter outline:
  - *Human & street-wit advisor* (`Gemini Neon (Medium)`): character tension, grounded humor, unexpected grassroots reversals.
  - *Cold leverage & antagonist advisor* (`Gemini Carbon (Medium)`): ruthless interest calculation, institutional constraints, and the antagonist's sharpest counter-move.
- **Consistency & Delta Critic**: `Gemini Neon (Medium)` or `Gemini Carbon (Medium)` for strict timeline, accounting, provenance, and `partGuardrails` auditing.
- **Reader Critic**: `Gemini Hydrogen (Medium)` (heterogeneous from the Drafter) for fresh first-time reader sensitivity to cliché, pacing drag, and voice collapse.
- **Archivist (State Delta extraction)**: `flash` or `Gemini Helium (Low)` for fast, low-cost structured extraction.

## Publication sequence

Run each line only when its inputs are ready. Read the staged JSON at the path returned by submit. The reader example illustrates a finding, never a mandatory synthetic observation.

```bash
novel context expand-prose --chapter ch-006 --json
novel stage submit --chapter ch-006 --file "$DELTA" --dependency-digest "$DIGEST" --json
novel lint --chapter ch-006 --json
novel review record --chapter ch-006 --dimension reader --severity warning --message "Unclear speaker" --lines 12-14 --json
novel review status --chapter ch-006 --json
novel review finalize --chapter ch-006 --complete consistency,reader,delta --json
```

Check returned excerpts against the intended evidence. Even zero findings require explicit completion. The kernel binds the report to this text, round, staged Delta, submission and dependencies. A blocking finding forces revise. An external report cannot publish state.

- For a real correction discard staging with `novel stage discard --chapter ch-006 --json`, repair the authorized artifact, rebuild if inputs changed, stage again and repeat the checks. Changing rounds cannot clear blockers. After checking the fix or confirming a mistaken finding, use `novel review revoke --chapter ch-006 --id "$FINDING" --actor "$REVIEWER" --reason "$RATIONALE" --json` and finalize again.
- In manual mode obtain the author's decision before `novel gate approve --target ch-006 --actor "$AUTHOR" --review-id "$REPORT" --json`. For a deliberate quality exception use `novel gate approve --target ch-006 --review-id "$REPORT" --override "$BLOCKING_IDS" --actor "$AUTHOR" --reason "$RATIONALE" --json` with the exact comma-separated IDs. Keep the revise verdict. Escalation is no shortcut. Stale evidence, budget and permission errors must be fixed.
- Publish with `novel stage commit --chapter ch-006 --json`. Check the returned hash and staleImpacted, then inspect status. Triage unscheduled threads with the Planner. A staged or approved chapter has not yet published facts.

## Existing chapters

Restore any dirty published file from verified committed bytes before locking. Preserve human changes separately. Obtain author-approved half-open UTF-8 byte ranges on that baseline.

```bash
novel edit-permission lock --chapter ch-006 --baseline-hash "$HASH" --ranges @ranges.json --actor "$AUTHOR" --reason "$RATIONALE" --json
novel edit-permission verify --chapter ch-006 --replacements @edits.json --json
```

Have the Drafter write only candidatePath between these commands. Follow the same publication sequence for the verified candidate. The lock is consumed on success. See the workflow reference for narrowing and cancellation.
