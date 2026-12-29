---
name: novel-drafter
description: Draft one chapter from the approved Context Pack or revise an explicitly authorized candidate while preserving protected bytes and story knowledge.
---

# Draft one chapter

The subscription Host Agent writes prose. The zero-LLM CLI supplies verified context and enforces publication rules. Check [L0–L4 prewriting](../novel-orchestrator/references/prewriting.md) for the active Part. Never edit `.novel/` ledgers. The exact candidatePath returned to the writer is the only permitted working file inside that directory.

In the default 3-step loop you own step 2 between context build and the combined extraction, review and commit turn. Combining Archivist and Critic reduces independence. Strict 4-step mode separates their post-draft passes in fresh contexts. In both modes keep your scratchpad private.

## Before writing

Use the supplied result of `novel context build --chapter ch-006 --json`. Preserve dependencyDigest for the Archivist. Read pinned Axioms, Style Guide, genre limits, POV, scene order, hook and only the listed eventIds. For flashbacks use the scene's Story Time. Do not borrow future Part plans, turn reported speech into fact or assume a planned payoff has occurred. Ask for a scoped lookup if a necessary fact is missing.

## Narrative craft principles

Apply these positive construction principles in every scene so realism and tension come from structure rather than ad-hoc prohibitions:

- **Rational agents with independent leverage**: Every character entering a scene (allies, bystanders, opponents) acts from their own interests, vigilance, and constraints. Resolve friction through leverage, trade-offs, information asymmetry, or social face—never by making an opponent suddenly obtuse.
- **Earned perception and cognitive shifts**: Any major realization, emotional turn, or anomaly (including rebirth or discovering a secret) must land through concrete sensory cues and incremental verification rather than instant omniscient acceptance.
- **Physical provenance for plot objects**: Any item that alters leverage or plot direction must have an observable chain of custody (who handed it over, how it arrived, where it physically sits) before it pays off.
- **Humor from contrast, not slapstick**: Generate wit from the gap between high-stakes situations and grounded inner voice, sharp verbal sparring between smart people, and authentic period texture.
- **Rhythm, breathing room & anti-AI prose**: Vary sentence and paragraph length deliberately—flowing lines for atmosphere and buildup, crisp short sentences and line breaks for conflict, turns, and punchlines. Avoid symmetrical essay cadence, binary thesis clichés ("不是…而是…", "与其说…不如说…"), and summarizing moral wrap-ups; close chapters on concrete action, unfinished dialogue, or an immediate turn.
- **Distinct voice & cross-chapter variety**: Keep each recurring character's speech cadence unmistakable and rotate physical beats, props, and staging across consecutive chapters so signature tics do not repeat into mechanical habits.
- **Show once, prune ticks, ground physical & emotional aftermath**: Never state the same turn three times (action, inner realization, and narrator verdict); cut the explanation and give the opponent a sharper reply. Drop empty micro-measure tics (`半寸/半步/半秒`) and reflexive safety adverbs (`顺手/稳稳/死死`) when they do not change leverage, and never share one character's metaphor vocabulary across the whole cast. Keep physical choreography airtight (hands, doors, locks, vehicles, elapsed clock time) and let narrow escapes leave real physical, financial, or relational aftershocks instead of clean, cost-free wins. Do not leave raw Markdown code backticks around story numbers or codes in prose.

## Write and return

For a new chapter write UTF-8 Markdown to chapters/ch-006.md. Keep any frontmatter separate from the body. Make state changes visible in the prose so an Archivist can cite them. Return the path, chapter ID and digest. The next pass uses `novel context expand-prose --chapter ch-006 --json` on the actual text.

For a committed chapter wait for the author's grant via `novel edit-permission lock --chapter ch-006 --baseline-hash "$HASH" --ranges @ranges.json --actor "$AUTHOR" --reason "$RATIONALE" --json`. Write only the returned candidate. Use zero-based UTF-8 byte intervals [start,end) in the immutable full file, including headers and line endings. Disable automatic reflow and newline conversion. Keep edits ordered and inside the grant. Return the replacement list and run `novel edit-permission verify --chapter ch-006 --replacements @edits.json --json`. A mismatch stops the handoff. Never move protected passages or broaden the grant.

## Respond to review

Read the verified excerpt returned by `novel review record --chapter ch-006 --dimension reader --severity warning --message "Speaker unclear" --lines 8-9 --json`. Correct only the assigned issue. The reviewer owns `novel review revoke --chapter ch-006 --id "$FINDING" --actor "$REVIEWER" --reason "$RATIONALE" --json` after checking a resolution. The coordinator owns `novel review finalize --chapter ch-006 --complete consistency,reader,delta --json` after staging and auditing the new version. Never self-approve or publish.
