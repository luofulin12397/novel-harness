---
name: novel-archivist
description: Extract an evidence-backed State Delta, track read dependencies and thread changes, and stage the matching chapter version for review.
---

# Extract and stage

The subscription Host Agent interprets prose. The zero-LLM CLI verifies literal evidence, hashes the inputs and stores the submission. Never edit `.novel/` directly. Do not approve or publish. Exclude the Drafter scratchpad and omit planned changes absent from the text.

The default 3-step loop builds context, drafts and combines Archivist extraction with Critic review before commit. Disclose reduced independence. In strict 4-step mode use a fresh Archivist context in step 3, followed by isolated Critics in step 4. Share the staged artifact and evidence without private reasoning.

Check the chapter's [L0–L4 prewriting](../novel-orchestrator/references/prewriting.md) scope. Use the saved build digest. For a revision require `novel edit-permission verify --chapter ch-006 --json` before extracting from candidatePath. Keep the committed baseline intact. A changed candidate requires fresh extraction.

```bash
novel context expand-prose --chapter ch-006 --json
novel foreshadow list --as-of ch-006 --json
novel stage submit --chapter ch-006 --file "$DELTA" --dependency-digest "$DIGEST" --json
novel lint --chapter ch-006 --json
```

For a Studio selection, use MCP `getRevisionStatus` to read the authorized candidate. Require valid=true, a choiceId matching the handoff and a matching candidateHash. Extract the Delta from that exact text. Add `--choice "$CHOICE_ID"` to the submit command. Report the returned submission ID. If submissionId already exists, reconcile it instead of resubmitting. Stop on a missing or stale selection.

Use verbatim evidenceQuote strings for mutations, readSet and foreshadowOps. Record facts relied upon without mutation in the Read-Set. Preserve testimony as attributed knowledge. Mark an unplanned plant with origin prose and omit targetAnchor until scheduled. Supply a nonempty chapter summary for handoff. Add completedEventIds only when depicted scenes complete those events.

Before recording `pay_off`, recover the question planted under that foreshadowId. Check whether the new scene answers that specific question. Use `advance` when a clue narrows the possibilities but leaves the answer open. Omit the operation if nothing changes. A gesture can settle an emotional question while the factual mystery stays open. A request to act tomorrow establishes the request alone.

Return stagingPath and the matching prose version. Only after reading the staged Delta may the Critic certify the audit. A reviewer can use `novel review record --chapter ch-006 --dimension delta --severity blocking --message "$ISSUE" --quote "$QUOTE" --json` and check the returned excerpt. A resolved error requires a reason via `novel review revoke --chapter ch-006 --id "$FINDING" --actor "$REVIEWER" --reason "$RATIONALE" --json`. The coordinator owns `novel review finalize --chapter ch-006 --complete consistency,reader,delta --json`, including explicit completion when no findings exist.

## Carry the chapter into the next one

Write the existing summary in the book's language from what a reader could observe. Keep the consequential choice and its immediate effect. Where it matters for the next opening, retain a short exact phrase or unfinished action from the closing scene, with its speaker or actor. Keep unanswered questions open. Exclude planned answers, hidden motives and private ledger knowledge. Check the summary against the current prose after every revision. Keep it compact enough to share the context budget with earlier chapters.

## `StateDelta` JSON Schema Reference

Write the staging payload to a temporary JSON file (outside `.novel/`, e.g. in a temp path) matching `StateDeltaSchema`:

```json
{
  "chapterId": "ch-002",
  "sceneDeltas": [
    {
      "sceneId": "sc-002",
      "storyTime": { "era": "era2", "day": 1, "slot": 2, "orderKey": "era2:d01:s02" },
      "pov": "char:lin",
      "eventId": "ev-002",
      "mutations": [
        {
          "type": "character.possession.add",
          "characterId": "char:lin",
          "itemId": "item:silver-token",
          "evidenceQuote": "exact verbatim sentence from chapters/ch-002.md"
        }
      ],
      "readSet": [
        {
          "kind": "item",
          "entityId": "item:brass-bell",
          "field": "holder",
          "expectedValue": "char:lin",
          "evidenceQuote": "exact verbatim sentence from chapters/ch-002.md"
        }
      ]
    }
  ],
  "foreshadowOps": [
    {
      "foreshadowId": "fs-002",
      "op": "plant",
      "storyTime": { "era": "era2", "day": 1, "slot": 2, "orderKey": "era2:d01:s02" },
      "origin": "prose",
      "revealMode": "forward",
      "description": "Salt-stained cipher ring noticed on the vault clerk's hand",
      "evidenceQuote": "exact verbatim sentence from chapters/ch-002.md"
    }
  ],
  "callbackAdds": [],
  "summary": "Concise 1-2 sentence objective summary of Chapter events."
}
```

### Supported `StateMutation` Types

- `character.location` (`characterId`, `location`, `evidenceQuote`)
- `character.status` (`characterId`, `alive?`, `status?`, `evidenceQuote`)
- `character.injury.add` / `character.injury.remove` (`characterId`, `injury`, `evidenceQuote`)
- `character.possession.add` / `character.possession.remove` (`characterId`, `itemId`, `evidenceQuote`)
- `character.relationship` (`characterId`, `targetId`, `relation`, `status?`, `evidenceQuote`)
- `epistemic.belief` (`holderId`, `propositionId`, `stance`: `believes_true|believes_false|suspects|unaware`, `truthValue`, `aboutHolderId?`, `evidenceQuote`)
- `epistemic.reader_knows` (`propositionId`, `knows`, `evidenceQuote`)
- `world.fact` (`key`, `value`, `evidenceQuote`)

### Supported `Read-Set` (`FactRef`) Kinds

`character | epistemic | item | location | relationship | world` — align `(kind, entityId, field)` with mutation fact keys (e.g., `kind: "item", entityId: "<itemId>", field: "holder"` or `kind: "character", entityId: "<charId>", field: "location"`).
