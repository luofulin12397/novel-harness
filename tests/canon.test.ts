import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  EXIT_VALIDATION_ERROR,
  NovelError,
  doErasOverlap,
  findMentionedCanonEntities,
  loadCanon,
  resolveCanonForStoryTime,
  traverseCanonGraph,
  type StoryTime,
} from '../src/index.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix = 'novel-canon-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function writeFile(root: string, relPath: string, content: string): Promise<void> {
  const abs = path.join(root, relPath);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content, 'utf8');
}

async function expectValidationError(
  fn: () => Promise<unknown> | unknown,
  expectedCode: string,
): Promise<void> {
  try {
    await fn();
    expect.unreachable(`Expected NovelError(${expectedCode}) to be thrown`);
  } catch (err) {
    expect(err).toBeInstanceOf(NovelError);
    const novelErr = err as NovelError;
    expect(novelErr.exitCode).toBe(EXIT_VALIDATION_ERROR);
    expect(novelErr.code).toBe(expectedCode);
  }
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

async function seedWorldFixture(root: string): Promise<void> {
  // Pinned global Axioms
  await writeFile(
    root,
    'canon/axioms/no-teleport.md',
    `---
id: axiom:no-teleport
type: axiom
pinned: true
name: No Teleportation
aliases:
  - Spatial Backlash
---
Spatial teleportation always kills the caster via backlash.
`,
  );

  await writeFile(
    root,
    'canon/axioms/iron-oath.md',
    `---
id: axiom:iron-oath
type: axiom
name: Iron Oath Inviolability
---
An oath sworn on cold iron cannot be broken without losing one's voice.
`,
  );

  // Era-versioned location across a world-changing turning point (Great Fire at era2:d001:s01)
  await writeFile(
    root,
    'canon/entities/loc-old-dock.md',
    `---
id: loc:old-dock
type: location
pinned: false
name: Old Dock
aliases:
  - Whispering Pier
  - 老码头
links:
  - faction:iron-guild
eras:
  - id: pre-fire
    validFromStoryTime: "era1:d001:s01"
    validUntilStoryTime: "era1:d010:s99"
    content: "Before the Great Fire, the Old Dock is a bustling timber pier controlled by the Iron Guild."
  - id: post-fire
    validFromStoryTime: "era2:d001:s01"
    content: "After the Great Fire, only blackened pilings and sunken bell buoys remain at the Old Dock."
---
`,
  );

  // Character -> Faction -> Rule (2-hop) -> Deep Rule (3-hop)
  await writeFile(
    root,
    'canon/entities/char-lin.md',
    `---
id: char:lin
type: character
name: Lin Shen
aliases:
  - Lin
  - 林深
  - The Bellkeeper
links:
  - faction:iron-guild
  - loc:old-dock
---
A meticulous harbor investigator who carries a cracked bronze bell.
`,
  );

  await writeFile(
    root,
    'canon/entities/faction-iron-guild.md',
    `---
id: faction:iron-guild
type: faction
name: Iron Guild
aliases:
  - The Guild
  - 铁行会
links:
  - rule:guild-oath
  - char:lin
eras:
  - id: guild-ascendant
    validUntilStoryTime: "era1:d010:s99"
    content: "The Iron Guild governs all harbor tolls and enforces strict silence after dusk."
  - id: guild-fractured
    validFromStoryTime: "era2:d001:s01"
    content: "Following the Great Fire, the Iron Guild split into rival dockside syndicates."
---
`,
  );

  await writeFile(
    root,
    'canon/entities/rule-guild-oath.md',
    `---
id: rule:guild-oath
type: rule
name: Guild Silence Law
aliases:
  - Dusk Silence
links:
  - rule:deep-council-charter
  - char:lin
---
No guild member may speak of cargo manifests after the evening bell.
`,
  );

  await writeFile(
    root,
    'canon/entities/rule-deep-charter.md',
    `---
id: rule:deep-council-charter
type: rule
name: Deep Council Charter
links: []
---
A third-hop archival charter that should not appear in a 2-hop traversal from char:lin.
`,
  );

  // Future-only item that does not exist in era1
  await writeFile(
    root,
    'canon/entities/item-charred-seal.md',
    `---
id: item:charred-seal
type: item
name: Charred Guild Seal
aliases:
  - Ash Seal
links:
  - faction:iron-guild
eras:
  - id: post-fire-only
    validFromStoryTime: "era2:d001:s01"
    content: "Forged from melted iron salvaged after the Great Fire."
---
`,
  );
}

describe('Canon loader, Era resolution, and 2-hop graph traversal', () => {
  it('always includes all Pinned Axioms and resolves only the valid Era block for before/after turning points', async () => {
    const dir = await makeTempDir();
    await seedWorldFixture(dir);

    const canon = await loadCanon(dir);
    expect(canon.axioms.map((a) => a.id)).toEqual(['axiom:iron-oath', 'axiom:no-teleport']);
    expect(canon.axioms.every((a) => a.pinned)).toBe(true);

    const beforeFire: StoryTime = { era: 'era1', day: 5, slot: 2, orderKey: 'era1:d005:s02' };
    const afterFire: StoryTime = { era: 'era2', day: 1, slot: 1, orderKey: 'era2:d001:s01' };

    const resolvedBefore = resolveCanonForStoryTime(canon, beforeFire);
    expect(resolvedBefore.pinnedAxioms.map((a) => a.id)).toEqual([
      'axiom:iron-oath',
      'axiom:no-teleport',
    ]);

    const dockBefore = resolvedBefore.entities.find((e) => e.id === 'loc:old-dock');
    expect(dockBefore?.eraId).toBe('pre-fire');
    expect(dockBefore?.content).toContain('bustling timber pier');
    expect(dockBefore?.content).not.toContain('blackened pilings');

    const guildBefore = resolvedBefore.entities.find((e) => e.id === 'faction:iron-guild');
    expect(guildBefore?.eraId).toBe('guild-ascendant');

    // Future-only item must NOT leak into era1 flashback
    expect(resolvedBefore.entities.find((e) => e.id === 'item:charred-seal')).toBeUndefined();

    // After the turning point, era2 blocks become active and era1 blocks are excluded
    const resolvedAfter = resolveCanonForStoryTime(canon, afterFire);
    expect(resolvedAfter.pinnedAxioms.map((a) => a.id)).toEqual([
      'axiom:iron-oath',
      'axiom:no-teleport',
    ]);

    const dockAfter = resolvedAfter.entities.find((e) => e.id === 'loc:old-dock');
    expect(dockAfter?.eraId).toBe('post-fire');
    expect(dockAfter?.content).toContain('blackened pilings');
    expect(dockAfter?.content).not.toContain('bustling timber pier');

    const guildAfter = resolvedAfter.entities.find((e) => e.id === 'faction:iron-guild');
    expect(guildAfter?.eraId).toBe('guild-fractured');

    const sealAfter = resolvedAfter.entities.find((e) => e.id === 'item:charred-seal');
    expect(sealAfter?.eraId).toBe('post-fire-only');
  });

  it('resolves 2-hop Canon links deterministically and terminates safely on cyclic graphs', async () => {
    const dir = await makeTempDir();
    await seedWorldFixture(dir);

    const canon = await loadCanon(dir);
    // char:lin -> faction:iron-guild (hop 1) -> rule:guild-oath (hop 2) -> rule:deep-council-charter (hop 3, excluded)
    // Also contains cycles: char:lin -> faction:iron-guild -> char:lin and rule:guild-oath -> char:lin
    const cards = traverseCanonGraph(canon, ['char:lin'], {
      maxHops: 2,
      storyTime: 'era1:d005:s01',
    });

    expect(cards.map((c) => ({ id: c.id, hop: c.hop, eraId: c.eraId }))).toEqual([
      { id: 'char:lin', hop: 0, eraId: 'default' },
      { id: 'faction:iron-guild', hop: 1, eraId: 'guild-ascendant' },
      { id: 'loc:old-dock', hop: 1, eraId: 'pre-fire' },
      { id: 'rule:guild-oath', hop: 2, eraId: 'default' },
    ]);

    // 3rd hop must not be included
    expect(cards.find((c) => c.id === 'rule:deep-council-charter')).toBeUndefined();

    // Passing seeds in different orders yields identical deterministic output
    const cardsOrderA = traverseCanonGraph(canon, ['loc:old-dock', 'char:lin'], {
      storyTime: 'era2:d003:s01',
    });
    const cardsOrderB = traverseCanonGraph(canon, ['char:lin', 'loc:old-dock'], {
      storyTime: 'era2:d003:s01',
    });
    expect(cardsOrderA).toEqual(cardsOrderB);
    expect(cardsOrderA.find((c) => c.id === 'loc:old-dock')?.eraId).toBe('post-fire');
  });

  it('handles self-loops and mutual cycles without infinite recursion', async () => {
    const dir = await makeTempDir();
    await writeFile(
      dir,
      'canon/entities/a.md',
      `---
id: node:a
type: faction
name: Node A
links:
  - node:a
  - node:b
---
Node A content.
`,
    );
    await writeFile(
      dir,
      'canon/entities/b.md',
      `---
id: node:b
type: faction
name: Node B
links:
  - node:a
  - node:b
---
Node B content.
`,
    );

    const canon = await loadCanon(dir);
    const cards = traverseCanonGraph(canon, ['node:a'], { maxHops: 2 });
    expect(cards.map((c) => ({ id: c.id, hop: c.hop }))).toEqual([
      { id: 'node:a', hop: 0 },
      { id: 'node:b', hop: 1 },
    ]);
  });

  it('matches entities by canonical name, English aliases, and CJK aliases without false substring matches', async () => {
    const dir = await makeTempDir();
    await seedWorldFixture(dir);
    const canon = await loadCanon(dir);

    const prose1 = 'At Whispering Pier, 林深 heard the evening bell ring across the water.';
    const mentioned1 = findMentionedCanonEntities(canon, prose1);
    expect(mentioned1.map((e) => e.id)).toEqual(['char:lin', 'loc:old-dock']);

    // "online" and "splinter" must NOT trigger alias "Lin"
    const prose2 = 'An online splinter drifted past the harbor wall.';
    const mentioned2 = findMentionedCanonEntities(canon, prose2);
    expect(mentioned2).toEqual([]);

    // Possessive form "Lin's" SHOULD match alias "Lin"
    const prose3 = "Lin's coat smelled of salt and iron.";
    const mentioned3 = findMentionedCanonEntities(canon, prose3);
    expect(mentioned3.map((e) => e.id)).toEqual(['char:lin']);
  });
});

describe('Canon validation errors (exit code 3)', () => {
  it('detects overlapping era intervals via doErasOverlap helper', () => {
    expect(
      doErasOverlap(
        { id: 'a', validFromStoryTime: 'era1:d001:s01', validUntilStoryTime: 'era1:d005:s01', content: 'A' },
        { id: 'b', validFromStoryTime: 'era1:d005:s01', validUntilStoryTime: 'era1:d010:s01', content: 'B' },
      ),
    ).toBe(true);

    expect(
      doErasOverlap(
        { id: 'a', validFromStoryTime: 'era1:d001:s01', validUntilStoryTime: 'era1:d005:s01', content: 'A' },
        { id: 'b', validFromStoryTime: 'era1:d005:s02', validUntilStoryTime: 'era1:d010:s01', content: 'B' },
      ),
    ).toBe(false);
  });

  it('rejects invalid Canon Frontmatter with exit code 3', async () => {
    const dir = await makeTempDir();
    await writeFile(
      dir,
      'canon/entities/broken.md',
      `---
id: char:broken
type: not-a-valid-type
name: Broken
---
Some text.
`,
    );

    await expectValidationError(() => loadCanon(dir), 'SCHEMA_VALIDATION_ERROR');
  });

  it('rejects overlapping or ambiguous Era intervals for the same entity with exit code 3', async () => {
    const dir = await makeTempDir();
    await writeFile(
      dir,
      'canon/entities/overlap.md',
      `---
id: loc:harbor
type: location
name: Harbor
eras:
  - id: era1
    validFromStoryTime: "era1:d001:s01"
    validUntilStoryTime: "era1:d005:s02"
    content: "Before fire"
  - id: era2
    validFromStoryTime: "era1:d005:s01"
    validUntilStoryTime: "era1:d010:s01"
    content: "After fire"
---
`,
    );

    await expectValidationError(() => loadCanon(dir), 'OVERLAPPING_ERA_INTERVALS');
  });

  it('rejects inverted Era interval (validFrom > validUntil) with exit code 3', async () => {
    const dir = await makeTempDir();
    await writeFile(
      dir,
      'canon/entities/inverted.md',
      `---
id: loc:inverted
type: location
name: Inverted
eras:
  - id: bad
    validFromStoryTime: "era2:d005:s01"
    validUntilStoryTime: "era1:d001:s01"
    content: "Impossible range"
---
`,
    );

    await expectValidationError(() => loadCanon(dir), 'INVALID_ERA_INTERVAL');
  });

  it('rejects dangling entity links with exit code 3', async () => {
    const dir = await makeTempDir();
    await writeFile(
      dir,
      'canon/entities/char-dangling.md',
      `---
id: char:lin
type: character
name: Lin
links:
  - faction:does-not-exist
---
Lin belongs to a missing faction.
`,
    );

    await expectValidationError(() => loadCanon(dir), 'DANGLING_CANON_LINK');
  });

  it('rejects duplicate Canon IDs across files with exit code 3', async () => {
    const dir = await makeTempDir();
    await writeFile(
      dir,
      'canon/entities/a.md',
      `---
id: char:dup
type: character
name: First
---
First copy.
`,
    );
    await writeFile(
      dir,
      'canon/entities/b.md',
      `---
id: char:dup
type: character
name: Second
---
Second copy.
`,
    );

    await expectValidationError(() => loadCanon(dir), 'DUPLICATE_CANON_ID');
  });

  it('rejects non-axiom files in canon/axioms/ and timed axioms with exit code 3', async () => {
    const dir1 = await makeTempDir();
    await writeFile(
      dir1,
      'canon/axioms/wrong.md',
      `---
id: char:wrong
type: character
name: Wrong
---
Should not be in axioms.
`,
    );
    await expectValidationError(() => loadCanon(dir1), 'INVALID_AXIOM_TYPE');

    const dir2 = await makeTempDir();
    await writeFile(
      dir2,
      'canon/axioms/timed.md',
      `---
id: axiom:timed
type: axiom
name: Timed Axiom
eras:
  - id: e1
    validFromStoryTime: "era1:d001:s01"
    content: "Axioms must be timeless."
---
`,
    );
    await expectValidationError(() => loadCanon(dir2), 'TIMED_AXIOM_FORBIDDEN');
  });
});
