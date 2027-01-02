---
name: novel-orchestrator
description: Coordinate subscription-host planning, drafting, isolated evidence review, approval, and publication in a Book Workspace.
---

# Run a chapter transaction

The subscription Host Agent writes prose and exercises editorial judgment. The zero-LLM CLI validates state, hashes, and evidence. Run commands from the Book root and never edit `.novel/` ledgers directly (only a granted `candidatePath` is writable during localized revision).

## Branch pointers (load only when the branch applies)

- New book or Part foundation → [L0–L4 prewriting](references/prewriting.md)
- Per-role model selection → [Role-based model routing](references/model-routing.md)
- Key turn, climax, or every 3–5 chapters → [Dual-brain brainstorm](references/brainstorm.md)
- Editing a committed chapter or importing InkOS → [Localized revision & InkOS migration](references/revision.md)
- Every 10 committed chapters or Part milestone → [Chief Editor holistic audit](../novel-chief-editor/SKILL.md)

## Check readiness

1. Run `novel status --json` and `novel lint --json`; stop on nonzero exit (1 system, 2 args, 3 validation, 4 Gate).
2. Never pre-generate the next chapter's outline when committing the current chapter. Before drafting an existing `outline/chapters/ch-XXX.md`, verify its `storyTime`, `eventIds`, and `partGuardrails` against the latest committed chapter.
3. If `.novel/studio-notes.json` has `open` author notes from Novel Studio, route them to the Planner or Drafter first.

## Chapter loop

For a quality-first run, use the strict 4-step loop below. At the handoff, identify privately what the opening owes the previous chapter and what the reader should be able to feel or infer by the close. Use existing chapterPlan.notes and recentChapters. Keep this expectation out of the Reader Critic's input. If no independent reader is available, disclose that limitation and leave independent review pending.

Before finalizing, compare the reader's unaided account with the intended effect. If the reader can only explain a pivotal choice after hearing the outline, send the earliest missing cue back for a targeted revision. If the reader understands the stakes but suspects a different answer to an open mystery, preserve that uncertainty. Keep the strongest passage the reader identified through the rewrite. Recheck the affected passage in context on the new staged version.

When a reader follows the scene but the ledger overstates a reveal, return the Delta alone to the Archivist. Preserve the exact prose bytes. After restaging, obtain fresh reviews against the new submission ID even if the content hash is unchanged. Revoke the earlier blocker only after checking the corrected operation and its evidence. Tell the author which question was answered, which remains open, and which line supports that distinction.

- **Default 3-step loop**: (1) `novel context build --chapter ch-006 --json` and pass only the approved pack; (2) draft prose or verified candidate, keeping scratchpads private; (3) expand prose, stage Delta, lint, review, approve, and commit. Disclose reduced Critic/Archivist independence in the handoff.
- **Strict 4-step loop** (recommended for climaxes and key turns): isolate Archivist staging in step 3, then run Consistency and Reader Critics in fresh independent contexts in step 4 without the Drafter scratchpad or Archivist rationale.

For a staged review, obtain `contentHash` and `submissionId` from `novel review reader --chapter ch-006 --json`. Give the Reader Critic the body, these identifiers and reader-visible context only. Require both critics to return the same pair even for clean passes. Set CONTENT_HASH and SUBMISSION_ID from their matched receipts before finalizing. If any pair differs, restart the outdated review. Never substitute fresh identifiers for a previous reading.

## Publication sequence

For isolated reading, launch `novel mcp --book "$BOOK" --reader-chapter ch-006` as the reader's only book connection. Register findings returned by a read-only reader with the identifiers from that reading. Do not send other critics' conclusions or the planning brief to the reader.

```bash
novel context expand-prose --chapter ch-006 --json
novel stage submit --chapter ch-006 --file "$DELTA" --dependency-digest "$DIGEST" --json
novel lint --chapter ch-006 --json
novel review record --chapter ch-006 --dimension reader --severity warning --message "Unclear speaker" --lines 12-14 --expected-content-hash "$CONTENT_HASH" --expected-submission-id "$SUBMISSION_ID" --json
novel review status --chapter ch-006 --json
# For a Studio selection, first register both independent receipts per references/revision.md.
novel review finalize --chapter ch-006 --complete consistency,reader,delta --expected-content-hash "$CONTENT_HASH" --expected-submission-id "$SUBMISSION_ID" --json
```

- Every dimension requires explicit completion, even with zero findings. A `blocking` finding forces revise.
- On revision: `novel stage discard --chapter ch-006 --json`, fix prose (for committed chapters, lock via `novel edit-permission lock --chapter ch-006 --baseline-hash "$HASH" --ranges @ranges.json --actor "$AUTHOR" --reason "$RATIONALE" --json`), re-stage, revoke verified fixes via `novel review revoke --chapter ch-006 --id "$FINDING" --actor "$REVIEWER" --reason "$RATIONALE" --json`, and re-finalize.
- Approve with `novel gate approve --target ch-006 --actor "$AUTHOR" --review-id "$REPORT" --json` (or `--override "$BLOCKING_IDS" --reason "$RATIONALE"` for an explicit author exception), then publish via `novel stage commit --chapter ch-006 --json`.
