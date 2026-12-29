# L0–L4 prewriting and rolling Parts

Use a subscription host to author the artifacts. The zero-LLM CLI stores versioned decisions in the existing Gate ledger. Start from a Book Workspace. Examples use the first two Parts and a hypothetical chapter. Change IDs and file paths to match the book.

## Prepare and approve

For a new workspace use `novel init --book "$NEW_BOOK" --title "$TITLE" --json` and change into its directory. Run `novel prewrite init --json` once for a book opting into prewriting. Inspect `novel prewrite status --json` after each decision. Each stage needs an approved, fresh predecessor. The following division of L0–L2 files is a suggested authoring convention. Supply one or more actual nonempty artifacts at each level.

1. **L0** Record the premise, hard constraints and intended ending. Use `novel prewrite record-stage --stage L0 --file premise.md --json`. After review run `novel prewrite approve --stage L0 --actor "$AUTHOR" --json`.
2. **L1** Establish Canon and character knowledge boundaries. Use `novel prewrite record-stage --stage L1 --file canon/axioms/core.md cast.md --json` and, after review, `novel prewrite approve --stage L1 --actor "$AUTHOR" --json`.
3. **L2** Establish the narrative arc and voice. Use `novel prewrite record-stage --stage L2 --file arc.md style_guide.md --json` and `novel prewrite approve --stage L2 --actor "$AUTHOR" --json`.
4. **L3** Set targetChapters in book.yaml. List Parts in delivery order in outline/book.md. Supply a Part card for each with positive minChapters and maxChapters. Future event lists may remain empty. Use `novel outline validate --scope part --json`, then `novel prewrite record-stage --stage L3 --json`. Fix reversed ranges. Discuss an implausible combined range with the author. This warning is advisory. Use `novel prewrite approve --stage L3 --actor "$AUTHOR" --json` when accepted.
5. **L4** Expand the first Part's ordered event IDs and matching Event files. Check ownership, preconditions, consequences and Scene/Sequel requirements. Use `novel prewrite record-stage --stage L4 --json`, then `novel prewrite approve --stage L4 --actor "$AUTHOR" --json`. Verify ready and activePartId before drafting.

If review says revise, record it honestly, for example `novel prewrite record-stage --stage L2 --file arc.md style_guide.md --verdict revise --json`. Revise and re-record, or obtain explicit author authorization for `novel prewrite approve --stage L2 --actor "$AUTHOR" --override --reason "$RATIONALE" --json`. A quality exception preserves the original verdict. It cannot repair stale dependencies. Re-record and reapprove affected stages in order after an upstream edit. Keep downstream files.

## Roll forward

Inspect `novel status --json` and pack.boundary from `novel context build --chapter ch-006 --json`. A committed chapter ID counts once. Include completedEventIds in the State Delta only for events actually completed and represented in that chapter's scenes. Mentioning the last event does not complete it. The min, max and final-event hints prompt discussion without forcing a switch.

Prepare the next Part's event list and files alongside the current plan. Give each outgoing chapter a current, nonempty committed summary.

```bash
novel prewrite next-part --json
novel prewrite approve --stage part-02 --actor "$AUTHOR" --json
novel prewrite next-part --activate --json
novel prewrite status --json
```

Approval alone leaves the pointer in place. After a changed handoff, repair stale inputs, prepare again and obtain fresh approval. Check the old pointer on failure. Stop at the last Part. For an old chapter use its original Part and chapter eventIds. Never inject the entire active plan into a revision.

## Revision handoff

Use the committed hash from status. In the full original Markdown including frontmatter, count UTF-8 bytes from zero. A ranges file contains ordered, nonoverlapping pairs such as `[[0,6]]` for two initial three-byte characters. Never split a character or CRLF. A replacements file contains original offsets such as `[{"start":0,"end":6,"text":"桥头"}]`. Recompute offsets for your own baseline. Preserve every protected byte.

After locking and writing the candidate, verify with `novel edit-permission verify --chapter ch-006 --replacements @edits.json --json`. Discard staging before changing a staged grant. Use `novel edit-permission narrow --chapter ch-006 --ranges @smaller.json --replacements @remaining.json --json` for a strict subset only. Restore withdrawn bytes to the baseline. To abandon the candidate use `novel edit-permission clear --chapter ch-006 --actor "$AUTHOR" --reason "$RATIONALE" --json`. It remains a committed chapter. For renewed author permission use `novel edit-permission lock --chapter ch-006 --baseline-hash "$HASH" --ranges @ranges.json --reauthorize "$CANCELLED_ID" --actor "$AUTHOR" --reason "$RATIONALE" --json`.
