# Staged Evidence-Backed Archivist Commits and Forced Escalation Gates

We run the Archivist immediately after drafting to produce an uncommitted Staging `State Delta` where every extracted fact carries a verbatim prose `evidence_quote`, validate both prose and Staging Delta through L1 lint and L2 Critics (with Consistency Critic auditing the Delta against the prose), atomically commit only on pass, and force an Escalation Gate to the human if isolated Critics oscillate past the retry limit.

## Considered Options

- **Archivist after L1/L2**: causes valid drafts to fail L1 checks that depend on extracted transitions (such as foreshadowing payoff), and leaves Archivist hallucinations unchecked until they poison downstream chapters.
- **Direct ledger mutation before L2**: pollutes Continuity State and Foreshadowing ledgers whenever L2 rejects a draft.
- **Staged evidence-backed Delta + atomic commit + forced Escalation Gate (chosen)**: eliminates pipeline ordering conflicts, prevents Critic lock-in from silent Archivist drift, and guarantees automated runs never silently commit failing drafts or spin forever on critic oscillation.

## Consequences

- Rejected drafts discard their Staging Delta cleanly with zero ledger side effects.
- Even in auto-pilot mode, a deadlocked Critic loop pauses at a human Escalation Gate with both conflicting Critic reports attached.
