# Localized Revisions and InkOS Migration

## Localized revision of committed chapters

Restore any dirty published file from verified committed bytes before locking. Preserve human edits separately. Obtain author-approved half-open UTF-8 byte ranges on that baseline:

```bash
novel edit-permission lock --chapter ch-006 --baseline-hash "$HASH" --ranges @ranges.json --actor "$AUTHOR" --reason "$RATIONALE" --json
novel edit-permission verify --chapter ch-006 --replacements @edits.json --json
```

Have the Drafter write only the returned `candidatePath` between these commands, then run the standard staging, lint, isolated review, approval, and commit sequence. The lock is consumed on commit.

## InkOS migration branch

Preserve the source with `novel import-inkos "$WORK" --out "$NEW_BOOK" --json` and switch to the imported copy. A pending reconciliation blocks continuation. Compare index, prose, manifest, facts, and summaries; have the author condense any over-budget pinned documents on the copy while retaining originals. Only after author confirmation run:

```bash
novel reconcile-inkos --adopt current --through-order-key "$LAST_KEY" --reason "$RATIONALE" --json
```

Re-run `novel lint --json`. Imported observations carry no local approval.
