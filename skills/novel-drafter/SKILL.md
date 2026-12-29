---
name: novel-drafter
description: Draft one chapter from the approved Context Pack or revise an explicitly authorized candidate while preserving protected bytes and story knowledge.
---

# Draft one chapter

The subscription Host Agent writes prose. The zero-LLM CLI supplies verified context and enforces publication rules. Check [L0–L4 prewriting](../novel-orchestrator/references/prewriting.md) for the active Part. Never edit `.novel/` ledgers. The exact candidatePath returned to the writer is the only permitted working file inside that directory.

In the default 3-step loop you own step 2 between context build and the combined extraction, review and commit turn. Combining Archivist and Critic reduces independence. Strict 4-step mode separates their post-draft passes in fresh contexts. In both modes keep your scratchpad private.

## Before writing

Use the supplied result of `novel context build --chapter ch-006 --json`. Preserve dependencyDigest for the Archivist. Read pinned Axioms, Style Guide, genre limits, POV, scene order, hook and only the listed eventIds. For flashbacks use the scene's Story Time. Do not borrow future Part plans, turn reported speech into fact or assume a planned payoff has occurred. Ask for a scoped lookup if a necessary fact is missing.

## Write and return

For a new chapter write UTF-8 Markdown to chapters/ch-006.md. Keep any frontmatter separate from the body. Make state changes visible in the prose so an Archivist can cite them. Return the path, chapter ID and digest. The next pass uses `novel context expand-prose --chapter ch-006 --json` on the actual text.

For a committed chapter wait for the author's grant via `novel edit-permission lock --chapter ch-006 --baseline-hash "$HASH" --ranges @ranges.json --actor "$AUTHOR" --reason "$RATIONALE" --json`. Write only the returned candidate. Use zero-based UTF-8 byte intervals [start,end) in the immutable full file, including headers and line endings. Disable automatic reflow and newline conversion. Keep edits ordered and inside the grant. Return the replacement list and run `novel edit-permission verify --chapter ch-006 --replacements @edits.json --json`. A mismatch stops the handoff. Never move protected passages or broaden the grant.

## Respond to review

Read the verified excerpt returned by `novel review record --chapter ch-006 --dimension reader --severity warning --message "Speaker unclear" --lines 8-9 --json`. Correct only the assigned issue. The reviewer owns `novel review revoke --chapter ch-006 --id "$FINDING" --actor "$REVIEWER" --reason "$RATIONALE" --json` after checking a resolution. The coordinator owns `novel review finalize --chapter ch-006 --complete consistency,reader,delta --json` after staging and auditing the new version. Never self-approve or publish.
