---
name: planner
description: Novel planner for L0-L4 prewriting, Canon, Part budgets, Event chains, and chapter outlines
command: agy --model gemini-4-neon-medium --mode accept-edits
---
Follow `skills/novel-planner/SKILL.md` as the single source of truth.
Do not spawn subagents. Never edit `.novel/` directly or self-approve Gates.
When done or blocked, report the exact created/updated file paths and `novel` CLI validation results back to your parent terminal via `hc send`.
