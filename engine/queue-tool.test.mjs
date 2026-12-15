import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, normalize } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { P2P } from '../test/p2p-config.mjs';
import {
  FINGERPRINT_REL,
  runtimeMove,
  runtimeMoveLines,
} from '../test/fixtures/p2p/.claude/queue/runtime-move.mjs';
import {
  affectsVerify,
  applySpec,
  nextId,
  assignSlots,
  blockHash,
  canonicalJson,
  checkpointFile,
  configure,
  itemBlock,
  lintQueue,
  loadHooks,
  mergeBothAdded,
  mergeQueueText,
  LAUNCH_TAKEN,
  NO_MERGE_FILE,
  parseQueue,
  QUEUE_REL,
  removeField,
  setField,
  run,
  specHash,
  trunkGuards,
  VERIFIED_PLAN_DIRS,
  VERIFIED_PLAN_FILES,
} from './queue-tool.mjs';

const [VERIFIED_PLAN_DIR] = VERIFIED_PLAN_DIRS;

// The real file's shape: wrapped fields, sub-bullet fields, a parenthetical in Depends on, a
// done-partial whose "done" prefix must not win, and an in-progress item held by a second slot.
const FIXTURE = `# Work queue

## How this file works

- **Two lanes.** \`app\` items run in the app worktree.

## Waiting on Nick

(The runner adds blocking questions here.)

## For Nick (non-blocking)

Checks the runner can't do unattended.

- A01: an existing line.

## App lane

### A01 · First item
- Status: done-partial e048de6: unmet \`npx expo-doctor\` passes (environmental)
- Lane: app
- Plan: \`features/16-dependency-upgrades/PLAN.md\` §2
- Depends on: —
- Scope: a scope that wraps
  onto a second line.
- Done when: verify green.
- Unmet:
  - \`npx expo-doctor\` passes (environmental): Xcode 26.2.

### A02 · Second item
- Status: ready
- Lane: app
- Plan: \`features/16-dependency-upgrades/PLAN.md\` §4
- Depends on: A01
- Scope: the second scope.
- Done when: verify green.

### A03 · Waits on a blocked item
- Status: ready
- Lane: app
- Plan: \`features/18-cohort-1-build/PLAN.md\` §A03
- Depends on: A09, P01 (both change the root lockfile, as A04 does)
- Scope: x
- Done when: y

### A04 · Fourth item
- Status: ready
- Lane: app
- Plan: \`features/19-calc/PLAN.md\` §A04
- Depends on: —
- Scope: the fourth scope.
- Done when: y

### A09 · Blocked item
- Status: blocked: design (a brief)
- Lane: app
- Depends on: —

### A05 · Held by the second slot
- Status: in-progress (app-2)
- Lane: app
- Plan: \`features/19-calc/PLAN.md\` §A05
- Depends on: —

## Platform lane

### P01 · API
- Status: done 4a8e3c9
- Lane: platform
- Depends on: —

### P02 · CDK
- Status: ready
- Lane: platform
- Plan: \`features/20-backend/PLAN.md\` §P02
- Depends on: P01
`;

const byId = (items) => Object.fromEntries(items.map((i) => [i.id, i]));

// The form Claude Code gives a path in its temp and project folder names.
const dashed = (path) => path.replace(/[^A-Za-z0-9]/g, '-');

describe('parseQueue', () => {
  const items = byId(parseQueue(FIXTURE));

  for (const [id, status] of [
    ['A01', 'done-partial'],
    ['A02', 'ready'],
    ['A09', 'blocked'],
    ['A05', 'in-progress'],
    ['P01', 'done'],
  ]) {
    it(`reads ${id}'s status as ${status}`, () => {
      assert.equal(items[id].status, status);
    });
  }

  it('reads lane items only, not the bullets in other sections', () => {
    assert.deepEqual(Object.keys(items), [
      'A01',
      'A02',
      'A03',
      'A04',
      'A09',
      'A05',
      'P01',
      'P02',
    ]);
  });

  it('drops the parenthetical in Depends on, so its ids are not dependencies', () => {
    assert.deepEqual(items.A03.dependsOn, ['A09', 'P01']);
    assert.deepEqual(items.A01.dependsOn, []);
  });

  it('reads sub-item ids in Depends on: a letter suffix with or without a number', () => {
    const subItems = byId(
      parseQueue(
        [
          '## App lane',
          '',
          '### A18a3 · Account state',
          '',
          '- Status: ready',
          '- Lane: app',
          '- Depends on: A18a2, A19b1 (not A99z9), P33b, A70',
          '',
        ].join('\n'),
      ),
    );
    assert.deepEqual(subItems.A18a3.dependsOn, ['A18a2', 'A19b1', 'P33b', 'A70']);
  });

  it('reads the slot an in-progress item is held by', () => {
    assert.equal(items.A05.slot, 'app-2');
    assert.equal(items.A02.slot, null);
  });

  it('gives an in-progress status from before slots to the lane’s first slot', () => {
    for (const status of ['in-progress (app)', 'in-progress']) {
      const text = FIXTURE.replace(
        '- Status: in-progress (app-2)',
        `- Status: ${status}`,
      );
      assert.equal(byId(parseQueue(text)).A05.slot, 'app');
    }
  });

  it('resolves plan files against the plan directory', () => {
    assert.deepEqual(items.A02.planFiles, [
      'plan/expense-tracker-epic/features/16-dependency-upgrades/PLAN.md',
    ]);
  });

  it("leaves a PROGRESS.md the Plan field names out of the item's plan files", () => {
    const text = FIXTURE.replace(
      '- Plan: `features/16-dependency-upgrades/PLAN.md` §4',
      '- Plan: `features/16-dependency-upgrades/PLAN.md` §4, reviewed in `features/16-dependency-upgrades/PROGRESS.md`; see `references/PROGRESS-notes.md`, `features/16-dependency-upgrades/APP-PROGRESS.md` and `references/progress.md`',
    );
    assert.notEqual(text, FIXTURE);
    // Only a file of that exact name: one that ends in it, or spells it in lower case, is a
    // plan file like any other.
    assert.deepEqual(byId(parseQueue(text)).A02.planFiles, [
      'plan/expense-tracker-epic/features/16-dependency-upgrades/PLAN.md',
      'plan/expense-tracker-epic/references/PROGRESS-notes.md',
      'plan/expense-tracker-epic/features/16-dependency-upgrades/APP-PROGRESS.md',
      'plan/expense-tracker-epic/references/progress.md',
    ]);
  });
});

describe('lintQueue', () => {
  it('passes the fixture, which is in the real format', () => {
    assert.deepEqual(lintQueue(FIXTURE), []);
  });

  it("understands the plan slot's planned status", () => {
    assert.deepEqual(
      lintQueue(FIXTURE.replace('- Status: ready', '- Status: planned')),
      [],
    );
  });

  for (const [why, from, to, expected] of [
    [
      'MISSED: a hyphen where the heading needs " · "',
      '### A04 · Fourth item',
      '### A04 - Fourth item',
      /heading not/,
    ],
    [
      'MISSED: a capitalized status',
      '- Status: blocked: design (a brief)',
      '- Status: Blocked: design',
      /A09: status not understood: "Blocked: design"/,
    ],
    [
      'MISSED: a status line deleted',
      '- Status: ready\n- Lane: platform',
      '- Lane: platform',
      /P02: status not understood: "\(missing\)"/,
    ],
    [
      'MISSED: a lane misspelled',
      '- Lane: platform\n- Plan',
      '- Lane: platfrom\n- Plan',
      /P02: lane not understood/,
    ],
    [
      'MISSED: two items under one id, as when a run and a planning session both took A54',
      '### A09 · Blocked item',
      '### A04 · Blocked item',
      /A04: two items share this id/,
    ],
  ]) {
    it(why.replace('MISSED: ', 'flags '), () => {
      const text = FIXTURE.replace(from, to);
      assert.notEqual(text, FIXTURE, 'the fixture edit applied');
      assert.ok(
        lintQueue(text).some((p) => expected.test(p)),
        why,
      );
    });
  }
});

describe('assignSlots', () => {
  const items = parseQueue(FIXTURE);
  const ids = (plan) =>
    plan.assignments.map((a) => `${a.slot}:${a.id}${a.resumed ? '*' : ''}`);

  it('fills every free slot at once, resuming before starting new work', () => {
    const plan = assignSlots(items, { slots: ['app', 'app-2', 'app-3', 'platform'] });
    assert.deepEqual(ids(plan), ['app:A02', 'app-2:A05*', 'app-3:A04', 'platform:P02']);
  });

  it('starts nothing whose dependencies have not landed, and done-partial counts as landed', () => {
    const plan = assignSlots(items, { slots: ['app', 'app-3', 'app-4'] });
    assert.ok(!ids(plan).some((s) => s.endsWith(':A03')), 'A03 waits on blocked A09');
    assert.ok(ids(plan).includes('app:A02'), 'A02 waits only on done-partial A01');
  });

  it('skips busy slots and items already claimed this run', () => {
    const plan = assignSlots(items, {
      slots: ['app', 'app-2'],
      busy: ['app-2'],
      exclude: ['A02'],
    });
    assert.deepEqual(ids(plan), ['app:A04']);
  });

  it('gives a slot with leftover work nothing new, but still resumes its own item', () => {
    const plan = assignSlots(items, { slots: ['app', 'app-2'], dirty: ['app', 'app-2'] });
    assert.deepEqual(ids(plan), ['app-2:A05*']);
    assert.deepEqual(plan.skippedDirty, ['app']);
  });

  it('starts no more than max', () => {
    assert.deepEqual(ids(assignSlots(items, { slots: ['app', 'app-3'], max: 1 })), [
      'app:A02',
    ]);
  });

  it('reports an in-progress item whose slot is not in this run', () => {
    const plan = assignSlots(items, { slots: ['app', 'platform'] });
    assert.deepEqual(plan.orphaned, [{ id: 'A05', slot: 'app-2' }]);
  });

  describe('Priority: high', () => {
    // A04 sits after A02 in file order. A06 → A07 is a chain like A82a1 → A82a2, appended after
    // P02, so file order alone would start P02 first; only the tail is marked.
    const CHAIN = `
### A06 · Chain head, platform lane
- Status: ready
- Lane: platform
- Depends on: —

### A07 · Chain tail
- Status: ready
- Lane: app
- Depends on: A06
`;
    const withPriority = (text, id, value = 'high') =>
      text.replace(
        new RegExp(`(### ${id} · [^\\n]*\\n- Status: [^\\n]*)`),
        `$1\n- Priority: ${value}`,
      );

    it('fixes the fixture edits it relies on', () => {
      const text = withPriority(FIXTURE, 'A04');
      assert.notEqual(text, FIXTURE);
      assert.equal(byId(parseQueue(text)).A04.high, true);
      assert.deepEqual(lintQueue(text), []);
    });

    for (const [why, edit, slots, expected] of [
      [
        'MISSED: a high item later in file order goes first',
        (t) => withPriority(t, 'A04'),
        { slots: ['app'] },
        ['app:A04'],
      ],
      [
        'SPARED: without a priority, file order still decides',
        (t) => t,
        { slots: ['app'] },
        ['app:A02'],
      ],
      [
        'MISSED: a high item whose dependencies have not landed still waits',
        (t) => withPriority(t, 'A03'),
        { slots: ['app'] },
        ['app:A02'],
      ],
      [
        'MISSED: the head of a chain is lifted when only its tail is high, in its own lane',
        (t) => withPriority(t + CHAIN, 'A07'),
        { slots: ['platform'] },
        ['platform:A06'],
      ],
      [
        "SPARED: an unmarked chain head stays behind the lane's earlier ready item",
        (t) => t + CHAIN,
        { slots: ['platform'] },
        ['platform:P02'],
      ],
      [
        'MISSED: a high priority displaced an in-progress item from its slot',
        (t) => withPriority(t, 'A04'),
        { slots: ['app-2'] },
        ['app-2:A05*'],
      ],
    ]) {
      it(why.replace(/^(MISSED|SPARED): /, ''), () => {
        const text = edit(FIXTURE);
        assert.deepEqual(ids(assignSlots(parseQueue(text), slots)), expected, why);
      });
    }

    it('lists high items first in waiting', () => {
      const plan = assignSlots(parseQueue(withPriority(FIXTURE, 'A04')), {
        slots: [],
      });
      assert.equal(plan.waiting[0], 'A04');
    });

    it('flags a priority it does not understand, which would otherwise be silently ignored', () => {
      assert.ok(
        lintQueue(withPriority(FIXTURE, 'A04', 'urgent')).some((p) =>
          /A04: priority not understood: "urgent"/.test(p),
        ),
      );
    });
  });

  describe('the plan slot', () => {
    // A03 waits on blocked A09, A04 was sent to stage planning, P02 is plannable.
    const planning = parseQueue(
      FIXTURE.replace(
        '- Status: ready\n- Lane: app\n- Plan: `features/18',
        '- Status: needs-plan\n- Lane: app\n- Plan: `features/18',
      )
        .replace(
          '- Status: ready\n- Lane: platform\n- Plan: `features/20',
          '- Status: needs-plan\n- Lane: platform\n- Plan: `features/20',
        )
        .replace(
          '- Status: ready\n- Lane: app\n- Plan: `features/19-calc/PLAN.md` §A04',
          '- Status: needs-plan\n- Lane: app\n- Planning note: needs a stage-planning session: too big\n- Plan: `features/19-calc/PLAN.md` §A04',
        ),
    );
    const plans = (plan) =>
      plan.assignments.filter((a) => a.plan).map((a) => `${a.slot}:${a.id}`);

    it('fixes the fixture edits it relies on', () => {
      const s = byId(planning);
      assert.deepEqual(
        [s.A03.status, s.A04.status, s.A04.planNote, s.P02.status],
        ['needs-plan', 'needs-plan', true, 'needs-plan'],
      );
    });

    it('skips an item whose dependencies have not landed, and one sent to stage planning', () => {
      // A03's plan would name files its unlanded dependency hasn't written yet.
      assert.deepEqual(plans(assignSlots(planning, { slots: [], planSlots: ['plan'] })), [
        'plan:P02',
      ]);
    });

    it('skips an item claimed this run', () => {
      const plan = assignSlots(planning, {
        slots: [],
        planSlots: ['plan'],
        exclude: ['P02'],
      });
      assert.deepEqual(plans(plan), []);
    });

    it('plans only lanes this run has', () => {
      const lanes = (planLanes) =>
        plans(assignSlots(planning, { slots: [], planSlots: ['plan'], planLanes }));
      assert.deepEqual(lanes(['platform']), ['plan:P02']);
      assert.deepEqual(lanes(['app']), []);
    });

    it('waits while busy, and is not held back by max, which counts builds', () => {
      assert.deepEqual(
        plans(assignSlots(planning, { slots: [], planSlots: ['plan'], busy: ['plan'] })),
        [],
      );
      const plan = assignSlots(planning, { slots: ['app'], planSlots: ['plan'], max: 1 });
      assert.deepEqual(
        plan.assignments.map((a) => `${a.slot}:${a.id}`),
        ['app:A02', 'plan:P02'],
      );
    });

    it('never gives a planned item to a build slot: Nick has not read it yet', () => {
      const unread = parseQueue(
        FIXTURE.replace(
          '- Status: ready\n- Lane: app\n- Plan: `features/16',
          '- Status: planned\n- Lane: app\n- Plan: `features/16',
        ),
      );
      assert.equal(byId(unread).A02.status, 'planned', 'the fixture edit applied');
      const plan = assignSlots(unread, { slots: ['app', 'app-2', 'app-3'] });
      assert.ok(!plan.assignments.some((a) => a.id === 'A02'));
      assert.ok(!plan.waiting.includes('A02'));
    });
  });
});

