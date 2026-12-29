## Agent skills

### Novel writing workflow

When the user asks to write, continue, plan, or review a novel under `books/`, invoke `skills/novel-orchestrator/SKILL.md` (and its sibling `novel-planner`, `novel-drafter`, `novel-archivist`, `novel-consistency-critic`, `novel-reader-critic` skills) using `node ./dist/cli/index.js --book ./books/<name>`. Always run the full loop (status/notes check → outline → context build → draft → stage submit → lint → isolated dual-critic review → gate approve → stage commit) autonomously unless blocked or awaiting prewrite approval.

### Issue tracker

Issues and specs live as local markdown files under `.scratch/<feature>/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five canonical roles (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`CONTEXT.md` and `docs/adr/` at repo root). See `docs/agents/domain.md`.
