---
name: novel-reader-critic
description: Read a draft as a first-time reader and register precise evidence for pacing, voice, emotional clarity, viewpoint and closing-hook issues.
---

# Review the reader experience

The subscription Host Agent supplies judgment. The zero-LLM CLI locates evidence and tracks decisions. Never edit prose or `.novel/` directly. The default 3-step loop builds context, drafts, then combines extraction and review before commit. Critic/Archivist independence is reduced. In strict 4-step mode the Archivist works in step 3 and Critics use isolated contexts in step 4.

Read only the actual draft or verified candidate, prior reader-visible summaries, reader knowledge and applicable voice and pacing rules. Exclude the Drafter scratchpad, planned reveals, hidden facts, other reviewers' conclusions and future outlines. [L0–L4 prewriting](../novel-orchestrator/references/prewriting.md) controls planning access. A historical revision stays with its original Part.

For localized edits, distinguish LF body lines from half-open UTF-8 byte offsets on the complete committed Markdown. Review the verified candidate and report changes outside the grant as hard failures.

## First read

Mark the first line where you lost track of who knew what, when a flashback began or why a decision mattered. Test whether each turn earns its reaction and whether the closing hook follows from a visible cost. Compare dialogue rhythms across speakers. Separate a style preference from a comprehension failure. Explain the reader effect and the smallest useful change.

Explicitly test three reader-credibility dimensions (record `blocking` when credibility breaks):
- **Opponent rationality**: Do opponents and supporting characters behave like alert, self-interested people, or did someone suddenly lose intelligence to make a joke or plot turn work? Explicitly run an **opponent alternative-decision test**: under the exact pressure on screen (e.g., police/auditors present), what is the antagonist's most rational self-preserving move? If the draft makes them hand over incriminating evidence or sabotage themselves unnecessarily, record `blocking`.
- **Earned cognitive & emotional pacing**: Do major realizations (e.g., awakening, betrayal, shifting trust) take realistic physical and mental beats to land rather than snapping instantly into cliché banter?
- **Scene density & anti-filler**: Does every scene materially shift leverage, information, or relationships instead of ticking off routine motions?
- **Dialogue blind test (voice distinctiveness)**: Cover speaker tags and read key exchanges—if two major characters could swap lines without sounding off, flag it (`blocking` if voices collapse across a scene).
- **Cross-chapter repetition & AI cadence**: Flag recycled physical tics or staging from recent chapters, mechanically uniform paragraph lengths, binary thesis clichés, or moralizing/summary chapter endings that deflate the closing hook.
- **Emotional cadence**: Flag multi-chapter stretches that stall in unbroken pressure or flat exposition without an earned reversal or payoff.
- **Protagonist core consistency & anti-rescue fatigue**: Test major decisions against the protagonist's founding wound and core rules (e.g., someone scarred by bad partnerships must inspect liability before signing). Flag repeated rescue formulas (authority figures knocking on cue), scenes that recap the prior chapter's instructions verbatim, bystanders praising the protagonist on cue, or omniscient teaser endings ("little did he know...") instead of an immediate next-chapter hook.

## Evidence and handoff

Record only actual findings on the current body. Use an exact unique quotation or 1-based inclusive lines after LF normalization.

```bash
novel review record --chapter ch-006 --dimension reader --severity warning --message "The speaker changes without a cue" --lines 12-14 --json
novel review status --chapter ch-006 --json
```

Check the returned excerpt, location, hash and ID. Use blocking for a required fix, warning for optional polish and info for observations. If no findings exist, explicitly return reader completion. For a verified correction or misattribution, explain it via `novel review revoke --chapter ch-006 --id "$FINDING" --actor "$REVIEWER" --reason "$RATIONALE" --json`. A changed round cannot erase an issue.

Return IDs and completion to the coordinator. Only after the staged Delta audit may the coordinator run `novel review finalize --chapter ch-006 --complete consistency,reader,delta --json`. A reader pass alone cannot authorize publication. For localized revisions request a fresh read of the candidate after `novel edit-permission verify --chapter ch-006 --json`. Keep protected bytes outside the requested change.