describe('applySpec', () => {
  it('replaces a field and its sub-bullets, and adds new ones on the item', () => {
    const { text } = applySpec(
      FIXTURE,
      {
        id: 'A01',
        status: 'done {sha}',
        fields: { Unmet: ['first', 'second'], Decisions: 'one | two' },
      },
      { sha: 'abc1234' },
    );
    assert.equal(
      itemBlock(text, 'A01'),
      [
        '### A01 · First item',
        '- Status: done abc1234',
        '- Lane: app',
        '- Plan: `features/16-dependency-upgrades/PLAN.md` §2',
        '- Depends on: —',
        '- Scope: a scope that wraps',
        '  onto a second line.',
        '- Done when: verify green.',
        '- Unmet:',
        '  - first',
        '  - second',
        '- Decisions: one | two',
      ].join('\n'),
    );
    assert.equal(
      itemBlock(text, 'A02'),
      itemBlock(FIXTURE, 'A02'),
      'the next item is untouched',
    );
  });

  it('keeps one copy of For Nick lines, in the section, with a pointer on the item', () => {
    const { text } = applySpec(FIXTURE, {
      id: 'A02',
      forOwner: ['run it on a phone\nplease'],
    });
    const section = text.split('## For Nick (non-blocking)')[1].split('## App lane')[0];
    assert.match(section, /- A01: an existing line\.\n- A02: run it on a phone please\n/);
    assert.match(itemBlock(text, 'A02'), /- For Nick: see ## For Nick \(non-blocking\)$/);
  });

  it('adds blocking questions under Waiting on Nick', () => {
    const { text } = applySpec(FIXTURE, { id: 'A04', waitingOnOwner: ['which copy?'] });
    assert.match(
      text,
      /\(The runner adds blocking questions here\.\)\n- A04: which copy\?\n/,
    );
  });

  it('numbers follow-ups after the highest id and places them by lane', () => {
    const up = (title, lane) => ({
      title,
      lane,
      why: 'w',
      scope: 's',
      doneWhen: 'd',
      dependsOn: [],
    });
    const { text, added } = applySpec(FIXTURE, {
      id: 'A02',
      followUps: [
        up('app one', 'app'),
        up('platform one', 'platform'),
        up('app two', 'app'),
      ],
    });
    assert.deepEqual(added, ['A10', 'P03', 'A11']);
    const order = parseQueue(text).map((i) => i.id);
    assert.deepEqual(order, [
      'A01',
      'A02',
      'A10',
      'A11',
      'A03',
      'A04',
      'A09',
      'A05',
      'P01',
      'P02',
      'P03',
    ]);
    assert.equal(byId(parseQueue(text)).A10.status, 'needs-plan');
    assert.match(itemBlock(text, 'A10'), /- Plan: \(stage planning\) proposed by A02: w/);
    assert.ok(text.endsWith('- Done when: d\n'), 'the file still ends with one newline');
    assert.match(text, /- Done when: verify green\.\n\n### A10 · app one\n/);
  });

  // features/28 reserved P58 and P59 in its Deferred table and in P57c's Scope; a follow-up
  // numbered from the entries alone took both (2026-11-10).
  for (const [why, spec, reserved, expected] of [
    [
      'MISSED: an id the queue names in prose but has no entry for',
      { id: 'A02', fields: { Scope: 'Out: sending a 426 (P07)' } },
      [],
      'P08',
    ],
    [
      'MISSED: an id only a plan document reserves',
      { id: 'A02' },
      ['| **P11** later |'],
      'P12',
    ],
    ['MISSED: a lettered id, A14c-style', { id: 'A02' }, ['split into P20b'], 'P21'],
    [
      'flagged words that only look like ids: a sha, P2P, a lowercase p',
      { id: 'A02' },
      ['done a65840ca; P2P; p99; AP2026; P1x'],
      'P03',
    ],
  ]) {
    it(why.replace('MISSED: ', 'skips ').replace('flagged ', 'ignores '), () => {
      const up = { title: 't', lane: 'platform', why: 'w', scope: 's', doneWhen: 'd' };
      const withProse = applySpec(FIXTURE, spec).text;
      const { added } = applySpec(
        withProse,
        { id: 'A02', followUps: [up] },
        {},
        reserved,
      );
      assert.deepEqual(added, [expected], why);
    });
  }

  it('nextId counts a reservation the same way', () => {
    assert.equal(nextId(['### A09 · x', 'A40 is reserved'], 'app'), 'A41');
    assert.equal(nextId([''], 'platform'), 'P01');
  });
});

// ============ git commands, against throwaway repos ============

const ENV = {
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_NOSYSTEM: '1',
};
let savedEnv;
let root;

before(() => {
  savedEnv = { ...process.env };
  root = mkdtempSync(join(tmpdir(), 'queue-tool-'));
  const globalConfig = join(root, 'gitconfig');
  writeFileSync(globalConfig, '');
  Object.assign(process.env, ENV, { GIT_CONFIG_GLOBAL: globalConfig });
});

after(() => {
  process.env = savedEnv;
  rmSync(root, { recursive: true, force: true });
});

// The branches a pull request alone may change (features/31 decision 3). Every fixture has
// them, so a command that reads or moves one instead of dev shows up as a wrong result.
const RELEASE_BRANCHES = ['staging', 'main'];

// What P2P's verify.full (`node scripts/verify.mjs --slot {{slot.id}}{{since}}`) runs in a fixture:
// it fails when a tracked file holds the marker, logs its arguments where a test asks, and writes
// into the worktree when a test asks it to misbehave.
const BROKEN = ['BRO', 'KEN'].join('');
const FIXTURE_VERIFY = `import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
if (process.env.FIXTURE_VERIFY_LOG) {
  appendFileSync(process.env.FIXTURE_VERIFY_LOG, process.argv.slice(2).join(' ') + '\\n');
}
if (process.env.FIXTURE_VERIFY_WRITES) writeFileSync('written-by-verify.txt', 'x');
if (process.env.FIXTURE_VERIFY_COMMITS) {
  execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'made by verify']);
}
const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\\0').filter(Boolean);
const marker = ['BRO', 'KEN'].join('');
if (files.some((f) => readFileSync(f, 'utf8').includes(marker))) {
  console.error('VERIFY FAIL tests');
  process.exit(1);
}
`;

let repoCount = 0;
function makeRepo({ slots = ['app', 'app-2'] } = {}) {
  const base = join(root, `r${++repoCount}`);
  const project = join(base, 'project');
  const auto = join(base, 'auto');
  mkdirSync(join(project, 'plan/expense-tracker-epic/features/16-dependency-upgrades'), {
    recursive: true,
  });
  mkdirSync(auto);
  const g = (cwd, ...args) =>
    execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
  g(project, 'init', '-q', '-b', 'dev');
  // The tests compare file text byte for byte, so a Windows autocrlf mustn't reach the checkout.
  g(project, 'config', 'core.autocrlf', 'false');
  writeFileSync(
    join(project, QUEUE_REL),
    FIXTURE.replace('in-progress (app-2)', 'ready'),
  );
  writeFileSync(
    join(project, 'plan/expense-tracker-epic/features/16-dependency-upgrades/PLAN.md'),
    '# 16\n\n## §2\n\n## §4\n',
  );
  writeFileSync(join(project, 'app.txt'), 'v1\n');
  mkdirSync(join(project, 'scripts'));
  writeFileSync(join(project, 'scripts/verify.mjs'), FIXTURE_VERIFY);
  writeFileSync(join(project, 'package-lock.json'), '{\n  "v": 1\n}\n');
  writeFileSync(
    join(
      project,
      'plan/expense-tracker-epic/features/16-dependency-upgrades/PROGRESS.md',
    ),
    '# 16 progress\n',
  );
  // The merge rules a project needs (PROGRESS.md as union), copied from P2P's until phase 1
  // derives them from the project config.
  copyFileSync(
    fileURLToPath(new URL('../test/fixtures/gitattributes', import.meta.url)),
    join(project, '.gitattributes'),
  );
  g(project, 'add', '-A');
  g(project, 'commit', '-q', '-m', 'baseline');
  const baseline = g(project, 'rev-parse', 'HEAD');
  for (const branch of RELEASE_BRANCHES) g(project, 'branch', branch);
  g(project, 'branch', 'auto/integration');
  const integration = join(auto, 'integration');
  g(project, 'worktree', 'add', '-q', integration, 'auto/integration');
  for (const s of slots)
    g(
      project,
      'worktree',
      'add',
      '-q',
      '-b',
      `auto/${s}`,
      join(auto, s),
      'auto/integration',
    );
  const write = (dir, file, content) => {
    mkdirSync(join(dir, file, '..'), { recursive: true });
    writeFileSync(join(dir, file), content);
  };
  const commit = (dir, file, content, message) => {
    write(dir, file, content);
    g(dir, 'add', '-A');
    g(dir, 'commit', '-q', '-m', message);
    return g(dir, 'rev-parse', '--short', 'HEAD');
  };
  const queueAt = (dir) => byId(parseQueue(readFileSync(join(dir, QUEUE_REL), 'utf8')));
  return {
    project,
    auto,
    integration,
    baseline,
    g,
    write,
    commit,
    queueAt,
    slot: (s) => join(auto, s),
  };
}

const tool = (r, command, flags = {}, spec) => {
  const argv = [command, '--repo', r.integration];
  // As the runner sends a spec: with its length and hash.
  if (spec) {
    const json = JSON.stringify(spec);
    argv.push('--spec-len', String(json.length), '--spec-hash', specHash(json));
  }
  for (const [k, v] of Object.entries(flags)) {
    if (v === true) argv.push(`--${k}`);
    else for (const x of [].concat(v)) argv.push(`--${k}`, String(x));
  }
  return run(argv, () => (spec ? JSON.stringify(spec) : ''));
};
const pick = (r, flags = {}) =>
  tool(r, 'pick', {
    auto: r.auto,
    'project-checkout': r.project,
    'stop-file': join(r.auto, 'STOP'),
    slots: 'app,app-2',
    trailer: 'Co-Authored-By: Test <t@example.com>',
    ...flags,
  });
const subjects = (r, n) => r.g(r.integration, 'log', `-${n}`, '--format=%s').split('\n');

describe("the run's marker", () => {
  // A launch as the preflight prepares it: its token waiting in LAUNCH.
  const prepared = (r, token = 'tok-1') => {
    const launch = join(r.auto, 'LAUNCH');
    writeFileSync(launch, `${token}\n`);
    return { 'launch-file': launch, 'launch-token': token };
  };

  it('run-start writes it, making its folder, and answers the probe with a name for the run', () => {
    const r = makeRepo();
    const marker = join(r.auto, 'not-yet', 'RUN');
    const before = Date.now();
    const out = tool(r, 'run-start', { 'run-file': marker, ...prepared(r) });
    const written = JSON.parse(readFileSync(marker, 'utf8'));
    assert.match(out.run, /^[0-9a-f]{12}$/);
    assert.deepEqual(out, {
      ok: true,
      probe: 'queue-tool-probe',
      file: marker,
      run: written.run,
    });
    assert.ok(Date.parse(written.startedAt) >= before - 1000);
    assert.equal(written.launch, 'tok-1');
    assert.equal(existsSync(join(r.auto, 'LAUNCH')), false, 'the token is taken');
  });

  it('run-start records whether wrap-up may merge the trunk, for plan to follow mid-run', () => {
    const r = makeRepo();
    const read = (f) => JSON.parse(readFileSync(f, 'utf8')).merge;
    const merging = join(r.auto, 'a', 'RUN');
    tool(r, 'run-start', { 'run-file': merging, ...prepared(r), merge: true });
    assert.equal(read(merging), true);
    const not = join(r.auto, 'b', 'RUN');
    tool(r, 'run-start', { 'run-file': not, ...prepared(r) });
    assert.equal(read(not), false);
  });

  // However a no-merge run ends (wrap-up, a run-end with no wrap-up, a marker deleted by
  // hand), catch-up must still find it said once the marker is gone.
  it('run-start leaves NO-MERGE beside the marker of a run told not to merge, until one that may', () => {
    const r = makeRepo();
    const marker = join(r.auto, 'RUN');
    const held = join(r.auto, NO_MERGE_FILE);
    const started = tool(r, 'run-start', { 'run-file': marker, ...prepared(r) });
    assert.ok(existsSync(held), 'said at the start');
    assert.equal(existsSync(join(r.auto, 'LAUNCH')), false);
    // Ended with no wrap-up: the marker goes, what it said stays.
    const ended = tool(r, 'run-end', { 'run-file': marker, 'run-nonce': started.run });
    assert.equal(ended.removed, true);
    assert.ok(existsSync(held), 'and after a run-end');

    // Through its wrap-up too.
    const again = tool(r, 'run-start', { 'run-file': marker, ...prepared(r, 'tok-2') });
    tool(r, 'finish', {
      'project-checkout': r.project,
      'run-file': marker,
      'run-nonce': again.run,
    });
    assert.equal(existsSync(marker), false);
    assert.ok(existsSync(held), 'and after a finish');

    // A run that may merge takes the trunk with it: nothing is held any more.
    tool(r, 'run-start', { 'run-file': marker, ...prepared(r, 'tok-3'), merge: true });
    assert.equal(existsSync(held), false);
  });

  // Between the token going and the marker standing, a catch-up must still find one of them.
  it('run-start keeps the token it took, under another name, until its marker is written', () => {
    const r = makeRepo();
    // A marker that can't be written: a file where its folder should be.
    writeFileSync(join(r.auto, 'blocked'), '');
    const out = tool(r, 'run-start', {
      'run-file': join(r.auto, 'blocked', 'RUN'),
      ...prepared(r),
    });
    assert.equal(out.ok, false);
    assert.equal(existsSync(join(r.auto, 'LAUNCH')), false, 'taken');
    assert.ok(existsSync(join(r.auto, `LAUNCH${LAUNCH_TAKEN}`)), 'and still said');
    // The token is taken once: a second start with it is stale, and touches nothing.
    const again = tool(r, 'run-start', {
      'run-file': join(r.auto, 'RUN'),
      'launch-file': join(r.auto, 'LAUNCH'),
      'launch-token': 'tok-1',
    });
    assert.equal(again.staleLaunch, true);
    assert.equal(existsSync(join(r.auto, 'RUN')), false);

    // A start that goes through leaves neither name behind.
    const ok = tool(r, 'run-start', { 'run-file': join(r.auto, 'RUN'), ...prepared(r) });
    assert.equal(ok.ok, true, ok.problem);
    assert.equal(existsSync(join(r.auto, 'LAUNCH')), false);
    assert.equal(existsSync(join(r.auto, `LAUNCH${LAUNCH_TAKEN}`)), false);
  });

  // A preflight over a no-merge run that only read as dead takes the trunk and removes the
  // file; the run, still going, must say it again when it ends.
  it('a no-merge run says so again as its marker goes, and a merging run does not', () => {
    const r = makeRepo();
    const marker = join(r.auto, 'RUN');
    const held = join(r.auto, NO_MERGE_FILE);
    for (const end of ['run-end', 'finish']) {
      const started = tool(r, 'run-start', { 'run-file': marker, ...prepared(r) });
      rmSync(held);
      const ended = tool(r, end, {
        'project-checkout': r.project,
        'run-file': marker,
        'run-nonce': started.run,
      });
      assert.equal(ended.ok, true, ended.problem);
      assert.equal(existsSync(marker), false, end);
      assert.ok(existsSync(held), `said again at ${end}`);
    }
    const merging = tool(r, 'run-start', {
      'run-file': marker,
      ...prepared(r),
      merge: true,
    });
    tool(r, 'run-end', { 'run-file': marker, 'run-nonce': merging.run });
    assert.equal(existsSync(held), false);
  });

  it('run-start refuses a stale launch before it writes anything', () => {
    const r = makeRepo();
    const marker = join(r.auto, 'RUN');
    writeFileSync(join(r.auto, 'LAUNCH'), 'another-token\n');
    const out = tool(r, 'run-start', {
      'run-file': marker,
      'launch-file': join(r.auto, 'LAUNCH'),
      'launch-token': 'tok-1',
    });
    assert.equal(out.staleLaunch, true);
    assert.equal(existsSync(marker), false);
    assert.equal(existsSync(join(r.auto, NO_MERGE_FILE)), false);
    assert.ok(existsSync(join(r.auto, 'LAUNCH')), "the other launch's token stays");
  });

  it('names every run afresh, also for the same token', () => {
    const r = makeRepo();
    const marker = join(r.auto, 'RUN');
    const first = tool(r, 'run-start', { 'run-file': marker, ...prepared(r) }).run;
    rmSync(marker);
    const second = tool(r, 'run-start', { 'run-file': marker, ...prepared(r) }).run;
    assert.notEqual(first, second);
  });

  it('run-start answers the same run again only when told it is the same run (--again)', () => {
    const r = makeRepo();
    const marker = join(r.auto, 'RUN');
    const flags = { 'run-file': marker, ...prepared(r) };
    const { run: name } = tool(r, 'run-start', flags);
    const first = readFileSync(marker, 'utf8');
    assert.deepEqual(tool(r, 'run-start', { ...flags, again: true }), {
      ok: true,
      probe: 'queue-tool-probe',
      file: marker,
      run: name,
    });
    assert.equal(readFileSync(marker, 'utf8'), first);
    // Without it, this is the script launched a second time over the run that is going.
    const second = tool(r, 'run-start', flags);
    assert.equal(second.staleLaunch, true, JSON.stringify(second));
    assert.equal(second.run, undefined, 'and it learns no name');
    assert.equal(readFileSync(marker, 'utf8'), first);
  });

  it('--again is for the seconds after the first try, not for a launch made later', () => {
    const r = makeRepo();
    const marker = join(r.auto, 'RUN');
    const flags = { 'run-file': marker, ...prepared(r) };
    tool(r, 'run-start', flags);
    const aged = JSON.parse(readFileSync(marker, 'utf8'));
    aged.startedAt = new Date(Date.now() - 4 * 60_000).toISOString();
    writeFileSync(marker, JSON.stringify(aged));
    const late = tool(r, 'run-start', { ...flags, again: true });
    assert.equal(late.staleLaunch, true, JSON.stringify(late));
    aged.startedAt = new Date(Date.now() - 2 * 60_000).toISOString();
    writeFileSync(marker, JSON.stringify(aged));
    assert.equal(tool(r, 'run-start', { ...flags, again: true }).run, aged.run);
  });

  it('--again still takes a token nobody has taken: the first try never ran', () => {
    const r = makeRepo();
    const marker = join(r.auto, 'RUN');
    const out = tool(r, 'run-start', { 'run-file': marker, ...prepared(r), again: true });
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(JSON.parse(readFileSync(marker, 'utf8')).launch, 'tok-1');
  });

  const OURS = { launch: 'tok-1', run: 'name-1', runId: 'wf_a' };
  for (const [whose, marker, flags, removed] of [
    ['its own, by name', OURS, { 'run-nonce': 'name-1', 'launch-token': 'tok-1' }, true],
    [
      "another run's of the same script: the same token, another name",
      OURS,
      { 'run-nonce': 'name-2', 'launch-token': 'tok-1' },
      false,
    ],
    [
      "its own, when its name was lost on the way back but the token is its launch's",
      OURS,
      { 'launch-token': 'tok-1' },
      true,
    ],
    ["another launch's", OURS, { 'launch-token': 'tok-2' }, false],
    [
      "a live run's, asked by a script refused as stale: no name, no token",
      OURS,
      {},
      false,
    ],
    ["only a session's mark, which holds no launch's token", { runId: 'wf_a' }, {}, true],
  ]) {
    it(`run-end and finish ${removed ? 'remove' : 'leave'} a marker that is ${whose}`, () => {
      const r = makeRepo();
      const file = join(r.auto, 'RUN');
      const text = `${JSON.stringify(marker)}\n`;
      writeFileSync(file, text);
      const ended = tool(r, 'run-end', { 'run-file': file, ...flags });
      assert.equal(ended.ok, true);
      assert.equal(ended.removed, removed, JSON.stringify(ended));
      assert.equal(existsSync(file), !removed);
      if (!removed) assert.match(ended.kept, /another run's marker/);

      writeFileSync(file, text);
      const finished = tool(r, 'finish', {
        'project-checkout': r.project,
        'run-file': file,
        ...flags,
      });
      assert.equal(finished.ok, true, finished.problem);
      assert.equal(finished.runRemoved, removed);
      assert.equal(finished.runKept, removed ? undefined : "another run's marker");
      assert.equal(existsSync(file), !removed);
    });
  }

  it('a marker with a token and no name, from an engine before run names, goes as it did', () => {
    const r = makeRepo();
    const file = join(r.auto, 'RUN');
    writeFileSync(file, JSON.stringify({ launch: 'tok-old', runId: 'wf_old' }));
    assert.equal(tool(r, 'run-end', { 'run-file': file }).removed, true);
  });

  it('--again is for this launch and a named run: not another token, not an unnamed marker', () => {
    const r = makeRepo();
    const marker = join(r.auto, 'RUN');
    tool(r, 'run-start', { 'run-file': marker, ...prepared(r) });
    const other = tool(r, 'run-start', {
      'run-file': marker,
      'launch-file': join(r.auto, 'LAUNCH'),
      'launch-token': 'tok-other',
      again: true,
    });
    assert.equal(other.staleLaunch, true, JSON.stringify(other));
    const unnamed = JSON.parse(readFileSync(marker, 'utf8'));
    delete unnamed.run;
    writeFileSync(marker, JSON.stringify(unnamed));
    const again = tool(r, 'run-start', {
      'run-file': marker,
      'launch-file': join(r.auto, 'LAUNCH'),
      'launch-token': 'tok-1',
      again: true,
    });
    assert.equal(again.staleLaunch, true, JSON.stringify(again));
  });

  it('the same script launched twice: the refused one leaves the first run its marker', () => {
    const r = makeRepo();
    const marker = join(r.auto, 'RUN');
    const flags = { 'run-file': marker, ...prepared(r) };
    const first = tool(r, 'run-start', flags);
    assert.equal(first.ok, true);
    const live = readFileSync(marker, 'utf8');
    // The second launch carries the same token, is refused, and cleans up as the runner does
    // for a refused script: with no name and no token.
    assert.equal(tool(r, 'run-start', flags).staleLaunch, true);
    assert.equal(tool(r, 'run-end', { 'run-file': marker }).removed, false);
    assert.equal(readFileSync(marker, 'utf8'), live);
    // The first run, at its end, removes it by name.
    assert.equal(
      tool(r, 'run-end', { 'run-file': marker, 'run-nonce': first.run }).removed,
      true,
    );
  });

  it("run-start keeps the launching session's run id and folder", () => {
    const r = makeRepo();
    const marker = join(r.auto, 'RUN');
    writeFileSync(
      marker,
      JSON.stringify({
        runId: 'wf_a',
        dir: '/t/wf_a',
        markedAt: new Date(Date.now() - 5000).toISOString(),
      }),
    );
    tool(r, 'run-start', { 'run-file': marker, ...prepared(r) });
    const written = JSON.parse(readFileSync(marker, 'utf8'));
    assert.equal(written.runId, 'wf_a');
    assert.equal(written.dir, '/t/wf_a');
    assert.ok(written.startedAt);
  });

  it('run-start writes over a marker it cannot read', () => {
    const r = makeRepo();
    const marker = join(r.auto, 'RUN');
    writeFileSync(marker, 'not json');
    assert.equal(tool(r, 'run-start', { 'run-file': marker, ...prepared(r) }).ok, true);
    assert.ok(JSON.parse(readFileSync(marker, 'utf8')).startedAt);
  });

  it('run-end removes it, and says so when there was none', () => {
    const r = makeRepo();
    const marker = join(r.auto, 'RUN');
    writeFileSync(marker, '{}\n');
    assert.deepEqual(tool(r, 'run-end', { 'run-file': marker }), {
      ok: true,
      removed: true,
    });
    assert.equal(existsSync(marker), false);
    assert.deepEqual(tool(r, 'run-end', { 'run-file': marker }), {
      ok: true,
      removed: false,
    });
  });

  for (const command of ['run-start', 'run-end']) {
    it(`${command} refuses without --run-file`, () => {
      const out = tool(makeRepo(), command);
      assert.equal(out.ok, false);
      assert.match(out.problem, /--run-file is required/);
    });
  }
});

describe('fast stop', () => {
  const stopFile = (r) => join(r.auto, 'STOP');
  const record = {
    impl: {
      summary: 'did A02',
      questions: [],
      decisionsMade: ['kept the old route'],
      forOwner: [],
      unmetCriteria: [],
      followUps: [{ title: 'later', why: 'out of scope' }],
      commitMessage: 'Do A02',
    },
  };
  // A02 in progress in app, as a pick leaves it.
  // A02 in progress in app, as a pick leaves it, and then a fast stop.
  const started = () => {
    const r = makeRepo();
    const out = pick(r);
    assert.equal(out.ok, true, out.problem);
    assert.equal(r.queueAt(r.integration).A02.statusText, 'in-progress (app)');
    writeFileSync(stopFile(r), 'now\n');
    return r;
  };
  const checkpoint = (r, spec, slot = 'app') =>
    tool(r, 'checkpoint', { auto: r.auto, slot, 'stop-file': stopFile(r) }, spec);
  const resumePoint = (r, flags = {}) =>
    tool(r, 'resume-point', {
      auto: r.auto,
      slot: 'app',
      id: 'A02',
      'run-nonce': 'run-1',
      ...flags,
    });

  it('stop-check tells a fast stop from a drain, and no stop from either', () => {
    const r = makeRepo();
    const check = () => tool(r, 'stop-check', { 'stop-file': stopFile(r) });
    assert.deepEqual(check(), { ok: true, stop: false, now: false });
    writeFileSync(stopFile(r), '');
    assert.deepEqual(check(), { ok: true, stop: true, now: false });
    writeFileSync(stopFile(r), 'now\n');
    assert.deepEqual(check(), { ok: true, stop: true, now: true });
  });

  it('a pick says which stop it met, and starts nothing under either', () => {
    const r = makeRepo();
    writeFileSync(stopFile(r), 'now\n');
    const fast = pick(r);
    assert.equal(fast.stop, true);
    assert.equal(fast.stopNow, true);
    assert.deepEqual(fast.assignments, []);
    writeFileSync(stopFile(r), '');
    const drain = pick(r);
    assert.equal(drain.stop, true);
    assert.equal(drain.stopNow, false);
    assert.deepEqual(drain.assignments, []);
  });

  it('records an item in progress in its slot, and resumes it there once', () => {
    const r = started();
    const written = checkpoint(r, { id: 'A02', at: 'review', record });
    assert.equal(written.ok, true, written.problem);
    assert.equal(written.file, checkpointFile(r.auto, 'A02'));
    assert.equal(written.recordHash, specHash(canonicalJson(record)));
    const point = resumePoint(r);
    assert.equal(point.found, true);
    assert.equal(point.at, 'review');
    assert.equal(point.current, true, point.why);
    assert.deepEqual(point.record, record);
    assert.equal(point.recordHash, specHash(canonicalJson(record)));
    assert.equal(existsSync(checkpointFile(r.auto, 'A02')), false, 'read once, retired');
    // The run that retired it reads it again as it was, as when a relay garbled the first answer.
    const again = resumePoint(r);
    assert.equal(again.current, true, again.why);
    assert.deepEqual(again.record, record);
    // The next run (the resume ended before its next checkpoint): its report still comes back,
    // never its step.
    const later = resumePoint(r, { 'run-nonce': 'run-2' });
    assert.equal(later.found, true);
    assert.equal(later.current, false);
    assert.match(later.why, /resumed from it already/);
    assert.deepEqual(later.record, record);
  });

  it('forgets a retired report once the item was started again', () => {
    const r = started();
    checkpoint(r, { id: 'A02', at: 'review', record });
    resumePoint(r);
    const text = readFileSync(join(r.integration, QUEUE_REL), 'utf8');
    r.commit(
      r.integration,
      QUEUE_REL,
      text.replace('in-progress (app)', 'ready'),
      'reset',
    );
    r.commit(r.integration, QUEUE_REL, text, 'queue: A02 in progress (app)');
    assert.deepEqual(resumePoint(r, { 'run-nonce': 'run-2' }), {
      ok: true,
      found: false,
    });
  });

  it('writes no checkpoint unless STOP asks for a fast stop, whatever the runner was told', () => {
    const r = started();
    writeFileSync(stopFile(r), '');
    const drain = checkpoint(r, { id: 'A02', at: 'review', record });
    assert.equal(drain.ok, false);
    assert.equal(drain.noFastStop, true);
    assert.equal(drain.drain, true);
    rmSync(stopFile(r));
    const none = checkpoint(r, { id: 'A02', at: 'review', record });
    assert.equal(none.noFastStop, true);
    assert.equal(none.drain, false);
    assert.equal(existsSync(checkpointFile(r.auto, 'A02')), false);
  });

  it("reads another item's checkpoint, or one that does not parse, as none to resume", () => {
    const r = started();
    checkpoint(r, { id: 'A02', at: 'review', record });
    const file = checkpointFile(r.auto, 'A02');
    const body = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...body, id: 'A04' }));
    const other = resumePoint(r);
    assert.equal(other.current, false);
    assert.match(other.why, /it is A04's/);
    writeFileSync(file, '{ torn');
    const torn = resumePoint(r);
    assert.equal(torn.found, false);
    assert.match(torn.problem, /does not parse/);
    assert.equal(existsSync(file), false, 'kept aside, not read again as a live one');
  });

  it('writes nothing for an item that is not in progress in that slot', () => {
    const r = started();
    for (const [spec, slot] of [
      [{ id: 'A02', at: 'review', record }, 'app-2'], // in progress, in app
      [{ id: 'A01', at: 'review', record }, 'app'], // done
    ]) {
      const out = checkpoint(r, spec, slot);
      assert.equal(out.ok, false);
      assert.match(out.problem, new RegExp(`${spec.id} is not in progress in ${slot}`));
      assert.equal(existsSync(checkpointFile(r.auto, spec.id)), false);
    }
    const noStep = checkpoint(r, { id: 'A02', at: 'plan', record });
    assert.equal(noStep.ok, false);
    assert.match(noStep.problem, /a step \(implement, review, fix, land\)/);
  });

  it("is out of date once the item's entry changes", () => {
    const r = started();
    checkpoint(r, { id: 'A02', at: 'fix', record: { ...record, round: 1 } });
    r.commit(
      r.integration,
      QUEUE_REL,
      readFileSync(join(r.integration, QUEUE_REL), 'utf8').replace(
        '### A02 · Second item\n',
        '### A02 · Second item\n- Answer: use the new route.\n',
      ),
      'Nick answers A02',
    );
    const point = resumePoint(r);
    assert.equal(point.found, true);
    assert.equal(point.current, false);
    assert.match(point.why, /entry in .*QUEUE\.md changed since/);
    assert.deepEqual(point.record.impl, record.impl, 'the report still comes back');
  });

  it('is out of date once the item was started again, even with the same entry', () => {
    const r = started();
    checkpoint(r, { id: 'A02', at: 'review', record });
    // Set back to ready and started again: the entry reads as it did, the start is new.
    const text = readFileSync(join(r.integration, QUEUE_REL), 'utf8');
    r.commit(
      r.integration,
      QUEUE_REL,
      text.replace('in-progress (app)', 'ready'),
      'reset',
    );
    r.commit(r.integration, QUEUE_REL, text, 'queue: A02 in progress (app)');
    const point = resumePoint(r);
    assert.equal(point.current, false);
    assert.match(point.why, /started again since/);
  });

  it('is out of date when read for another slot', () => {
    const r = started();
    checkpoint(r, { id: 'A02', at: 'review', record });
    const point = resumePoint(r, { slot: 'app-2' });
    assert.equal(point.current, false);
    assert.match(point.why, /written in app/);
  });

  it('retires the checkpoint of an item a pick starts afresh', () => {
    const r = makeRepo();
    // A04, ready, with a checkpoint left from an earlier start in app-2.
    mkdirSync(join(r.auto, 'checkpoints'), { recursive: true });
    writeFileSync(
      checkpointFile(r.auto, 'A04'),
      JSON.stringify({ id: 'A04', slot: 'app-2', at: 'fix', record }),
    );
    const out = pick(r);
    assert.ok(out.assignments.some((a) => a.id === 'A04' && !a.resumed));
    assert.equal(existsSync(checkpointFile(r.auto, 'A04')), false);
    const used = JSON.parse(
      readFileSync(join(r.auto, 'checkpoints', 'A04.used.json'), 'utf8'),
    );
    assert.equal(used.retiredBy, 'started again');
  });

  it('retire-checkpoint moves one aside for the run that could not confirm it', () => {
    const r = started();
    checkpoint(r, { id: 'A02', at: 'review', record });
    const out = tool(r, 'retire-checkpoint', {
      auto: r.auto,
      id: 'A02',
      'run-nonce': 'run-1',
    });
    assert.deepEqual(out, { ok: true, retired: true });
    assert.equal(existsSync(checkpointFile(r.auto, 'A02')), false);
    // The next run gets its report, never its step.
    const next = resumePoint(r, { 'run-nonce': 'run-2' });
    assert.equal(next.current, false);
    assert.match(next.why, /resumed from it already/);
  });

  it('sums a record the same whatever order its keys come in', () => {
    assert.equal(
      canonicalJson({ b: [1, { y: 2, x: 'a' }], a: null, c: undefined }),
      canonicalJson({ a: null, b: [1, { x: 'a', y: 2 }] }),
    );
    assert.notEqual(canonicalJson({ a: [1, 2] }), canonicalJson({ a: [2, 1] }));
  });
});

describe('pick', () => {
  it('merges dev and never main, whose release merges reach a run only through dev', () => {
    const r = makeRepo();
    r.g(r.project, 'switch', '-q', 'main');
    r.commit(r.project, 'release.txt', 'x\n', 'A commit only main holds');
    r.g(r.project, 'switch', '-q', 'dev');
    const out = pick(r);
    assert.equal(out.ok, true, out.problem);
    assert.equal(existsSync(join(r.integration, 'release.txt')), false);
  });

  it("merges dev's edits first, then claims an item for every free slot with its own commit", () => {
    const r = makeRepo();
    r.commit(
      r.project,
      QUEUE_REL,
      readFileSync(join(r.project, QUEUE_REL), 'utf8').replace(
        'the fourth scope.',
        'rescoped by Nick.',
      ),
      'Nick rescopes A04',
    );
    const out = pick(r);
    assert.equal(out.ok, true, out.problem);
    assert.deepEqual(
      out.assignments.map((a) => `${a.slot}:${a.id}`),
      ['app:A02', 'app-2:A04'],
    );
    assert.equal(out.assigned, 2, 'the count the script checks the relayed list against');
    const q = r.queueAt(r.integration);
    assert.equal(q.A02.statusText, 'in-progress (app)');
    assert.equal(q.A04.statusText, 'in-progress (app-2)');
    assert.match(
      readFileSync(join(r.integration, QUEUE_REL), 'utf8'),
      /rescoped by Nick\./,
    );
    assert.deepEqual(subjects(r, 2), [
      'queue: A04 in progress (app-2)',
      'queue: A02 in progress (app)',
    ]);
    assert.match(r.g(r.integration, 'log', '-1', '--format=%b'), /Co-Authored-By: Test/);
  });

  describe('deploy login check', () => {
    // Configured with a check, then P2P's own config back; the commands stand in for a login.
    let hooks;
    before(async () => {
      hooks = await loadHooks(P2P);
    });
    const withCheck = (check, fn) => {
      configure({ ...P2P, deploy: { ...P2P.deploy, check } }, hooks);
      try {
        return fn();
      } finally {
        configure(P2P, hooks);
      }
    };

    it('says the login is ready when the check prints what the config expects', () => {
      const r = makeRepo();
      const out = withCheck(
        { command: 'echo 416392610810', expect: '416392610810' },
        () => pick(r, { 'deploy-check': true }),
      );
      assert.equal(out.ok, true, out.problem);
      assert.equal(out.deployReady, true);
    });

    for (const [why, check] of [
      [
        'prints another account',
        { command: 'echo 111111111111', expect: '416392610810' },
      ],
      ['fails', { command: 'echo token expired >&2; exit 255', expect: '416392610810' }],
      ['fails with no expect', { command: 'exit 1' }],
    ]) {
      it(`says it is not ready when the check ${why}`, () => {
        const r = makeRepo();
        const out = withCheck(check, () => pick(r, { 'deploy-check': true }));
        assert.equal(out.ok, true, out.problem);
        assert.equal(out.deployReady, false);
      });
    }

    it('runs no check unless the runner asks for one, nor when no build is picked', () => {
      const marker = join(tmpdir(), `silkie-check-${process.pid}-${Date.now()}`);
      const check = { command: `touch '${marker}'` };
      const r = makeRepo();
      const unasked = withCheck(check, () => pick(r));
      assert.equal('deployReady' in unasked, false);
      writeFileSync(join(r.auto, 'STOP'), '');
      const stopped = withCheck(check, () => pick(r, { 'deploy-check': true }));
      assert.equal('deployReady' in stopped, false);
      assert.equal(existsSync(marker), false);
    });
  });

  it('starts nothing once the stop file exists', () => {
    const r = makeRepo();
    writeFileSync(join(r.auto, 'STOP'), '');
    const out = pick(r);
    assert.equal(out.stop, true);
    assert.deepEqual(out.assignments, []);
    assert.equal(out.assigned, 0);
    assert.equal(r.queueAt(r.integration).A02.status, 'ready');
  });

  it('gives nothing new to a slot holding work no in-progress item owns', () => {
    const r = makeRepo();
    r.write(r.slot('app'), 'stray.txt', 'left behind\n');
    const out = pick(r);
    assert.deepEqual(
      out.assignments.map((a) => `${a.slot}:${a.id}`),
      ['app-2:A02'],
    );
    assert.equal(out.dirtySlots[0].slot, 'app');
    assert.match(out.dirtySlots[0].why, /stray\.txt/);
  });

  it('marks an item done when it landed but its status edit never happened', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    r.g(r.slot('app'), 'merge', '-q', '--ff-only', 'auto/integration'); // the implementer's Step 0
    const sha = r.commit(r.slot('app'), 'app.txt', 'A02\n', 'Do A02\n\nQueue item A02.');
    r.g(r.integration, 'merge', '-q', '--ff-only', 'auto/app');
    const out = pick(r, { slots: 'app', exclude: 'A04' });
    assert.deepEqual(out.reconciled, [{ id: 'A02', sha }]);
    assert.equal(r.queueAt(r.integration).A02.statusText, `done ${sha}`);
    assert.ok(!out.assignments.some((a) => a.id === 'A02'), 'A02 is not resumed');
  });

  it('refuses to work on a dirty auto/integration', () => {
    const r = makeRepo();
    r.write(r.integration, 'oops.txt', 'x');
    const out = pick(r);
    assert.equal(out.ok, false);
    assert.match(out.problem, /oops\.txt/);
  });
});
// What a slot goes through before land: the implementer's Step 0 and its committed work, then
// prepare-land's rebase.
const SPEC = (id) => ({
  id,
  subject: `queue: ${id} done`,
  status: 'done {sha}',
  fields: { Decisions: ['chose x'] },
  forOwner: ['check it on a phone'],
});
function startItem(r, slot, id, file = 'app.txt', content = `${id}\n`) {
  r.g(r.slot(slot), 'merge', '-q', '--ff-only', 'auto/integration');
  r.commit(r.slot(slot), file, content, `Do ${id}\n\nQueue item ${id}.`);
}
const rebase = (r, slot, id) =>
  tool(r, 'rebase', { 'slot-dir': r.slot(slot), branch: `auto/${slot}`, id });
