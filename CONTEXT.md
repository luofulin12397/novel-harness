# Novel Generation Domain

A configurable storytelling workspace that plans, drafts, verifies, and revises fiction of any length or genre while preserving world consistency, narrative pacing, and long-range setups and payoffs.

## Narrative Structure

**Book**:
A complete work of fiction governed by a single Genre Profile, Canon, and overarching plot outline.
_Avoid_: Project, story, novel

**Part**:
A major structural division of a Book (such as a volume or act) with its own arc goal and climax; a short story contains a single Part.
_Avoid_: Volume, act, section

**Event**:
A self-contained dramatic unit defined by preconditions, conflict, outcome, and state changes, independent of chapter boundaries.
_Avoid_: Beat, plot point, episode

**Chapter**:
A reader-facing delivery unit with a target length, point of view, and closing hook, realizing one or more Events or part of a large Event.
_Avoid_: Episode, installment

**Scene**:
The smallest continuous unit of action or reaction inside a Chapter, anchored to a specific Story Time, location, and viewpoint character.
_Avoid_: Segment, block

**Story Time**:
The in-universe chronological coordinate of a Scene or Event, tracked separately from reader-facing Chapter delivery order to support flashbacks and parallel viewpoints.
_Avoid_: Chapter order, sequence, timeline index

## World & Continuity

**Canon**:
The authoritative rules and background of the story world, split into timeless Axioms (inviolable global laws) and Era-versioned lore (world facts that shift after permanent story turning points).
_Avoid_: Lore, worldbuilding, bible, settings

**Continuity State**:
The Story-Time-indexed snapshot of mutable story facts—character locations, injuries, possessions, relationships, and Epistemic State—built from Scene-level transitions.
_Avoid_: World state, memory, status

**Epistemic State**:
The propositional record of what each character believes (including falsehoods, misconceptions, and selective higher-order beliefs) alongside what the reader currently knows.
_Avoid_: Secret list, knowledge flags, awareness

**Foreshadowing**:
An event-sourced setup-and-payoff contract anchored to Part or Event targets, supporting planned setups, reverse reveals, `unscheduled` prose discoveries, and `orphaned` detection on upstream rewrites.
_Avoid_: Clue, hint, plot thread

**Callback**:
A lightweight recurring motif, phrase, object, or detail echoed later for literary resonance without a mandatory payoff deadline.
_Avoid_: Echo, reference, soft foreshadowing

**Read-Set**:
The set of Continuity State facts that a Chapter's prose relies on without mutating, used to identify which downstream Chapters are affected by an upstream revision.
_Avoid_: Dependencies, references, inputs

## Configuration & Quality

**Context Pack**:
A budgeted, curated story briefing assembled in two stages: Pinned Axioms plus a 2-hop outline-scoped slice for drafting, and a post-draft prose-entity-expanded slice for consistency review.
_Avoid_: Prompt dump, RAG bundle, memory window

**Genre Profile**:
A reusable configuration pack that adapts the core structure to a specific genre and length—defining pacing rules, hook cadence, style taboos, and genre-specific Canon schemas.
_Avoid_: Template, preset, style guide

**Style Guide**:
A Book-specific voice, tone, rhythm, dialogue texture, and anti-filler craft specification that governs how prose reads, distinct from a reusable cross-book Genre Profile.
_Avoid_: Tone note, system prompt, genre template

**Prewriting Stage**:
One of the five sequential gated levels (`L0` Canon Axioms & Stress-Test, `L1` Macro Story Frame, `L2` Cast & Arcs, `L3` Book-Wide Part Map with soft budgets, `L4` Active Part Event Plan) through which a Book's foundation is incrementally approved before drafting begins.
_Avoid_: Step, wizard page, phase

**Edit Permission**:
An immutable, author-derived text boundary recorded before a revision begins so downstream edits can only narrow scope and can never silently rewrite protected surrounding prose.
_Avoid_: Edit range, diff hint, rewrite scope

**Execution Adapter**:
An optional thin runner layer that invokes an external subscription CLI or low-cost model backend for unattended batch runs, kept strictly outside the zero-LLM deterministic kernel.
_Avoid_: Built-in LLM client, API wrapper, agent loop

**Gate**:
A workflow checkpoint where progress pauses for review and approval before downstream work proceeds, including forced human escalation when automated Critics deadlock.
_Avoid_: Milestone, approval step, checkpoint

**Critic**:
An independent review pass operating without drafting bias to evaluate a Chapter, outline, or staged State Delta along a specific dimension such as consistency, pacing, or prose quality.
_Avoid_: Reviewer, editor, linter

**Archivist**:
An independent post-draft pass that extracts objective, prose-quoted story changes—character states, Epistemic State, Foreshadowing transitions, Read-Set, and summaries—from a Chapter.
_Avoid_: Summarizer, extractor, scribe

**State Delta**:
The staged, evidence-backed record of state mutations and Read-Set dependencies extracted from a Chapter, validated before atomic commit into Continuity State.
_Avoid_: Diff, patch, changelog

**Part Guardrails**:
Compact macro boundaries injected into a Context Pack—active Part chapter budget, committed chapter count, climax summary, remaining events, and per-Event completion eligibility—so single-chapter drafting and critique never prematurely resolve a Part-level arc or antagonist.
_Avoid_: Full outline dump, macro prompt

**Novel Studio**:
The local, zero-LLM read-only web reader, entity/state visualizer, editor-annotation desk (`.novel/studio-notes.json`), and ebook exporter that projects Book Workspace files and Continuity State in real time without mutating story truth or Gates.
_Avoid_: CMS, cloud editor, AI dashboard

**Chief Editor**:
An independent, read-only holistic audit role run every 10 Chapters or at Part milestones (ideally on a different model family from the Drafter) to catch cross-chapter seams, cash/document-copy ledgers, recurring machine habits, and rescue-formula fatigue.
_Avoid_: Single-chapter reviewer, copyeditor
