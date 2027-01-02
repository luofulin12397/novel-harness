# Localized Revisions and InkOS Migration

## Localized revision of committed chapters

For Studio selections only, capture the current round from `novel review status --chapter ch-006 --json` at dispatch. After each independent session returns the matching content hash and submission ID, register its completion even if there were no findings. The consistency session must also check the Delta. Use distinct non-secret session references, never credentials. Register only actual reviews. These references do not authenticate the reviewers.

```bash
novel review acknowledge --chapter ch-006 --role reader --session-id "$READER_SESSION" --round "$ROUND" --expected-content-hash "$CONTENT_HASH" --expected-submission-id "$SUBMISSION_ID" --json
novel review acknowledge --chapter ch-006 --role consistency --session-id "$CONSISTENCY_SESSION" --round "$ROUND" --expected-content-hash "$CONTENT_HASH" --expected-submission-id "$SUBMISSION_ID" --json
```

If either the round or submission changes, send the new copy for fresh reviews. Record findings separately before finalizing. Acknowledgments alone never authorize publication.

For a candidate already selected in Studio, keep the existing authorization. Pass the exact selection ID and candidate hash to the Archivist. Use `stage submit --choice <id>` with that candidate's Delta and dependency digest. If stale, return to Studio for a fresh comparison. If the result is uncertain, reconcile the selection and submission IDs against the gate and audit before retrying. Selection never replaces lint, independent reviews, or gate approval.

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