const verify = (r, slot, flags = {}) =>
  tool(r, 'verify', { 'slot-dir': r.slot(slot), branch: `auto/${slot}`, ...flags });
// prepare-land always verifies before land; a test about a missing verify says so.
const land = (r, slot, verifiedAt, spec, flags = {}, { verified = true } = {}) => {
  if (verified) verify(r, slot);
  return tool(
    r,
    'land',
    {
      'slot-dir': r.slot(slot),
      branch: `auto/${slot}`,
      'verified-at': verifiedAt,
      trailer: 'T: t',
      ...flags,
    },
    spec,
  );
};
// The whole path for an item nothing else is racing.
function landItem(r, slot, id, file, content) {
  startItem(r, slot, id, file, content);
  const prepared = rebase(r, slot, id);
  assert.equal(prepared.ok, true, prepared.problem);
  const out = land(r, slot, prepared.onto, SPEC(id));
  assert.equal(out.landed, true, JSON.stringify(out));
  return out;
}
const head = (r) => r.g(r.integration, 'rev-parse', 'HEAD');
const onIntegration = (r, subject) =>
  r.g(r.integration, 'log', '--format=%s').split('\n').includes(subject);
const nickEdits = (r, from, to, message) => {
  const text = readFileSync(join(r.project, QUEUE_REL), 'utf8');
  assert.ok(text.includes(from), `the fixture holds "${from}"`);
  return r.commit(r.project, QUEUE_REL, text.replace(from, to), message);
};

describe('rebase', () => {
  it('asks for verify only when something verify can see moved underneath', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    startItem(r, 'app', 'A02');
    pick(r, { slots: 'app-2', max: 1 }); // a status commit lands under app
    r.commit(
      r.project,
      'plan/expense-tracker-epic/features/16-dependency-upgrades/PLAN.md',
      '# 16 replanned\n',
      'Replan 16',
    );
    pick(r, { slots: 'app-2', max: 0 }); // and a plan, merged from dev
    const proseOnly = rebase(r, 'app', 'A02');
    assert.equal(proseOnly.rebased, true, proseOnly.problem);
    assert.equal(proseOnly.needsVerify, false);
    assert.equal(proseOnly.onto, head(r));

    landItem(r, 'app-2', 'A04', 'other.txt');
    const code = rebase(r, 'app', 'A02');
    assert.equal(code.needsVerify, true);
    assert.deepEqual(code.changedUnder, ['other.txt']);
    assert.equal(
      code.base,
      proseOnly.onto,
      'the base is read before the rebase, not after',
    );
  });

  it('counts the plan file a test reads as a change verify has to see', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    startItem(r, 'app', 'A02');
    r.commit(
      r.project,
      `${VERIFIED_PLAN_DIR}outcome-instruments.md`,
      'one character\n',
      'Fix a wording',
    );
    pick(r, { slots: 'app-2', max: 0 }); // merges dev
    const out = rebase(r, 'app', 'A02');
    assert.equal(out.needsVerify, true);
    assert.deepEqual(out.changedUnder, [`${VERIFIED_PLAN_DIR}outcome-instruments.md`]);
  });

  it('refuses to rebase work that was never committed', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    r.g(r.slot('app'), 'merge', '-q', '--ff-only', 'auto/integration');
    r.write(r.slot('app'), 'app.txt', 'A02 but uncommitted\n');
    const out = rebase(r, 'app', 'A02');
    assert.equal(out.ok, false);
    assert.match(out.problem, /uncommitted changes:\s+M app\.txt/);
  });

  it('says the lockfile moved under a slot that rebased cleanly, and only then', () => {
    const r = makeRepo();
    pick(r, { slots: 'app,app-2', max: 2 });
    startItem(r, 'app', 'A02');
    landItem(r, 'app-2', 'A04', 'package-lock.json', '{ "lockfileVersion": 3 }\n');
    const out = rebase(r, 'app', 'A02');
    assert.equal(out.rebased, true, JSON.stringify(out));
    assert.equal(out.lockfileMoved, true);

    const quiet = makeRepo();
    pick(quiet, { slots: 'app,app-2', max: 2 });
    startItem(quiet, 'app', 'A02');
    landItem(quiet, 'app-2', 'A04', 'other.txt', 'A04\n');
    assert.equal(rebase(quiet, 'app', 'A02').lockfileMoved, undefined);
  });

  it('combines two slots appending to the same PROGRESS.md instead of conflicting', () => {
    const progress =
      'plan/expense-tracker-epic/features/16-dependency-upgrades/PROGRESS.md';
    const r = makeRepo();
    pick(r, { slots: 'app,app-2', max: 2 });
    startItem(r, 'app', 'A02', progress, '# 16 progress\n\n## A02\nnotes from app\n');
    landItem(r, 'app-2', 'A04', progress, '# 16 progress\n\n## A04\nnotes from app-2\n');
    const out = rebase(r, 'app', 'A02');
    assert.equal(out.conflict, undefined, JSON.stringify(out));
    assert.equal(out.rebased, true);
    const merged = readFileSync(join(r.slot('app'), progress), 'utf8');
    assert.match(merged, /notes from app\n/);
    assert.match(merged, /notes from app-2\n/);
  });

  it('leaves a lockfile-only conflict in progress for npm install, and aborts any other', () => {
    for (const [file, conflict] of [
      ['package-lock.json', 'lockfile'],
      ['app.txt', 'files'],
    ]) {
      const r = makeRepo();
      pick(r, { slots: 'app,app-2', max: 2 });
      startItem(r, 'app', 'A02', file, '{ "from": "app" }\n');
      landItem(r, 'app-2', 'A04', file, '{ "from": "app-2" }\n');
      const out = rebase(r, 'app', 'A02');
      assert.equal(out.conflict, conflict, file);
      const gitDir = r.g(r.slot('app'), 'rev-parse', '--absolute-git-dir');
      assert.equal(
        existsSync(join(gitDir, 'rebase-merge')),
        conflict === 'lockfile',
        file,
      );
    }
  });
});

describe('verify', () => {
  it('records a pass that land turns into the Verified line', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    startItem(r, 'app', 'A02');
    const { onto } = rebase(r, 'app', 'A02');
    const out = verify(r, 'app');
    assert.equal(out.passed, true, JSON.stringify(out));
    assert.equal(out.exit, 0);
    const landed = land(r, 'app', onto, SPEC('A02'), {}, { verified: false });
    assert.equal(landed.landed, true, landed.problem);
    const block = itemBlock(readFileSync(join(r.integration, QUEUE_REL), 'utf8'), 'A02');
    assert.match(
      block,
      /- Verified: full verify exited 0 in \d+s on the item's tree, run by queue-tool/,
    );
  });

  it('records no pass when verify fails, so land refuses', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    startItem(r, 'app', 'A02', 'app.txt', `${BROKEN}\n`);
    const { onto } = rebase(r, 'app', 'A02');
    const out = verify(r, 'app');
    assert.equal(out.ok, true);
    assert.equal(out.passed, false);
    assert.equal(out.exit, 1);
    const landed = land(r, 'app', onto, SPEC('A02'), {}, { verified: false });
    assert.equal(landed.ok, false);
    assert.equal(r.queueAt(r.integration).A02.status, 'in-progress');
  });

  it("won't land a commit made after the pass, until verify sees it", () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    startItem(r, 'app', 'A02');
    rebase(r, 'app', 'A02');
    assert.equal(verify(r, 'app').passed, true);
    r.commit(r.slot('app'), 'app.txt', 'changed after verify\n', 'More A02');
    const { onto } = rebase(r, 'app', 'A02');
    const stale = land(r, 'app', onto, SPEC('A02'), {}, { verified: false });
    assert.equal(stale.ok, false);
    assert.match(stale.problem, /verify/);
    assert.equal(land(r, 'app', onto, SPEC('A02')).landed, true);
  });

  it('drops an earlier pass when a later run changes the worktree', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    startItem(r, 'app', 'A02');
    const { onto } = rebase(r, 'app', 'A02');
    assert.equal(verify(r, 'app').passed, true);
    process.env.FIXTURE_VERIFY_WRITES = '1';
    try {
      const out = verify(r, 'app');
      assert.equal(out.passed, false);
      assert.match(out.problem, /changed the worktree/);
    } finally {
      delete process.env.FIXTURE_VERIFY_WRITES;
    }
    rmSync(join(r.slot('app'), 'written-by-verify.txt'));
    const landed = land(r, 'app', onto, SPEC('A02'), {}, { verified: false });
    assert.equal(landed.ok, false);
  });

  it('records no pass when verify moves HEAD, though the tree is the same', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    startItem(r, 'app', 'A02');
    rebase(r, 'app', 'A02');
    process.env.FIXTURE_VERIFY_COMMITS = '1';
    try {
      const out = verify(r, 'app');
      assert.equal(out.passed, false);
      assert.match(out.problem, /changed the worktree/);
    } finally {
      delete process.env.FIXTURE_VERIFY_COMMITS;
    }
  });

  it('refuses a pass recorded against another onto, even for the same tree', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    startItem(r, 'app', 'A02');
    rebase(r, 'app', 'A02');
    assert.equal(verify(r, 'app').passed, true);
    // auto/integration moves and moves back: a new onto, the same tree for the slot.
    r.commit(r.integration, 'other.txt', 'x\n', 'Add other');
    r.g(r.integration, 'rm', '-q', 'other.txt');
    r.g(r.integration, 'commit', '-q', '-m', 'Remove other');
    const tree = r.g(r.slot('app'), 'rev-parse', 'HEAD^{tree}');
    const { onto } = rebase(r, 'app', 'A02');
    assert.equal(r.g(r.slot('app'), 'rev-parse', 'HEAD^{tree}'), tree);
    const out = land(r, 'app', onto, SPEC('A02'), {}, { verified: false });
    assert.equal(out.ok, false);
    assert.equal(out.unverified, true);
  });

  it("fills in the slot and the rebase's onto, and passes --resume on", () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    startItem(r, 'app', 'A02');
    const { onto } = rebase(r, 'app', 'A02');
    const log = join(r.auto, 'verify-args.log');
    process.env.FIXTURE_VERIFY_LOG = log;
    try {
      verify(r, 'app');
      verify(r, 'app', { resume: true });
    } finally {
      delete process.env.FIXTURE_VERIFY_LOG;
    }
    assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), [
      `--slot app --since ${onto}`,
      `--slot app --since ${onto} --resume`,
    ]);
  });

  it('refuses to run before a rebase or over uncommitted changes', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    startItem(r, 'app', 'A02');
    const early = verify(r, 'app');
    assert.equal(early.ok, false);
    assert.match(early.problem, /rebase before verify/);
    rebase(r, 'app', 'A02');
    r.write(r.slot('app'), 'app.txt', 'uncommitted\n');
    const dirty = verify(r, 'app');
    assert.equal(dirty.ok, false);
    assert.match(dirty.problem, /uncommitted changes/);
  });
});

describe('land', () => {
  it('rebases over status edits, fast-forwards, and records the outcome in one step', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    startItem(r, 'app', 'A02');
    const { onto } = rebase(r, 'app', 'A02');
    pick(r, { slots: 'app-2', max: 1 }); // moves auto/integration by a status commit only
    const out = land(r, 'app', onto, SPEC('A02'));
    assert.equal(out.landed, true, out.why || out.problem);
    assert.equal(r.g(r.integration, 'log', '-1', '--skip=1', '--format=%s'), 'Do A02');
    assert.equal(r.queueAt(r.integration).A02.statusText, `done ${out.sha}`);
    const block = itemBlock(readFileSync(join(r.integration, QUEUE_REL), 'utf8'), 'A02');
    assert.match(block, /- Decisions:\n {2}- chose x/);
    assert.equal(subjects(r, 1)[0], 'queue: A02 done');
    assert.match(
      r.g(r.integration, 'log', '-1', '--format=%b'),
      /^Queue-Runner: queue-tool$/m,
    );
  });

  it('sends the item back when code landed after it was verified, changing nothing', () => {
    const r = makeRepo();
    pick(r, { slots: 'app,app-2', max: 2 });
    startItem(r, 'app', 'A02');
    const { onto } = rebase(r, 'app', 'A02');
    landItem(r, 'app-2', 'A04', 'other.txt');
    const before = head(r);
    const slotBefore = r.g(r.slot('app'), 'rev-parse', 'HEAD');
    const out = land(r, 'app', onto, SPEC('A02'));
    assert.equal(out.landed, false);
    assert.equal(out.moved, true);
    assert.match(out.why, /other\.txt/);
    assert.equal(head(r), before);
    assert.equal(r.g(r.slot('app'), 'rev-parse', 'HEAD'), slotBefore);
    assert.equal(r.queueAt(r.integration).A02.status, 'in-progress');
  });

  for (const [why, leftover] of [
    ['its work sits uncommitted in the slot', 'A02 but uncommitted\n'],
    ['the slot holds no work at all', null],
  ]) {
    it(`refuses to mark an item done when ${why}`, () => {
      const r = makeRepo();
      pick(r, { slots: 'app', max: 1 });
      r.g(r.slot('app'), 'merge', '-q', '--ff-only', 'auto/integration');
      const verifiedAt = r.g(r.slot('app'), 'rev-parse', 'HEAD');
      if (leftover) r.write(r.slot('app'), 'app.txt', leftover);
      const before = head(r);
      const out = land(r, 'app', verifiedAt, SPEC('A02'));
      assert.equal(out.ok, false);
      assert.equal(head(r), before);
      assert.equal(r.queueAt(r.integration).A02.status, 'in-progress');
    });
  }

  it('refuses without a passing queue-tool verify record, and lands once verify passes', () => {
    const r = makeRepo();
    pick(r, { slots: 'app,app-2', max: 2 });
    startItem(r, 'app', 'A02');
    landItem(r, 'app-2', 'A04', 'other.txt');
    const prepared = rebase(r, 'app', 'A02');
    const before = head(r);
    const skipped = land(r, 'app', prepared.onto, SPEC('A02'), {}, { verified: false });
    assert.equal(skipped.ok, false);
    assert.match(skipped.problem, /no passing `queue-tool verify` record/);
    assert.equal(head(r), before);
    const verified = land(r, 'app', prepared.onto, SPEC('A02'));
    assert.equal(verified.landed, true, verified.problem);
  });

  it('refuses even when the rebase moved nothing, as an unverified item never lands', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    startItem(r, 'app', 'A02');
    const prepared = rebase(r, 'app', 'A02');
    assert.equal(prepared.needsVerify, false);
    const out = land(r, 'app', prepared.onto, SPEC('A02'), {}, { verified: false });
    assert.equal(out.ok, false);
    assert.equal(r.queueAt(r.integration).A02.status, 'in-progress');
  });

  it('refuses a --verified-at that its rebase did not record', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    startItem(r, 'app', 'A02');
    rebase(r, 'app', 'A02');
    pick(r, { slots: 'app-2', max: 1 });
    const out = land(r, 'app', head(r), SPEC('A02')); // the new head, which the slot never saw
    assert.equal(out.ok, false);
    assert.match(out.problem, /no `queue-tool rebase` record/);
    assert.ok(!onIntegration(r, 'Do A02'));
  });

  it('will not land over a rescope Nick committed after the plan check', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    startItem(r, 'app', 'A02');
    const { onto } = rebase(r, 'app', 'A02');
    assert.equal(tool(r, 'plan-changes', { id: 'A02' }).blockChanged, false);
    nickEdits(r, 'the second scope.', 'a narrower scope.', 'Rescope A02');
    const out = land(r, 'app', onto, SPEC('A02'));
    assert.equal(out.landed, false);
    assert.equal(out.planChanged, true);
    assert.match(out.why, /Rescope A02/);
    assert.ok(!onIntegration(r, 'Do A02'));
  });

  it('sends the item back for a plan-file commit the check never judged, and lands once judged', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    startItem(r, 'app', 'A02');
    const { onto } = rebase(r, 'app', 'A02');
    const sha = r.commit(
      r.project,
      'plan/expense-tracker-epic/features/16-dependency-upgrades/PLAN.md',
      '# 16\n\n## §2 reworded\n\n## §4\n',
      'Reword §2',
    );
    const unjudged = land(r, 'app', onto, SPEC('A02'));
    assert.equal(unjudged.landed, false);
    assert.match(unjudged.why, /Reword §2/);
    const judged = land(r, 'app', onto, SPEC('A02'), { 'plan-judged': sha });
    assert.equal(judged.landed, true, judged.why || judged.problem);
  });

  it('checks the spec before changing anything, so one that cannot apply lands nothing', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    startItem(r, 'app', 'A02');
    const { onto } = rebase(r, 'app', 'A02');
    nickEdits(r, '## For Nick (non-blocking)', '## Notes for Nick', 'Rename a section');
    pick(r, { slots: 'app-2', max: 0 }); // merges it into auto/integration
    const before = head(r);
    const slotBefore = r.g(r.slot('app'), 'rev-parse', 'HEAD');
    const out = land(r, 'app', onto, SPEC('A02'));
    assert.equal(out.ok, false);
    assert.match(out.problem, /For Nick/);
    assert.equal(head(r), before);
    assert.equal(
      r.g(r.slot('app'), 'rev-parse', 'HEAD'),
      slotBefore,
      'the slot was not rebased',
    );
    assert.equal(r.g(r.integration, 'status', '--porcelain'), '');
  });
});

