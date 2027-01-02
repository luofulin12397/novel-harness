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
- **Show once, tight choreography, earned aftermath**: State each turn once through concrete action or sharp dialogue—let the opponent answer instead of repeating the verdict in inner monologue and narration. Use exact distance, weight, and body movement only when it shifts leverage, and match metaphors to each speaker's own world. Keep hands, door bolts, vehicles, and elapsed clock time physically airtight. Let narrow escapes leave visible physical, financial, or relational aftershocks, and write story codes as plain prose text.

## Read the chapter back as a story

Start from the consequence of the last scene that matters here. A promise, an unfinished gesture or a newly awkward form of address can carry the transition. If the previous summary lacks the necessary detail, request a scoped check against committed prose. In a flashback, carry the reader's question across the cut while respecting what the viewpoint character knew then.

Before handing off, read the opening, the decisive exchange and its aftermath together without consulting the outline. At the most consequential choice, try the easier alternative. If it works just as well for this person, repair the motive or circumstance upstream. Let a later action show what the choice changed. In a quiet chapter that change may be as small as who is now willing to ask for help.

When revising, preserve specific language that belongs to this narrator, including deliberate repetitions and silences. Cut explanations that merely translate a strong image. Do not impose a twist, a joke or a cliffhanger on a scene whose effect depends on restraint. Stay inside the author grant.

## Unslop pass before handoff

Before writing the final chapter file, run a dedicated cut-and-tighten pass over your draft against the book's `style_guide.md` Anchor Passage:
- Strip pre-announced contrast formulas ("本想……，出口却……", "心里盘算……，嘴上却……", "不是……，而是……"). Deliver the line or action first; let a brief physical beat or another speaker's reaction reveal the gap.
- Cut list-style enumeration ("第一……第二……第三……") from dialogue and narration, and break up multi-sentence world-building exposition dumps by folding only immediately needed facts into action.
- Replace over-stuffed metaphors, generic crowd reactions ("周围倒抽凉气"), system-panel pipes (`｜`), and off-era buzzwords with plain verbs and period-grounded phrasing.

## Write and return

For a new chapter write UTF-8 Markdown to chapters/ch-006.md. Keep any frontmatter separate from the body. Make state changes visible in the prose so an Archivist can cite them. Return the path, chapter ID and digest. The next pass uses `novel context expand-prose --chapter ch-006 --json` on the actual text.

For a committed chapter wait for the author's grant via `novel edit-permission lock --chapter ch-006 --baseline-hash "$HASH" --ranges @ranges.json --actor "$AUTHOR" --reason "$RATIONALE" --json`. Write only the returned candidate. Use zero-based UTF-8 byte intervals [start,end) in the immutable full file, including headers and line endings. Disable automatic reflow and newline conversion. Keep edits ordered and inside the grant. Return the replacement list and run `novel edit-permission verify --chapter ch-006 --replacements @edits.json --json`. A mismatch stops the handoff. Never move protected passages or broaden the grant.

## Respond to review

Read the verified excerpt returned by `novel review record --chapter ch-006 --dimension reader --severity warning --message "Speaker unclear" --lines 8-9 --json`. Correct only the assigned issue. The reviewer owns `novel review revoke --chapter ch-006 --id "$FINDING" --actor "$REVIEWER" --reason "$RATIONALE" --json` after checking a resolution. The coordinator owns `novel review finalize --chapter ch-006 --complete consistency,reader,delta --json` after staging and auditing the new version. Never self-approve or publish.
