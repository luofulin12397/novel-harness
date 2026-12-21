# PI Agent as Model Runtime with Modular CLI as Harness

We delegate LLM invocation, conversation state, and subagent execution to PI Agent, while building this project as a modular local CLI and structured file workspace that serves as the AI harness.

## Considered Options

- **Standalone LLM orchestration app** (calling model APIs directly in code, managing retries, prompts, and tool loops ourselves): gives total control over runtime internals, but forces us to rebuild agent infrastructure instead of focusing on storytelling domain logic.
- **PI Agent runtime + CLI harness (chosen)**: keeps model selection, tool execution, and interactive human-in-the-loop workflows inside PI Agent, while the CLI enforces deterministic state machines, schema validation, context assembly, and book ledgers.

## Consequences

- Creative text (outlines, Canon docs, Chapter prose) stays as human-editable Markdown; structured ledgers (Continuity State, Foreshadowing, Gate status) are mutated and validated through CLI commands.
- Every committed `State Delta` and `Gate` record stores SHA-256 content hashes of the Markdown files it was derived from; any direct human edit invalidates the hash, marks the Chapter `dirty`, revokes `approved` status, and blocks downstream Context Pack assembly until Archivist extraction and gates re-run.
- The harness remains model-agnostic and testable independently of any LLM.