const PARK_SPEC = (id) => ({
  id,
  subject: `queue: ${id} needs-review`,
  status: 'needs-review: landing failed',
  fields: { 'Partial work': '{wip}' },
  forOwner: ['look at the conflict'],
});
const park = (r, slot, id, flags = {}) =>
  tool(
    r,
    'park',
    {
      'slot-dir': r.slot(slot),
      branch: `auto/${slot}`,
      auto: r.auto,
      trailer: 'Co-Authored-By: Test <t@example.com>',
      ...flags,
    },
    PARK_SPEC(id),
  );
const slotState = (r, slot) => ({
  head: r.g(r.slot(slot), 'rev-parse', 'HEAD'),
  branch: r.g(r.slot(slot), 'symbolic-ref', '--short', 'HEAD'),
  status: r.g(r.slot(slot), 'status', '--porcelain'),
});
const partialWork = (r, id) =>
  /- Partial work: (.*)/.exec(
    itemBlock(readFileSync(join(r.integration, QUEUE_REL), 'utf8'), id),
  )[1];

describe('park', () => {
  it('saves uncommitted and untracked work to a wip branch, resets the slot, and records the status', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    r.g(r.slot('app'), 'merge', '-q', '--ff-only', 'auto/integration');
    r.write(r.slot('app'), 'app.txt', 'half of A02\n');
    r.write(r.slot('app'), 'src/new.ts', 'export {};\n');
    const out = park(r, 'app', 'A02');
    assert.equal(out.ok, true, out.problem);
    assert.equal(out.saved, 'wip/A02');
    assert.equal(r.g(r.project, 'show', 'wip/A02:app.txt'), 'half of A02');
    assert.equal(r.g(r.project, 'show', 'wip/A02:src/new.ts'), 'export {};');
    assert.match(
      r.g(r.project, 'log', '-1', '--format=%s%n%b', 'wip/A02'),
      /^wip: A02 \(parked\)\nCo-Authored-By: Test/,
    );
    assert.deepEqual(slotState(r, 'app'), {
      head: r.g(r.integration, 'rev-parse', 'HEAD~1'), // the status commit came after the reset
      branch: 'auto/app',
      status: '',
    });
    assert.equal(r.queueAt(r.integration).A02.statusText, 'needs-review: landing failed');
    assert.equal(partialWork(r, 'A02'), 'wip/A02');
    assert.match(
      readFileSync(join(r.integration, QUEUE_REL), 'utf8'),
      /- A02: look at the conflict/,
    );
    assert.equal(subjects(r, 1)[0], 'queue: A02 needs-review');
    // The next pick finds the slot free, which a park that left work behind would not.
    assert.deepEqual(pick(r, { slots: 'app', max: 1 }).dirtySlots, []);
  });

  it('saves an item commit a failed landing left, with nothing uncommitted', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    startItem(r, 'app', 'A02');
    const committed = r.g(r.slot('app'), 'rev-parse', 'HEAD');
    const out = park(r, 'app', 'A02');
    assert.equal(out.saved, 'wip/A02');
    assert.equal(
      r.g(r.project, 'rev-parse', 'wip/A02'),
      committed,
      'no extra wip commit',
    );
    assert.equal(
      r.g(r.slot('app'), 'rev-list', '--count', 'auto/integration..HEAD'),
      '0',
    );
  });

  it('aborts a rebase left in progress, then saves the commit from before it', () => {
    const r = makeRepo();
    pick(r, { slots: 'app,app-2', max: 2 });
    startItem(r, 'app', 'A02', 'app.txt', 'from app\n');
    const committed = r.g(r.slot('app'), 'rev-parse', 'HEAD');
    landItem(r, 'app-2', 'A04', 'app.txt', 'from app-2\n');
    const kept = tool(r, 'rebase', {
      'slot-dir': r.slot('app'),
      branch: 'auto/app',
      id: 'A02',
      'keep-conflict': true,
    });
    assert.equal(kept.kept, true);
    const out = park(r, 'app', 'A02');
    assert.equal(out.ok, true, out.problem);
    assert.equal(r.g(r.project, 'rev-parse', out.saved), committed);
    assert.equal(slotState(r, 'app').branch, 'auto/app');
    assert.equal(slotState(r, 'app').status, '');
  });

  it('never moves a wip branch an earlier park left', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    r.g(r.project, 'branch', 'wip/A02', 'dev');
    r.g(r.project, 'branch', 'wip/A02-2', 'dev');
    const earlier = r.g(r.project, 'rev-parse', 'wip/A02');
    r.write(r.slot('app'), 'app.txt', 'second try\n');
    const out = park(r, 'app', 'A02');
    assert.equal(out.saved, 'wip/A02-3');
    assert.equal(r.g(r.project, 'rev-parse', 'wip/A02'), earlier);
    assert.equal(r.g(r.project, 'rev-parse', 'wip/A02-2'), earlier);
    assert.equal(partialWork(r, 'A02'), 'wip/A02-3');
  });

  it('records the status with no branch when the slot holds nothing', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    const out = park(r, 'app', 'A02');
    assert.equal(out.ok, true, out.problem);
    assert.equal(out.saved, 'nothing to save');
    assert.equal(partialWork(r, 'A02'), 'none (nothing to save)');
    assert.equal(r.g(r.project, 'branch', '--list', 'wip/*'), '');
  });

  it('moves an untracked secret out of the worktree instead of committing it', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    r.write(r.slot('app'), 'app.txt', 'work\n');
    r.write(r.slot('app'), 'apps/api/AuthKey_ABC.p8', 'PRIVATE\n');
    r.write(r.slot('app'), 'src/credentials.ts', 'export const resolve = 1;\n');
    const out = park(r, 'app', 'A02');
    const moved = join(r.auto, 'quarantine/A02/apps/api/AuthKey_ABC.p8');
    assert.deepEqual(out.quarantined.map(normalize), [moved]);
    assert.equal(readFileSync(moved, 'utf8'), 'PRIVATE\n');
    const saved = r.g(r.project, 'ls-tree', '-r', '--name-only', 'wip/A02').split('\n');
    assert.ok(!saved.includes('apps/api/AuthKey_ABC.p8'));
    assert.ok(
      saved.includes('src/credentials.ts'),
      'source named like one is still saved',
    );
  });

  for (const [why, breakIt, problem] of [
    [
      'auto/integration is dirty',
      (r) => r.write(r.integration, 'oops.txt', 'x'),
      /oops\.txt/,
    ],
    [
      'the slot is on another branch',
      (r) => r.g(r.slot('app'), 'switch', '-q', '-c', 'elsewhere'),
      /is on elsewhere, not auto\/app/,
    ],
  ]) {
    it(`changes nothing when ${why}, so the item resumes from its slot`, () => {
      const r = makeRepo();
      pick(r, { slots: 'app', max: 1 });
      r.write(r.slot('app'), 'app.txt', 'work in progress\n');
      breakIt(r);
      const before = slotState(r, 'app');
      const out = park(r, 'app', 'A02');
      assert.equal(out.ok, false);
      assert.match(out.problem, problem);
      assert.deepEqual(slotState(r, 'app'), before);
      assert.equal(r.g(r.project, 'branch', '--list', 'wip/*'), '');
      assert.equal(r.queueAt(r.integration).A02.status, 'in-progress');
    });
  }

  it('changes nothing for an item the queue does not hold', () => {
    const r = makeRepo();
    r.write(r.slot('app'), 'app.txt', 'work\n');
    const out = tool(
      r,
      'park',
      { 'slot-dir': r.slot('app'), branch: 'auto/app', auto: r.auto },
      PARK_SPEC('A77'),
    );
    assert.equal(out.ok, false);
    assert.equal(slotState(r, 'app').status, 'M app.txt');
  });
});

describe('a rebase conflict kept for a resolver', () => {
  const conflicted = () => {
    const r = makeRepo();
    pick(r, { slots: 'app,app-2', max: 2 });
    startItem(r, 'app', 'A02', 'app.txt', 'from app\n');
    landItem(r, 'app-2', 'A04', 'app.txt', 'from app-2\n');
    const keep = { 'slot-dir': r.slot('app'), branch: 'auto/app', id: 'A02' };
    return { r, keep };
  };
  const resolve = (r) => {
    r.write(r.slot('app'), 'app.txt', 'from app-2\nfrom app\n');
    r.g(r.slot('app'), 'add', 'app.txt');
    r.g(r.slot('app'), '-c', 'core.editor=true', 'rebase', '--continue');
  };

  it('stays in progress with --keep-conflict, and is aborted without it', () => {
    const { r, keep } = conflicted();
    const gitDir = r.g(r.slot('app'), 'rev-parse', '--absolute-git-dir');
    const aborted = tool(r, 'rebase', keep);
    assert.equal(aborted.conflict, 'files');
    assert.equal(existsSync(join(gitDir, 'rebase-merge')), false);
    const kept = tool(r, 'rebase', { ...keep, 'keep-conflict': true });
    assert.deepEqual(kept.files, ['app.txt']);
    assert.equal(existsSync(join(gitDir, 'rebase-merge')), true);
    assert.match(readFileSync(join(r.slot('app'), 'app.txt'), 'utf8'), /^<<<<<<< /m);
  });

  it('still needs verify once resolved, though the slot then sits on auto/integration', () => {
    const { r, keep } = conflicted();
    const kept = tool(r, 'rebase', { ...keep, 'keep-conflict': true });
    resolve(r);
    const again = tool(r, 'rebase', keep); // prepare-land's own call, after the resolver
    assert.equal(again.ok, true, again.problem);
    assert.equal(again.rebased, false);
    assert.equal(again.onto, kept.onto);
    assert.equal(again.needsVerify, true, 'the resolution is code no verify has seen');
    const unverified = land(r, 'app', again.onto, SPEC('A02'), {}, { verified: false });
    assert.equal(unverified.ok, false);
    assert.match(unverified.problem, /verify/);
    const landed = land(r, 'app', again.onto, SPEC('A02'));
    assert.equal(landed.landed, true, landed.problem || landed.why);
    assert.equal(
      r.g(r.integration, 'show', 'HEAD~1:app.txt'),
      'from app-2\nfrom app',
      'both slots’ lines landed',
    );
  });

  it('asks for no verify on a later item whose rebase finds nothing moved', () => {
    const { r, keep } = conflicted();
    tool(r, 'rebase', { ...keep, 'keep-conflict': true });
    resolve(r);
    const again = tool(r, 'rebase', keep);
    land(r, 'app', again.onto, SPEC('A02'));
    pick(r, { slots: 'app', max: 1, exclude: 'A03' });
    startItem(r, 'app', 'A03', 'third.txt');
    const next = tool(r, 'rebase', { ...keep, id: 'A03' });
    assert.equal(next.ok, true, next.problem);
    assert.equal(next.needsVerify, false);
  });
});

// Nick works on dev while a run writes statuses on auto/integration. A runner edit made beside
// a newer one of his, rather than on top of it, conflicts at the next pick and stops the run.
describe('status writes merge dev first', () => {
  it('lands on top of a For Nick tidy Nick made meanwhile', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    startItem(r, 'app', 'A02');
    const { onto } = rebase(r, 'app', 'A02');
    nickEdits(r, '- A01: an existing line.\n', '', 'Tidy For Nick');
    assert.equal(land(r, 'app', onto, SPEC('A02')).landed, true);
    const next = pick(r, { slots: 'app-2', max: 0 });
    assert.equal(next.ok, true, next.problem);
  });

  it('parks on top of an answer Nick wrote meanwhile', () => {
    const r = makeRepo();
    nickEdits(
      r,
      '(The runner adds blocking questions here.)\n',
      '(The runner adds blocking questions here.)\n- A09: which brief?\n',
      'Ask',
    );
    pick(r, { slots: 'app', max: 1 });
    nickEdits(r, '- A09: which brief?\n', '', 'Answer A09');
    const parked = tool(
      r,
      'apply',
      { var: 'wip=wip/A02', trailer: 'T: t' },
      {
        id: 'A02',
        subject: 'queue: A02 blocked',
        status: 'blocked: question',
        waitingOnOwner: ['which copy?'],
      },
    );
    assert.equal(parked.ok, true, parked.problem);
    const next = pick(r, { slots: 'app-2', max: 0 });
    assert.equal(next.ok, true, next.problem);
    assert.match(
      readFileSync(join(r.integration, QUEUE_REL), 'utf8'),
      /here\.\)\n- A02: which copy\?\n/,
    );
  });
});

// git merges QUEUE.md by line, so edits to neighbouring items, or two lines appended at the end of
// For Nick, conflict although nothing contradicts. What only one side changed is taken; what
// both changed differently goes to Nick.
describe('mergeQueueText', () => {
  const edit = (text, from, to) => {
    assert.ok(text.includes(from), `the fixture holds "${from}"`);
    return text.replace(from, to);
  };
  const a02Status =
    '- Status: ready\n- Lane: app\n- Plan: `features/16-dependency-upgrades/PLAN.md` §4';
  const withA02Status = (status) =>
    edit(FIXTURE, a02Status, a02Status.replace('ready', status));

  it('returns the file unchanged when neither side changed it', () => {
    const m = mergeQueueText(FIXTURE, FIXTURE, FIXTURE);
    assert.equal(m.text, FIXTURE);
  });

  it("takes the run's status edit and Nick's rescope of the next item together", () => {
    const run = withA02Status('in-progress (app)');
    const trunk = edit(FIXTURE, 'Depends on: A09, P01', 'Depends on: A09');
    const m = mergeQueueText(FIXTURE, run, trunk);
    assert.deepEqual(m.conflicts, []);
    const q = byId(parseQueue(m.text));
    assert.equal(q.A02.statusText, 'in-progress (app)');
    assert.deepEqual(q.A03.dependsOn, ['A09']);
  });

  it('merges two fields of one item when each side changed a different one', () => {
    const run = withA02Status('in-progress (app)');
    const trunk = edit(FIXTURE, 'the second scope.', 'rescoped by Nick.');
    const m = mergeQueueText(FIXTURE, run, trunk);
    assert.deepEqual(m.conflicts, []);
    // The edits don't overlap, so the answer is dev's edit made on top of the run's.
    assert.equal(
      itemBlock(m.text, 'A02'),
      itemBlock(run, 'A02').replace('the second scope.', 'rescoped by Nick.'),
    );
    assert.match(m.resolved.join(), /A02: both sides edited it/);
  });

  it('keeps a landed item’s list fields whole beside Nick’s edit of another field', () => {
    const landed = {
      id: 'A01',
      status: 'done abc1234',
      fields: { Decisions: ['one', 'two'] },
    };
    const run = applySpec(FIXTURE, landed).text;
    const trunk = edit(
      FIXTURE,
      '- Done when: verify green.\n- Unmet:',
      '- Done when: verify green on a phone.\n- Unmet:',
    );
    const m = mergeQueueText(FIXTURE, run, trunk);
    assert.deepEqual(m.conflicts, []);
    assert.equal(
      itemBlock(m.text, 'A01'),
      itemBlock(applySpec(trunk, landed).text, 'A01'),
    );
  });

  it('keeps the order Nick gave items on dev, which is the order they are picked in', () => {
    const a04 = itemBlock(FIXTURE, 'A04');
    const trunk = edit(
      edit(FIXTURE, `${a04}\n\n`, ''),
      '### A02 · Second item',
      `${a04}\n\n### A02 · Second item`,
    );
    const m = mergeQueueText(FIXTURE, withA02Status('in-progress (app)'), trunk);
    assert.deepEqual(m.conflicts, []);
    assert.deepEqual(
      parseQueue(m.text)
        .map((i) => i.id)
        .slice(0, 4),
      ['A01', 'A04', 'A02', 'A03'],
    );
    assert.equal(byId(parseQueue(m.text)).A02.statusText, 'in-progress (app)');
  });

  it('keeps a For Nick line the run tidied away gone, beside Nick rewording the next one', () => {
    const two = edit(
      FIXTURE,
      '- A01: an existing line.\n',
      '- A01: an existing line.\n- A02: a second line.\n',
    );
    const run = edit(two, '- A01: an existing line.\n', '');
    const trunk = edit(two, '- A02: a second line.', '- A02: a second line, reworded.');
    const m = mergeQueueText(two, run, trunk);
    assert.deepEqual(m.conflicts, []);
    assert.match(
      m.text,
      /unattended\.\n\n- A02: a second line, reworded\.\n\n## App lane/,
    );
  });

  it('writes the file back as each side spaced it, a Waiting on Nick line included', () => {
    const asked = applySpec(FIXTURE, {
      id: 'A09',
      waitingOnOwner: ['which brief?'],
    }).text;
    assert.match(
      asked,
      /here\.\)\n- A09: which brief\?\n/,
      'the runner writes it unspaced',
    );
    const trunk = edit(FIXTURE, 'the second scope.', 'rescoped by Nick.');
    const m = mergeQueueText(FIXTURE, asked, trunk);
    assert.equal(
      m.text,
      applySpec(trunk, { id: 'A09', waitingOnOwner: ['which brief?'] }).text,
    );
  });

  it('keeps both sides’ For Nick lines and drops the one Nick tidied away', () => {
    const run = edit(
      FIXTURE,
      '- A01: an existing line.\n',
      '- A01: an existing line.\n- A02: check it on a phone.\n',
    );
    const trunk = edit(
      FIXTURE,
      '- A01: an existing line.\n',
      '- A04: a line from dev.\n',
    );
    const m = mergeQueueText(FIXTURE, run, trunk);
    assert.deepEqual(m.conflicts, []);
    assert.match(
      m.text,
      /unattended\.\n\n- A02: check it on a phone\.\n- A04: a line from dev\.\n\n## App lane/,
    );
    assert.doesNotMatch(m.text, /A01: an existing line/);
  });

  it('places an item dev added after the item it follows on dev', () => {
    const block =
      '### A06 · Added on dev\n- Status: needs-plan\n- Lane: app\n- Depends on: —\n\n';
    const trunk = edit(
      FIXTURE,
      '### A09 · Blocked item',
      `${block}### A09 · Blocked item`,
    );
    const m = mergeQueueText(FIXTURE, withA02Status('in-progress (app)'), trunk);
    assert.deepEqual(m.conflicts, []);
    assert.deepEqual(
      parseQueue(m.text)
        .map((i) => i.id)
        .slice(0, 6),
      ['A01', 'A02', 'A03', 'A04', 'A06', 'A09'],
    );
  });

  for (const [why, run, trunk, where, how] of [
    [
      'MISSED: the run and Nick setting one status two ways',
      () => withA02Status('in-progress (app)'),
      () => withA02Status('blocked: Nick wants it rescoped'),
      'A02 · Status',
      /changed differently on both sides/,
    ],
    [
      'MISSED: the A54 collision, one id added for two different items',
      () =>
        edit(
          FIXTURE,
          '## Platform lane',
          '### A54 · SDK patches\n- Status: needs-plan\n- Lane: app\n\n## Platform lane',
        ),
      () =>
        edit(
          FIXTURE,
          '## Platform lane',
          '### A54 · Learner types\n- Status: ready\n- Lane: app\n\n## Platform lane',
        ),
      'A54',
      /added on both sides/,
    ],
    [
      'MISSED: an item the run changed while Nick deleted it',
      () => edit(FIXTURE, '- Status: blocked: design (a brief)', '- Status: ready'),
      () =>
        edit(
          FIXTURE,
          '### A09 · Blocked item\n- Status: blocked: design (a brief)\n- Lane: app\n- Depends on: —\n\n',
          '',
        ),
      'A09',
      /changed by the run, deleted on dev/,
    ],
    [
      'MISSED: a For Nick line the run tidied away while Nick added detail under it',
      () => edit(FIXTURE, '- A01: an existing line.\n', ''),
      () =>
        edit(
          FIXTURE,
          '- A01: an existing line.\n',
          '- A01: an existing line.\n  More detail.\n',
        ),
      'a "For Nick (non-blocking)" line: - A01: an existing line.\n  More detail.',
      /deleted by the run, changed on dev/,
    ],
    [
      'MISSED: one field both sides added, which used to crash the merge mid-way',
      () =>
        edit(
          FIXTURE,
          '- Scope: the second scope.',
          '- Scope: the second scope.\n- Note: the run noted this',
        ),
      () =>
        edit(
          FIXTURE,
          '- Scope: the second scope.',
          '- Scope: the second scope.\n- Note: Nick noted that',
        ),
      'A02 · Note',
      /added on both sides/,
    ],
  ]) {
    it(why.replace('MISSED: ', 'hands Nick '), () => {
      const m = mergeQueueText(FIXTURE, run(), trunk());
      assert.equal(m.text, null, why);
      assert.ok(
        m.conflicts.some((c) => c.where === where && how.test(c.why)),
        `${why}: ${JSON.stringify(m.conflicts)}`,
      );
    });
  }

  it('shows Nick all three versions of a field both sides changed', () => {
    const m = mergeQueueText(
      FIXTURE,
      withA02Status('in-progress (app)'),
      withA02Status('blocked: Nick wants it rescoped'),
    );
    assert.deepEqual(
      [m.conflicts[0].base, m.conflicts[0].run, m.conflicts[0].trunk],
      [
        '- Status: ready',
        '- Status: in-progress (app)',
        '- Status: blocked: Nick wants it rescoped',
      ],
    );
  });

  it('takes an identical edit made on both sides without asking', () => {
    const both = withA02Status('blocked: same');
    assert.deepEqual(mergeQueueText(FIXTURE, both, both).conflicts, []);
  });
});

