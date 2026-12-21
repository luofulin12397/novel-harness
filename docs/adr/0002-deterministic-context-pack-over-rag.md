# Two-Stage Deterministic Context Pack over Vector RAG for Story Memory

We assemble story memory deterministically in two stages rather than using a vector database for semantic RAG: (1) a budgeted Drafter Context Pack containing Pinned global Canon Axioms, a 2-hop outline-scoped entity/Canon slice, Story-Time Continuity State for active entities, active Foreshadowing, and layered summaries; and (2) a post-draft Critic Context Pack dynamically expanded by scanning all entities and aliases actually mentioned in the drafted prose, supplemented by on-demand CLI keyword/entity lookup.

## Considered Options

- **Vector-database RAG**: handles unstructured text at scale, but risks silently dropping hard Canon rules, retrieving superseded character states, and adding external database infrastructure.
- **Full-snapshot deterministic Context Pack**: guarantees completeness on short works, but grows super-linearly (`O(characters × secrets)`) and overflows context windows on 200-chapter+ serials.
- **Two-stage budgeted deterministic Context Pack + post-draft entity scan (chosen)**: keeps Drafter context bounded regardless of Book length, guarantees global Axioms are always present, and closes the unreferenced-entity blind spot during L2 Consistency Critic review with zero external services.

## Consequences

- Global inviolable rules must be tagged as Pinned Axioms in Canon so they are never evicted by entity scoping.
- Catching implicit synonymous paraphrases of obscure rules remains an optional future Critic plugin rather than a core dependency.
