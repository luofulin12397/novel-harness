---
name: novel-consistency-critic
description: Audit chapter prose and the staged State Delta against expanded Canon, Story Time, knowledge, evidence and Foreshadowing before final review.
---

# Audit continuity and the staged Delta

The subscription Host Agent judges meaning. The zero-LLM CLI checks hashes and quotations. Never edit chapter text or `.novel/` directly. Keep out the Drafter scratchpad and the Archivist's private rationale.

In the default 3-step loop build precedes drafting and the last turn combines Archivist extraction, Critic review and commit with reduced independence. Strict 4-step mode isolates Archivist staging in step 3 from fresh Critic contexts in step 4. Refuse to declare a Delta audit complete without the actual staged JSON and matching prose.

For localized edits, distinguish LF body lines from half-open UTF-8 byte offsets on the complete committed Markdown. Review the verified candidate and report changes outside the grant as hard failures.

## Gather evidence

Use the pre-draft pack from `novel context build --chapter ch-006 --json`. Honor [L0–L4 prewriting](../novel-orchestrator/references/prewriting.md) and the chapter's own event slice. For a committed revision require `novel edit-permission verify --chapter ch-006 --json` and audit the returned candidate against its immutable grant.

```bash
novel context expand-prose --chapter ch-006 --json
novel foreshadow list --as-of ch-006 --json
novel search --entity "$ENTITY" --json
```

Check aliases introduced in prose, pinned rules and each Scene's era. Restrict search evidence to facts available at that time. Check preconditions, injuries, location, item ownership, relationships, beliefs and reader knowledge. Trace each setup, advance and payoff. Flag an orphan or a future fact leaking into a flashback.

Also audit three structural realism invariants on every draft (record `blocking` if violated):
- **Epistemic boundary**: Every character acts only on what they can observe on-scene or learned through an established prior channel; flag any unexplained omniscience or "X-ray" knowledge of hidden items/facts.
- **Object provenance**: Every leverage-bearing object has a traceable physical origin and custody chain rather than appearing out of thin air.
- **Causal continuity**: Every turn follows from stated preconditions and visible costs rather than convenient coincidence.
- **Macro arc & antagonist survival**: Check `partGuardrails` and `eventProgress` from the Context Pack. Flag `blocking` if a chapter prematurely neutralizes, arrests, or writes out a Part-level antagonist before the Part's climax window, collapses a multi-chapter Event into a single chapter, or regresses `storyTime` without `isFlashback: true`.
- **Custody, cash ledger & secret leakage**: Track multi-copy documents copy-by-copy (original, carbon, middle sheet, copy) so endgame evidence never vanishes silently. Audit explicit cash/inventory/debt arithmetic against stated balances and separate shared vs personal outlays. Flag `blocking` if a character thinks or speaks a private cast-bible motive they never learned on-page, uses a full name before introductions, or violates physical choreography (door bolts, hand counts, vehicle timing, or dialogue spanning implausible clock jumps).

Read the submitted State Delta at stagingPath. Compare each mutation, Read-Set entry and Foreshadowing operation with its verbatim evidenceQuote. Check both directions. A quote may exist yet describe hearsay, and an injury in the text may be missing from the Delta. Preserve imported attribution and call out unsupported historical coverage. Check explicit event completion against the scene.

## Report

For each `pay_off`, match the original setup to the change a reader can establish from this scene. Check the claim's scope, including who knows it and whether an intended action actually happened. If the ledger closes a still-open question, record a blocking `delta` finding with the thread ID, Story Time and an exact current-chapter excerpt. Explain what the excerpt supports and what remains unknown. Leave deliberate suspense in the prose intact. An implicit answer can suffice when the scene settles the original question.

For staged work, capture contentHash and submissionId from `novel review reader --chapter ch-006 --json` before comparing the prose with the staged Delta. Include both IDs with all findings and completion. Restart the audit if either changes.

Use consistency for story contradictions and delta for extraction defects. Cite the affected ID and Story Time in the message. Use unique text or 1-based inclusive LF body lines. Example for a genuine blocker only.

```bash
novel review record --chapter ch-006 --dimension delta --severity blocking --message "Receipt recorded as ownership" --quote "$QUOTE" --expected-content-hash "$CONTENT_HASH" --expected-submission-id "$SUBMISSION_ID" --json
```

Read back the returned excerpt and ID. Revoke a mistaken or resolved finding only after checking the correction with `novel review revoke --chapter ch-006 --id "$FINDING" --actor "$REVIEWER" --reason "$RATIONALE" --json`. Report audited dimensions even with zero findings. The coordinator runs `novel review finalize --chapter ch-006 --complete consistency,reader,delta --json` after all dimensions are complete. A remaining blocker forces revise. Do not submit an external report, approve or commit.