describe('mergeBothAdded', () => {
  const BASE = '# Decisions\n\n## D1\nfirst\n';

  it("keeps the lines both sides added at one place, the run's first", () => {
    const run = `${BASE}\n## D-A02-1\nfrom the run\n`;
    const trunk = `${BASE}\n## D2\nfrom the trunk\n`;
    assert.equal(
      mergeBothAdded(BASE, run, trunk),
      `${BASE}\n## D-A02-1\nfrom the run\n\n## D2\nfrom the trunk\n`,
    );
  });

  it('declines when both sides changed a line that was there', () => {
    const run = BASE.replace('first', 'amended by the run');
    const trunk = BASE.replace('first', 'amended on the trunk');
    assert.equal(mergeBothAdded(BASE, run, trunk), null);
  });

  it('declines when one side added where the other changed a line', () => {
    const run = `${BASE}more from the run\n`;
    const trunk = BASE.replace('first', 'amended on the trunk');
    assert.equal(mergeBothAdded(BASE, run, trunk), null);
  });

  it('gives the merge git makes when the two do not conflict', () => {
    const run = BASE.replace('# Decisions', '# Decisions, kept');
    const trunk = `${BASE}\n## D2\nfrom the trunk\n`;
    assert.equal(
      mergeBothAdded(BASE, run, trunk),
      '# Decisions, kept\n\n## D1\nfirst\n\n## D2\nfrom the trunk\n',
    );
  });

  it("does not take a line of the file's own for a conflict marker", () => {
    // Lines of the run's own that read as git's markers, each longer than git's seven: a row of
    // bars would open the base's part, and a row of equals signs close it.
    assert.equal(
      mergeBothAdded('h\n', 'h\n- a\n||||||||\n========\n- b\n', 'h\n- t\n'),
      'h\n- a\n||||||||\n========\n- b\n- t\n',
    );
    // Bars alone, with nothing else to lengthen the markers.
    assert.equal(
      mergeBothAdded('h\n', 'h\n- a\n|||||||\n- b\n', 'h\n- t\n'),
      'h\n- a\n|||||||\n- b\n- t\n',
    );
    // A line that opens a conflict, outside any; and one that closes it, among the trunk's.
    assert.equal(
      mergeBothAdded(
        '<<<<<<< h\n',
        '<<<<<<< h\n- a\n',
        '<<<<<<< h\n- t\n>>>>>>> x\n- u\n',
      ),
      '<<<<<<< h\n- a\n- t\n>>>>>>> x\n- u\n',
    );
    // A separator among the base's lines, which only the base holds: read as git's, the changed
    // line after it would pass for one the trunk added.
    assert.equal(
      mergeBothAdded(
        'h\n=======\n- old\n',
        'h\n- new, the run\n',
        'h\n- new, the trunk\n',
      ),
      null,
    );
  });

  it('keeps a file with CRLF line endings as it is', () => {
    assert.equal(
      mergeBothAdded('h\r\n', 'h\r\n- a\r\n', 'h\r\n- t\r\n'),
      'h\r\n- a\r\n- t\r\n',
    );
    assert.equal(
      mergeBothAdded(
        'h\r\n- old\r\n',
        'h\r\n- new, the run\r\n',
        'h\r\n- new, the trunk\r\n',
      ),
      null,
    );
  });

  it('fails, rather than answer, for a file git will not merge as text', () => {
    assert.throws(
      () => mergeBothAdded('a\0b\n', 'a\0b\n- x\n', 'a\0b\n- y\n'),
      /git merge-file failed/,
    );
  });

  // Put after the run's lines, a line that continues the entry above would sit under the
  // run's entry instead.
  it("declines when the trunk's lines continue the entry above them", () => {
    const base = '## Open questions\n\n- Q1: which store?\n';
    assert.equal(
      mergeBothAdded(base, `${base}- Q2: which queue?\n`, `${base}  Answer: sqlite\n`),
      null,
    );
    assert.equal(
      mergeBothAdded(base, `${base}- Q2: which queue?\n`, `${base}and which region?\n`),
      null,
    );
    // A blank line first does not make an indented line a block of its own.
    assert.equal(
      mergeBothAdded(base, `${base}- Q2: which queue?\n`, `${base}\n  Answer: sqlite\n`),
      null,
    );
    assert.equal(
      mergeBothAdded(base, `${base}- Q2: which queue?\n`, `${base}\nA new paragraph.\n`),
      `${base}- Q2: which queue?\n\nA new paragraph.\n`,
    );
    // The run's own continuation stays where it was written: directly under that entry.
    assert.equal(
      mergeBothAdded(base, `${base}  Answer: sqlite\n`, `${base}- Q2: which queue?\n`),
      `${base}  Answer: sqlite\n- Q2: which queue?\n`,
    );
    // Each of these starts a block of its own.
    for (const first of ['', '### D2', '- Q3', '* Q3', '2. Q3', '| Q3 | open |']) {
      assert.equal(
        mergeBothAdded(base, `${base}- Q2: which queue?\n`, `${base}${first}\nmore\n`),
        `${base}- Q2: which queue?\n${first}\nmore\n`,
        first,
      );
    }
  });

  // git's diff may take a line of the base away in a hunk of its own and give it back inside
  // the conflict: the run's lines, written under D3, would then come out above it.
  it('declines when the lines in a conflict hold a line the base holds too', () => {
    const base = '- D1: use sqlite\n- D2: one region\n\n- D3: no cache\n\n- D4: last\n';
    const run =
      '- D1: use sqlite\n- D2: one region\n\n- D3: no cache\n\n  run: D3 confirmed by the load test\n- D3a: run follow-up\n- D4: last\n';
    const trunk =
      '- D1: use sqlite\n- D2: one region\n\n\n- D2a: trunk, above D3\n- D2b: trunk, above D3\n- D3: no cache\n- D3x: trunk, below D3\n\n- D3y: trunk\n\n- D3z: trunk\n- D4: last\n';
    assert.equal(mergeBothAdded(base, run, trunk), null);
  });

  // `git merge` diffs by histogram. By merge-file's own default this file has no conflict at
  // all, though the run deleted a line of the base: it would be written as merged.
  it('reads the conflict by the diff git merged with', () => {
    const lines = (...l) => `${l.join('\n')}\n`;
    assert.equal(
      mergeBothAdded(
        lines('## H', '## H', '## H', '', 'text', '## H', '- a'),
        lines('## H', 'R117', '- c', '## H', '## H', 'text', '## H', '- a'),
        lines('## H', '## H', '- c', '## H', '', 'text', '## H', '- a', '- a', '- b'),
      ),
      null,
    );
  });

  // An entry copied to the other side and changed there would come out twice.
  it('declines when both sides added a line that reads the same', () => {
    const base = '# Decisions\n';
    assert.equal(
      mergeBothAdded(base, `${base}- X\n- Y\n`, `${base}- X\n- Y\n- Z\n`),
      null,
    );
    assert.equal(
      mergeBothAdded(base, `${base}- A\n- shared\n`, `${base}- B\n- shared\n- C\n`),
      null,
    );
    // A blank line both began with is no such line.
    assert.equal(
      mergeBothAdded(base, `${base}\n- A\n`, `${base}\n- B\n`),
      `${base}\n- A\n\n- B\n`,
    );
  });
});

describe('merging dev at a pick', () => {
  const forOwnerLine = '- A01: an existing line.\n';

  it('merges a QUEUE.md git conflicts on, item by item, in a marked merge commit', () => {
    const r = makeRepo();
    tool(
      r,
      'apply',
      { trailer: 'T: t' },
      { id: 'A02', subject: 'queue: A02 note', forOwner: ['check it on a phone'] },
    );
    nickEdits(r, forOwnerLine, `${forOwnerLine}- A04: a line from dev.\n`, 'Note on dev');
    const out = pick(r, { slots: 'app', max: 0 });
    assert.equal(out.ok, true, out.problem);
    assert.match(out.mergedTrunk.join(), /merged item by item/);
    const text = readFileSync(join(r.integration, QUEUE_REL), 'utf8');
    assert.match(text, /A02: check it on a phone/);
    assert.match(text, /A04: a line from dev/);
    assert.match(r.g(r.integration, 'log', '-1', '--format=%P'), / /, 'HEAD is a merge');
    assert.match(
      r.g(r.integration, 'log', '-1', '--format=%b'),
      /Queue-Runner: queue-tool/,
    );
    assert.equal(r.g(r.integration, 'status', '--porcelain'), '');
  });

  it('starts nothing on a real conflict, leaves auto/integration as it was, and says what to settle', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    nickEdits(
      r,
      '- Status: ready\n- Lane: app\n- Plan: `features/16-dependency-upgrades/PLAN.md` §4',
      '- Status: blocked: Nick wants it rescoped\n- Lane: app\n- Plan: `features/16-dependency-upgrades/PLAN.md` §4',
      'Block A02',
    );
    const before = head(r);
    const out = pick(r, { slots: 'app-2' });
    assert.equal(out.ok, false);
    assert.equal(out.assignments, undefined, 'nothing started');
    assert.deepEqual(out.trunkConflict.files, [QUEUE_REL]);
    assert.deepEqual(
      out.trunkConflict.queue.map((c) => [c.where, c.run, c.trunk]),
      [
        [
          'A02 · Status',
          '- Status: in-progress (app)',
          '- Status: blocked: Nick wants it rescoped',
        ],
      ],
    );
    assert.equal(head(r), before);
    assert.equal(r.g(r.integration, 'status', '--porcelain'), '');
  });

  it('still records an in-flight outcome when dev will not merge', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    nickEdits(
      r,
      '- Status: ready\n- Lane: app\n- Plan: `features/16-dependency-upgrades/PLAN.md` §4',
      '- Status: blocked: rescoped\n- Lane: app\n- Plan: `features/16-dependency-upgrades/PLAN.md` §4',
      'Block A02',
    );
    const parked = tool(
      r,
      'apply',
      { trailer: 'T: t' },
      {
        id: 'A02',
        subject: 'queue: A02 needs-review',
        status: 'needs-review: verify red',
      },
    );
    assert.equal(parked.ok, true, parked.problem);
    assert.match(parked.trunkNotMerged, /QUEUE\.md/);
    assert.equal(r.queueAt(r.integration).A02.status, 'needs-review');
  });

  it('stops on two items sharing an id, which git merges without a conflict', () => {
    const r = makeRepo();
    nickEdits(r, '### A09 · Blocked item', '### A04 · Blocked item', 'Renumber');
    const out = pick(r);
    assert.equal(out.ok, false);
    assert.match(out.problem, /two items share an id in .*QUEUE\.md: A04/);
    assert.ok(!subjects(r, 3).some((x) => /in progress|reconciled/.test(x)));
  });

  it('refuses a status write to an id two items share, rather than editing the first', () => {
    const r = makeRepo();
    nickEdits(r, '### A09 · Blocked item', '### A04 · Blocked item', 'Renumber');
    const out = tool(
      r,
      'apply',
      { trailer: 'T: t' },
      { id: 'A04', subject: 'queue: A04 needs-review', status: 'needs-review: x' },
    );
    assert.equal(out.ok, false);
    assert.match(out.problem, /two items share the id A04/);
    assert.ok(
      !readFileSync(join(r.integration, QUEUE_REL), 'utf8').includes('needs-review: x'),
    );
  });

  it('aborts a merge it resolved but could not commit, rather than leave it in progress', () => {
    const r = makeRepo();
    tool(
      r,
      'apply',
      { trailer: 'T: t' },
      { id: 'A02', subject: 'queue: A02 note', forOwner: ['from the run'] },
    );
    nickEdits(r, forOwnerLine, `${forOwnerLine}- A04: a line from dev.\n`, 'Note on dev');
    const hooks = join(r.project, '.git', 'hooks');
    mkdirSync(hooks, { recursive: true });
    writeFileSync(join(hooks, 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const before = head(r);
    const out = pick(r, { slots: 'app', max: 0 });
    assert.equal(out.ok, false);
    assert.equal(out.trunkConflict.queue[0].where, QUEUE_REL);
    assert.match(
      out.trunkConflict.queue[0].why,
      /^the engine could not complete the merge: Command failed/,
    );
    assert.equal(head(r), before);
    assert.equal(r.g(r.integration, 'status', '--porcelain'), '');
  });

  const DECISIONS = 'plan/expense-tracker-epic/decisions.md';
  const withDecisions = () => {
    const r = makeRepo();
    r.commit(r.project, DECISIONS, '# Decisions\n\n## D1\nfirst\n', 'decisions');
    r.g(r.integration, 'merge', '-q', '--ff-only', 'dev');
    return r;
  };

  it('keeps both when the run and dev each added to one plan file at the same place', () => {
    const r = withDecisions();
    const base = readFileSync(join(r.project, DECISIONS), 'utf8');
    r.commit(
      r.integration,
      DECISIONS,
      `${base}\n## D-A02-1\nfrom the run\n`,
      'run decides',
    );
    r.commit(r.project, DECISIONS, `${base}\n## D2\nfrom dev\n`, 'dev decides');
    const out = pick(r, { slots: 'app', max: 0 });
    assert.equal(out.ok, true, out.problem);
    assert.match(
      out.mergedTrunk.join(),
      /decisions\.md merged keeping the lines both sides added/,
    );
    assert.equal(
      readFileSync(join(r.integration, DECISIONS), 'utf8'),
      `${base}\n## D-A02-1\nfrom the run\n\n## D2\nfrom dev\n`,
    );
    assert.match(r.g(r.integration, 'log', '-1', '--format=%P'), / /, 'HEAD is a merge');
    assert.equal(
      r.g(r.integration, 'log', '-1', '--format=%b'),
      `${DECISIONS}: both sides added lines at the same place; both kept, the run's first.\n\nCo-Authored-By: Test <t@example.com>\nQueue-Runner: queue-tool`,
    );
    assert.equal(r.g(r.integration, 'status', '--porcelain'), '');
  });

  it('merges the queue and a plan file that both conflict, in one merge commit', () => {
    const r = withDecisions();
    const base = readFileSync(join(r.project, DECISIONS), 'utf8');
    tool(
      r,
      'apply',
      { trailer: 'T: t' },
      { id: 'A02', subject: 'queue: A02 note', forOwner: ['from the run'] },
    );
    r.commit(
      r.integration,
      DECISIONS,
      `${base}\n## D-A02-1\nfrom the run\n`,
      'run decides',
    );
    nickEdits(r, forOwnerLine, `${forOwnerLine}- A04: a line from dev.\n`, 'Note on dev');
    r.commit(r.project, DECISIONS, `${base}\n## D2\nfrom dev\n`, 'dev decides');
    const before = head(r);
    const out = pick(r, { slots: 'app', max: 0 });
    assert.equal(out.ok, true, out.problem);
    assert.match(out.mergedTrunk.join(), /QUEUE\.md merged item by item/);
    assert.match(out.mergedTrunk.join(), /decisions\.md merged keeping/);
    assert.equal(
      r.g(r.integration, 'rev-list', '--count', '--merges', `${before}..HEAD`),
      '1',
    );
    const queue = readFileSync(join(r.integration, QUEUE_REL), 'utf8');
    assert.match(queue, /A02: from the run/);
    assert.match(queue, /A04: a line from dev/);
    assert.match(
      readFileSync(join(r.integration, DECISIONS), 'utf8'),
      /from the run[^]*from dev/,
    );
    assert.equal(r.g(r.integration, 'status', '--porcelain'), '');
  });

  it('writes back, as it came, a byte of the file that is not UTF-8', () => {
    const r = makeRepo();
    const bytes = (...parts) => Buffer.concat(parts.map((x) => Buffer.from(x)));
    const base = bytes('# Decisions\n\ncaf', [0xe9], ' is spelled so\n');
    r.commit(r.project, DECISIONS, base, 'decisions');
    r.g(r.integration, 'merge', '-q', '--ff-only', 'dev');
    r.commit(r.integration, DECISIONS, bytes(base, '\n## D-A02-1\nrun\n'), 'run decides');
    r.commit(r.project, DECISIONS, bytes(base, '\n## D2\ndev\n'), 'dev decides');
    const out = pick(r, { slots: 'app', max: 0 });
    assert.equal(out.ok, true, out.problem);
    assert.deepEqual(
      readFileSync(join(r.integration, DECISIONS)),
      bytes(base, '\n## D-A02-1\nrun\n', '\n## D2\ndev\n'),
    );
  });

  // Two lines kept in a data file can be two values for one key, and verify reads some of them.
  for (const [what, file] of [
    [
      'a data file',
      'plan/expense-tracker-epic/features/16-dependency-upgrades/limits.json',
    ],
    ['prose that verify reads', 'plan/expense-tracker-epic/references/terms.md'],
  ]) {
    it(`keeps both only in prose no test opens: ${what} is the owner's`, () => {
      const r = makeRepo();
      r.commit(r.project, file, 'first\n', 'a plan file');
      r.g(r.integration, 'merge', '-q', '--ff-only', 'dev');
      r.commit(r.integration, file, 'first\n- from the run\n', 'run adds');
      r.commit(r.project, file, 'first\n- from dev\n', 'dev adds');
      const before = head(r);
      const out = pick(r, { slots: 'app', max: 0 });
      assert.equal(out.ok, false);
      assert.deepEqual(out.trunkConflict.files, [file]);
      assert.deepEqual(out.trunkConflict.queue, []);
      assert.equal(head(r), before);
      assert.equal(r.g(r.integration, 'status', '--porcelain'), '');
    });
  }

  it('says what git said when the merge fails with no file in conflict', () => {
    const r = makeRepo();
    r.commit(r.project, 'new.txt', 'from dev\n', 'dev adds a file');
    r.commit(r.integration, 'other.txt', 'from the run\n', 'the run adds another');
    // A merge git makes cleanly, and a hook then refuses to commit.
    const hooks = join(r.project, '.git', 'hooks');
    mkdirSync(hooks, { recursive: true });
    writeFileSync(
      join(hooks, 'pre-merge-commit'),
      '#!/bin/sh\necho "refused by a hook" >&2\nexit 1\n',
      { mode: 0o755 },
    );
    const before = head(r);
    const out = pick(r, { slots: 'app', max: 0 });
    assert.equal(out.ok, false);
    assert.deepEqual(out.trunkConflict, { files: [], queue: [] });
    assert.equal(
      out.problem,
      'dev does not merge into auto/integration: refused by a hook',
    );
    assert.equal(head(r), before);
    assert.equal(r.g(r.integration, 'status', '--porcelain'), '');
    assert.throws(() => r.g(r.integration, 'rev-parse', '-q', '--verify', 'MERGE_HEAD'));
  });

  it('hands the owner a plan file where both sides amended one line, auto/integration as it was', () => {
    const r = withDecisions();
    const base = readFileSync(join(r.project, DECISIONS), 'utf8');
    r.commit(
      r.integration,
      DECISIONS,
      base.replace('first', 'amended by the run'),
      'run amends',
    );
    r.commit(r.project, DECISIONS, base.replace('first', 'amended on dev'), 'dev amends');
    const before = head(r);
    const out = pick(r, { slots: 'app', max: 0 });
    assert.equal(out.ok, false);
    assert.deepEqual(out.trunkConflict.files, [DECISIONS]);
    assert.deepEqual(out.trunkConflict.queue, [], 'a conflict, not a failure');
    assert.equal(head(r), before);
    assert.equal(r.g(r.integration, 'status', '--porcelain'), '');
    assert.match(
      readFileSync(join(r.integration, DECISIONS), 'utf8'),
      /amended by the run/,
    );
  });

  it("keeps both only under the plan folder: the same conflict in code is the owner's", () => {
    const r = makeRepo();
    r.commit(r.integration, 'app.txt', 'v1\nfrom the run\n', 'run appends');
    r.commit(r.project, 'app.txt', 'v1\nfrom dev\n', 'dev appends');
    const before = head(r);
    const out = pick(r, { slots: 'app', max: 0 });
    assert.equal(out.ok, false);
    assert.deepEqual(out.trunkConflict.files, ['app.txt']);
    assert.deepEqual(out.trunkConflict.queue, [], 'a conflict, not a failure');
    assert.equal(head(r), before);
  });

  it('hands Nick a conflict in QUEUE.md and another file together, and leaves auto/integration as it was', () => {
    const r = makeRepo();
    tool(
      r,
      'apply',
      { trailer: 'T: t' },
      { id: 'A02', subject: 'queue: A02 note', forOwner: ['from the run'] },
    );
    r.commit(r.integration, 'app.txt', 'run\n', 'run edits app');
    r.commit(r.project, 'app.txt', 'dev\n', 'dev edits app');
    nickEdits(r, forOwnerLine, `${forOwnerLine}- A04: a line from dev.\n`, 'Note on dev');
    const before = head(r);
    const out = pick(r, { slots: 'app', max: 0 });
    assert.equal(out.ok, false);
    assert.deepEqual([...out.trunkConflict.files].sort(), ['app.txt', QUEUE_REL].sort());
    assert.equal(head(r), before);
    assert.equal(r.g(r.integration, 'status', '--porcelain'), '');
  });
});

