# Role-Based Model Routing

Assign roles to distinct models when the Host Agent supports per-subagent model selection. Fall back to `inherit` when a slug is unavailable on the host.

| Role | Default Model | Rationale |
| :--- | :--- | :--- |
| **Drafter** (normal chapters) | `Gemini Helium (Medium)` | Consistent Chinese web-fiction voice and low quota cost. Keep one prose voice across consecutive chapters. |
| **Drafter** (Part climaxes) | `Gemini Neon (Medium)` | Higher nuance for major turning points. |
| **Brainstorm: Street-Wit Advisor** | `Gemini Neon (Medium)` | Character tension, grounded humor, grassroots reversals. |
| **Brainstorm: Cold-Leverage Advisor** | `Gemini Carbon (Medium)` | Ruthless interest math, institutional limits, sharpest antagonist counter-moves. |
| **Consistency & Delta Critic** | `Gemini Neon (Medium)` or `Gemini Carbon (Medium)` | Strict timeline, cash/document-copy ledger, provenance, and `partGuardrails` checks. |
| **Reader Critic** | `Gemini Hydrogen (Medium)` | Heterogeneous reader voice to catch author blind spots, pacing drag, and cliché drift. |
| **Archivist** (Delta extraction) | `flash` or `Gemini Helium (Low)` | Fast, low-cost structured extraction. |
| **Chief Editor** (10-chapter audit) | Cross-family model (e.g., Codex / GPT or `pro`) | Maximum adversarial distance for multi-chapter structural and stylistic audits. |
