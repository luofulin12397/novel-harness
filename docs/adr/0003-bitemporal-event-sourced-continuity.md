# Bitemporal Story-Time Continuity, Era-Versioned Canon, and Event-Sourced Foreshadowing

We index Continuity State by in-universe Story Time (at Scene granularity) rather than linear Chapter delivery order, attach Era intervals to mutable Canon lore, store Foreshadowing as an append-only event log anchored to Part/Event IDs, and record a Chapter Read-Set alongside every State Delta.

## Considered Options

- **Chapter-indexed `N-1 → N` snapshots + static Canon + single mutable Foreshadowing table**: simple for strictly linear drafts, but corrupts flashbacks and parallel POVs, breaks M:N Event-to-Chapter splits, causes split-brain contradictions after permanent world changes, leaks future foreshadowing during upstream re-drafts, and either invalidates 99% of chapters or misses read-only dependencies on revision.
- **Bitemporal Story-Time state + Era-versioned Canon + event-sourced Foreshadowing + Read-Set (chosen)**: cleanly separates narrative delivery order from story chronology, reconstructs exact historical Foreshadowing and Canon views on upstream edits, detects orphaned payoffs, and narrows stale invalidation to causally dependent chapters.

## Consequences

- Every Scene must declare a Story Time coordinate, and Event preconditions/postconditions bind to Event entry/exit rather than every split Chapter.
- Foreshadowing discovered in prose enters as `unscheduled` until explicitly assigned to a future Event outline or demoted to a Callback at the next planning Gate.