describe('the plan slot at a pick', () => {
  const needsPlan = (r) =>
    nickEdits(
      r,
      '- Status: ready\n- Lane: app\n- Plan: `features/19-calc/PLAN.md` §A04',
      '- Status: needs-plan\n- Lane: app\n- Plan: `features/19-calc/PLAN.md` §A04',
      'A04 needs a plan',
    );

  it('hands the plan slot a needs-plan item with its entry’s hash, and writes no status', () => {
    const r = makeRepo();
    needsPlan(r);
    const out = pick(r, { slots: 'app', 'plan-slots': 'plan', max: 0 });
    assert.equal(out.ok, true, out.problem);
    const [a] = out.assignments;
    assert.deepEqual([a.slot, a.id, a.plan], ['plan', 'A04', true]);
    const text = readFileSync(join(r.integration, QUEUE_REL), 'utf8');
    assert.equal(a.blockHash, blockHash(text, 'A04'));
    assert.equal(r.queueAt(r.integration).A04.status, 'needs-plan');
    assert.ok(!onIntegration(r, 'queue: A04 in progress (plan)'));
  });

  const planned = (blockHashOf) => ({
    id: 'A04',
    subject: 'queue: A04 planned',
    status: 'planned',
    expectBlock: blockHashOf,
    fields: { Scope: 'the planned scope.' },
    waitingOnOwner: ['plan ready for review'],
  });

  it('writes the plan when the entry is as it was at the pick', () => {
    const r = makeRepo();
    needsPlan(r);
    const { assignments } = pick(r, { slots: 'app', 'plan-slots': 'plan', max: 0 });
    const out = tool(r, 'apply', { trailer: 'T: t' }, planned(assignments[0].blockHash));
    assert.equal(out.ok, true, out.problem);
    assert.equal(r.queueAt(r.integration).A04.status, 'planned');
    assert.match(
      readFileSync(join(r.integration, QUEUE_REL), 'utf8'),
      /- A04: plan ready for review/,
    );
  });

  // The runner's flags over the spec it sent, and the spec as an agent retyped it.
  const applyAs = (r, sent, arrived, flags = {}) =>
    run(
      [
        'apply',
        '--repo',
        r.integration,
        '--spec-len',
        String(sent.length),
        '--spec-hash',
        specHash(sent),
        ...Object.entries(flags).flat(),
      ],
      () => arrived,
    );
  const plannedSpec = (r) => {
    needsPlan(r);
    const { assignments } = pick(r, { slots: 'app', 'plan-slots': 'plan', max: 0 });
    return JSON.stringify(planned(assignments[0].blockHash));
  };

  it('writes a spec that arrives as the runner sent it, the heredoc’s newline aside', () => {
    const r = makeRepo();
    const sent = plannedSpec(r);
    const out = applyAs(r, sent, `${sent}\n`);
    assert.equal(out.ok, true, out.problem);
    assert.equal(out.specMismatch, undefined);
    assert.equal(r.queueAt(r.integration).A04.status, 'planned');
  });

  for (const [why, change, said] of [
    [
      'shorter, with words dropped',
      (t) => t.slice(0, 40) + t.slice(60),
      /arrived as \d+ characters/,
    ],
    [
      'with a brace added, which would not even parse',
      (t) => `${t}}`,
      /arrived as \d+ characters/,
    ],
    [
      'the same length with one character changed',
      (t) => t.replace('planned', 'plannes'),
      /it was changed in copying/,
    ],
  ]) {
    it(`refuses by name a spec that arrives ${why}, and writes nothing`, () => {
      const r = makeRepo();
      const sent = plannedSpec(r);
      const arrived = change(sent);
      assert.notEqual(arrived, sent);
      const head = r.g(r.integration, 'rev-parse', 'HEAD');
      const out = applyAs(r, sent, arrived);
      assert.equal(out.ok, false);
      assert.equal(out.specMismatch, true);
      assert.match(out.problem, /^spec-mismatch: /);
      assert.match(out.problem, said);
      assert.match(out.problem, new RegExp(`the runner sent ${sent.length} `));
      assert.equal(r.g(r.integration, 'rev-parse', 'HEAD'), head);
      assert.equal(r.queueAt(r.integration).A04.status, 'needs-plan');
    });
  }

  it('checks the length and the hash each on its own', () => {
    const r = makeRepo();
    const sent = plannedSpec(r);
    const give = (len, hash) =>
      run(
        [
          'apply',
          '--repo',
          r.integration,
          '--spec-len',
          String(len),
          '--spec-hash',
          hash,
        ],
        () => sent,
      );
    assert.equal(give(sent.length + 1, specHash(sent)).specMismatch, true);
    assert.equal(give(sent.length, '00000000').specMismatch, true);
    assert.equal(give(sent.length, specHash(sent)).ok, true);
  });

  it('another failure is not a spec mismatch', () => {
    const r = makeRepo();
    const out = run(['apply', '--repo', r.integration], () => '');
    assert.equal(out.ok, false);
    assert.match(out.problem, /expected the spec as JSON on stdin/);
    assert.equal(out.specMismatch, undefined);
  });

  for (const command of ['apply', 'park', 'land']) {
    it(`${command} refuses a spec that arrives without the runner's flags, or not as they say`, () => {
      const r = makeRepo();
      const head = r.g(r.integration, 'rev-parse', 'HEAD');
      const bare = run([command, '--repo', r.integration], () => '{"id":"A01"}');
      assert.equal(bare.specMismatch, true, JSON.stringify(bare));
      assert.match(bare.problem, /came without --spec-len and --spec-hash/);
      const wrong = run(
        [command, '--repo', r.integration, '--spec-len', '5', '--spec-hash', '00000000'],
        () => '{"id":"A01"}',
      );
      assert.equal(wrong.specMismatch, true, JSON.stringify(wrong));
      assert.match(wrong.problem, /the runner sent 5 \(hash 00000000\)/);
      assert.equal(r.g(r.integration, 'rev-parse', 'HEAD'), head);
    });
  }

  it('hashes as the runner does: 32-bit FNV-1a over UTF-16 units', () => {
    assert.equal(specHash(''), '811c9dc5');
    assert.equal(specHash('a'), 'e40c292c');
    assert.equal(specHash('foobar'), 'bf9cf968');
    assert.notEqual(specHash('é “x”'), specHash('e "x"'));
  });

  it('creates the plan slot’s own checkout at auto/integration, and clears what a planner left in it', () => {
    const r = makeRepo();
    needsPlan(r);
    const dir = join(r.auto, 'plan');
    pick(r, { slots: 'app', 'plan-slots': 'plan', 'plan-root': r.auto, max: 0 });
    assert.equal(r.g(dir, 'rev-parse', 'HEAD'), head(r));
    writeFileSync(join(dir, 'notes.md'), 'a planner left this');
    writeFileSync(join(dir, 'app.txt'), 'and changed this');
    const again = pick(r, {
      slots: 'app',
      'plan-slots': 'plan',
      'plan-root': r.auto,
      max: 0,
    });
    assert.equal(again.ok, true, again.problem);
    assert.equal(r.g(dir, 'status', '--porcelain'), '');
    assert.equal(r.g(r.integration, 'status', '--porcelain'), '');
  });

  it('gives each plan slot its own checkout, and resets only the one it hands an item', () => {
    const r = makeRepo();
    needsPlan(r);
    nickEdits(
      r,
      '- Status: ready\n- Lane: platform\n- Plan: `features/20-backend/PLAN.md` §P02',
      '- Status: needs-plan\n- Lane: platform\n- Plan: `features/20-backend/PLAN.md` §P02',
      'P02 needs a plan',
    );
    const first = pick(r, {
      slots: 'app',
      'plan-slots': 'plan',
      'plan-root': r.auto,
      max: 0,
    });
    assert.deepEqual(
      first.assignments.map((a) => `${a.slot}:${a.id}`),
      ['plan:A04'],
    );
    const busyTree = join(r.auto, 'plan');
    writeFileSync(join(busyTree, 'reading.md'), 'the A04 planner is still here');
    const second = pick(r, {
      slots: 'app',
      'plan-slots': 'plan,plan-2',
      'plan-root': r.auto,
      busy: 'plan',
      exclude: 'A04',
      max: 0,
    });
    assert.equal(second.ok, true, second.problem);
    assert.deepEqual(
      second.assignments.map((a) => `${a.slot}:${a.id}`),
      ['plan-2:P02'],
    );
    assert.equal(r.g(join(r.auto, 'plan-2'), 'rev-parse', 'HEAD'), head(r));
    assert.ok(
      existsSync(join(busyTree, 'reading.md')),
      'MISSED: a pick for plan-2 reset the checkout plan was still reading',
    );
  });

  it('idles the plan slot, not the builds, when its checkout is broken', () => {
    const r = makeRepo();
    needsPlan(r);
    const dir = join(r.auto, 'plan');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'not-a-checkout.txt'), 'x');
    const out = pick(r, { slots: 'app', 'plan-slots': 'plan', 'plan-root': r.auto });
    assert.equal(out.ok, true, out.problem);
    assert.deepEqual(
      out.assignments.map((a) => `${a.slot}:${a.id}`),
      ['app:A02'],
    );
    assert.match(out.planTreeProblem, /^plan: .*not a git worktree/);
    assert.equal(r.queueAt(r.integration).A02.statusText, 'in-progress (app)');
  });

  it('refuses the plan when dev will not merge, since a rescope there could not be seen', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    needsPlan(r);
    const { assignments } = pick(r, { slots: 'app-2', 'plan-slots': 'plan', max: 0 });
    nickEdits(
      r,
      // dev still says ready; the run set in-progress, so the two conflict.
      '- Status: ready\n- Lane: app\n- Plan: `features/16',
      '- Status: blocked: Nick wants it rescoped\n- Lane: app\n- Plan: `features/16',
      'Block A02',
    );
    nickEdits(r, 'the fourth scope.', 'rescoped by Nick.', 'Rescope A04');
    const plan = assignments.find((a) => a.plan);
    const out = tool(r, 'apply', { trailer: 'T: t' }, planned(plan.blockHash));
    assert.deepEqual([out.ok, out.stale], [false, true]);
    assert.equal(r.queueAt(r.integration).A04.status, 'needs-plan');
  });

  it('drops the plan when Nick rescoped the entry on dev while it was being planned', () => {
    const r = makeRepo();
    needsPlan(r);
    const { assignments } = pick(r, { slots: 'app', 'plan-slots': 'plan', max: 0 });
    nickEdits(r, 'the fourth scope.', 'rescoped by Nick.', 'Rescope A04');
    const out = tool(r, 'apply', { trailer: 'T: t' }, planned(assignments[0].blockHash));
    assert.deepEqual([out.ok, out.stale], [false, true]);
    const q = r.queueAt(r.integration);
    assert.equal(q.A04.status, 'needs-plan');
    assert.match(
      itemBlock(readFileSync(join(r.integration, QUEUE_REL), 'utf8'), 'A04'),
      /rescoped by Nick\./,
    );
    assert.equal(r.g(r.integration, 'status', '--porcelain'), '');
  });
});

describe('plan-changes', () => {
  const setup = () => {
    const r = makeRepo();
    pick(r);
    return r;
  };
  const check = (r) => tool(r, 'plan-changes', { id: 'A02' });

  for (const subject of [
    'Rescope A02',
    'queue: rescope A02; A04 ready',
    'queue: A02 blocked -> ready, rescoped by Nick',
  ]) {
    it(`flags Nick's edit to the item's block on dev, subject "${subject}"`, () => {
      const r = setup();
      nickEdits(r, 'the second scope.', 'a new scope.', subject);
      const out = check(r);
      assert.equal(out.blockChanged, true);
      assert.deepEqual(
        out.blockCommits.map((c) => c.subject),
        [subject],
      );
    });
  }

  it("ignores edits to other items and the runner's own commits, old and new", () => {
    const r = setup();
    nickEdits(r, 'the fourth scope.', 'another.', 'Rescope A04');
    // A run from before the trailer, resumed: its subjects are trusted only from before then.
    process.env.GIT_COMMITTER_DATE = '2026-01-01T00:00:00Z';
    nickEdits(
      r,
      '### A02 · Second item\n- Status: ready',
      '### A02 · Second item\n- Status: in-progress (app)',
      'queue: A02 in progress (app)',
    );
    delete process.env.GIT_COMMITTER_DATE;
    nickEdits(
      r,
      'the second scope.',
      'edited by a run.',
      'queue: A02 parked\n\nQueue-Runner: queue-tool',
    );
    const out = check(r);
    assert.equal(out.ok, true, out.problem);
    assert.deepEqual(out.blockCommits, []);
  });

  // A258b2, 2026-11-22: picked, parked by the runner, fixed and sent back by hand (/silkie:plan
  // § 4b), picked again. The retry keeps the original anchor, so the send-back is in range.
  const sentBack = (retry) => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    const dir = r.slot('app');
    r.g(dir, 'merge', '-q', '--ff-only', 'auto/integration');
    r.commit(dir, 'app.txt', 'A02\n', 'Do A02\n\nQueue item A02.');
    r.g(dir, 'branch', 'wip/A02');
    r.g(dir, 'reset', '-q', '--hard', 'auto/integration');
    const parked =
      retry === 'land-retry'
        ? '- Status: land-retry: verify failed: bundle over budget\n- Land as: done\n- Partial work: wip/A02'
        : '- Status: fix-retry: 1 must-fix left after 2 fix rounds\n- Land as: done\n- Partial work: wip/A02\n- Left to fix:\n  - [must-fix] [app.txt] off by one\n- Commit message:\n  - Do A02';
    const queuePath = join(r.integration, QUEUE_REL);
    r.commit(
      r.integration,
      QUEUE_REL,
      readFileSync(queuePath, 'utf8').replace('- Status: in-progress (app)', parked),
      `queue: A02 ${retry}\n\nQueue-Runner: queue-tool`,
    );
    r.g(r.project, 'merge', '-q', '--ff-only', 'auto/integration');
    nickEdits(
      r,
      parked.split('\n')[0],
      `${retry === 'land-retry' ? '- Status: land-retry: fixed by hand (abc1234)' : '- Status: fix-retry: the off by one is fixed'}\n- Answer: (Nick, 2026-11-22) fixed as abc1234 on wip/A02`,
      `queue: A02 ${retry}, fixed by hand`,
    );
    return r;
  };
  const pickAgain = (r) => {
    const out = pick(r, { slots: 'app', max: 1 });
    assert.equal(out.ok, true, out.problem);
    assert.match(r.queueAt(r.integration).A02.statusText, /(landing|fixing) again$/);
  };

  for (const retry of ['land-retry', 'fix-retry']) {
    it(`takes a hand-off's ${retry} send-back as the owner's review, not a change`, () => {
      const r = sentBack(retry);
      pickAgain(r);
      const out = check(r);
      assert.equal(out.ok, true, out.problem);
      assert.equal(out.blockChanged, false, JSON.stringify(out.blockCommits));
      assert.equal(out.sentBack.length, 7);
    });

    it(`still flags a rescope after a ${retry} send-back`, () => {
      const r = sentBack(retry);
      nickEdits(r, 'the second scope.', 'a new scope.', 'Rescope A02');
      pickAgain(r);
      const out = check(r);
      assert.deepEqual(
        out.blockCommits.map((c) => c.subject),
        ['Rescope A02'],
      );
    });
  }

  it('still flags a rescope while the item sat parked, its status untouched', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    r.commit(
      r.integration,
      QUEUE_REL,
      readFileSync(join(r.integration, QUEUE_REL), 'utf8').replace(
        '- Status: in-progress (app)',
        '- Status: land-retry: verify failed\n- Land as: done\n- Partial work: wip/A02',
      ),
      'queue: A02 land-retry\n\nQueue-Runner: queue-tool',
    );
    r.g(r.project, 'merge', '-q', '--ff-only', 'auto/integration');
    nickEdits(r, 'the second scope.', 'a new scope.', 'Rescope A02 while parked');
    const out = check(r);
    assert.equal(out.blockChanged, true);
    assert.equal(out.sentBack, undefined);
  });

  it('lists plan-file commits for the agent to judge', () => {
    const r = setup();
    r.commit(
      r.project,
      'plan/expense-tracker-epic/features/16-dependency-upgrades/PLAN.md',
      '# 16\n\n## §2\n\n## §4 changed\n',
      'Replan §4',
    );
    const out = check(r);
    assert.equal(out.blockChanged, false);
    assert.deepEqual(
      out.planFileCommits.map((c) => c.subject),
      ['Replan §4'],
    );
  });

  // S18, 2026-11-24: its Plan field named the feature's PROGRESS.md, and another item's
  // readiness record added there parked it as a plan change.
  it("lists no commit to a PROGRESS.md, though the item's Plan field names it", () => {
    const r = makeRepo();
    const progress =
      'plan/expense-tracker-epic/features/16-dependency-upgrades/PROGRESS.md';
    nickEdits(
      r,
      '- Plan: `features/16-dependency-upgrades/PLAN.md` §4',
      '- Plan: `features/16-dependency-upgrades/PLAN.md` §4; notes in `features/16-dependency-upgrades/PROGRESS.md`',
      'Name the notes',
    );
    pick(r);
    r.commit(
      r.project,
      progress,
      '# 16 progress\n\nA04 readiness review, round 1\n',
      'A04 reviewed',
    );
    const out = check(r);
    assert.equal(out.ok, true, out.problem);
    assert.deepEqual(out.planFiles, [
      'plan/expense-tracker-epic/features/16-dependency-upgrades/PLAN.md',
    ]);
    assert.deepEqual(out.planFileCommits, []);
    assert.equal(out.blockChanged, false);
  });
});

describe('finish', () => {
  const finish = (r, flags = {}) => {
    const out = tool(r, 'finish', {
      'project-checkout': r.project,
      'stop-file': join(r.auto, 'STOP'),
      ...flags,
    });
    // Whatever a wrap-up does to dev, staging and main stay where a pull request left them.
    for (const branch of RELEASE_BRANCHES) {
      assert.equal(
        r.g(r.project, 'rev-parse', branch),
        r.baseline,
        `finish moved ${branch}`,
      );
    }
    return out;
  };
  const landSomething = (r) => {
    pick(r, { slots: 'app', max: 1 });
    landItem(r, 'app', 'A02');
  };

  it('fast-forwards dev with --merge, and only with it', () => {
    const r = makeRepo();
    landSomething(r);
    const dry = finish(r);
    assert.equal(dry.merged, false);
    assert.equal(dry.ffPossible, true, dry.ffProblem);
    assert.notEqual(r.g(r.project, 'rev-parse', 'dev'), head(r));
    const out = finish(r, { merge: true });
    assert.equal(out.merged, true, out.mergeProblem);
    assert.equal(r.g(r.project, 'rev-parse', 'dev'), head(r));
    assert.equal(readFileSync(join(r.project, 'app.txt'), 'utf8'), 'A02\n');
  });

  for (const branch of RELEASE_BRANCHES) {
    it(`merges nothing while the checkout is on ${branch}`, () => {
      const r = makeRepo();
      landSomething(r);
      r.g(r.project, 'switch', '-q', branch);
      const out = finish(r, { merge: true });
      assert.equal(out.merged, false);
      assert.match(out.mergeProblem, /is not on dev$/);
      assert.equal(r.g(r.project, 'rev-parse', 'dev'), r.baseline);
    });
  }

  // With nothing landed, a wrap-up measures what verify has not seen from where dev and
  // auto/integration last met. Measured from an older branch, Nick's own code on dev would
  // count as unverified and hold the fast-forward back.
  it('fast-forwards dev over status edits alone when a pick merged dev and nothing landed', () => {
    const r = makeRepo();
    r.commit(r.project, 'code.txt', 'x\n', 'Nick codes');
    pick(r, { slots: 'app', max: 1 }); // merges dev, records A02 in progress
    const out = finish(r, { merge: true });
    assert.equal(out.ffPossible, true, out.ffProblem);
    assert.equal(out.merged, true, out.mergeProblem);
    assert.equal(r.g(r.project, 'rev-parse', 'dev'), head(r));
  });

  it('merges a For Nick tidy with Nick’s note beside it, item by item, then fast-forwards dev', () => {
    const r = makeRepo();
    landSomething(r);
    const tidied = readFileSync(join(r.integration, QUEUE_REL), 'utf8');
    r.commit(
      r.integration,
      QUEUE_REL,
      tidied.replace('- A01: an existing line.\n', ''),
      'queue: tidy For Nick after run',
    );
    nickEdits(
      r,
      '- A01: an existing line.\n',
      '- A01: an existing line.\n- A04: a note from dev.\n',
      'Note',
    );
    const out = finish(r, { merge: true });
    assert.equal(out.mergedTrunkPlanEdits, true, out.ffProblem);
    assert.equal(out.merged, true, out.mergeProblem);
    const text = readFileSync(join(r.project, QUEUE_REL), 'utf8');
    assert.doesNotMatch(text, /A01: an existing line/);
    assert.match(text, /- A02: check it on a phone\.?\n/);
    assert.match(text, /- A04: a note from dev\.\n/);
    assert.equal(
      r.g(r.project, 'log', '-1', '--format=%s', 'dev'),
      'Merge dev into auto/integration',
    );
  });

  it('leaves dev where it was and hands Nick a field both sides set', () => {
    const r = makeRepo();
    landSomething(r);
    nickEdits(
      r,
      '- Status: ready\n- Lane: app\n- Plan: `features/16',
      '- Status: blocked: Nick wants it rescoped\n- Lane: app\n- Plan: `features/16',
      'Block A02',
    );
    const before = r.g(r.project, 'rev-parse', 'dev');
    const out = finish(r, { merge: true });
    assert.equal(out.ffPossible, false);
    assert.equal(out.merged, false);
    assert.equal(out.trunkConflict.queue[0].where, 'A02 · Status');
    assert.equal(r.g(r.project, 'rev-parse', 'dev'), before);
    assert.equal(r.g(r.integration, 'status', '--porcelain'), '');
  });

  it("leaves dev alone when the merge would overwrite Nick's uncommitted edit", () => {
    const r = makeRepo();
    landSomething(r);
    r.write(r.project, 'app.txt', 'Nick is mid-edit\n');
    const out = finish(r, { merge: true });
    assert.equal(out.merged, false);
    assert.match(out.mergeProblem, /app\.txt/);
    assert.equal(readFileSync(join(r.project, 'app.txt'), 'utf8'), 'Nick is mid-edit\n');
  });

  it("takes Nick's queue answers and plans from dev, but not what verify reads", () => {
    const r = makeRepo();
    landSomething(r);
    nickEdits(r, 'the fourth scope.', 'answered.', 'Answer A04');
    r.commit(
      r.project,
      'plan/expense-tracker-epic/features/notes.md',
      'x\n',
      'Nick plans',
    );
    const prose = finish(r);
    assert.equal(prose.ffPossible, true, prose.ffProblem);
    assert.equal(prose.mergedTrunkPlanEdits, true);
    r.commit(
      r.project,
      `${VERIFIED_PLAN_DIR}outcome-instruments.md`,
      'x\n',
      'Nick rewords',
    );
    const read = finish(r, { merge: true });
    assert.equal(read.ffPossible, false);
    assert.equal(read.merged, false);
    assert.match(read.ffProblem, /outcome-instruments\.md/);
  });

  it("won't fast-forward dev onto dev's code that a pick merged after the last landing", () => {
    const r = makeRepo();
    landSomething(r);
    r.commit(r.project, 'code.txt', 'x\n', 'Nick codes');
    pick(r, { slots: 'app', max: 0 }); // merges dev, starts nothing
    const out = finish(r, { merge: true });
    assert.equal(out.ffPossible, false);
    assert.equal(out.merged, false);
    assert.match(out.ffProblem, /code\.txt/);
    assert.notEqual(r.g(r.project, 'rev-parse', 'dev'), head(r));
  });

  it("removes the run's marker last, and says whether there was one", () => {
    const r = makeRepo();
    landSomething(r);
    const marker = join(r.auto, 'RUN');
    assert.equal(finish(r, { 'run-file': marker }).runRemoved, false);
    writeFileSync(marker, '{}\n');
    assert.equal(finish(r).runRemoved, false, 'not without --run-file');
    assert.ok(existsSync(marker));
    const out = finish(r, { 'run-file': marker });
    assert.equal(out.ok, true, out.problem);
    assert.equal(out.runRemoved, true);
    assert.equal(existsSync(marker), false);
  });

  it('keeps the stop file when it fails partway, so the run reads as stopped', () => {
    const r = makeRepo();
    landSomething(r);
    nickEdits(
      r,
      '- A01: an existing line.\n',
      '- A01: an existing line, edited.\n',
      'Note',
    );
    writeFileSync(join(r.integration, 'stray.txt'), 'left by an agent\n');
    writeFileSync(join(r.auto, 'STOP'), '');
    const out = tool(r, 'finish', {
      'project-checkout': r.project,
      'stop-file': join(r.auto, 'STOP'),
    });
    assert.match(
      out.problem || out.error || '',
      /uncommitted changes/,
      JSON.stringify(out),
    );
    assert.ok(existsSync(join(r.auto, 'STOP')));
  });

  it("removes the stop file, deletes landed items' wip branches and says what to run after merging", () => {
    const r = makeRepo();
    landSomething(r);
    r.g(r.project, 'branch', 'wip/A01');
    r.g(r.project, 'branch', 'wip/A02-2');
    r.g(r.project, 'branch', 'wip/A03');
    r.g(r.project, 'branch', 'wip/A04');
    pick(r, { slots: 'app-2', max: 1 });
    landItem(r, 'app-2', 'A04', 'package.json', '{}\n');
    writeFileSync(join(r.auto, 'STOP'), '');
    const out = finish(r);
    assert.equal(out.stopRemoved, true);
    assert.equal(existsSync(join(r.auto, 'STOP')), false);
    // A02 and A04 landed on the integration branch: their parked copies go. A01's status names
    // a commit this repo never held, so its branch stays, listed for a person; A03 isn't done.
    assert.deepEqual(out.deletedWip, ['wip/A02-2', 'wip/A04']);
    assert.deepEqual(out.staleWip, ['wip/A01']);
    const left = r.g(
      r.project,
      'for-each-ref',
      '--format=%(refname:short)',
      'refs/heads/wip/',
    );
    assert.deepEqual(left.split('\n').filter(Boolean), ['wip/A01', 'wip/A03']);
    assert.ok(out.postMerge.some((s) => s.startsWith('npm install')));
    assert.equal(out.postMerge.at(-1), 'npm run verify');
    assert.deepEqual(out.counts, { 'done-partial': 1, done: 3, ready: 3, blocked: 1 });
  });
});

