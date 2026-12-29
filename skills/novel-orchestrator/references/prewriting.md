# L0–L4 prewriting workshop and rolling Parts

For a new workspace, run `novel init --book "$NEW_BOOK" --title "$TITLE" --json` and enter the Book root. Run `novel prewrite init --json` once when the author opts in. Use [model routing](model-routing.md) to assign workshop roles.

## Author decisions at every level

Before L1 through L4, check that the previous approval is current. At each L0–L4 handoff, show the draft and ask **2–3 multiple-choice questions** that change the story. Give each option a concrete consequence. For example, should the first win buy freedom at a friend's expense, or save the friendship and tie the lead to another job?

Wait for the author's choices. Apply them to the artifacts, record the stage, then run its approval command only with the author's explicit approval of that version. Check `novel prewrite status --json` after each decision.

## L0. Start with material

Build a one-page `setting-card.md` before outlining. Pair local prices with wages, trade slang with a worker's predicament, and a public boast with a private embarrassment for comic contrast. Note the period and place. Mark estimates. Use one detail to force a costly choice in `premise.md`. State the premise, hard constraints, and intended ending there.

Record both with `novel prewrite record-stage --stage L0 --file premise.md setting-card.md --json`. For an existing Book with the card inside the premise, use `novel prewrite record-stage --stage L0 --file premise.md --json`. Approve with `novel prewrite approve --stage L0 --actor "$AUTHOR" --json`.

## L1. Rehearse the cast

Set Canon and knowledge boundaries. Give each major character a desire, a wound or pressure point, a surprising contrast, and a personal pursuit that continues offstage.

Pick two situations from the card, one high-stakes confrontation and one awkward everyday encounter. Cast the protagonist, key co-leads, and the antagonist across the scenes. Assign one independent subagent per role. Give each actor only their own brief and observable events. Relay 6–10 short dialogue rounds per scene. Let each actor pursue their goal and react to the others.

Hide speaker names. If lines sound interchangeable or a character merely agrees, sharpen their motive and replay the exchange. Save the revealing choices and chemistry in `cast.md` and the strongest banter as voice samples in `style_guide.md`. Treat rehearsals as experiments outside story history.

Record `novel prewrite record-stage --stage L1 --file canon/axioms/core.md cast.md --json`. Approve with `novel prewrite approve --stage L1 --actor "$AUTHOR" --json`.

## L2 and L3. Stress-test the arc and Part map

At each level, send the draft to an independent red team from a different model family. Test exactly three questions. Return the strongest counterexample and smallest repair for each failure. Retest the affected choices.

1. What bargaining power does the antagonist control, and how can they cut their losses if the lead refuses?
2. At 10× and 100× the stakes, what breaks the easy profit loop? Name the new anxiety and the decision it forces at each scale.
3. Where does everyday humor give way to crisis, a breakthrough, and room to breathe? If pressure never lets up, show how the characters unwind after a win.

### L2. Test the story

Trace those choices through `arc.md`. Refine the rehearsal samples into a voice that works under pressure and at rest. Record `novel prewrite record-stage --stage L2 --file arc.md style_guide.md --json`. Approve with `novel prewrite approve --stage L2 --actor "$AUTHOR" --json`.

### L3. Test the Parts

Set `targetChapters` in `book.yaml`. List Parts in delivery order in `outline/book.md`. Give each Part an endpoint, climax, and positive `minChapters` and `maxChapters`. Map the three tests to specific turns across each Part's span. Leave future Event lists open until expansion.

Run `novel outline validate --scope part --json`, then `novel prewrite record-stage --stage L3 --json`. Fix reversed ranges. Discuss an implausible combined range with the author as an advisory warning. Approve with `novel prewrite approve --stage L3 --actor "$AUTHOR" --json`.

## L4. Fix the constraints and leave room for discovery

Expand the first Part's ordered Event IDs and matching files. Apply the same constraints when preparing later Parts under [Roll forward](#roll-forward). Anchor the Part endpoint, the antagonist's hidden advantage, causal prerequisites, and chapter spans. Check Event ownership, consequences, and Scene and Sequel requirements. Trace each payoff back to an action that earns it. Leave everyday jokes, romantic tension, and the exact winning move to the scene.

Record `novel prewrite record-stage --stage L4 --json`. Approve with `novel prewrite approve --stage L4 --actor "$AUTHOR" --json`. Verify `ready` and `activePartId` before drafting.

When prose reveals a stronger reaction, revise only the affected future outline beats. Recheck dependent payoffs against committed facts. If a prerequisite disappears, replace it or change the payoff. Route changes to approved artifacts through the affected Gates.

## Revisions and exceptions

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