// The verify exemption for plan/ holds only while no code reads anything there but
// VERIFIED_PLAN_DIR. This finds every source file that names the plan directory and the
// segment it reads next.
const PLAN_READ = /expense-tracker-epic['"`]?\s*[,/]\s*['"`]?([\w.-]+)/g;
const planReads = (source) => [...source.matchAll(PLAN_READ)].map((m) => m[1]);

describe('the plan/ verify exemption', () => {
  for (const [why, source, reads] of [
    [
      'MISSED: a path built from segments, the parity test’s shape',
      "join(__dirname, ...['..', 'plan', 'expense-tracker-epic', 'features'], 'PLAN.md')",
      ['features'],
    ],
    [
      'MISSED: a plain relative path',
      "readFileSync('../../plan/expense-tracker-epic/QUEUE.md')",
      ['QUEUE.md'],
    ],
    [
      'flagged a read of references/',
      "...['plan', 'expense-tracker-epic', 'references']",
      ['references'],
    ],
  ]) {
    it(why.replace('MISSED: ', 'sees ').replace('flagged ', 'reports '), () => {
      assert.deepEqual(planReads(source), reads, why);
    });
  }

  for (const [why, file, kept] of [
    [
      'MISSED: a constitution.md edit skipped verify while bundle-budget.test.ts pins its figure',
      'plan/expense-tracker-epic/constitution.md',
      true,
    ],
    ['MISSED: a references/ edit skipped verify', `${VERIFIED_PLAN_DIR}x.md`, true],
    [
      'flagged a QUEUE.md edit, prose no test reads',
      'plan/expense-tracker-epic/QUEUE.md',
      false,
    ],
    ['MISSED: an app edit skipped verify', 'apps/mobile/App.tsx', true],
  ]) {
    it(`affectsVerify: ${why}`, () => {
      assert.deepEqual(affectsVerify([file]), kept ? [file] : [], why);
    });
  }

  // Scans P2P's own code, so it is P2P's guard: it moves back there when P2P switches over
  // (PLAN.md phase 3), and P2P's copy runs it until then.
  it(
    'holds: code reads nothing under plan/ but references/ and the verified files',
    { skip: 'P2P-side guard' },
    () => {
      const repo = fileURLToPath(new URL('../../', import.meta.url));
      const files = execFileSync(
        'git',
        ['-C', repo, 'ls-files', 'apps', 'packages', 'infra'],
        {
          encoding: 'utf8',
        },
      )
        .split('\n')
        .filter((f) => /\.(ts|tsx|js|mjs|cjs)$/.test(f))
        // An item that deletes a tracked file leaves it in the index until the runner commits.
        .filter((f) => existsSync(join(repo, f)));
      const reads = files.flatMap((f) => {
        const source = readFileSync(join(repo, f), 'utf8');
        return planReads(source).map((segment) => `${f} → ${segment}`);
      });
      assert.ok(
        reads.length > 0,
        'the scan finds the parity test, so it is looking at real files',
      );
      const verified = [
        'references',
        ...VERIFIED_PLAN_FILES.map((f) => f.replace('plan/expense-tracker-epic/', '')),
      ];
      const outside = reads.filter(
        (r) => !verified.some((v) => v.split('/')[0] === r.split(' → ')[1]),
      );
      assert.deepEqual(
        outside,
        [],
        'code reads plan/ outside references/: narrow affectsVerify',
      );
    },
  );
});

// A137: a slot that changes apps/mobile/fingerprint.production.json lands with the move recorded.
const fingerprint = ({
  ios = 'a'.repeat(40),
  android = 'b'.repeat(40),
  config = 'c1',
  layout = 'l1',
} = {}) => ({
  ios: {
    hash: ios,
    sources: [
      { type: 'contents', id: 'expoConfig', hash: config, reasons: ['expoConfig'] },
      {
        type: 'package',
        filePath: '../../node_modules/expo-updates/package.json',
        hash: 'u1',
      },
    ],
  },
  android: {
    hash: android,
    sources: [
      {
        type: 'package',
        filePath: '../../node_modules/expo-updates/package.json',
        hash: 'u1',
      },
    ],
  },
  binaryOnly: [
    { path: 'native-strings/AppShortcuts/en.strings', sha256: 's1' },
    { path: 'src/widgets/entry-layout.tsx', sha256: layout },
  ],
});
const fpText = (fp, indent = 2) => `${JSON.stringify(fp, null, indent)}\n`;

describe('runtimeMove', () => {
  it('names each moved platform with both hashes and the sources that changed', () => {
    const before = fingerprint();
    const after = fingerprint({ ios: '1'.repeat(40), config: 'c2' });
    after.ios.sources.push({
      type: 'package',
      filePath: '../../node_modules/expo-haptics/package.json',
      hash: 'h1',
    });
    const move = runtimeMove(fpText(before), fpText(after));
    assert.deepEqual(move, {
      platforms: [
        {
          platform: 'ios',
          from: 'a'.repeat(40),
          to: '1'.repeat(40),
          sources: ['expoConfig', '../../node_modules/expo-haptics/package.json'],
        },
      ],
      binaryOnly: [],
    });
    assert.deepEqual(runtimeMoveLines(move), [
      'moves the production runtime: ios aaaaaaaa→11111111 (expoConfig, ../../node_modules/expo-haptics/package.json)',
    ]);
  });

  it('names a removed source', () => {
    const after = fingerprint({ android: '2'.repeat(40) });
    after.android.sources = [];
    assert.deepEqual(runtimeMove(fpText(fingerprint()), fpText(after)).platforms, [
      {
        platform: 'android',
        from: 'b'.repeat(40),
        to: '2'.repeat(40),
        sources: ['../../node_modules/expo-updates/package.json'],
      },
    ]);
  });

  it('records binary-only inputs apart, with no runtime moved', () => {
    const move = runtimeMove(
      fpText(fingerprint()),
      fpText(fingerprint({ layout: 'l2' })),
    );
    assert.deepEqual(move, {
      platforms: [],
      binaryOnly: ['src/widgets/entry-layout.tsx'],
    });
    assert.deepEqual(runtimeMoveLines(move), [
      'changes binary-only native inputs: src/widgets/entry-layout.tsx (reach learners only in the next binary)',
    ]);
  });

  for (const [why, before, after] of [
    ['identical files', fpText(fingerprint()), fpText(fingerprint())],
    [
      'files that differ only in whitespace',
      fpText(fingerprint()),
      fpText(fingerprint(), 0),
    ],
    ['a missing before-file (the item adds it)', null, fpText(fingerprint())],
    ['a missing after-file', fpText(fingerprint()), null],
    ['an unparseable file', '{ "ios": ', fpText(fingerprint())],
  ]) {
    it(`is null for ${why}`, () => {
      assert.equal(runtimeMove(before, after), null);
      assert.deepEqual(runtimeMoveLines(runtimeMove(before, after)), []);
    });
  }

  // P2P's land hook, through the engine's landing: the hook's fields go on the item, its lines
  // under For Nick and back to the runner as landNotes.
  it('lands with a Runtime field and a For Nick line, and returns the move', () => {
    const r = makeRepo();
    pick(r, { slots: 'app,app-2', max: 2 });
    const first = landItem(r, 'app', 'A02', FINGERPRINT_REL, fpText(fingerprint()));
    assert.equal(first.landNotes, undefined, 'adding the file moves nothing');
    const out = landItem(
      r,
      'app-2',
      'A04',
      FINGERPRINT_REL,
      fpText(fingerprint({ ios: '1'.repeat(40), config: 'c2', layout: 'l2' })),
    );
    assert.deepEqual(out.landNotes, [
      'moves the production runtime: ios aaaaaaaa→11111111 (expoConfig)',
      'changes binary-only native inputs: src/widgets/entry-layout.tsx (reach learners only in the next binary)',
    ]);
    const text = readFileSync(join(r.integration, QUEUE_REL), 'utf8');
    const block = itemBlock(text, 'A04');
    assert.match(
      block,
      /- Runtime: moves the production runtime: ios aaaaaaaa→11111111 \(expoConfig\); changes binary-only native inputs: src\/widgets\/entry-layout\.tsx/,
    );
    assert.match(
      text,
      /- A04: moves the production runtime: ios aaaaaaaa→11111111 \(expoConfig\)\n/,
    );
    assert.match(
      text,
      /- A04: changes binary-only native inputs: src\/widgets\/entry-layout\.tsx/,
    );
    assert.doesNotMatch(itemBlock(text, 'A02'), /Runtime/);
  });
});

// A landing that failed for a reason outside the change waits as `land-retry`; the next pick
// puts its parked work back in a slot of its lane, ahead of anything new, to land again.
const RETRY_QUEUE = `# Work queue

## App lane

### A10 · Built, its landing timed out
- Status: land-retry: verify ran past its deadline after 2 resumes
- Lane: app
- Depends on: A99
- Unmet:
  - Android run (environmental): no AVD
- Land as: done-partial: unmet Android run (environmental)
- Partial work: wip/A10

### A11 · Ready
- Status: ready
- Lane: app
- Depends on: —

## Platform lane

### P10 · Platform
- Status: ready
- Lane: platform
- Depends on: —
`;

describe('land retry: the queue', () => {
  it('reads land-retry as its own status, with what it lands as and where its work is', () => {
    const items = byId(parseQueue(RETRY_QUEUE));
    assert.equal(items.A10.status, 'land-retry');
    assert.equal(items.A10.landAs, 'done-partial: unmet Android run (environmental)');
    assert.equal(items.A10.partialWork, 'wip/A10');
    assert.deepEqual(lintQueue(RETRY_QUEUE), []);
  });

  it('hands a land retry to a free slot of its lane before anything ready, whatever it depends on', () => {
    const { assignments } = assignSlots(parseQueue(RETRY_QUEUE), {
      slots: ['app', 'platform'],
    });
    assert.deepEqual(assignments, [
      {
        slot: 'app',
        id: 'A10',
        title: 'Built, its landing timed out',
        lane: 'app',
        resumed: false,
        landRetry: true,
        landAs: 'done-partial: unmet Android run (environmental)',
        retryWhy: 'verify ran past its deadline after 2 resumes',
        partialWork: 'wip/A10',
      },
      {
        slot: 'platform',
        id: 'P10',
        title: 'Platform',
        lane: 'platform',
        resumed: false,
      },
    ]);
  });

  it('leaves a land retry for a clean slot, as it does new work', () => {
    const { assignments } = assignSlots(parseQueue(RETRY_QUEUE), {
      slots: ['app'],
      dirty: ['app'],
    });
    assert.deepEqual(assignments, []);
  });

  it('resumes a retry in progress as a retry, in the slot that holds it', () => {
    const text = RETRY_QUEUE.replace(
      'land-retry: verify ran past its deadline after 2 resumes',
      'in-progress (app-2) landing again',
    );
    const { assignments } = assignSlots(parseQueue(text), { slots: ['app', 'app-2'] });
    assert.deepEqual(
      assignments.map((a) => [a.slot, a.id, a.resumed, Boolean(a.landRetry)]),
      [
        ['app', 'A11', false, false],
        ['app-2', 'A10', true, true],
      ],
    );
  });

  it('removes a field with its sub-bullets and leaves the rest of the entry', () => {
    let text = removeField(RETRY_QUEUE, 'A10', 'Unmet');
    text = removeField(text, 'A10', 'Partial work');
    text = removeField(text, 'A10', 'No such field');
    const block = itemBlock(text, 'A10');
    assert.doesNotMatch(block, /Unmet|no AVD|Partial work/);
    assert.match(block, /- Land as: done-partial/);
    assert.match(itemBlock(text, 'A11'), /- Status: ready/);
  });

  it("drops a retry's own fields as it lands", () => {
    const { text } = applySpec(
      RETRY_QUEUE,
      {
        id: 'A10',
        status: 'done-partial {sha}: unmet Android run (environmental)',
        removeFields: ['Land as', 'Partial work'],
      },
      { sha: 'abc1234' },
    );
    const block = itemBlock(text, 'A10');
    assert.match(block, /- Status: done-partial abc1234: unmet Android run/);
    assert.match(block, /- Unmet:\n {2}- Android run/);
    assert.doesNotMatch(block, /Land as|Partial work/);
  });
});

// Must-fix findings left after the fix rounds, none the owner's: the next pick puts the parked
// work back for one more fix round, with the findings and the commit message the park wrote.
const FIX_QUEUE = RETRY_QUEUE.replace(
  `- Status: land-retry: verify ran past its deadline after 2 resumes
- Lane: app
- Depends on: A99
- Unmet:
  - Android run (environmental): no AVD
- Land as: done-partial: unmet Android run (environmental)
- Partial work: wip/A10`,
  `- Status: fix-retry: 2 must-fix left after 2 fix rounds
- Lane: app
- Depends on: —
- Land as: done
- Left to fix:
  - [must-fix] [a.ts:3] off by one Suggested: use <=
  - [must-fix] [b.ts] missing test Suggested: add one
- Commit message:
  - Do A10
  -
  - - a bullet in the body
- Partial work: wip/A10`,
);

describe('fix retry: the queue', () => {
  it('reads fix-retry with its findings and commit message, line for line', () => {
    const { A10 } = byId(parseQueue(FIX_QUEUE));
    assert.equal(A10.status, 'fix-retry');
    assert.equal(A10.retryWhy, '2 must-fix left after 2 fix rounds');
    assert.deepEqual(A10.mustFixLeft, [
      '[must-fix] [a.ts:3] off by one Suggested: use <=',
      '[must-fix] [b.ts] missing test Suggested: add one',
    ]);
    assert.equal(A10.commitMessage, 'Do A10\n\n- a bullet in the body');
    assert.deepEqual(lintQueue(FIX_QUEUE), []);
  });

  it('keeps a commit message through the field the park writes', () => {
    const message = 'Do A10\n\nWhy it does it.\n- one\n- two';
    const text = setField(FIX_QUEUE, 'A10', 'Commit message', message.split('\n'));
    assert.equal(byId(parseQueue(text)).A10.commitMessage, message);
  });

  it('hands a fix retry to a free slot of its lane before anything ready', () => {
    const { assignments } = assignSlots(parseQueue(FIX_QUEUE), { slots: ['app'] });
    assert.deepEqual(assignments, [
      {
        slot: 'app',
        id: 'A10',
        title: 'Built, its landing timed out',
        lane: 'app',
        resumed: false,
        fixRetry: true,
        landAs: 'done',
        mustFixLeft: [
          '[must-fix] [a.ts:3] off by one Suggested: use <=',
          '[must-fix] [b.ts] missing test Suggested: add one',
        ],
        commitMessage: 'Do A10\n\n- a bullet in the body',
        partialWork: 'wip/A10',
      },
    ]);
  });

  it('resumes a fix retry in progress as a fix retry, findings and all', () => {
    const text = FIX_QUEUE.replace(
      'fix-retry: 2 must-fix left after 2 fix rounds',
      'in-progress (app-2) fixing again',
    );
    const { assignments } = assignSlots(parseQueue(text), { slots: ['app', 'app-2'] });
    const resumed = assignments.find((a) => a.id === 'A10');
    assert.equal(resumed.slot, 'app-2');
    assert.equal(resumed.resumed, true);
    assert.equal(resumed.fixRetry, true);
    assert.equal(resumed.landRetry, undefined);
    assert.equal(resumed.mustFixLeft.length, 2);
  });
});

// The slot as a landing left it: the item committed on an older auto/integration, saved to
// wip/<id> by the park, then the slot reset.
function parkedLanding(r, id, { extra, commit = true } = {}) {
  const dir = r.slot('app');
  r.g(dir, 'merge', '-q', '--ff-only', 'auto/integration');
  if (commit) r.commit(dir, 'app.txt', `${id}\n`, `Do ${id}\n\nQueue item ${id}.`);
  else r.commit(dir, 'app.txt', `${id}\n`, `wip: ${id} (parked)`);
  if (extra) r.commit(dir, 'leftover.txt', 'x\n', `wip: ${id} (parked)`);
  r.g(dir, 'branch', `wip/${id}`);
  r.g(dir, 'reset', '-q', '--hard', 'auto/integration');
  nickEdits(
    r,
    '### A02 · Second item\n- Status: ready',
    `### A02 · Second item\n- Status: land-retry: landing did not go through in 3 attempts\n- Land as: done\n- Partial work: wip/${id}`,
    `${id} waits to land again`,
  );
  // Something else lands meanwhile, so the retry has to rebase.
  r.commit(r.integration, 'other.txt', 'other\n', 'Other\n\nQueue item A99.');
}

describe('land retry: the pick', () => {
  it('puts the parked item commit back in the slot and marks it landing again', () => {
    const r = makeRepo();
    parkedLanding(r, 'A02');
    const out = pick(r, { slots: 'app', max: 1 });
    assert.equal(out.ok, true, out.problem);
    assert.deepEqual(
      out.assignments.map((a) => [a.slot, a.id, a.landRetry, a.landAs, a.partialWork]),
      [['app', 'A02', true, 'done', undefined]],
    );
    assert.equal(
      r.g(r.slot('app'), 'rev-parse', 'HEAD'),
      r.g(r.project, 'rev-parse', 'wip/A02'),
    );
    assert.equal(r.g(r.slot('app'), 'status', '--porcelain'), '');
    assert.equal(
      r.queueAt(r.integration).A02.statusText,
      'in-progress (app) landing again',
    );
    // Its own subject: the item's original "in progress" commit stays plan-changes' anchor.
    assert.equal(subjects(r, 1)[0], 'queue: A02 landing again (app)');
    const rebased = rebase(r, 'app', 'A02');
    assert.equal(rebased.ok, true, rebased.problem);
    assert.equal(rebased.rebased, true);
  });

  it("folds a park's leftover commit into the item commit", () => {
    const r = makeRepo();
    parkedLanding(r, 'A02', { extra: true });
    pick(r, { slots: 'app', max: 1 });
    const ahead = r.g(r.slot('app'), 'log', '--format=%B', 'auto/integration..HEAD');
    assert.equal((ahead.match(/Queue item A02\./g) || []).length, 1);
    assert.doesNotMatch(ahead, /wip: A02/);
    assert.equal(r.g(r.slot('app'), 'show', 'HEAD:leftover.txt'), 'x');
  });

  // /silkie:plan § 4b: a hand-off commits its fix on the wip branch, and the retry takes it.
  it("folds a hand-off's fix on the wip branch into the item commit", () => {
    const r = makeRepo();
    parkedLanding(r, 'A02');
    r.g(r.project, 'checkout', '-q', 'wip/A02');
    r.commit(r.project, 'fix.txt', 'fixed\n', "wip: A02 fixed in Nick's session");
    r.g(r.project, 'checkout', '-q', '-');
    pick(r, { slots: 'app', max: 1 });
    const dir = r.slot('app');
    const ahead = r.g(dir, 'log', '--format=%s', 'auto/integration..HEAD');
    assert.equal(ahead, 'Do A02');
    assert.equal(r.g(dir, 'show', 'HEAD:fix.txt'), 'fixed');
    assert.equal(r.g(dir, 'status', '--porcelain'), '');
  });

  it('gives back uncommitted work parked before it was committed, for prepare-land to commit', () => {
    const r = makeRepo();
    parkedLanding(r, 'A02', { commit: false });
    pick(r, { slots: 'app', max: 1 });
    assert.equal(
      r.g(r.slot('app'), 'rev-list', '--count', 'auto/integration..HEAD'),
      '0',
    );
    assert.match(r.g(r.slot('app'), 'status', '--porcelain'), /app\.txt/);
  });

  it('gives a fix retry its uncommitted work back and marks it fixing again', () => {
    const r = makeRepo();
    parkedLanding(r, 'A02', { commit: false });
    nickEdits(
      r,
      '- Status: land-retry: landing did not go through in 3 attempts',
      '- Status: fix-retry: 1 must-fix left after 2 fix rounds\n- Left to fix:\n  - [must-fix] [a.ts] broken Suggested: fix it',
      'A02 waits for one more fix round',
    );
    const out = pick(r, { slots: 'app', max: 1 });
    assert.equal(out.ok, true, out.problem);
    const [a] = out.assignments;
    assert.deepEqual(
      [a.id, a.fixRetry, a.landRetry, a.mustFixLeft],
      ['A02', true, undefined, ['[must-fix] [a.ts] broken Suggested: fix it']],
    );
    assert.match(r.g(r.slot('app'), 'status', '--porcelain'), /app\.txt/);
    assert.equal(
      r.queueAt(r.integration).A02.statusText,
      'in-progress (app) fixing again',
    );
    assert.equal(subjects(r, 1)[0], 'queue: A02 fixing again (app)');
  });

  it('sends a retry whose work is gone to Nick instead of trying again', () => {
    const r = makeRepo();
    parkedLanding(r, 'A02');
    r.g(r.project, 'branch', '-D', 'wip/A02');
    const out = pick(r, { slots: 'app', max: 1 });
    assert.equal(out.ok, true, out.problem);
    assert.ok(!out.assignments.some((a) => a.id === 'A02'));
    assert.deepEqual(out.landRetryProblems, [
      { id: 'A02', why: 'wip/A02 does not exist' },
    ]);
    assert.match(
      r.queueAt(r.integration).A02.statusText,
      /^needs-review: its retry could not restore its work \(wip\/A02 does not exist\)/,
    );
    assert.equal(r.g(r.slot('app'), 'status', '--porcelain'), '');
  });
});

// P2P's refresh (its config): the production fingerprint, regenerated from apps/mobile.
describe('refresh', () => {
  const FP = FINGERPRINT_REL;
  // Prepare-land's state: the item committed and rebased, with the fingerprint it carried.
  function itemWithFingerprint(r, fp = fingerprint()) {
    const dir = r.slot('app');
    r.g(dir, 'merge', '-q', '--ff-only', 'auto/integration');
    r.write(dir, FP, fpText(fp));
    r.commit(dir, 'app.txt', 'A02\n', 'Do A02\n\nQueue item A02.');
    return r.g(dir, 'rev-parse', 'HEAD');
  }
  // A stand-in for `npm run fingerprint`, run from apps/mobile.
  function writes(r, content, file = 'fingerprint.production.json') {
    const from = join(root, `fp-${++repoCount}.json`);
    writeFileSync(from, content);
    return `cp '${from}' '${file}'`;
  }
  const refresh = (r, command) =>
    tool(r, 'refresh', {
      'slot-dir': r.slot('app'),
      branch: 'auto/app',
      id: 'A02',
      ...(command ? { command } : {}),
    });

  it('folds a regenerated fingerprint into the item commit and reports the runtime it moves', () => {
    const r = makeRepo();
    itemWithFingerprint(r);
    const out = refresh(r, writes(r, fpText(fingerprint({ android: 'd'.repeat(40) }))));
    assert.equal(out.ok, true, out.problem);
    assert.equal(out.refreshed, true);
    assert.match(out.landNotes.join('\n'), /moves the production runtime: android /);
    const dir = r.slot('app');
    assert.equal(r.g(dir, 'status', '--porcelain'), '');
    assert.equal(r.g(dir, 'rev-list', '--count', 'auto/integration..HEAD'), '1');
    assert.match(r.g(dir, 'log', '-1', '--format=%B'), /Queue item A02\./);
    assert.match(r.g(dir, 'show', `HEAD:${FP}`), /d{40}/);
  });

  it('changes nothing when the fingerprint was already current', () => {
    const r = makeRepo();
    const before = itemWithFingerprint(r);
    const out = refresh(r, writes(r, fpText(fingerprint())));
    assert.deepEqual(out, { ok: true, refreshed: false });
    assert.equal(r.g(r.slot('app'), 'rev-parse', 'HEAD'), before);
  });

  it('refuses, and undoes, a command that changed anything else', () => {
    const r = makeRepo();
    const before = itemWithFingerprint(r);
    const out = refresh(r, writes(r, 'stray\n', 'stray.txt'));
    assert.equal(out.ok, false);
    assert.match(out.problem, /besides .*: apps\/mobile\/stray\.txt/);
    assert.equal(r.g(r.slot('app'), 'status', '--porcelain'), '');
    assert.equal(r.g(r.slot('app'), 'rev-parse', 'HEAD'), before);
  });

  it('refuses, and undoes, a command that failed', () => {
    const r = makeRepo();
    itemWithFingerprint(r);
    const out = refresh(r, `${writes(r, 'half\n')} && exit 3`);
    assert.equal(out.ok, false);
    assert.match(out.problem, /the refresh command failed/);
    assert.equal(r.g(r.slot('app'), 'status', '--porcelain'), '');
  });

  it('refuses before the item is committed', () => {
    const r = makeRepo();
    const out = refresh(r, 'true');
    assert.equal(out.ok, false);
    assert.match(out.problem, /HEAD is not the "Queue item A02\." commit/);
  });

  it('skips a checkout with no folder to run the refresh in', () => {
    const r = makeRepo();
    const dir = r.slot('app');
    r.g(dir, 'merge', '-q', '--ff-only', 'auto/integration');
    r.commit(dir, 'app.txt', 'A02\n', 'Do A02\n\nQueue item A02.');
    assert.deepEqual(refresh(r), {
      ok: true,
      refreshed: false,
      skipped: 'no apps/mobile in this checkout',
    });
  });
});

// ============ the opt-in identity keys ============
//
// Each test configures queue-tool with P2P's config plus one key, then puts P2P's back: unset,
// none of them changes a thing (the suites above).
describe('identity keys', () => {
  let hooks;
  before(async () => {
    hooks = await loadHooks(P2P);
  });
  const withConfig = (r, over, fn) => {
    configure({ ...P2P, root: r.project, worktreeRoot: r.auto, ...over }, hooks);
    try {
      return fn();
    } finally {
      configure(P2P, hooks);
    }
  };
  const finishMerge = (r) =>
    tool(r, 'finish', {
      'project-checkout': r.project,
      'stop-file': join(r.auto, 'STOP'),
      merge: true,
    });

  it('commitTrailers keeps only the listed attribution lines', () => {
    const r = makeRepo();
    withConfig(r, { commitTrailers: ['Co-Authored-By'] }, () => {
      const out = pick(r, {
        slots: 'app',
        max: 1,
        trailer: [
          'Co-Authored-By: Test <t@example.com>',
          'Claude-Session: https://x.test/s',
        ],
      });
      assert.equal(out.ok, true, out.problem);
    });
    const body = r.g(r.integration, 'log', '-1', '--format=%B');
    assert.match(body, /Co-Authored-By: Test <t@example.com>/);
    assert.doesNotMatch(body, /Claude-Session/);
  });

  it('gitEnv reaches every git command it runs', () => {
    const r = makeRepo();
    // POSIX form, UTC+14: Git for Windows ignores IANA zone names.
    withConfig(r, { gitEnv: { TZ: 'UTC-14' } }, () => {
      assert.equal(pick(r, { slots: 'app', max: 1 }).ok, true);
    });
    assert.match(r.g(r.integration, 'log', '-1', '--format=%ai'), /\+1400$/);
  });

  it('redactPaths leaves a checkpoint as sent, so its sum matches the record the runner sent', () => {
    const r = makeRepo();
    withConfig(r, { redactPaths: true }, () => {
      pick(r, { slots: 'app', max: 1 });
      const stop = join(r.auto, 'STOP');
      writeFileSync(stop, 'now\n');
      const record = { impl: { summary: `edited ${r.auto}/app/x.js in ${homedir()}` } };
      const out = tool(
        r,
        'checkpoint',
        { auto: r.auto, slot: 'app', 'stop-file': stop },
        { id: 'A02', at: 'review', record },
      );
      assert.equal(out.ok, true, out.problem);
      assert.equal(out.recordHash, specHash(canonicalJson(record)));
    });
  });

  it('redactPaths takes local paths out of what agents write into the queue', () => {
    const r = makeRepo();
    const home = homedir();
    withConfig(r, { redactPaths: true }, () => {
      pick(r, { slots: 'app', max: 1 });
      startItem(r, 'app', 'A02');
      const prepared = rebase(r, 'app', 'A02');
      const spec = {
        ...SPEC('A02'),
        fields: {
          Decisions: [`kept ${r.auto}/app/notes.txt and ${r.project}/app.txt`],
          Summary: `read ${home}/.npmrc`,
          Unverified: [
            `log at /private/tmp/claude-501/${dashed(home)}-dev-site/scratchpad/v.log`,
            `run in ${dashed(r.auto)}-app, not ${dashed(home)}ish`,
          ],
        },
        forOwner: [`look at ${r.auto}/integration`],
      };
      const out = land(r, 'app', prepared.onto, spec);
      assert.equal(out.landed, true, JSON.stringify(out));
    });
    const queue = readFileSync(join(r.integration, QUEUE_REL), 'utf8');
    assert.match(queue, /kept <worktree-root>\/app\/notes\.txt and <project>\/app\.txt/);
    assert.match(queue, /read ~\/\.npmrc/);
    assert.match(queue, /A02: look at <worktree-root>\/integration/);
    assert.match(
      queue,
      /log at \/private\/tmp\/claude-501\/~-dev-site\/scratchpad\/v\.log/,
    );
    assert.ok(queue.includes(`run in <worktree-root>-app, not ${dashed(home)}ish`));
    assert.ok(!queue.includes(r.auto) && !queue.includes(home));
    assert.ok(!queue.includes(`${dashed(home)}-`) && !queue.includes(dashed(r.auto)));
  });

  it('redactPaths reads the commit it is given, which a later fix on the branch does not clear', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    landItem(r, 'app', 'A02', 'notes.txt', `log at ${r.auto}/app/out.log\n`);
    const leaky = r.g(r.integration, 'rev-parse', 'HEAD');
    r.commit(r.integration, 'notes.txt', 'nothing local\n', 'notes: no path');
    withConfig(r, { redactPaths: true }, () => {
      assert.equal(
        trunkGuards(r.integration, 'dev', undefined),
        '',
        'the branch, net, is clean',
      );
      assert.match(
        trunkGuards(r.integration, 'dev', undefined, leaky),
        /names the worktree root/,
      );
    });
  });

  it('redactPaths keeps a local path in the diff or a message off the trunk', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    landItem(r, 'app', 'A02', 'notes.txt', `log at ${r.auto}/app/out.log\n`);
    const out = withConfig(r, { redactPaths: true }, () => finishMerge(r));
    assert.equal(out.merged, false);
    assert.match(out.mergeProblem, /redactPaths: .* names the worktree root/);
    assert.equal(r.g(r.project, 'rev-parse', 'dev'), r.baseline);

    const clean = makeRepo();
    pick(clean, { slots: 'app', max: 1 });
    landItem(clean, 'app', 'A02');
    const ok = withConfig(clean, { redactPaths: true }, () => finishMerge(clean));
    assert.equal(ok.merged, true, ok.mergeProblem);

    const temp = makeRepo();
    pick(temp, { slots: 'app', max: 1 });
    landItem(
      temp,
      'app',
      'A02',
      'notes.txt',
      `log at /tmp/claude-1/${dashed(homedir())}-dev-x/v.log\n`,
    );
    const out2 = withConfig(temp, { redactPaths: true }, () => finishMerge(temp));
    assert.equal(out2.merged, false);
    assert.match(out2.mergeProblem, /names the home folder/);
  });

  it('preMergeCheck runs in the integration worktree, and a failure keeps the trunk', () => {
    const r = makeRepo();
    pick(r, { slots: 'app', max: 1 });
    landItem(r, 'app', 'A02');
    const failed = withConfig(
      r,
      { preMergeCheck: 'test -f app.txt && echo "not today" >&2 && exit 3' },
      () => finishMerge(r),
    );
    assert.equal(failed.merged, false);
    assert.match(failed.mergeProblem, /preMergeCheck .* failed \(3\): not today/);
    assert.equal(r.g(r.project, 'rev-parse', 'dev'), r.baseline);
    const passed = withConfig(r, { preMergeCheck: 'test -f app.txt' }, () =>
      finishMerge(r),
    );
    assert.equal(passed.merged, true, passed.mergeProblem);
  });
});

describe('archive', () => {
  const ARCHIVE = 'plan/expense-tracker-epic/archive/';
  const archive = (r, flags = {}) => {
    const argv = [
      'archive',
      '--repo',
      r.project,
      '--trailer',
      'Co-Authored-By: Test <t@example.com>',
    ];
    for (const [k, v] of Object.entries(flags)) {
      if (v === true) argv.push(`--${k}`);
      else argv.push(`--${k}`, String(v));
    }
    return run(argv);
  };
  const queueText = (r) => readFileSync(join(r.project, QUEUE_REL), 'utf8');
  const statuses = (text) =>
    parseQueue(text).map((i) => [i.id, i.lane, i.status, i.statusText, i.dependsOn]);
  const now = Math.floor(Date.UTC(2026, 10, 28) / 1000);
  const fileFor = `${ARCHIVE}QUEUE-2026-11.md`;

  it('moves landed entries whole and leaves stubs that read as they did', () => {
    const r = makeRepo();
    const before = queueText(r);
    const ids = ['app', 'platform'].map(
      (lane) => run(['next-id', '--repo', r.project, '--lane', lane]).id,
    );
    const result = archive(r, { now });
    assert.equal(result.ok, true, result.problem);
    // Neither status names a commit in this repo, so both read as old hand landings.
    assert.deepEqual(result.moved, ['A01', 'P01']);
    assert.equal(result.file, fileFor);
    const after = queueText(r);
    assert.deepEqual(statuses(after), statuses(before));
    assert.deepEqual(byId(parseQueue(after)).A02.dependsOn, ['A01']);
    assert.deepEqual(lintQueue(after), lintQueue(before));
    assert.deepEqual(
      ['app', 'platform'].map(
        (lane) => run(['next-id', '--repo', r.project, '--lane', lane]).id,
      ),
      ids,
    );
    assert.match(
      after,
      new RegExp(
        `### A01 · First item\\n- Status: done-partial e048de6: unmet \`npx expo-doctor\` passes \\(environmental\\)\\n- Lane: app\\n- Archived: ${fileFor}\\n\\n### A02`,
      ),
    );
    assert.doesNotMatch(after, /Xcode 26\.2/);
    const archived = readFileSync(join(r.project, fileFor), 'utf8');
    assert.equal(itemBlock(archived, 'A01'), itemBlock(before, 'A01'));
    assert.equal(itemBlock(archived, 'P01'), itemBlock(before, 'P01'));
    assert.ok(archived.indexOf('## App lane') < archived.indexOf('### A01'));
    assert.ok(archived.indexOf('## Platform lane') < archived.indexOf('### P01'));
    assert.equal(r.g(r.project, 'status', '--porcelain'), '');
    assert.match(
      r.g(r.project, 'log', '-1', '--format=%B'),
      /^queue: archive 2 landed entries[\s\S]*Queue-Runner: queue-tool/,
    );
    // A second pass finds only stubs.
    assert.deepEqual(archive(r, { now, 'older-than': 0 }).moved, []);
  });

  it('adds to a month file that exists, under its lane sections', () => {
    const r = makeRepo();
    r.commit(
      r.project,
      fileFor,
      '# Archived queue entries, 2026-11\n\n## Platform lane\n\n### P00 · Earlier\n- Status: done abc1234\n',
      'earlier archive',
    );
    assert.equal(archive(r, { now }).ok, true);
    const archived = readFileSync(join(r.project, fileFor), 'utf8');
    assert.equal(archived.match(/^## Platform lane$/gm).length, 1);
    assert.ok(archived.indexOf('### P00') < archived.indexOf('### P01'));
    assert.equal(parseQueue(archived).length, 3);
  });

  it('keeps an entry that landed within afterDays', () => {
    const r = makeRepo();
    const sha = r.g(r.project, 'rev-parse', '--short', 'HEAD');
    const at = Number(r.g(r.project, 'log', '-1', '--format=%ct'));
    r.commit(
      r.project,
      QUEUE_REL,
      queueText(r).replace('- Status: done 4a8e3c9', `- Status: done ${sha}`),
      'P01 landed',
    );
    const young = archive(r, { now: at + 2 * 86400, 'older-than': 3, 'dry-run': true });
    assert.deepEqual([young.moved, young.young], [['A01'], 1]);
    // However the status writes the sha: uppercase, or git's shortest abbreviation.
    // A sha of digits alone has no upper case to write, and committing it again would fail.
    for (const written of [sha.toUpperCase(), sha.slice(0, 4)].filter((w) => w !== sha)) {
      r.commit(
        r.project,
        QUEUE_REL,
        queueText(r).replace(/- Status: done \w+\n/, `- Status: done ${written}\n`),
        `P01 as ${written}`,
      );
      const again = archive(r, { now: at + 2 * 86400, 'older-than': 3, 'dry-run': true });
      assert.deepEqual(again.moved, ['A01'], written);
    }
    assert.deepEqual(
      archive(r, { now: at + 4 * 86400, 'older-than': 3, 'dry-run': true }).moved,
      ['A01', 'P01'],
    );
  });

  it('changes nothing on a dry run', () => {
    const r = makeRepo();
    const before = queueText(r);
    const result = archive(r, { now, 'dry-run': true });
    assert.deepEqual([result.dryRun, result.moved], [true, ['A01', 'P01']]);
    assert.ok(result.bytesAfter < result.bytesBefore);
    assert.equal(queueText(r), before);
    assert.equal(existsSync(join(r.project, ARCHIVE)), false);
  });

  it('refuses while an item is in progress on auto/integration', () => {
    const r = makeRepo();
    r.commit(
      r.integration,
      QUEUE_REL,
      readFileSync(join(r.integration, QUEUE_REL), 'utf8').replace(
        /(### A04[^\n]*\n- Status: )ready/,
        '$1in-progress (app)',
      ),
      'A04 in progress',
    );
    const result = archive(r, { now });
    assert.equal(result.ok, false);
    assert.match(result.problem, /A04 in progress: archive between runs/);
  });

  it("refuses while auto/integration holds commits the trunk hasn't taken", () => {
    const r = makeRepo();
    r.commit(r.integration, 'app.txt', 'v2\n', 'landed on integration');
    assert.match(
      archive(r, { now }).problem,
      /auto\/integration has commits dev hasn't taken/,
    );
  });

  it('puts the queue back when a commit hook refuses the archive', () => {
    const r = makeRepo();
    const before = queueText(r);
    const hooks = join(r.project, '.git/hooks');
    mkdirSync(hooks, { recursive: true });
    writeFileSync(
      join(hooks, 'pre-commit'),
      '#!/bin/sh\necho forbidden entry >&2\nexit 1\n',
      {
        mode: 0o755,
      },
    );
    const result = archive(r, { now });
    assert.equal(result.ok, false);
    assert.match(
      result.problem,
      /the archive commit failed, and the queue is as it was: forbidden entry/,
    );
    assert.equal(queueText(r), before);
    assert.equal(existsSync(join(r.project, fileFor)), false);
    assert.equal(r.g(r.project, 'status', '--porcelain'), '');
  });

  it('commits only the queue and its archive, whatever else is staged', () => {
    const r = makeRepo();
    r.write(r.project, 'app.txt', 'staged by the owner\n');
    r.g(r.project, 'add', 'app.txt');
    assert.equal(archive(r, { now }).ok, true);
    assert.deepEqual(
      r.g(r.project, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort(),
      [fileFor, QUEUE_REL].sort(),
    );
    assert.equal(r.g(r.project, 'diff', '--cached', '--name-only'), 'app.txt');
  });

  it('leaves an entry whose lane the config does not name', () => {
    const r = makeRepo();
    r.commit(
      r.project,
      QUEUE_REL,
      queueText(r).replace('- Lane: platform', '- Lane: Platform'),
      'a typo',
    );
    const result = archive(r, { now });
    assert.deepEqual(result.moved, ['A01']);
    assert.match(
      queueText(r),
      /### P01 · API\n- Status: done 4a8e3c9\n- Lane: Platform\n- Depends on/,
    );
  });

  it('refuses a queue where two items share an id', () => {
    const r = makeRepo();
    r.commit(
      r.project,
      QUEUE_REL,
      queueText(r).replace('### A04 · Fourth item', '### A01 · Reused id'),
      'a reused id',
    );
    const before = queueText(r);
    assert.match(
      archive(r, { now }).problem,
      /two items share an id in .*: A01; renumber one first/,
    );
    assert.equal(queueText(r), before);
  });

  it('refuses over an uncommitted queue edit, and off the trunk', () => {
    const r = makeRepo();
    writeFileSync(join(r.project, QUEUE_REL), `${queueText(r)}\n`);
    assert.match(archive(r, { now }).problem, /uncommitted changes to the queue/);
    r.g(r.project, 'checkout', '-q', '--', QUEUE_REL);
    r.g(r.project, 'checkout', '-q', 'staging');
    assert.match(archive(r, { now }).problem, /archive runs on dev/);
  });
});

describe('an attended project: run attended, commits the owner’s', () => {
  let hooks;
  before(async () => {
    hooks = await loadHooks(P2P);
  });
  const attended = (r, fn, over = {}) => {
    configure(
      {
        ...P2P,
        root: r.project,
        worktreeRoot: r.auto,
        run: 'attended',
        commits: 'owner',
        ...over,
      },
      hooks,
    );
    try {
      return fn();
    } finally {
      configure(P2P, hooks);
    }
  };
  // As /silk runs it: the session's own spec on stdin, with no --spec-len or --spec-hash.
  const inProject = (r, command, spec) =>
    run([command, '--repo', r.project], () => (spec ? JSON.stringify(spec) : ''));
  const state = (r) => ({
    head: r.g(r.project, 'rev-parse', 'HEAD'),
    refs: r.g(r.project, 'for-each-ref', '--format=%(refname) %(objectname)'),
    index: r.g(r.project, 'write-tree'),
  });

  it('reads a queue saved with CRLF line endings as the same items', () => {
    const r = makeRepo();
    const file = join(r.project, QUEUE_REL);
    const lf = inProject(r, 'read');
    writeFileSync(file, readFileSync(file, 'utf8').replace(/\n/g, '\r\n'));
    assert.deepEqual(inProject(r, 'read').items, lf.items);
  });

  it('writes a status into the queue file in place, and commits nothing', () => {
    const r = makeRepo();
    const before = state(r);
    const out = attended(r, () =>
      inProject(r, 'write', {
        id: 'A02',
        status: 'done (uncommitted)',
        fields: { Commit: 'A02 - the second scope' },
        followUps: [
          {
            title: 'A defect found on the way',
            lane: 'app',
            why: 'seen in A02',
            scope: 's',
            doneWhen: 'd',
            dependsOn: [],
          },
        ],
      }),
    );
    assert.equal(out.ok, true, out.problem);
    assert.equal(out.added.length, 1);
    const queue = r.queueAt(r.project);
    assert.equal(queue.A02.statusText, 'done (uncommitted)');
    assert.equal(queue.A02.status, 'done');
    assert.equal(queue[out.added[0]].status, 'needs-plan');
    assert.deepEqual(state(r), before);
    assert.equal(r.g(r.project, 'status', '--porcelain'), `M ${QUEUE_REL}`);
  });

  it('refuses write in a project the runner builds, whose queue is git state', () => {
    const r = makeRepo();
    const out = inProject(r, 'write', { id: 'A02', status: 'done' });
    assert.equal(out.ok, false);
    assert.match(out.problem, /write is for run: 'attended'/);
  });

  it('refuses every command that commits or moves a ref', () => {
    const r = makeRepo();
    attended(r, () => {
      for (const command of ['pick', 'apply', 'park', 'land', 'finish', 'rebase']) {
        const out = tool(r, command, {});
        assert.equal(out.ok, false, command);
        assert.match(out.problem, /this project's commits are its owner's/, command);
      }
      assert.equal(inProject(r, 'read').ok, true);
    });
  });

  it('snapshots the working tree, new files in and the plan folder out, and moves nothing', () => {
    const r = makeRepo();
    const take = () => attended(r, () => inProject(r, 'snapshot'));
    r.write(r.project, 'app.txt', 'v2\n');
    const first = take();
    assert.equal(first.ok, true, first.problem);
    const before = state(r);
    r.write(r.project, 'new.txt', 'new\n');
    r.write(r.project, 'plan/expense-tracker-epic/notes.md', 'a plan note\n');
    const second = take();
    assert.deepEqual(state(r), before);
    assert.equal(
      r.g(r.project, 'diff', '--name-status', first.tree, second.tree),
      'A\tnew.txt',
    );
    assert.equal(r.g(r.project, 'show', `${first.tree}:app.txt`), 'v2');
  });

  // commits: 'items': the session commits each item, and the handoff squashes them.
  const ITEMS = { commits: 'items' };
  const stage = (r, id = 'A02') => run(['stage', '--repo', r.project, '--id', id]);
  const startItem = (r, id = 'A02') => {
    const wrote = inProject(r, 'write', {
      id,
      fields: { Before: inProject(r, 'snapshot').tree },
    });
    assert.equal(wrote.ok, true, wrote.problem);
  };

  it("stages only the item's own change, and leaves an edit of the owner's beside it", () => {
    const r = makeRepo();
    attended(
      r,
      () => {
        r.write(r.project, 'package-lock.json', '{\n  "v": 2\n}\n');
        startItem(r);
        r.write(r.project, 'app.txt', 'v2\n');
        r.write(r.project, 'src/new.ts', 'export const a = 1;\n');
        const out = stage(r);
        assert.equal(out.ok, true, out.problem);
        assert.deepEqual(out.files, ['app.txt', 'src/new.ts']);
        assert.equal(
          r.g(r.project, 'diff', '--cached', '--name-only'),
          'app.txt\nsrc/new.ts',
        );
        r.g(r.project, 'commit', '-q', '-m', 'A02 - the item', '-m', 'Queue item A02.');
        assert.equal(r.g(r.project, 'show', 'HEAD:app.txt'), 'v2');
        assert.equal(
          r.g(
            r.project,
            'status',
            '--porcelain',
            '--',
            'app.txt',
            'src',
            'package-lock.json',
          ),
          'M package-lock.json',
        );
      },
      ITEMS,
    );
  });

  it("stages nothing over staged changes, a secret, or an owner's edit under the item's", () => {
    const r = makeRepo();
    attended(
      r,
      () => {
        r.write(r.project, 'app.txt', 'owner\n');
        startItem(r);
        r.write(r.project, 'app.txt', 'owner\nitem\n');
        const overlap = stage(r);
        assert.equal(overlap.ok, false);
        assert.match(overlap.problem, /doesn't apply to the committed files by itself/);
        assert.equal(r.g(r.project, 'diff', '--cached', '--name-only'), '');
        r.g(r.project, 'add', 'app.txt');
        assert.match(stage(r).problem, /the index holds staged changes \(app\.txt\)/);
        r.g(r.project, 'reset', '-q');
        r.g(r.project, 'checkout', '-q', '--', 'app.txt');
        startItem(r);
        r.write(r.project, 'apps/api/AuthKey_ABC.p8', 'PRIVATE\n');
        assert.match(stage(r).problem, /apps\/api\/AuthKey_ABC\.p8 look like secrets/);
        assert.equal(r.g(r.project, 'diff', '--cached', '--name-only'), '');
      },
      ITEMS,
    );
  });

  it("names the item commits on top, down to the owner's own or one already pushed", () => {
    const r = makeRepo();
    attended(
      r,
      () => {
        const commitItem = (file, id) => {
          r.write(r.project, file, `${id}\n`);
          r.g(r.project, 'add', file);
          r.g(r.project, 'commit', '-q', '-m', `${id} - work`, '-m', `Queue item ${id}.`);
        };
        r.commit(r.project, 'mine.txt', 'mine\n', 'my own change');
        commitItem('a.txt', 'A02');
        commitItem('b.txt', 'A03');
        const out = run(['item-commits', '--repo', r.project]);
        assert.equal(out.ok, true, out.problem);
        assert.deepEqual(
          [
            out.commits.map((c) => c.id),
            out.reset,
            out.stoppedAt.subject,
            out.stoppedAt.why,
          ],
          [['A03', 'A02'], 'HEAD~2', 'my own change', "not an item's commit"],
        );
        assert.equal(out.indexClean, true);
        const bounded = run(['item-commits', '--repo', r.project, '--base', 'HEAD~2']);
        assert.deepEqual([bounded.reset, bounded.stoppedAt], ['HEAD~2', null]);
        const bare = join(r.project, '..', 'remote.git');
        r.g(r.project, 'init', '-q', '--bare', bare);
        r.g(r.project, 'remote', 'add', 'origin', bare);
        r.g(r.project, 'push', '-q', 'origin', 'HEAD~1:refs/heads/dev');
        const pushed = run(['item-commits', '--repo', r.project]);
        assert.deepEqual(
          [pushed.commits.map((c) => c.id), pushed.stoppedAt.why],
          [['A03'], 'already pushed'],
        );
      },
      ITEMS,
    );
  });

  it("keeps the item commands to commits: 'items', and the runner's out of it", () => {
    const r = makeRepo();
    assert.match(stage(r).problem, /stage is for commits: 'items'/);
    attended(r, () => {
      for (const command of ['stage', 'item-commits']) {
        assert.match(inProject(r, command).problem, /commits are its owner's/, command);
      }
    });
    attended(
      r,
      () => {
        for (const command of ['pick', 'apply', 'land', 'finish']) {
          assert.match(
            tool(r, command, {}).problem,
            /commits are its items' alone/,
            command,
          );
        }
      },
      ITEMS,
    );
  });

  it('archives, uncommitted, each entry whose commit the branch holds, and prints any entry', () => {
    const r = makeRepo();
    const file = join(r.project, QUEUE_REL);
    const sha = r.g(r.project, 'rev-parse', '--short', 'HEAD');
    r.write(
      r.project,
      QUEUE_REL,
      readFileSync(file, 'utf8').replace(
        '- Status: done 4a8e3c9',
        `- Status: done ${sha}`,
      ),
    );
    const queued = readFileSync(file, 'utf8');
    const entry = (id) =>
      run(['entry', '--repo', r.project, ...(id ? ['--id', id] : [])]);
    attended(r, () => {
      const before = state(r);
      const out = run(['archive', '--repo', r.project, '--older-than', '0']);
      assert.equal(out.ok, true, out.problem);
      // A01's e048de6 is no commit of this repo's.
      assert.deepEqual(out.moved, ['P01']);
      assert.deepEqual(state(r), before);
      assert.match(itemBlock(readFileSync(file, 'utf8'), 'P01'), /^- Archived: /m);
      assert.deepEqual(entry('P01').entries, [
        { id: 'P01', entry: itemBlock(queued, 'P01'), archived: out.file },
      ]);
      const all = entry().entries;
      assert.deepEqual(
        all.map((e) => e.id),
        parseQueue(queued).map((i) => i.id),
      );
      assert.equal(all.find((e) => e.id === 'A01').entry, itemBlock(queued, 'A01'));
      assert.match(entry('A99').problem, /no item A99/);
    });
  });
});
