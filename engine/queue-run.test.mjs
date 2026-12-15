// The runner under P2P's config (test/fixtures/p2p, the engine's full-featured fixture), through
// the stub harness (test/runner-harness.mjs).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
  copyFileSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

import { P2P } from '../test/p2p-config.mjs';
import {
  blockHash,
  canonicalJson as canonicalJsonOf,
  parseArgs,
  specHash,
  TRUNK,
} from './queue-tool.mjs';

import {
  at,
  compile,
  createHarness,
  doneImpl,
  list,
  parallel,
  pipeline,
  source,
} from '../test/runner-harness.mjs';

// The runner sees P2P's real checkout as its root, as `/run` in P2P would pass it.
const P2P_PROJECT = {
  ...P2P,
  root: '/Users/nick/dev/p2p-expense-tracker',
  tool: '/Users/nick/dev/p2p-expense-tracker/.claude/queue/queue-tool.mjs',
};

const QUEUE = `# Work queue

## Waiting on Nick

(The runner adds blocking questions here.)

## For Nick (non-blocking)

Checks the runner can't do unattended.

## App lane

### A01 · One
- Status: ready
- Lane: app
- Depends on: —

### A02 · Two
- Status: ready
- Lane: app
- Depends on: —

### A03 · Three, after one
- Status: ready
- Lane: app
- Depends on: A01

### A04 · Four
- Status: ready
- Lane: app
- Depends on: —

## Platform lane

### P01 · Platform one
- Status: ready
- Lane: platform
- Depends on: —
`;

const { makeWorld, runWith } = createHarness({ project: P2P_PROJECT, queue: QUEUE });

describe('scheduling', () => {
  it('starts an item in every free slot at once, across lanes', async () => {
    const world = makeWorld({ durations: { A01: 40, A02: 40, P01: 40 } });
    const { queue, result } = await runWith(world);
    assert.equal(
      world.events.find((e) => e.startsWith('assigned:')),
      'assigned:app=A01,app-2=A02,platform=P01',
    );
    assert.equal(world.maxActive, 3);
    for (const id of ['A01', 'A02', 'A03', 'A04', 'P01']) {
      assert.equal(queue[id].statusText, `done sha-${id}`, id);
    }
    assert.equal(result.stoppedBecause, 'no unblocked work left');
  });

  // The completion notice shows a session about the first 8 KB of this. With the outcomes
  // listed second, a long run's notice ended before `merged`, `mergeSteps` and `trunkConflict`.
  it('puts what the launching session acts on ahead of the outcomes, which it counts by result', async () => {
    const world = makeWorld();
    const { result } = await runWith(world, { maxItems: 2 });
    const keys = Object.keys(result);
    assert.equal(keys.at(-1), 'outcomes', keys.join(', '));
    assert.deepEqual(keys.slice(0, 6), [
      'stoppedBecause',
      'stopRequested',
      'merged',
      'mergeSteps',
      'trunkConflict',
      'outcomeCounts',
    ]);
    assert.deepEqual(result.outcomeCounts, { done: 2 });
    assert.equal(result.outcomes.length, 2);
    // Every other field together stays far inside what the notice shows.
    const { outcomes, ...rest } = result;
    assert.ok(JSON.stringify(rest).length < 4000, JSON.stringify(rest).length);
  });

  it('starts a dependent item in the same run as soon as its dependency lands', async () => {
    const world = makeWorld({ durations: { A01: 5, A02: 80 } });
    await runWith(world, { lanes: ['app'] });
    assert.ok(at(world, 'landed:A01') < at(world, 'start:A03'));
    assert.ok(
      at(world, 'start:A03') < at(world, 'landed:A02'),
      'A03 did not wait for A02',
    );
  });

  it('runs one item at a time with one slot, in file order', async () => {
    const world = makeWorld();
    await runWith(world, { lanes: ['app'], slots: { app: 1 } });
    assert.equal(world.maxActive, 1);
    const starts = world.events.filter((e) => e.startsWith('start:'));
    assert.deepEqual(starts, ['start:A01', 'start:A02', 'start:A03', 'start:A04']);
  });

  it('starts no more than maxItems', async () => {
    const world = makeWorld();
    const { result } = await runWith(world, { maxItems: 1 });
    assert.deepEqual(
      world.events.filter((e) => e.startsWith('start:')),
      ['start:A01'],
    );
    assert.equal(result.stoppedBecause, 'maxItems (1) reached');
  });

  it('gives every slot its own worktree, devices and ports, none of them Nick’s', async () => {
    const world = makeWorld({
      text: QUEUE.replace(/Status: ready/g, 'Status: blocked: test'),
    });
    await runWith(world, { slots: { app: 3, platform: 3 } });
    const rows = world.prompts.setup
      .split('\n')
      .filter((l) => /^ {3}- \S+: lane /.test(l));
    assert.equal(rows.length, 6);
    const field = (re) => rows.map((r) => re.exec(r)[1]);
    for (const [name, values] of [
      ['worktrees', field(/worktree (\S+),/)],
      ['devices', field(/devices (\S+),/)],
      ['Metro ports', field(/Metro (\d+),/)],
      ['emulator consoles', field(/console (\d+)$/)],
    ]) {
      assert.equal(
        new Set(values).size,
        values.length,
        `two slots share ${name}: ${values}`,
      );
    }
    assert.ok(!field(/Metro (\d+),/).includes('8081'));
    assert.ok(field(/console (\d+)$/).every((p) => Number(p) % 2 === 0 && p !== '5554'));
  });

  it('has Setup make each slot simulator a 6.9" iPhone 17 Pro Max, replacing one of another type and no other simulator', async () => {
    const world = makeWorld({
      text: QUEUE.replace(/Status: ready/g, 'Status: blocked: test'),
    });
    await runWith(world, { slots: { app: 3, platform: 2 } });
    const step = /^ {3}- iOS simulator [\s\S]*?(?=^ {3}- Android AVD)/m
      .exec(world.prompts.setup)[0]
      .replace(/\s+/g, ' ');
    const max = 'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro-Max';
    assert.ok(step.includes('an iPhone 17 Pro Max (6.9", screenshots 1320×2868)'), step);
    // The replace-if-different rule, in order: keep the right type, delete the rest by UDID,
    // report each replacement, create only when none is left.
    const rule = [
      `Keep one whose \`deviceTypeIdentifier\` is \`${max}\``,
      'a duplicate or one of another type (an older size), you shut down and delete by its UDID',
      '`xcrun simctl shutdown <udid>`, then `xcrun simctl delete <udid>`',
      'listing in repaired "<slot>: replaced simulator <udid> (<its deviceTypeIdentifier>)"',
      `If none of that type is left, \`xcrun simctl create <name> ${max} <newest iOS runtime`,
      'A simulator not named for a slot is never shut down or deleted, whatever its type.',
    ];
    let from = 0;
    for (const part of rule) {
      const at = step.indexOf(part, from);
      assert.ok(at >= 0, `MISSED, or out of order: ${part}`);
      from = at + part.length;
    }
    // Every delete is by UDID, and no simulator but the slot type is named anywhere in Setup.
    for (const [, target] of world.prompts.setup.matchAll(/simctl delete ([^`\s]+)/g)) {
      assert.equal(target, '<udid>');
    }
    const others = world.prompts.setup
      .replaceAll(max, '')
      .replaceAll('iPhone 17 Pro Max', '')
      .match(/iPhone[^\n,."]*|iPad[^\n,."]*|SimDeviceType\S*/g);
    assert.equal(others, null, `Setup names another simulator: ${others}`);
  });

  it('tells every slot and the Setup log what size its simulator is', async () => {
    const udid = '00000001-0000-0000-0000-000000000000';
    const world = makeWorld({
      simulators: [
        {
          slot: 'app',
          udid,
          runtime: 'iOS 27.0',
          deviceType: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro-Max',
        },
      ],
      repaired: [
        'app: replaced simulator 0000AAAA-0000-0000-0000-000000000000 (com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro)',
      ],
    });
    const { logs } = await runWith(world, ONE);
    assert.match(
      world.prompts['implement:A01'],
      new RegExp(
        `iOS simulator "\\S+", an iPhone 17 Pro Max \\(6\\.9", screenshots 1320×2868\\), UDID ${udid}`,
      ),
    );
    assert.ok(
      logs.some((l) =>
        /^Setup ok\. Slot simulators are iPhone 17 Pro Max \(6\.9", screenshots 1320×2868\)\./.test(
          l,
        ),
      ),
      logs.join('\n'),
    );
    assert.ok(logs.includes(`Setup repaired: ${world.repaired[0]}`));
  });

  // A replace Setup failed or skipped leaves the old size under the slot's name.
  for (const [reported, deviceType] of [
    ['a smaller iPhone', 'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro'],
    ['no type', undefined],
  ]) {
    it(`never tells a slot its simulator is 6.9" when Setup reports ${reported}`, async () => {
      const udid = '00000001-0000-0000-0000-000000000000';
      const world = makeWorld({
        simulators: [{ slot: 'app', udid, runtime: 'iOS 27.0', deviceType }],
      });
      const { logs } = await runWith(world, ONE);
      const prompt = world.prompts['implement:A01'];
      assert.match(prompt, new RegExp(`UDID ${udid}`), 'the simulator is still usable');
      assert.doesNotMatch(prompt, /an iPhone 17 Pro Max \(6\.9"/);
      assert.match(prompt, /not the iPhone 17 Pro Max App Store screenshots need/);
      assert.ok(
        logs.some((l) => l.startsWith(`Setup: app's simulator ${udid} is `)),
        logs.join('\n'),
      );
      assert.ok(
        !logs.some((l) => /^Setup ok\. Slot simulators are /.test(l)),
        logs.join('\n'),
      );
    });
  }

  it('builds each slot with its own derived data, after a pod-install guard on its own worktree', async () => {
    const udid = (n) => `0000000${n}-0000-0000-0000-000000000000`;
    // slot → has a simulator from Setup
    const rows = [
      ['app', true],
      ['app-2', true],
      ['app-3', true],
      ['platform', true],
      ['platform-2', false],
    ];
    const world = makeWorld({
      text: `${QUEUE}\n### P02 · Platform two\n- Status: ready\n- Lane: platform\n- Depends on: —\n`,
      simulators: rows
        .filter(([, sim]) => sim)
        .map(([slot], n) => ({ slot, udid: udid(n + 1), runtime: 'iOS 27.0' })),
    });
    await runWith(world, { slots: { app: 3, platform: 2 } });
    const bySlot = {};
    for (const [label, prompt] of Object.entries(world.prompts)) {
      if (!label.startsWith('implement:')) continue;
      const [, dir, slot] = /^WORKTREE: (\S+) \(branch \S+; slot (\S+) /m.exec(prompt);
      bySlot[slot] = { dir, lines: prompt.split('\n') };
    }
    const derived = [];
    for (const [slot, hasSim] of rows) {
      assert.ok(bySlot[slot], `${slot} never got an implement prompt`);
      const { dir, lines } = bySlot[slot];
      const build = lines.findIndex((l) => l.includes('xcodebuild -workspace'));
      const guard = lines.findIndex((l) => l.includes('pod install &&'));
      if (!hasSim) {
        assert.ok(
          !lines.some((l) => l.includes('-derivedDataPath') || l.includes('pod install')),
          `${slot} has no simulator, yet its rules carry a build line`,
        );
        continue;
      }
      assert.notEqual(build, -1, `${slot}: no xcodebuild line`);
      const path = /-derivedDataPath ([^\s`]+)/.exec(lines[build]);
      assert.ok(path, `${slot}: the xcodebuild line has no -derivedDataPath`);
      assert.equal(path[1], `${dir}/apps/mobile/ios/build`, slot);
      assert.ok(!path[1].includes('Library/Developer/Xcode/DerivedData'), slot);
      derived.push(path[1]);
      assert.notEqual(guard, -1, `${slot}: no pod-install guard`);
      assert.ok(guard < build, `${slot}: the pod-install guard comes after the build`);
      assert.ok(lines[guard].includes(`cd ${dir}/apps/mobile/ios `), slot);
      assert.ok(lines[guard].includes(`${dir}/node_modules/.package-lock.json`), slot);
      assert.ok(
        lines.some((l) =>
          l.includes(
            `${dir}/apps/mobile/ios/build/Build/Products/Debug-iphonesimulator/Plan2Prosper.app`,
          ),
        ),
        `${slot}: the rules don't name the built app`,
      );
    }
    assert.equal(derived.length, 4);
    assert.equal(
      new Set(derived).size,
      derived.length,
      `two slots share derived data: ${derived}`,
    );
  });

  // Runs the guard the prompt carries, not a copy of it: swapping the `-nt` operands skips
  // pod install exactly when node_modules is newer, which is the P17 failure itself.
  // Runs P2P's check-cocoapods.ts: it goes with P2P's app-lane environment (PLAN.md phase 1),
  // and P2P's copy runs it until then.
  it(
    'runs pod install when node_modules is newer than the last one, and only then',
    { skip: 'P2P-side guard' },
    async () => {
      const world = makeWorld({
        text: QUEUE.replace(/(### A0\d[^\n]*\n- Status: )ready/g, '$1blocked: test'),
        simulators: [
          {
            slot: 'platform',
            udid: '00000001-0000-0000-0000-000000000000',
            runtime: 'iOS 27.0',
          },
        ],
      });
      await runWith(world, { slots: { app: 1, platform: 1 } });
      const prompt = Object.entries(world.prompts).find(([l]) =>
        l.startsWith('implement:'),
      )[1];
      const [, dir] = /^WORKTREE: (\S+) /m.exec(prompt);
      const [, guard] = /`(cd \S+\/apps\/mobile\/ios && [^`]*pod install[^`]*)`/.exec(
        prompt,
      );
      assert.ok(
        guard.indexOf('timeout ') !== -1 &&
          guard.indexOf('timeout ') < guard.indexOf('pod install'),
        `pod install runs without a timeout: ${guard}`,
      );

      const root = mkdtempSync(join(tmpdir(), 'pod-guard-'));
      try {
        const ios = join(root, 'apps/mobile/ios');
        const bin = join(root, 'bin');
        mkdirSync(ios, { recursive: true });
        mkdirSync(join(root, 'node_modules'));
        mkdirSync(bin);
        const lockfile = join(root, 'node_modules/.package-lock.json');
        const calls = join(root, 'pod-calls');
        writeFileSync(lockfile, '{}');
        // The guard runs the real check script through the worktree's own tsx.
        mkdirSync(join(root, 'apps/mobile/scripts'), { recursive: true });
        copyFileSync(
          fileURLToPath(
            new URL('../../apps/mobile/scripts/check-cocoapods.ts', import.meta.url),
          ),
          join(root, 'apps/mobile/scripts/check-cocoapods.ts'),
        );
        mkdirSync(join(root, 'node_modules/.bin'), { recursive: true });
        symlinkSync(
          fileURLToPath(new URL('../../node_modules/.bin/tsx', import.meta.url)),
          join(root, 'node_modules/.bin/tsx'),
        );
        writeFileSync(
          join(bin, 'pod'),
          `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "\${POD_VERSION:-1.16.2}"; exit 0; fi\necho "$@" >> '${calls}'\nexit "\${POD_EXIT:-0}"\n`,
        );
        chmodSync(join(bin, 'pod'), 0o755);
        const stamp = join(ios, '.pod-install-stamp');
        const podCalls = () =>
          existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').length : 0;
        const run = (env = {}) =>
          spawnSync('/bin/sh', ['-c', guard.split(dir).join(root)], {
            encoding: 'utf8',
            env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...env },
          });
        const ago = (s) => new Date(Date.now() - s * 1000);
        utimesSync(lockfile, ago(100), ago(100));

        let out = run();
        assert.equal(out.status, 0, out.stderr);
        assert.equal(podCalls(), 1, 'no stamp yet, but pod install did not run');
        assert.ok(existsSync(stamp), 'a successful pod install wrote no stamp');

        out = run();
        assert.equal(out.status, 0, out.stderr);
        assert.match(out.stdout, /pods up to date/);
        assert.equal(podCalls(), 1, 'pod install ran again with node_modules unchanged');

        utimesSync(lockfile, ago(-100), ago(-100));
        out = run();
        assert.equal(out.status, 0, out.stderr);
        assert.equal(
          podCalls(),
          2,
          'node_modules is newer than the stamp, yet pod install was skipped',
        );

        rmSync(stamp);
        out = run({ POD_EXIT: '1' });
        assert.notEqual(out.status, 0, 'a failed pod install reported success');
        assert.equal(podCalls(), 3);
        assert.ok(
          !existsSync(stamp),
          'a failed pod install wrote the stamp, so the next build skips it',
        );

        out = run({ POD_VERSION: '1.15.2' });
        assert.notEqual(out.status, 0, 'a too-old pod reported success');
        assert.match(out.stderr, /1\.15\.2/);
        assert.equal(podCalls(), 3, 'pod install ran with CocoaPods 1.15.2');
        assert.ok(!existsSync(stamp), 'a too-old pod wrote the stamp');
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
});

describe('a fast stop', () => {
  const ONE_APP = { lanes: ['app'], slots: { app: 1 }, maxItems: 1 };
  const FAST = /^stop requested \(\/silkie:stop\): items in flight stopped/;
  const finding = {
    severity: 'must-fix',
    file: 'a.ts',
    line: '3',
    description: 'off by one',
    suggestion: 'use <=',
    evidence: 'saw it',
    ownerDecides: false,
  };
  const reviewed = { issues: [finding], summary: '', confidence: 'needs-work' };
  const gateWith = (issues) => ({
    issues,
    summary: '',
    confidence: issues.length ? 'needs-work' : 'ship-it',
    verifyPassed: true,
  });
  const reported = {
    ...doneImpl('A01'),
    decisionsMade: ['kept the old route'],
    followUps: [{ title: 'Tidy the router', why: 'out of scope', lane: 'app' }],
  };
  const inProgress = (world) =>
    (world.text = world.text.replace(
      /(### A01 · One\n- Status: )ready/,
      '$1in-progress (app)',
    ));
  const nextRun = async (world, changes = {}) => {
    Object.assign(world, {
      events: [],
      prompts: {},
      stopNow: false,
      stopAfter: {},
      ...changes,
    });
    return runWith(world, ONE_APP);
  };
  const ran = (world, re) => world.events.some((e) => re.test(e));

  it('stops an implemented item before review, recording its report, and resumes at review', async () => {
    const world = makeWorld({
      implement: { A01: reported },
      stopAfter: { 'implement:A01': true },
    });
    const { result, queue, logs } = await runWith(world, ONE_APP);
    assert.match(result.stoppedBecause, FAST);
    assert.equal(result.stopRequested, true);
    assert.equal(queue.A01.statusText, 'in-progress (app)', "still its slot's");
    assert.ok(!ran(world, /^review:/), world.events.join(' '));
    assert.ok(world.events.includes('wrap-up'), 'wrap-up still runs');
    const out = result.outcomes.find((o) => o.id === 'A01');
    assert.equal(out.result, 'stopped');
    assert.equal(out.at, 'review');
    assert.equal(result.outcomeCounts.stopped, 1);
    const cp = world.checkpoints.A01;
    assert.equal(cp.at, 'review');
    assert.equal(cp.slot, 'app');
    assert.deepEqual(cp.record.impl.decisionsMade, ['kept the old route']);
    assert.match(logs.join('\n'), /A01: stopped before review; recorded in/);

    const again = await nextRun(world);
    assert.ok(
      !ran(world, /^start:A01/),
      `not implemented again: ${world.events.join(' ')}`,
    );
    assert.ok(ran(world, /^review:A01/), 'reviewed');
    assert.equal(again.queue.A01.status, 'done');
    assert.match(
      readItem(world, 'A01'),
      /kept the old route/,
      'its decisions land with it',
    );
    assert.match(world.text, /Tidy the router/, 'and its follow-up');
    assert.match(again.logs.join('\n'), /A01: resuming at review, where a stop left it/);
  });

  it("stops between fix rounds with the gate's findings, and resumes at that round", async () => {
    const world = makeWorld({
      review: { A01: reviewed },
      gates: { 'gate:A01:r1': gateWith([{ ...finding, description: 'still off' }]) },
      stopAfter: { 'verify:A01:gate:a.ts': true },
    });
    const { queue } = await runWith(world, ONE_APP);
    assert.equal(queue.A01.statusText, 'in-progress (app)');
    assert.ok(world.events.includes('fix:A01:r1'));
    assert.ok(!world.events.includes('fix:A01:r2'), world.events.join(' '));
    const cp = world.checkpoints.A01;
    assert.equal(cp.at, 'fix');
    assert.equal(cp.record.round, 2);
    assert.deepEqual(
      cp.record.review.confirmed.map((v) => v.finding.description),
      ['still off'],
    );

    const again = await nextRun(world, { gates: {} });
    assert.ok(!ran(world, /^(start|review):A01/), world.events.join(' '));
    assert.ok(world.events.includes('fix:A01:r2'), 'the second round, not the first');
    assert.ok(!world.events.includes('fix:A01:r1'));
    assert.match(world.prompts['fix:A01:r2'], /still off/);
    assert.equal(again.queue.A01.status, 'done');
  });

  it('lands an item whose landing verify passes after the stop', async () => {
    const world = makeWorld({ stopAfter: { 'prepare-land:A01': true } });
    const { queue, result } = await runWith(world, { lanes: ['app'], slots: { app: 1 } });
    assert.equal(queue.A01.status, 'done');
    assert.ok(!world.checkpoints.A01);
    assert.match(result.stoppedBecause, FAST, 'the next pick met it');
    assert.ok(!ran(world, /^start:A0[2-4]/), world.events.join(' '));
  });

  it('stops before another landing attempt, and resumes with the conflict it resolved', async () => {
    const world = makeWorld({
      prep: { A01: [{ ready: false, conflictFiles: ['a.ts'] }] },
      stopAfter: { 'gate:A01:conflict': true },
    });
    await runWith(world, ONE_APP);
    const cp = world.checkpoints.A01;
    assert.equal(cp.at, 'land', world.events.join(' '));
    assert.deepEqual(cp.record.resolved.files, ['a.ts']);
    assert.equal(world.prepAttempts.A01, 1);

    const again = await nextRun(world, { prep: {} });
    assert.ok(!ran(world, /^(start|review|resolve):A01/), world.events.join(' '));
    assert.equal(again.queue.A01.status, 'done');
    assert.match(readItem(world, 'A01'), /resolved a rebase conflict .* in a\.ts/);
  });

  it("stops between implement rounds, and continues next run with the last round's report", async () => {
    const world = makeWorld({
      implement: {
        A01: { ...reported, status: 'continue', verifyPassed: false },
      },
      stopAfter: { 'implement:A01': true },
    });
    const { queue, result } = await runWith(world, ONE_APP);
    assert.equal(queue.A01.statusText, 'in-progress (app)');
    assert.ok(!world.events.includes('implement:A01:r2'), world.events.join(' '));
    assert.equal(result.outcomes[0].result, 'stopped');
    assert.equal(result.outcomes[0].at, 'implement');
    assert.match(result.outcomes[0].checkpoint, /checkpoints\/A01\.json$/);
    assert.equal(world.checkpoints.A01.at, 'implement');

    const again = await nextRun(world, { implement: {} });
    const prompt = world.prompts['implement:A01'];
    assert.match(prompt, /An earlier run stopped this item between implement rounds/);
    assert.match(prompt, /kept the old route/);
    assert.match(
      again.logs.join('\n'),
      /continuing its implementer, given the report a stop left/,
    );
    assert.equal(again.queue.A01.status, 'done');
  });

  it('resumes a checkpoint whose implementer left out followUps, which is none', async () => {
    const { followUps, ...noFollowUps } = reported;
    const world = makeWorld({
      implement: { A01: noFollowUps },
      stopAfter: { 'implement:A01': true },
    });
    await runWith(world, ONE_APP);
    assert.deepEqual(world.checkpoints.A01.record.impl.followUps, []);
    // As a hand-made or older checkpoint might hold it: lists left out are none.
    delete world.checkpoints.A01.record.impl.followUps;
    delete world.checkpoints.A01.record.impl.decisionsMade;
    const again = await nextRun(world);
    assert.ok(!ran(world, /^start:A01/), world.events.join(' '));
    assert.equal(again.queue.A01.status, 'done');
  });

  const withVerdict = [{ finding, verdict: { real: true, fixIsSound: true } }];
  for (const [what, at, record] of [
    [
      'a report that is not one',
      'review',
      { impl: { ...reported, decisionsMade: 'kept it' } },
    ],
    ['a report that is a list', 'review', { impl: [] }],
    [
      'a fix round past the last',
      'fix',
      { impl: reported, review: { confirmed: withVerdict, unverified: [] }, round: 3 },
    ],
    [
      'a fix round that is not a number',
      'fix',
      { impl: reported, review: { confirmed: withVerdict, unverified: [] }, round: '1' },
    ],
    [
      'a fix round with nothing to fix',
      'fix',
      { impl: reported, review: { confirmed: [], unverified: [] }, round: 1 },
    ],
    [
      'a review with no unverified list',
      'land',
      { impl: reported, review: { confirmed: [] } },
    ],
    [
      'a fix round out of range',
      'fix',
      { impl: reported, review: { confirmed: withVerdict, unverified: [] }, round: 0 },
    ],
    [
      'a finding with no verdict',
      'fix',
      { impl: reported, review: { confirmed: [{ finding }], unverified: [] }, round: 1 },
    ],
    ['a fix round with no review', 'fix', { impl: reported, round: 1 }],
  ]) {
    it(`continues the implementer from a checkpoint with ${what}`, async () => {
      const world = makeWorld();
      inProgress(world);
      world.checkpoints.A01 = { at, record };
      const { logs } = await runWith(world, ONE_APP);
      assert.ok(ran(world, /^start:A01/), world.events.join(' '));
      assert.match(
        logs.join('\n'),
        new RegExp(`out of date \\(its record is incomplete for ${at}\\)`),
      );
    });
  }

  it('keeps what nobody could verify across a resume at a fix round and at landing', async () => {
    for (const at of ['fix', 'land']) {
      const world = makeWorld();
      inProgress(world);
      world.checkpoints.A01 = {
        at,
        record: {
          impl: reported,
          review: {
            confirmed:
              at === 'fix'
                ? [{ finding, verdict: { real: true, fixIsSound: true } }]
                : [],
            unverified: ['the iOS build on a device'],
          },
          ...(at === 'fix' ? { round: 1 } : {}),
        },
      };
      const { queue } = await runWith(world, ONE_APP);
      assert.equal(queue.A01.status, 'done', at);
      assert.match(readItem(world, 'A01'), /the iOS build on a device/, at);
    }
  });

  it("records the fix round's unverified notes in the checkpoint", async () => {
    const world = makeWorld({
      review: { A01: { ...reviewed, unverified: ['the iOS build on a device'] } },
    });
    world.agent = ((inner) => async (prompt, opts) => {
      const answer = await inner(prompt, opts);
      if (opts.label.startsWith('verify:A01:')) world.stopNow = true;
      return answer;
    })(world.agent);
    await runWith(world, ONE_APP);
    const cp = world.checkpoints.A01;
    assert.equal(cp.at, 'fix', world.events.join(' '));
    assert.deepEqual(cp.record.review.unverified, ['the iOS build on a device']);
  });

  it('does not stop on a stop-check relay that says so wrongly', async () => {
    const world = makeWorld({ stopCheckSays: { ok: true, stop: true, now: true } });
    const { queue, result } = await runWith(world, { lanes: ['app'], slots: { app: 1 } });
    assert.equal(queue.A01.status, 'done');
    assert.equal(queue.A02.status, 'done', 'the run goes on');
    assert.equal(result.stopRequested, false);
    assert.ok(!Object.keys(world.checkpoints).length);
  });

  it('lets a drain take back a fast stop for items not yet stopped', async () => {
    // The pick that starts A02 meets the fast stop; A01's next boundary then meets the drain.
    const world = makeWorld({
      durations: { A01: 60, A02: 5 },
      stopAfter: { 'implement:A02': true },
    });
    world.agent = ((inner) => async (prompt, opts) => {
      const answer = await inner(prompt, opts);
      if (opts.label === 'checkpoint:A02:review') {
        world.stopNow = false;
        world.stop = true; // the owner's /silkie:stop drain
      }
      return answer;
    })(world.agent);
    const { queue, result, logs } = await runWith(world, {
      lanes: ['app'],
      slots: { app: 2 },
    });
    assert.equal(world.checkpoints.A02.at, 'review');
    assert.equal(queue.A01.status, 'done', `A01 finishes: ${world.events.join(' ')}`);
    assert.match(logs.join('\n'), /Stop requested \(drain\) in place of the fast stop/);
    assert.equal(result.stoppedBecause, 'stop requested (/silkie:stop drain)');
    assert.deepEqual(
      world.calls.map((c) => c.label).filter((l) => l.startsWith('checkpoint:A01')),
      ['checkpoint:A01:review'],
      'once the drain is known, no more checkpoints are tried',
    );
  });

  it('goes on when a pick wrongly relays a fast stop, and keeps picking', async () => {
    const slip = { ok: true, stop: true, stopNow: true, assignments: [], assigned: 0 };
    const world = makeWorld({
      durations: { A01: 5, A02: 60 },
      pickResults: [undefined, slip],
    });
    const { queue, result } = await runWith(world, { lanes: ['app'], slots: { app: 2 } });
    assert.ok(
      world.calls.some((c) => c.label === 'checkpoint:A02:review'),
      'it tried',
    );
    for (const id of ['A01', 'A02', 'A03', 'A04']) {
      assert.equal(queue[id].status, 'done', `${id}: ${world.events.join(' ')}`);
    }
    assert.equal(result.stopRequested, false);
  });

  it('tells a continuation why an implement-round checkpoint is out of date', async () => {
    const world = makeWorld();
    inProgress(world);
    world.checkpoints.A01 = {
      at: 'implement',
      current: false,
      why: "the item's entry in QUEUE.md changed since",
      record: { impl: reported },
    };
    await runWith(world, ONE_APP);
    assert.match(
      world.prompts['implement:A01'],
      /between implement rounds\. It can't go on from there \(the item's entry in QUEUE\.md changed since\)/,
    );
  });

  it('names no checkpoint file to read when no read reached the tool', async () => {
    const world = makeWorld({ resumePoints: { A01: [null, null] } });
    inProgress(world);
    const { logs } = await runWith(world, ONE_APP);
    assert.doesNotMatch(world.prompts['implement:A01'], /could not be read back here/);
    assert.match(
      logs.join('\n'),
      /its checkpoint could not be read; continuing the implementer/,
    );
  });

  it('tells the implementer where a checkpoint is that never came back intact', async () => {
    const garbled = {
      ok: true,
      found: true,
      at: 'review',
      current: true,
      record: { impl: reported },
      recordHash: 'nope',
    };
    const world = makeWorld({ resumePoints: { A01: [garbled, garbled] } });
    inProgress(world);
    await runWith(world, ONE_APP);
    assert.match(
      world.prompts['implement:A01'],
      /recorded its progress in \/[^ ]*\/checkpoints\/A01\.used\.json, which could not be read back here/,
    );
  });

  it('turns a drain into a fast stop when /silkie:stop follows it', async () => {
    // A01 lands while A02 builds, and the pick after it meets the drain; then the fast stop.
    const world = makeWorld({
      durations: { A01: 5, A02: 80 },
      onStart: (id, w) => {
        if (id === 'A01') w.stop = true;
      },
      stopAfter: { 'implement:A02': true },
    });
    const { result, logs } = await runWith(world, { lanes: ['app'], slots: { app: 2 } });
    assert.match(logs.join('\n'), /Stop requested \(drain\)/, 'the drain came first');
    assert.equal(world.checkpoints.A02.at, 'review');
    assert.match(result.stoppedBecause, FAST);
  });

  it('goes on when the relay says a checkpoint was written that the tool did not confirm', async () => {
    const world = makeWorld({
      stopAfter: { 'implement:A01': true },
      checkpointRelay: { recordHash: 'not-what-was-sent' },
    });
    const { queue, logs } = await runWith(world, ONE_APP);
    assert.equal(queue.A01.status, 'done', 'nothing lost to the stop');
    assert.match(logs.join('\n'), /did not confirm the record it wrote\); it goes on/);
    assert.ok(
      world.events.includes('retired:A01'),
      'what it may have written is retired',
    );
  });

  it('retires a checkpoint whose agent died, which the tool may have written', async () => {
    const world = makeWorld({
      stopAfter: { 'implement:A01': true },
      dies: { 'checkpoint:A01:review': 1 },
    });
    const { queue } = await runWith(world, ONE_APP);
    assert.ok(world.events.includes('retired:A01'), world.events.join(' '));
    assert.equal(
      queue.A01.statusText,
      'in-progress (app)',
      'stopped at the next boundary',
    );
    assert.equal(world.checkpoints.A01.at, 'land', 'the next boundary records it');
  });

  it('goes on when its checkpoint cannot be written', async () => {
    const world = makeWorld({
      stopAfter: { 'implement:A01': true },
      checkpointFails: 'disk full',
    });
    const { queue, logs } = await runWith(world, ONE_APP);
    assert.equal(queue.A01.status, 'done', 'nothing lost to the stop');
    assert.match(
      logs.join('\n'),
      /could not record its progress \(disk full\); it goes on/,
    );
    assert.ok(
      !world.events.includes('retired:A01'),
      'a refused write left nothing to retire',
    );
  });

  it('continues the implementer, with the earlier report, from a checkpoint out of date', async () => {
    const world = makeWorld();
    inProgress(world);
    world.checkpoints.A01 = {
      at: 'fix',
      current: false,
      why: "the item's entry in QUEUE.md changed since",
      record: { impl: reported, review: { confirmed: [], unverified: [] }, round: 1 },
    };
    // Its first round goes on to a second: that one has the earlier report too.
    world.implement.A01 = { ...doneImpl('A01'), status: 'continue', verifyPassed: false };
    world.onStart = (id, w) => {
      if (w.events.includes('implement:A01:r2')) w.implement.A01 = doneImpl('A01');
    };
    const { queue, logs } = await runWith(world, ONE_APP);
    assert.match(world.prompts['implement:A01:r2'], /kept the old route/);
    const prompt = world.prompts['implement:A01'];
    assert.match(
      prompt,
      /An earlier run stopped this item after its implementer finished, before a fix round/,
    );
    assert.match(prompt, /entry in QUEUE\.md changed since/);
    assert.match(prompt, /kept the old route/);
    assert.match(logs.join('\n'), /checkpoint \(before a fix round\) is out of date/);
    assert.equal(queue.A01.status, 'done');
  });

  it('reads a checkpoint again when the relay changes it, and continues the implementer if it never comes back intact', async () => {
    const good = {
      ok: true,
      found: true,
      at: 'review',
      current: true,
      record: { impl: reported },
    };
    const sum = (p) => ({ ...p, recordHash: specHash(canonicalJsonOf(p.record)) });
    const garbled = { ...sum(good), record: { impl: { ...reported, followUps: [] } } };

    const healed = makeWorld({ resumePoints: { A01: [garbled, sum(good)] } });
    inProgress(healed);
    await runWith(healed, ONE_APP);
    assert.ok(healed.events.includes('resume-point:A01:again'));
    assert.ok(!ran(healed, /^start:A01/), 'resumed at review');

    const lost = makeWorld({ resumePoints: { A01: [garbled, garbled] } });
    inProgress(lost);
    const { logs } = await runWith(lost, ONE_APP);
    assert.ok(ran(lost, /^start:A01/), 'the implementer goes on from the worktree');
    assert.match(
      logs.join('\n'),
      /could not be read back intact; continuing the implementer, told to read it/,
    );
  });

  it('does not resume a retry anywhere but at its landing', async () => {
    const world = makeWorld();
    world.text = world.text.replace(
      /(### A01 · One\n- Status: )ready/,
      '$1in-progress (app) landing again\n- Land as: done',
    );
    world.checkpoints.A01 = { at: 'review', record: { impl: reported } };
    const { queue, logs } = await runWith(world, ONE_APP);
    assert.ok(!ran(world, /^(start|review):A01/), world.events.join(' '));
    assert.doesNotMatch(logs.join('\n'), /resuming at|out of date/);
    assert.equal(queue.A01.status, 'done');
  });
});

describe('the pick race', () => {
  it('picks for a slot that frees while another pick waits on the lock', async () => {
    const text = `${QUEUE}\n### P02 · Platform two, after one\n- Status: ready\n- Lane: platform\n- Depends on: P01\n`;
    // A01's land holds the lock while P01's land queues behind it; both finish back to back.
    const world = makeWorld({
      text: text.replace(/(### A0[2-4][^\n]*\n- Status: )ready/g, '$1blocked: test'),
      durations: { A01: 10, P01: 12 },
      labelDelay: { 'land:A01': 30 },
    });
    const { queue, result } = await runWith(world, { slots: { app: 1, platform: 1 } });
    assert.equal(queue.P02.status, 'done', `P02 never ran: ${world.events.join(' ')}`);
    assert.equal(result.stoppedBecause, 'no unblocked work left');
  });
});

describe('stopping', () => {
  it('drains on a stop request: items in flight land, nothing new starts', async () => {
    const world = makeWorld({
      durations: { A01: 10, A02: 30 },
      onStart: (id, w) => {
        if (id === 'A01') w.stop = true;
      },
    });
    const { result, queue } = await runWith(world, { lanes: ['app'] });
    assert.equal(queue.A01.status, 'done');
    assert.equal(queue.A02.status, 'done');
    assert.ok(!world.events.includes('start:A03') && !world.events.includes('start:A04'));
    assert.equal(result.stoppedBecause, 'stop requested (/silkie:stop drain)');
    assert.ok(world.events.includes('wrap-up'), 'wrap-up still runs');
    assert.ok(
      !world.events.some((e) => e.startsWith('checkpoint:')),
      'a drain records no checkpoint',
    );
  });

  it('stops starting work when a status write fails, so nothing builds on a wrong queue', async () => {
    const world = makeWorld({
      implement: {
        A01: {
          ...doneImpl('A01'),
          status: 'blocked',
          questions: [{ question: 'q?', unblocks: 'u', proposal: 'p' }],
        },
      },
      park: { A01: 'queue-fails' },
    });
    const { result } = await runWith(world, { lanes: ['app'], slots: { app: 1 } });
    assert.match(result.stoppedBecause, /queue write for A01 failed/);
    assert.ok(!world.events.includes('start:A02'));
  });

  it('treats a pick that did not run as a stop, not an empty queue', async () => {
    const world = makeWorld({ pickResults: [null] });
    const { result } = await runWith(world);
    assert.match(result.stoppedBecause, /a pick did not run/);
    assert.ok(!world.events.some((e) => e.startsWith('start:')));
  });
});

describe('landing', () => {
  it('prepares again when auto/integration moved under the item', async () => {
    const world = makeWorld({
      land: { A01: [{ moved: true, why: 'other code landed' }] },
    });
    const { queue } = await runWith(world, {
      lanes: ['app'],
      slots: { app: 1 },
      maxItems: 1,
    });
    assert.ok(at(world, 'prepare-land:A01:r2') > at(world, 'land:A01'));
    assert.equal(queue.A01.statusText, 'done sha-A01');
  });

  it('parks after the last attempt rather than retrying forever, to land in the next run', async () => {
    const moved = { moved: true, why: 'busy' };
    const world = makeWorld({ land: { A01: [moved, moved, moved] } });
    const { queue } = await runWith(world, {
      lanes: ['app'],
      slots: { app: 1 },
      maxItems: 1,
    });
    assert.equal(world.landAttempts.A01, 3);
    assert.equal(
      queue.A01.statusText,
      'land-retry: landing did not go through in 3 attempts',
    );
    assert.match(readItem(world, 'A01'), /- Partial work: wip\/A01/);
    assert.match(readItem(world, 'A01'), /- Land as: done/);
  });

  it('parks an item whose plan changed between the check and the land', async () => {
    const world = makeWorld({
      land: { A01: [{ planChanged: true, moved: false, why: 'Rescope A01' }] },
    });
    const { queue } = await runWith(world, {
      lanes: ['app'],
      slots: { app: 1 },
      maxItems: 1,
    });
    assert.match(
      queue.A01.statusText,
      /^needs-review: plan changed on dev mid-run \(Rescope A01\)/,
    );
    assert.ok(!world.events.includes('landed:A01'));
  });

  it('stops starting work when an item lands but its status edit fails', async () => {
    const world = makeWorld({ land: { A01: [{ queueProblem: 'disk full' }] } });
    const { result } = await runWith(world, { lanes: ['app'], slots: { app: 1 } });
    assert.ok(world.events.includes('landed:A01'));
    assert.match(result.stoppedBecause, /queue write for A01 failed/);
    assert.ok(!world.events.includes('start:A02'));
  });

  it('has queue-tool run the landing verify, and gives land no verify claim of its own', async () => {
    const world = makeWorld({ prep: { A01: { verifyRan: true, verifyPassed: true } } });
    await runWith(world, { lanes: ['app'], slots: { app: 1 }, maxItems: 1 });
    assert.match(
      world.prompts['prepare-land:A01'],
      /queue-tool\.mjs' verify --project '[^']+' --repo '[^']+' --slot-dir '[^']+' --branch 'auto\/app'/,
    );
    assert.doesNotMatch(world.prompts['land:A01'], /--verify-passed|"Verified"/);
    assert.doesNotMatch(world.prompts['prepare-land:A01'], /sha in place of <onto>/);
  });

  it('parks for review, without preparing again, when land finds no passing verify', async () => {
    const world = makeWorld({
      land: {
        A01: [
          {
            ok: false,
            unverified: true,
            problem: 'no passing `queue-tool verify` record',
          },
        ],
      },
    });
    await runWith(world, { lanes: ['app'], slots: { app: 1 }, maxItems: 1 });
    assert.ok(world.events.includes('parked:A01'));
    assert.equal(world.prompts['prepare-land:A01:r2'], undefined);
  });

  it('parks rather than lands when prepare-land skipped the full verify', async () => {
    const world = makeWorld({
      prep: { A01: { verifyRan: false, verifyPassed: undefined } },
    });
    await runWith(world, { lanes: ['app'], slots: { app: 1 }, maxItems: 1 });
    assert.equal(world.prompts['land:A01'], undefined);
    assert.ok(world.events.includes('parked:A01'));
    assert.ok(!world.events.includes('landed:A01'));
  });

  it('records the outcome in the same step that lands it', async () => {
    const world = makeWorld({
      implement: {
        A01: {
          ...doneImpl('A01'),
          decisionsMade: ['named it x'],
          forOwner: ['try it on a phone'],
          unmetCriteria: [
            { criterion: 'Android run', cause: 'environmental', evidence: 'no AVD' },
          ],
        },
      },
    });
    const { queue } = await runWith(world, {
      lanes: ['app'],
      slots: { app: 1 },
      maxItems: 1,
    });
    assert.equal(
      queue.A01.statusText,
      'done-partial sha-A01: unmet Android run (environmental)',
    );
    const block = readItem(world, 'A01');
    assert.match(block, /- Decisions:\n {2}- named it x/);
    assert.match(block, /- Unmet:\n {2}- Android run \(environmental\): no AVD/);
    assert.match(world.text, /- A01: try it on a phone/);
  });

  // A18d1–A18d4 landed done-partial with "Root `npm run verify` green" as their only unmet
  // criterion, though the landing verify had passed.
  for (const [unmet, status] of [
    [['Root `npm run verify` green'], 'done sha-A01'],
    [['npm run verify green'], 'done sha-A01'],
    [
      ['Root `npm run verify` green', 'Android run'],
      'done-partial sha-A01: unmet Android run (environmental)',
    ],
    [
      ['verify green on the API 34 emulator'],
      'done-partial sha-A01: unmet verify green on the API 34 emulator (environmental)',
    ],
  ]) {
    it(`lands [${unmet.join(', ')}] as ${status.split(' ')[0]}`, async () => {
      const world = makeWorld({
        implement: {
          A01: {
            ...doneImpl('A01'),
            unmetCriteria: unmet.map((criterion) => ({
              criterion,
              cause: 'environmental',
              evidence: 'runs at landing',
            })),
          },
        },
      });
      const { queue } = await runWith(world, {
        lanes: ['app'],
        slots: { app: 1 },
        maxItems: 1,
      });
      assert.equal(queue.A01.statusText, status);
    });
  }
});

describe('verify', () => {
  const finding = {
    severity: 'must-fix',
    file: 'a.ts',
    description: 'broken',
    suggestion: 'fix it',
    evidence: 'saw it',
  };
  const issues = { issues: [finding], summary: '', confidence: 'needs-work' };
  const one = { lanes: ['app'], slots: { app: 1 }, maxItems: 1 };

  for (const [why, options] of [
    [
      'the fixer reports verify red',
      {
        fix: { preFixTree: 'f'.repeat(40), fixed: [], skipped: [], verifyPassed: false },
      },
    ],
    ['the gate reports verify red', { gateVerify: false }],
    [
      'the verify after the rebase fails',
      { prep: { A01: { verifyRan: true, verifyPassed: false } } },
    ],
  ]) {
    it(`parks instead of landing when ${why}`, async () => {
      const world = makeWorld({ review: { A01: issues }, ...options });
      const { queue } = await runWith(world, one);
      // A red full verify at landing gets its retry; a red quick check does not.
      assert.equal(
        queue.A01.status,
        why.includes('rebase') ? 'land-retry' : 'needs-review',
      );
      assert.ok(!world.events.includes('landed:A01'));
    });
  }
});

describe('landing again', () => {
  const ONE_APP = { lanes: ['app'], slots: { app: 1 }, maxItems: 1 };
  const timedOut = {
    ready: false,
    verifyRan: true,
    verifyPassed: false,
    verifyTimedOut: true,
    problem: 'still running: apps/mobile test:coverage',
  };
  const builtWith = {
    ...doneImpl('A01'),
    decisionsMade: ['named it x'],
    forOwner: ['try it on a phone'],
    unmetCriteria: [
      { criterion: 'Android run', cause: 'environmental', evidence: 'no AVD' },
    ],
  };

  it('waits as land-retry when the verify still runs past its deadline, its outcome on record', async () => {
    const world = makeWorld({ implement: { A01: builtWith }, prep: { A01: timedOut } });
    const { queue } = await runWith(world, ONE_APP);
    assert.match(
      queue.A01.statusText,
      /^land-retry: verify ran past its deadline after 2 resumes: still running/,
    );
    const block = readItem(world, 'A01');
    assert.match(block, /- Land as: done-partial: unmet Android run \(environmental\)/);
    assert.match(block, /- Decisions:\n {2}- named it x/);
    assert.match(block, /- Unmet:\n {2}- Android run \(environmental\): no AVD/);
    assert.match(block, /- Partial work: wip\/A01/);
    assert.match(world.text, /- A01: try it on a phone/);
  });

  it('is landed by the next run without building or reviewing it again', async () => {
    const world = makeWorld({ implement: { A01: builtWith }, prep: { A01: timedOut } });
    await runWith(world, ONE_APP);
    world.prep = {};
    world.events = [];
    const { queue, result, logs } = await runWith(world, ONE_APP);
    assert.ok(
      !world.events.some((e) => /^(start|review|fix|gate):/.test(e)),
      world.events.join(' '),
    );
    assert.ok(world.events.includes('landed:A01'));
    assert.match(
      world.prompts['prepare-land:A01'],
      /A land retry: A01 was built and reviewed/,
    );
    assert.equal(
      queue.A01.statusText,
      'done-partial sha-A01: unmet Android run (environmental)',
    );
    const block = readItem(world, 'A01');
    assert.doesNotMatch(block, /Land as|Partial work/);
    assert.match(block, /- Decisions:\n {2}- named it x/);
    assert.equal(world.text.match(/- A01: try it on a phone/g).length, 1);
    assert.deepEqual(
      result.outcomes.map((o) => [o.id, o.result, o.landRetry]),
      [['A01', 'done-partial', true]],
    );
    assert.ok(logs.some((l) => l.includes('A01 · One (landing again)')));
  });

  it('asks Nick when its retry fails, the same way or another', async () => {
    for (const [prep, why] of [
      [timedOut, /verify ran past its deadline/],
      [
        {
          ready: false,
          verifyRan: true,
          verifyPassed: false,
          problem: 'VERIFY FAIL format',
        },
        /verify failed after the rebase: VERIFY FAIL format/,
      ],
      [{ ready: false, verifyRan: false, problem: 'npm install failed' }, /npm install/],
    ]) {
      const world = makeWorld({ prep: { A01: timedOut } });
      await runWith(world, ONE_APP);
      world.prep = { A01: prep };
      const { queue } = await runWith(world, ONE_APP);
      assert.equal(queue.A01.statusText, 'blocked: Nick (see Question)');
      assert.match(readItem(world, 'A01'), why);
    }
  });

  it('lands a plain retry as done', async () => {
    const moved = { moved: true, why: 'busy' };
    const world = makeWorld({ land: { A01: [moved, moved, moved] } });
    await runWith(world, ONE_APP);
    world.land = {};
    world.landAttempts = {};
    const { queue } = await runWith(world, ONE_APP);
    assert.equal(queue.A01.statusText, 'done sha-A01');
  });
});

describe('the landing verify', () => {
  it('runs in at most two slots at once', async () => {
    const world = makeWorld({ prepDelay: 30 });
    const { queue } = await runWith(world, {
      lanes: ['app'],
      slots: { app: 3 },
      maxItems: 3,
    });
    assert.equal(world.maxPreparing, 2);
    for (const id of ['A01', 'A02', 'A04']) assert.equal(queue[id].status, 'done', id);
  });

  it('refreshes the fingerprint after the rebase and resumes a verify cut short by its deadline', async () => {
    const world = makeWorld();
    await runWith(world, { lanes: ['app'], slots: { app: 1 }, maxItems: 1 });
    const prompt = world.prompts['prepare-land:A01'];
    const at = (s) => {
      const n = prompt.indexOf(s);
      assert.notEqual(n, -1, `prepare-land says ${s}`);
      return n;
    };
    assert.ok(at('3. REBASE') < at('4. FINGERPRINT'));
    assert.ok(at('4. FINGERPRINT') < at('5. VERIFY'));
    // The command as written must run: the tool refuses any command without --repo, which the
    // first live run's prepare-land hit (2026-11-19), and reads its config from --project.
    const command = /`(node '[^`]* refresh [^`]*)`/.exec(prompt)[1];
    const argv = command
      .split(' ')
      .slice(2)
      .map((a) => a.replace(/^'|'$/g, ''));
    assert.doesNotThrow(() => parseArgs(argv));
    assert.equal(parseArgs(argv).command, 'refresh');
    assert.equal(parseArgs(argv).o.repo, `${P2P_PROJECT.worktreeRoot}/integration`);
    assert.equal(parseArgs(argv).o.project, '/Users/nick/dev/p2p-expense-tracker');
    assert.match(prompt, /VERIFY FAIL timeout.*--resume/s);
    assert.match(prompt, /Up to 2 resumes/);
  });

  it('logs how long each landing verify took', async () => {
    const world = makeWorld({ prep: { A01: { verifySeconds: 312 } } });
    const { logs, result } = await runWith(world, {
      lanes: ['app'],
      slots: { app: 1 },
      maxItems: 1,
    });
    assert.ok(logs.some((l) => l.includes('A01: landing verify 312s')));
    assert.equal(result.outcomes[0].verifySeconds, 312);
  });
});

describe('resuming', () => {
  it('tells a resumed implementer what Setup found in its slot, and only its own', async () => {
    const world = makeWorld({
      text: QUEUE.replace(
        '### A01 · One\n- Status: ready',
        '### A01 · One\n- Status: in-progress (app)',
      ),
      repaired: [
        "app: switched back from wip/A01, which holds A01's work (a park stopped halfway)",
        'app-2: aborted a rebase left by A02',
      ],
    });
    await runWith(world, { lanes: ['app'], slots: { app: 1 }, maxItems: 1 });
    const prompt = world.prompts['implement:A01'];
    assert.match(prompt, /resumed from an earlier run/);
    assert.match(prompt, /wip\/A01, which holds A01's work/);
    assert.doesNotMatch(prompt, /aborted a rebase left by A02/);
  });
});

describe('review', () => {
  const finding = {
    severity: 'must-fix',
    file: 'a.ts',
    description: 'broken',
    suggestion: 'fix it',
    evidence: 'saw it',
  };

  it('parks an item whose reviewer did not run instead of landing it', async () => {
    const world = makeWorld({ review: { A01: null } });
    const { queue } = await runWith(world, {
      lanes: ['app'],
      slots: { app: 1 },
      maxItems: 1,
    });
    assert.equal(queue.A01.status, 'needs-review');
    assert.match(queue.A01.statusText, /review incomplete/);
    assert.ok(!world.events.includes('landed:A01'));
  });

  it('points the gate at the fix delta, and at the whole change when no tree came back', async () => {
    const issues = { issues: [finding], summary: '', confidence: 'needs-work' };
    const scoped = makeWorld({ review: { A01: issues } });
    await runWith(scoped, { lanes: ['app'], slots: { app: 1 }, maxItems: 1 });
    assert.match(
      scoped.prompts['gate:A01:r1'],
      new RegExp(`diff --cached ${'f'.repeat(40)}`),
    );

    const fallback = makeWorld({
      review: { A01: issues },
      fix: { preFixTree: '', fixed: ['it'], skipped: [], verifyPassed: true },
    });
    await runWith(fallback, { lanes: ['app'], slots: { app: 1 }, maxItems: 1 });
    assert.doesNotMatch(fallback.prompts['gate:A01:r1'], /diff --cached/);
    assert.match(fallback.prompts['gate:A01:r1'], /git -C \S+ diff`/);
  });

  it("sends a blocked item's question to Waiting on Nick", async () => {
    const world = makeWorld({
      implement: {
        A01: {
          ...doneImpl('A01'),
          status: 'blocked',
          questions: [
            { question: 'Which copy?', unblocks: 'the toast', proposal: 'the short one' },
          ],
        },
      },
    });
    const { queue } = await runWith(world, {
      lanes: ['app'],
      slots: { app: 1 },
      maxItems: 1,
    });
    assert.equal(queue.A01.status, 'blocked');
    assert.match(
      world.text,
      /## Waiting on Nick\n\n\(The runner adds blocking questions here\.\)\n- A01: Which copy\?/,
    );
    assert.match(
      readItem(world, 'A01'),
      /- Question:\n {2}- Which copy\? \(unblocks: the toast; proposal: the short one\)/,
    );
  });
});

// PLAN.md § Unblocking, Part 1: a park the runner can clear, it clears once by itself; a retry
// that fails, or a finding that is the owner's, reaches the owner as a question, never a loop.
describe('retrying mechanical parks once', () => {
  const ONE_APP = { lanes: ['app'], slots: { app: 1 }, maxItems: 1 };
  const red = {
    ready: false,
    verifyRan: true,
    verifyPassed: false,
    problem: 'VERIFY FAIL typecheck: a.ts(3) Property x does not exist',
  };
  const finding = (ownerDecides) => ({
    severity: 'must-fix',
    file: 'a.ts',
    line: '3',
    description: 'off by one',
    suggestion: 'use <=',
    evidence: 'saw it',
    ...(ownerDecides === undefined ? {} : { ownerDecides }),
  });
  const reviewed = { issues: [finding()], summary: '', confidence: 'needs-work' };
  const gateWith = (issues) => ({
    issues,
    summary: '',
    confidence: issues.length ? 'needs-work' : 'ship-it',
    verifyPassed: true,
  });
  // Two fix rounds whose gates both still find the must-fix.
  const stuck = (ownerDecides) => ({
    review: { A01: reviewed },
    gates: {
      'gate:A01:r1': gateWith([finding(ownerDecides)]),
      'gate:A01:r2': gateWith([finding(ownerDecides)]),
    },
  });
  const nextRun = async (world, changes = {}) => {
    Object.assign(world, { events: [], prompts: {}, ...changes });
    return runWith(world, ONE_APP);
  };
  const neverRebuilt = (world) =>
    assert.ok(
      !world.events.some((e) => /^(start|review):/.test(e)),
      world.events.join(' '),
    );

  it('parks a verify the rebase turned red as land-retry, with the failure', async () => {
    const world = makeWorld({ prep: { A01: red } });
    const { queue } = await runWith(world, ONE_APP);
    assert.equal(
      queue.A01.statusText,
      'land-retry: verify failed after the rebase: VERIFY FAIL typecheck: a.ts(3) Property x does not exist',
    );
    assert.match(readItem(world, 'A01'), /- Land as: done/);
    assert.match(readItem(world, 'A01'), /- Partial work: wip\/A01/);
  });

  it('parks a landing with no passing verify on record as land-retry', async () => {
    const world = makeWorld({
      land: { A01: [{ unverified: true, moved: false, problem: 'no verify record' }] },
    });
    const { queue } = await runWith(world, ONE_APP);
    assert.equal(
      queue.A01.statusText,
      'land-retry: landing verify did not pass: no verify record',
    );
  });

  it('lands the retry, whose prepare-land has the failure and may fix it', async () => {
    const world = makeWorld({ prep: { A01: red } });
    await runWith(world, ONE_APP);
    const { queue, result, logs } = await nextRun(world, {
      prep: { A01: { retryFixed: ['a.ts: renamed x to y after the rebase'] } },
    });
    neverRebuilt(world);
    const prompt = world.prompts['prepare-land:A01'];
    assert.match(
      prompt,
      /landing failed \(verify failed after the rebase: VERIFY FAIL typecheck/,
    );
    assert.match(prompt, /On this land retry, a verify that fails .* gets one fix/s);
    assert.match(prompt, /commit --amend --no-edit/);
    assert.equal(queue.A01.statusText, 'done sha-A01');
    assert.match(
      world.text,
      /- A01: landed on its retry after a fix the review did not see: a\.ts: renamed x to y/,
    );
    assert.deepEqual(result.outcomes[0].retryFixed, [
      'a.ts: renamed x to y after the rebase',
    ]);
    assert.ok(logs.some((l) => l.includes('A01: its retry fixed a.ts')));
  });

  it('gives the fix step to a land retry only', async () => {
    const world = makeWorld();
    await runWith(world, ONE_APP);
    assert.doesNotMatch(world.prompts['prepare-land:A01'], /On this land retry/);
  });

  it('asks Nick when the retry is red again, and does not pick it after', async () => {
    const world = makeWorld({ prep: { A01: red } });
    await runWith(world, ONE_APP);
    const { queue } = await nextRun(world, { prep: { A01: red } });
    assert.equal(queue.A01.statusText, 'blocked: Nick (see Question)');
    const block = readItem(world, 'A01');
    assert.match(
      block,
      /- Question:\n {2}- A01's retry failed too \(verify failed after the rebase/,
    );
    assert.match(block, /proposal: hand it off with `\/silkie:plan A01`/);
    assert.match(block, /- Partial work: wip\/A01/);
    assert.match(world.text, /## Waiting on Nick\n[^#]*- A01: A01's retry failed too/);
    const third = await nextRun(world, { prep: {} });
    assert.ok(!world.events.includes('prepare-land:A01'));
    assert.equal(third.queue.A01.status, 'blocked');
  });

  it('leaves a plan changed on a retry for review, as before', async () => {
    const world = makeWorld({ prep: { A01: red } });
    await runWith(world, ONE_APP);
    const { queue } = await nextRun(world, {
      prep: { A01: { planChanged: true, what: 'Rescope A01' } },
    });
    assert.match(queue.A01.statusText, /^needs-review: plan changed on dev mid-run/);
  });

  it('parks must-fix left after the fix rounds as fix-retry, with what the next run needs', async () => {
    const world = makeWorld({
      ...stuck(false),
      implement: {
        A01: { ...doneImpl('A01'), commitMessage: 'Do A01\n\nWhy, at length.' },
      },
    });
    const { queue } = await runWith(world, ONE_APP);
    assert.equal(queue.A01.statusText, 'fix-retry: 1 must-fix left after 2 fix rounds');
    const block = readItem(world, 'A01');
    assert.match(
      block,
      /- Left to fix:\n {2}- \[must-fix\] \[a\.ts:3\] off by one Suggested: use <=/,
    );
    assert.match(block, /- Land as: done/);
    assert.equal(queue.A01.commitMessage, 'Do A01\n\nWhy, at length.');
    assert.match(world.prompts['gate:A01:r1'], /Tag each finding ownerDecides/);
    assert.ok(!world.events.includes('prepare-land:A01'));
  });

  it('runs one more fix round on the retry, then lands it with its commit message', async () => {
    const world = makeWorld({
      ...stuck(false),
      implement: {
        A01: { ...doneImpl('A01'), commitMessage: 'Do A01\n\nWhy, at length.' },
      },
    });
    await runWith(world, ONE_APP);
    const { queue, result, logs } = await nextRun(world);
    neverRebuilt(world);
    assert.match(world.prompts['fix:A01:r3'], /1\. \[must-fix\] \[a\.ts:3\] off by one/);
    assert.match(world.prompts['fix:A01:r3'], /an Answer from\nNick there settles/);
    assert.ok(at(world, 'gate:A01:r3') < at(world, 'prepare-land:A01'));
    assert.match(
      world.prompts['prepare-land:A01'],
      /Do A01\n\nWhy, at length\.\n\nQueue item A01\./,
    );
    assert.equal(queue.A01.statusText, 'done sha-A01');
    assert.doesNotMatch(
      readItem(world, 'A01'),
      /Left to fix|Commit message|Land as|Partial work/,
    );
    assert.equal(result.outcomes[0].fixRetry, true);
    assert.ok(logs.some((l) => l.includes('A01 · One (fixing again)')));
  });

  it('asks Nick, and parks no fix-retry, when a must-fix left is his to decide', async () => {
    for (const ownerDecides of [true, undefined]) {
      const world = makeWorld(stuck(ownerDecides));
      const { queue } = await runWith(world, ONE_APP);
      assert.equal(
        queue.A01.statusText,
        'blocked: Nick (see Question)',
        String(ownerDecides),
      );
      const block = readItem(world, 'A01');
      assert.match(
        block,
        /- Question:\n {2}- A01's review left a must-fix that is Nick's to decide: off by one \(a\.ts:3\) \(unblocks: the last fix round of A01, then its landing; proposal: use <=; write Answer, then set Status: fix-retry/,
      );
      // What a fix retry needs is on record, for when Nick sets it.
      assert.match(block, /- Left to fix:/);
      assert.match(block, /- Commit message:/);
    }
  });

  it('asks Nick when the fix retry still leaves a must-fix, and does not pick it after', async () => {
    const world = makeWorld(stuck(false));
    await runWith(world, ONE_APP);
    const { queue } = await nextRun(world, {
      gates: { 'gate:A01:r3': gateWith([finding(false)]) },
    });
    assert.equal(queue.A01.statusText, 'blocked: Nick (see Question)');
    assert.match(
      readItem(world, 'A01'),
      /A01's retry failed too \(must-fix left after its fix retry: off by one\)/,
    );
    assert.ok(!world.events.includes('prepare-land:A01'));
    await nextRun(world);
    assert.ok(!world.events.some((e) => e.startsWith('fix:')));
  });

  it('asks Nick when the fix retry stops, rather than parking it for review', async () => {
    const world = makeWorld(stuck(false));
    await runWith(world, ONE_APP);
    const { queue } = await nextRun(world, {
      fixes: {
        'fix:A01:r3': {
          preFixTree: 'f'.repeat(40),
          fixed: [],
          skipped: [],
          verifyPassed: false,
        },
      },
    });
    assert.equal(queue.A01.statusText, 'blocked: Nick (see Question)');
    assert.match(
      readItem(world, 'A01'),
      /retry failed too \(verify failed after fix round 3\)/,
    );
  });

  it('asks Nick when the fix retry lands red, without a land retry after it', async () => {
    const world = makeWorld(stuck(false));
    await runWith(world, ONE_APP);
    const { queue } = await nextRun(world, { prep: { A01: red } });
    assert.equal(queue.A01.statusText, 'blocked: Nick (see Question)');
    assert.doesNotMatch(world.prompts['prepare-land:A01'], /On this land retry/);
  });
});

function readItem(world, id) {
  const lines = world.text.split('\n');
  const start = lines.indexOf(lines.find((l) => l.startsWith(`### ${id} `)));
  const end = lines.findIndex((l, n) => n > start && /^##/.test(l));
  return lines.slice(start, end === -1 ? undefined : end).join('\n');
}

describe('the plan slot', () => {
  const NEEDS_PLAN = QUEUE.replace(
    '### A04 · Four\n- Status: ready',
    '### A04 · Four\n- Status: needs-plan',
  ).replace(
    '### P01 · Platform one\n- Status: ready',
    '### P01 · Platform one\n- Status: needs-plan',
  );
  const draft = (over = {}) => ({
    outcome: 'planned',
    plan: 'this entry (planned 2026-10-29 by the plan slot)',
    dependsOn: '—',
    scope: 'a planned scope.',
    decideAlone: 'naming.',
    doneWhen: 'verify green.',
    decisions: ['named it x'],
    questions: [],
    why: 'a summary',
    ...over,
  });
  const ask = { question: 'Which copy?', unblocks: 'the label', proposal: '"Saved"' };
  const pass = { pass: true, gaps: [] };
  const fail = { pass: false, gaps: ['names a file that does not exist'] };
  const planOutcomes = (result) =>
    Object.fromEntries(
      result.outcomes.filter((o) => o.slot === 'plan').map((o) => [o.id, o]),
    );

  it('plans needs-plan items beside the builds, for Nick to review, and builds none of them', async () => {
    const world = makeWorld({
      text: NEEDS_PLAN,
      plans: { A04: [draft()], P01: [draft()] },
      checks: { A04: [pass], P01: [pass] },
    });
    const { queue, result } = await runWith(world);
    assert.deepEqual([queue.A04.status, queue.P01.status], ['planned', 'planned']);
    assert.ok(world.events.includes('start:A01'), 'builds ran beside the plans');
    assert.ok(!world.events.includes('start:A04'), 'a planned item is not built');
    assert.match(world.text, /- A04: plan ready for review/);
    assert.match(world.text, /- Plan decisions:\n {2}- named it x/);
    assert.deepEqual(
      Object.values(planOutcomes(result))
        .map((o) => `${o.id}:${o.result}`)
        .sort(),
      ['A04:planned', 'P01:planned'],
    );
    // Counted by result, builds and plans apart: what /silk reads to see the run moved something.
    const counted = {};
    for (const o of result.outcomes) counted[o.result] = (counted[o.result] || 0) + 1;
    assert.deepEqual(result.outcomeCounts, counted);
    assert.equal(result.outcomeCounts.planned, 2);
    assert.ok(result.outcomeCounts.done >= 1, JSON.stringify(result.outcomeCounts));
  });

  it('starts no build from an item already planned: Nick has not read it', async () => {
    const world = makeWorld({
      text: QUEUE.replace(
        '### A02 · Two\n- Status: ready',
        '### A02 · Two\n- Status: planned',
      ),
    });
    await runWith(world);
    assert.ok(!world.events.includes('start:A02'));
    assert.ok(world.events.includes('start:A04'), 'the run went on past it');
  });

  it('refills itself while a build is still running', async () => {
    const world = makeWorld({
      text: NEEDS_PLAN,
      durations: { A01: 150 },
      plans: { A04: [draft()], P01: [draft()] },
      checks: { A04: [pass], P01: [pass] },
    });
    await runWith(world, { slots: { app: 1, platform: 0 } });
    assert.ok(at(world, 'recorded-plan:A04') < at(world, 'landed:A01'));
    assert.ok(at(world, 'recorded-plan:P01') < at(world, 'landed:A01'));
  });

  it('runs planSlot: 2 planners side by side, each reading its own checkout', async () => {
    const world = makeWorld({
      text: NEEDS_PLAN,
      plans: { A04: [draft()], P01: [draft()] },
      checks: { A04: [pass], P01: [pass] },
      labelDelay: { 'plan:A04': 60 },
    });
    await runWith(world, { planSlot: 2 });
    assert.ok(
      at(world, 'plan:P01') < at(world, 'recorded-plan:A04'),
      'MISSED: the second planner waited for the first',
    );
    const dirOf = (label) => world.prompts[label].match(/Read the repo in (\S+),/)[1];
    assert.match(dirOf('plan:A04'), /\/plan$/);
    assert.match(dirOf('plan:P01'), /\/plan-2$/);
    assert.match(dirOf('plan-check:P01'), /\/plan-2$/);

    const one = makeWorld({
      text: NEEDS_PLAN,
      plans: { A04: [draft()], P01: [draft()] },
      checks: { A04: [pass], P01: [pass] },
      labelDelay: { 'plan:A04': 60 },
    });
    await runWith(one);
    assert.ok(
      at(one, 'recorded-plan:A04') < at(one, 'plan:P01'),
      'the default is still one planner at a time',
    );
  });

  it('revises once on the readiness check’s gaps, and sends a second failure to a planning session', async () => {
    const world = makeWorld({
      text: NEEDS_PLAN,
      plans: {
        A04: [draft(), draft({ scope: 'revised scope.' })],
        P01: [draft({ questions: [ask] }), draft({ questions: [ask] })],
      },
      checks: { A04: [fail, pass], P01: [fail, fail] },
    });
    const { queue } = await runWith(world);
    assert.equal(queue.A04.status, 'planned');
    assert.match(world.prompts['plan:A04:r2'], /names a file that does not exist/);
    assert.match(world.text, /- Scope: revised scope\./);
    assert.equal(queue.P01.status, 'needs-plan');
    assert.equal(queue.P01.planNote, true, 'the next run leaves it for stage planning');
    assert.match(
      world.text,
      /- Planning note: needs a stage-planning session: its draft failed the readiness check twice: names a file that does not exist; open questions: Which copy\? \(proposal: "Saved"\)/,
    );
    assert.deepEqual(
      world.events.filter((e) => /^plan(-check)?:P01/.test(e)),
      ['plan:P01', 'plan-check:P01', 'plan:P01:r2', 'plan-check:P01:r2'],
    );
  });

  it('blocks a draft on its questions whatever it called itself, once its plan passes the check', async () => {
    const world = makeWorld({
      text: NEEDS_PLAN,
      // A04 says planned but asks; P01 says question but asks nothing.
      plans: {
        A04: [draft({ questions: [ask] })],
        P01: [draft({ outcome: 'question' })],
      },
      checks: { A04: [pass], P01: [pass] },
    });
    const { queue } = await runWith(world);
    assert.equal(queue.A04.statusText, 'blocked: Nick (see Question)');
    assert.ok(world.events.includes('plan-check:A04'), 'a question draft is checked too');
    assert.match(world.prompts['plan-check:A04'], /Which copy\? \(proposal: "Saved"\)/);
    assert.match(
      world.text,
      /- Question:\n {2}- Which copy\? \(unblocks: the label; proposal: "Saved"\)/,
    );
    assert.match(world.text, /- A04: Which copy\?\n/);
    assert.match(
      world.text,
      /if an answer overturns the plan, `\/silkie:plan <id>` redrafts it/,
    );
    assert.match(world.text, /- Scope: a planned scope\./);
    assert.equal(queue.P01.status, 'planned');
  });

  for (const [why, given, note] of [
    [
      'MISSED: a draft asking for a planning session, its scope filled in',
      draft({ outcome: 'needs-session', why: 'needs splitting' }),
      /needs a stage-planning session: needs splitting/,
    ],
    [
      'MISSED: a planned draft with no Done when',
      draft({ doneWhen: '' }),
      /needs a stage-planning session: its draft left doneWhen empty/,
    ],
    [
      'MISSED: a planned draft with no Plan line',
      draft({ plan: ' ' }),
      /its draft left plan empty/,
    ],
  ]) {
    it(why.replace('MISSED: ', 'sends to stage planning, unchecked, '), async () => {
      const world = makeWorld({
        text: NEEDS_PLAN,
        plans: { A04: [given] },
        checks: { A04: [pass] },
      });
      const { queue } = await runWith(world, { lanes: ['app'] });
      assert.equal(queue.A04.status, 'needs-plan', why);
      assert.match(world.text, note, why);
      assert.ok(!world.events.includes('plan-check:A04'), why);
    });
  }

  it('leaves an item alone when its entry changed on dev mid-plan, its write failed, or its planner died', async () => {
    const world = makeWorld({
      text: NEEDS_PLAN.replace(
        '### A03 · Three, after one\n- Status: ready',
        '### A03 · Three, after one\n- Status: needs-plan',
      ),
      plans: { A03: [draft()], A04: [draft()] }, // P01's planner returns null
      checks: { A03: [pass], A04: [pass] },
      planWrite: { A03: { ok: false, problem: 'git commit failed' } },
      onStart: (id, w) => {
        if (id === 'A01')
          w.text = w.text.replace('### A04 · Four\n', '### A04 · Four, rescoped\n');
      },
      labelDelay: { 'plan:A04': 30 },
    });
    const { queue, result } = await runWith(world);
    assert.deepEqual(
      [queue.A03.status, queue.A04.status, queue.P01.status],
      ['needs-plan', 'needs-plan', 'needs-plan'],
    );
    const o = planOutcomes(result);
    assert.match(o.A03.reason, /plan write failed: git commit failed/);
    assert.match(
      o.A04.reason,
      /changed on dev since it was picked; the next run plans it again/,
    );
    assert.match(o.P01.reason, /planner did not run/);
    assert.equal(result.stoppedBecause, 'no unblocked work left', 'none stops the run');
  });

  it('says it cannot tell when the agent writing the plan died', async () => {
    const world = makeWorld({
      text: NEEDS_PLAN,
      plans: { A04: [draft()] },
      checks: { A04: [pass] },
      planWrite: { A04: 'dies' },
    });
    const { result } = await runWith(world, { lanes: ['app'] });
    assert.equal(planOutcomes(result).A04.result, 'unknown');
  });

  it('plans in the plan slot whatever the relay agent copied, and only with the entry’s hash', async () => {
    const dropFlag = makeWorld({
      text: NEEDS_PLAN,
      plans: { A04: [draft()] },
      checks: { A04: [pass] },
      relay: ({ plan, ...a }) => a,
    });
    await runWith(dropFlag, { lanes: ['app'] });
    assert.ok(dropFlag.events.includes('recorded-plan:A04'));
    assert.ok(!dropFlag.events.includes('implement:A04'));

    const dropHash = makeWorld({ text: NEEDS_PLAN, relay: ({ blockHash, ...a }) => a });
    await runWith(dropHash, { lanes: ['app'] });
    assert.ok(!dropHash.events.some((e) => e.startsWith('plan:')));
  });

  it('does not count against maxItems, plans only the run’s lanes, and runs not at all with planSlot: false', async () => {
    // The first pick starts A01 and plans A04 together; A04 must not use up the second build.
    const counted = makeWorld({
      text: NEEDS_PLAN,
      plans: { A04: [draft()], P01: [draft()] },
      checks: { A04: [pass], P01: [pass] },
    });
    await runWith(counted, { lanes: ['app'], slots: { app: 1 }, maxItems: 2 });
    assert.deepEqual(
      counted.events.filter((e) => e.startsWith('start:')),
      ['start:A01', 'start:A02'],
    );
    assert.ok(counted.events.includes('recorded-plan:A04'));
    assert.ok(!counted.events.includes('plan:P01'), 'P01 is in a lane this run lacks');

    const off = makeWorld({ text: NEEDS_PLAN });
    await runWith(off, { planSlot: false });
    assert.ok(!off.events.some((e) => e.startsWith('plan:')));
  });
});

describe('a trunk that conflicts', () => {
  it('returns the conflict wrap-up found, so the launching session can ask Nick', async () => {
    const conflict = {
      files: ['plan/expense-tracker-epic/QUEUE.md'],
      queue: [{ where: 'A01 · Status', why: 'changed differently on both sides' }],
    };
    const world = makeWorld({
      finishExtra: { ffPossible: false, trunkConflict: conflict },
    });
    const { result } = await runWith(world, { lanes: ['app'] });
    assert.deepEqual(result.trunkConflict, conflict);
  });

  it('stops new work, lets items in flight finish, and returns the conflict for Nick', async () => {
    const conflict = {
      files: ['plan/expense-tracker-epic/QUEUE.md'],
      queue: [
        {
          where: 'A02 · Status',
          why: 'changed differently on both sides',
          run: 'a',
          trunk: 'b',
        },
      ],
    };
    const world = makeWorld({ durations: { A01: 30 } });
    world.onStart = (id, w) => {
      if (id === 'A01')
        w.pickResults.push({
          ok: false,
          problem: 'dev does not merge',
          trunkConflict: conflict,
        });
    };
    const { result, logs } = await runWith(world, { lanes: ['app'], slots: { app: 1 } });
    assert.ok(world.events.includes('landed:A01'), 'the item in flight landed');
    assert.ok(!world.events.includes('start:A02'), 'nothing new started');
    assert.match(result.stoppedBecause, /dev conflicts with auto\/integration/);
    assert.deepEqual(result.trunkConflict, conflict);
    assert.ok(logs.some((l) => /A02 · Status: changed differently/.test(l)));
  });
});

const ONE = { lanes: ['app'], slots: { app: 1 }, maxItems: 1 };
const aFinding = (n, severity = 'must-fix') => ({
  severity,
  file: `src/f${n}.ts`,
  description: `defect ${n}`,
  suggestion: `fix ${n}`,
  evidence: `saw ${n}`,
});
const reviewOf = (...issues) => ({ issues, summary: '', confidence: 'needs-work' });
const CONFLICT = { ready: false, conflictFiles: ['a.ts', 'b.ts'], problem: 'conflict' };

describe('a rebase conflict at landing', () => {
  it('is resolved in the run, the resolution gated, and the item landed with a note', async () => {
    const world = makeWorld({ prep: { A01: [CONFLICT, {}] } });
    const { queue, result } = await runWith(world, ONE);
    assert.ok(at(world, 'resolve:A01') > at(world, 'prepare-land:A01'));
    assert.ok(at(world, 'gate:A01:conflict') > at(world, 'resolve:A01'));
    assert.ok(at(world, 'prepare-land:A01:r2') > at(world, 'gate:A01:conflict'));
    assert.equal(queue.A01.statusText, 'done sha-A01');
    assert.ok(!world.events.includes('parked:A01'));
    assert.match(world.prompts['resolve:A01'], /rebase conflicted in: a\.ts, b\.ts/);
    assert.match(world.prompts['resolve:A01'], /--keep-conflict/);
    assert.match(
      world.prompts['gate:A01:conflict'],
      new RegExp(
        `range-diff ${'c'.repeat(40)}\\^\\.\\.${'c'.repeat(40)} auto/integration\\.\\.auto/app`,
      ),
    );
    assert.match(
      readItem(world, 'A01'),
      /- Decisions:\n {2}- the runner resolved a rebase conflict .* in a\.ts.*kept both routes/,
    );
    assert.deepEqual(result.outcomes[0].conflictResolved, ['a.ts']);
  });

  const gateFinding = reviewOf(aFinding(1));
  for (const [why, options, status] of [
    [
      'the resolver could not keep both sides',
      { resolve: { A01: { resolved: false, problem: 'both redefine the route' } } },
      /landing failed \(rebase conflict in a\.ts, b\.ts: both redefine the route\)/,
    ],
    [
      'verify is red after the resolution',
      { resolve: { A01: { verifyPassed: false } } },
      /verify failed after the rebase conflict/,
    ],
    ['the resolver died', { dies: { 'resolve:A01': 1 } }, /the resolver did not run/],
    [
      'the gate finds a defect in the resolution that survives verification',
      { conflictGate: gateFinding },
      /1 must-fix in the resolution/,
    ],
    [
      'the gate on the resolution never ran',
      { dies: { 'gate:A01:conflict': 1, 'gate:A01:conflict:retry': 1 } },
      /the conflict gate did not run/,
    ],
    [
      'the item conflicts a second time',
      { prep: { A01: [CONFLICT, CONFLICT] } },
      /landing failed \(conflict\)/,
    ],
  ]) {
    it(`parks when ${why}`, async () => {
      const world = makeWorld({ prep: { A01: [CONFLICT, {}] }, ...options });
      const { queue } = await runWith(world, ONE);
      assert.equal(queue.A01.status, 'needs-review');
      assert.match(queue.A01.statusText, status);
      assert.ok(!world.events.includes('landed:A01'));
      assert.equal(world.events.filter((e) => e === 'resolve:A01').length, 1);
    });
  }

  it('lands when the gate’s finding on the resolution is refuted', async () => {
    const world = makeWorld({
      prep: { A01: [CONFLICT, {}] },
      conflictGate: gateFinding,
      verdicts: {
        'verify:A01:conflict-gate:f1.ts': {
          real: false,
          reasoning: 'no',
          fixIsSound: true,
        },
      },
    });
    const { queue } = await runWith(world, ONE);
    assert.equal(queue.A01.status, 'done');
    assert.match(
      world.prompts['verify:A01:conflict-gate:f1.ts'],
      /committed on auto\/app/,
    );
  });

  it('still parks a conflict found on the last landing attempt', async () => {
    const moved = { moved: true, why: 'busy' };
    const world = makeWorld({
      land: { A01: [moved, moved] },
      prep: { A01: [{}, {}, CONFLICT] },
    });
    const { queue } = await runWith(world, ONE);
    assert.equal(queue.A01.status, 'needs-review');
    assert.ok(!world.events.includes('resolve:A01'));
  });
});

describe('an agent that dies', () => {
  const issues = reviewOf(aFinding(1));
  for (const [label, options] of [
    ['review:A01:staff-eng', {}],
    ['verify:A01:staff-eng:f1.ts', { review: { A01: issues } }],
    ['gate:A01:r1', { review: { A01: issues } }],
  ]) {
    it(`is run once more when it only reads: ${label}`, async () => {
      const world = makeWorld({ ...options, dies: { [label]: 1 } });
      const { queue, logs } = await runWith(world, ONE);
      assert.ok(world.events.includes(`${label}:retry`), world.events.join(' '));
      assert.equal(queue.A01.status, 'done');
      assert.ok(logs.some((l) => l.includes(`${label} did not run; trying once more`)));
    });
  }

  it('parks when the second try dies too', async () => {
    const world = makeWorld({
      dies: { 'review:A01:tests': 1, 'review:A01:tests:retry': 1 },
    });
    const { queue } = await runWith(world, ONE);
    assert.equal(queue.A01.status, 'needs-review');
    assert.match(queue.A01.statusText, /tests reviewer did not run/);
  });

  for (const [label, status] of [
    ['implement:A01', 'needs-review'],
    ['fix:A01:r1', 'needs-review'],
    // Reviewed work whose landing never got prepared waits to land in the next run.
    ['prepare-land:A01', 'land-retry'],
  ]) {
    it(`is not run again when it writes: ${label}`, async () => {
      const world = makeWorld({ review: { A01: issues }, dies: { [label]: 1 } });
      const { queue } = await runWith(world, ONE);
      assert.ok(!world.events.some((e) => e.endsWith(':retry')), world.events.join(' '));
      assert.equal(queue.A01.status, status);
    });
  }

  it('retries the plan slot’s readiness check', async () => {
    const text = QUEUE.replace(
      '### A04 · Four\n- Status: ready',
      '### A04 · Four\n- Status: needs-plan',
    ).replace(/(### (A0[1-3]|P01)[^\n]*\n- Status: )ready/g, '$1blocked: test');
    const draft = {
      outcome: 'planned',
      plan: 'this entry',
      scope: 's',
      decideAlone: 'd',
      doneWhen: 'w',
      why: 'small',
    };
    const world = makeWorld({
      text,
      plans: { A04: [draft] },
      checks: { A04: [{ pass: true, gaps: [] }] },
      dies: { 'plan-check:A04': 1 },
    });
    const { queue } = await runWith(world, { lanes: ['app'], slots: { app: 1 } });
    assert.ok(world.events.includes('plan-check:A04:retry'));
    assert.equal(queue.A04.status, 'planned');
    for (const label of ['plan:A04', 'plan-check:A04']) {
      assert.equal(world.opts[label].model, 'opus', `${label} judges, so no small model`);
    }
    assert.equal(world.opts['record-plan:A04'].model, 'haiku');
  });
});

describe('verifying findings', () => {
  const userFacing = { implement: { A01: { ...doneImpl('A01'), userFacing: true } } };
  const verifiers = (world, reviewer) =>
    world.events.filter((e) => e.startsWith(`verify:A01:${reviewer}:`));

  it('lists each gap the reviewers could not check once, and tells them the runner runs verify', async () => {
    const gaps = (...unverified) => ({
      issues: [],
      summary: '',
      confidence: 'ship-it',
      unverified,
    });
    const world = makeWorld({
      reviewBy: {
        'review:A01:tests': gaps('the 360dp emulator', 'TalkBack order'),
        'review:A01:staff-eng': gaps('the 360dp emulator'),
      },
    });
    const { queue } = await runWith(world, ONE);
    assert.equal(queue.A01.status, 'done');
    const entry = world.text.slice(world.text.indexOf('### A01'));
    const block = entry.slice(
      entry.indexOf('- Unverified:'),
      entry.indexOf('\n- ', entry.indexOf('- Unverified:') + 1),
    );
    assert.equal(
      block.match(/the 360dp emulator/g)?.length,
      1,
      `a gap two reviewers noted is listed twice:\n${block}`,
    );
    assert.match(block, /TalkBack order/);
    assert.match(
      world.prompts['review:A01:tests'],
      /but\nfor the full verify: the runner runs it/,
    );
  });

  it('shares a verifier between a few tests or staff-eng findings, and gives product one each', async () => {
    const five = reviewOf(...[1, 2, 3, 4, 5].map((n) => aFinding(n)));
    const world = makeWorld({
      ...userFacing,
      reviewBy: {
        'review:A01:tests': five,
        'review:A01:staff-eng': reviewOf(aFinding(6), aFinding(7)),
        'review:A01:product': reviewOf(aFinding(8), aFinding(9)),
      },
    });
    const { queue } = await runWith(world, ONE);
    assert.deepEqual(verifiers(world, 'tests'), [
      'verify:A01:tests:batch1',
      'verify:A01:tests:f5.ts',
    ]);
    assert.deepEqual(verifiers(world, 'staff-eng'), ['verify:A01:staff-eng:batch1']);
    assert.deepEqual(verifiers(world, 'product').sort(), [
      'verify:A01:product:f8.ts',
      'verify:A01:product:f9.ts',
    ]);
    const batch = world.prompts['verify:A01:tests:batch1'];
    for (const n of [1, 2, 3, 4]) assert.match(batch, new RegExp(`defect ${n}\\n`));
    assert.doesNotMatch(batch, /defect 5/);
    // All nine survive, so all nine reach the fixer.
    for (let n = 1; n <= 9; n++) {
      assert.match(world.prompts['fix:A01:r1'], new RegExp(`defect ${n}\\n`));
    }
    assert.equal(queue.A01.status, 'done');
  });

  it('fixes only the findings a shared verifier confirmed', async () => {
    const real = { real: true, reasoning: 'shown', fixIsSound: true };
    const world = makeWorld({
      review: { A01: reviewOf(aFinding(1), aFinding(2), aFinding(3)) },
      verdicts: {
        'verify:A01:tests:batch1': {
          verdicts: [
            { n: 1, ...real },
            { n: 2, real: false, reasoning: 'the test exists', fixIsSound: true },
            { n: 3, ...real, fixIsSound: false, reasoning: 'weakens the assertion' },
          ],
        },
      },
    });
    await runWith(world, ONE);
    const fix = world.prompts['fix:A01:r1'];
    // Both reviewers report the same three; staff-eng's batch confirms all of them.
    const fromTests = fix.split('\n\n').filter((b) => /defect 2\n/.test(b));
    assert.equal(fromTests.length, 1, 'defect 2 reaches the fixer once, from staff-eng');
    assert.match(
      fix,
      /WARNING: the suggested fix was judged unsound \(weakens the assertion\)/,
    );
  });

  for (const [why, answer, alone] of [
    [
      'skipped one',
      { verdicts: [{ n: 1, real: true, reasoning: 'shown', fixIsSound: true }] },
      ['f2.ts'],
    ],
    [
      'numbered two verdicts alike',
      {
        verdicts: [1, 1].map((n) => ({
          n,
          real: true,
          reasoning: 'x',
          fixIsSound: true,
        })),
      },
      ['f1.ts', 'f2.ts'], // neither of the two can be trusted as finding 1's
    ],
  ]) {
    it(`gives a finding its own verifier when the shared one ${why}`, async () => {
      const world = makeWorld({
        review: { A01: reviewOf(aFinding(1), aFinding(2)) },
        verdicts: { 'verify:A01:tests:batch1': answer },
      });
      const { queue } = await runWith(world, ONE);
      assert.deepEqual(
        world.events
          .filter((e) => /^verify:A01:tests:f\d/.test(e))
          .map((e) => e.split(':').pop())
          .sort(),
        alone,
        world.events.join(' '),
      );
      assert.equal(queue.A01.status, 'done', 'a skipped verdict is not a park');
    });
  }

  it('verifies each finding alone when the shared verifier dies twice', async () => {
    const world = makeWorld({
      review: { A01: reviewOf(aFinding(1), aFinding(2)) },
      dies: { 'verify:A01:tests:batch1': 1, 'verify:A01:tests:batch1:retry': 1 },
    });
    const { queue } = await runWith(world, ONE);
    assert.deepEqual(verifiers(world, 'tests').slice(-2).sort(), [
      'verify:A01:tests:f1.ts',
      'verify:A01:tests:f2.ts',
    ]);
    assert.equal(queue.A01.status, 'done');
  });
});

describe('the agents that only run a queue-tool command', () => {
  const blocked = {
    implement: {
      A02: {
        ...doneImpl('A02'),
        status: 'blocked',
        questions: [{ question: 'q?', unblocks: 'u', proposal: 'p' }],
      },
    },
  };
  const TWO = { lanes: ['app'], slots: { app: 1 }, maxItems: 2 };
  const toolLabels = ['preflight:plans', 'pick:1', 'land:A01', 'park:A02'];

  it('run on the small model, and nothing that judges or writes code does', async () => {
    const world = makeWorld({ ...blocked, review: { A01: reviewOf(aFinding(1)) } });
    await runWith(world, TWO);
    for (const label of toolLabels) {
      assert.equal(world.opts[label].model, 'haiku', label);
    }
    for (const label of [
      'setup',
      'implement:A01',
      'review:A01:tests',
      'verify:A01:tests:f1.ts',
      'fix:A01:r1',
      'gate:A01:r1',
      'prepare-land:A01',
      'wrap-up',
    ]) {
      assert.notEqual(world.opts[label].model, 'haiku', label);
    }
  });

  for (const [why, toolProbe] of [
    ['dies', null],
    ['relays the wrong text', { ok: true, probe: 'something else' }],
    [
      'relays the whole output as one field',
      { ok: true, probe: '{"ok": true, "probe": "queue-tool-probe"}' },
    ],
  ]) {
    it(`fall back to the steps model when the small one ${why} at Setup`, async () => {
      const world = makeWorld({ ...blocked, toolProbe });
      const { logs, queue } = await runWith(world, TWO);
      for (const label of toolLabels) {
        assert.equal(world.opts[label].model, 'sonnet', label);
      }
      assert.ok(logs.some((l) => /tool-runner probe failed.*run on sonnet/.test(l)));
      assert.equal(queue.A01.status, 'done');
    });
  }

  it('fall back to the session’s model when the steps model fails its probe too', async () => {
    const world = makeWorld({ ...blocked, toolProbe: null });
    world.dies = { 'probe:model:sonnet': 1 };
    const { queue } = await runWith(world, TWO);
    // The preflight runs before the model probes, so it alone still goes to the steps model.
    for (const label of toolLabels.filter((l) => l !== 'preflight:plans')) {
      assert.equal(world.opts[label].model, undefined, label);
    }
    assert.equal(queue.A01.status, 'done');
  });

  it('stop the run when a pick’s relayed list is shorter than the tool’s count', async () => {
    const world = makeWorld({ relayList: (assignments) => assignments.slice(1) });
    const { result } = await runWith(world, { lanes: ['app'] });
    assert.match(result.stoppedBecause, /pick's answer came back incomplete \(1 of 2/);
    assert.ok(!world.events.some((e) => e.startsWith('start:')));
  });
});

describe('a stop request, in what the run returns', () => {
  it('is not there when nobody asked', async () => {
    const { result } = await runWith(makeWorld(), ONE);
    assert.equal(result.stopRequested, false);
  });

  it('is there when a pick met it', async () => {
    const world = makeWorld({ stop: true });
    const { result } = await runWith(world, ONE);
    assert.match(result.stoppedBecause, /^stop requested/);
    assert.equal(result.stopRequested, true);
  });

  it('is there when it was made after the last pick, and only wrap-up found it', async () => {
    const world = makeWorld({ finishExtra: { stopRemoved: true } });
    const { result } = await runWith(world, ONE);
    assert.doesNotMatch(result.stoppedBecause, /stop requested/);
    assert.equal(result.stopRequested, true);
  });
});

// /silk follows a run only when `stoppedBecause` is the normal end; a finish that didn't come
// back may have left a stop request it never reported.
describe('a wrap-up whose finish did not complete', () => {
  // With no item count, so nothing else ends the run early.
  it('ends the run abnormally when wrap-up dies', async () => {
    const { result } = await runWith(makeWorld({ dies: { 'wrap-up': 1 } }));
    assert.match(result.stoppedBecause, /finish did not complete/);
  });

  it('ends the run abnormally when finish answers not ok', async () => {
    const world = makeWorld({ finishExtra: { ok: false, problem: 'git said no' } });
    const { result } = await runWith(world);
    assert.match(result.stoppedBecause, /finish did not complete/);
  });
});

describe("the run's marker", () => {
  const RUN_FILE = `--run-file '${P2P_PROJECT.worktreeRoot}/RUN'`;

  it('is written by the first command of Setup, before any other agent', async () => {
    const world = makeWorld();
    await runWith(world, { maxItems: 1 });
    assert.equal(world.events[0], 'probe:tool-runner');
    const first = world.prompts['probe:tool-runner'];
    assert.match(first, /queue-tool\.mjs' run-start /);
    assert.ok(first.includes(RUN_FILE), first);
  });

  it('records the run’s merge setting, which plan’s catch-up follows', async () => {
    const merging = makeWorld();
    await runWith(merging, { ...ONE, mergeToTrunk: true });
    assert.match(merging.prompts['probe:tool-runner'], / run-start [^\n]*--merge\b/);
    const not = makeWorld();
    await runWith(not, { ...ONE, mergeToTrunk: false });
    assert.doesNotMatch(not.prompts['probe:tool-runner'], /--merge\b/);
  });

  it('Setup leaves a stop request alone: one made since launch is for this run', async () => {
    const world = makeWorld();
    await runWith(world, { maxItems: 1 });
    assert.doesNotMatch(world.prompts.setup, /STOP/);
    assert.match(world.prompts['pick:1'], /--stop-file '[^']*\/STOP'/);
  });

  it("is removed by wrap-up's finish, with no run-end beside it", async () => {
    const world = makeWorld();
    await runWith(world, { maxItems: 1 });
    const finish = /node [^\n]* finish [^\n]*/.exec(world.prompts['wrap-up'])[0];
    assert.ok(finish.includes(RUN_FILE), finish);
    assert.ok(!world.events.includes('run-end'));
  });

  it('is removed by a run-end when wrap-up does not finish', async () => {
    const world = makeWorld({ dies: { 'wrap-up': 1 } });
    const { logs } = await runWith(world, { maxItems: 1 });
    assert.ok(logs.some((l) => /Wrap-up did not finish/.test(l)));
    assert.equal(world.events.at(-1), 'run-end');
    assert.match(world.prompts['run-end'], /queue-tool\.mjs' run-end /);
    assert.ok(world.prompts['run-end'].includes(RUN_FILE));
  });

  it('is removed by a run-end when finish itself fails', async () => {
    const world = makeWorld({ finishExtra: { ok: false, problem: 'git said no' } });
    await runWith(world, { maxItems: 1 });
    assert.equal(world.events.at(-1), 'run-end');
  });

  for (const [why, options, error] of [
    [
      'plan edits are uncommitted',
      { planEdits: ['plan/QUEUE.md'] },
      'uncommitted-plan-changes',
    ],
    ['Setup fails', { dies: { setup: 1 } }, 'setup-failed'],
    ['the plan-edits check dies', { dies: { 'preflight:plans': 1 } }, 'preflight-failed'],
    [
      'an agent type is missing',
      { dies: { 'probe:finding-verifier': 1 } },
      'agent-types-missing',
    ],
  ]) {
    it(`is removed when ${why}, which ends the run before wrap-up`, async () => {
      const world = makeWorld(options);
      const { result } = await runWith(world, { maxItems: 1 });
      assert.equal(result.error, error);
      assert.equal(world.events.at(-1), 'run-end');
      assert.ok(!world.events.includes('wrap-up'));
    });
  }

  it('is written again on the steps model when the small one did not relay it', async () => {
    const world = makeWorld({ toolProbe: null });
    const { result } = await runWith(world, { maxItems: 1 });
    assert.equal(result.error, undefined);
    assert.deepEqual(world.events.slice(0, 2), ['probe:tool-runner', 'run-start']);
    assert.equal(world.opts['run-start'].model, 'sonnet');
    assert.match(world.prompts['run-start'], /queue-tool\.mjs' run-start /);
  });

  for (const [why, runStart] of [
    ['dies', null],
    ['fails', { ok: false, problem: 'EACCES: permission denied' }],
  ]) {
    it(`starts nothing when the write ${why} twice: a run with no marker looks like no run`, async () => {
      const world = makeWorld({ toolProbe: null, runStart });
      const { result, logs } = await runWith(world, { maxItems: 1 });
      assert.equal(result.error, 'run-marker-failed');
      // The run-end is for a marker the session's own `mark` may have made.
      assert.deepEqual(world.events, ['probe:tool-runner', 'run-start', 'run-end']);
      assert.ok(logs.some((l) => /could not write its marker/.test(l)));
    });
  }
});

describe('each stage’s model', () => {
  const draft = {
    outcome: 'planned',
    plan: 'this entry',
    scope: 's',
    decideAlone: 'd',
    doneWhen: 'w',
    why: 'small',
  };
  // A01 conflicts once, so the resolver and both gates run; A04 goes to the plan slot.
  const everyStage = () =>
    makeWorld({
      text: QUEUE.replace(
        '### A04 · Four\n- Status: ready',
        '### A04 · Four\n- Status: needs-plan',
      ).replace(/(### A0[23][^\n]*\n- Status: )ready/g, '$1blocked: test'),
      implement: {
        A01: { ...doneImpl('A01'), userFacing: true, touchedUi: true },
        P01: { ...doneImpl('P01'), userFacing: true },
      },
      simulators: [
        {
          slot: 'app',
          udid: '00000000-0000-0000-0000-00000000000A',
          runtime: 'iOS 26.3',
        },
      ],
      review: { A01: reviewOf(aFinding(1)), P01: reviewOf(aFinding(1)) },
      prep: { A01: [CONFLICT, {}] },
      plans: { A04: [draft] },
      checks: { A04: [{ pass: true, gaps: [] }] },
    });
  const WHOLE = { slots: { app: 1, platform: 1 } };
  const EXPECTED = {
    opus: [
      'implement:A01',
      'fix:A01:r1',
      'resolve:A01',
      'plan:A04',
      'plan-check:A04',
      'implement:P01',
      'review:P01:staff-eng',
      'review:P01:security',
      'review:P01:tests',
      'gate:P01:r1',
    ],
    sonnet: ['setup', 'prepare-land:A01', 'prepare-land:P01', 'wrap-up'],
    // Their agent type's definition names the model, so the script must not override it.
    undefined: [
      'review:A01:staff-eng',
      'review:A01:tests',
      'review:A01:product',
      'review:A01:visual-qa',
      'review:P01:product',
      'verify:A01:tests:f1.ts',
      'gate:A01:r1',
      'gate:A01:conflict',
    ],
  };

  for (const [model, labels] of Object.entries(EXPECTED)) {
    it(`runs on ${model === 'undefined' ? 'the agent type’s own model' : model}: ${labels.join(', ')}`, async () => {
      const world = everyStage();
      await runWith(world, WHOLE);
      for (const label of labels) {
        assert.ok(world.opts[label], `${label} ran: ${world.events.join(' ')}`);
        assert.equal(String(world.opts[label].model), model, label);
      }
    });
  }

  it('leaves no agent on the session’s model by accident', async () => {
    const world = everyStage();
    await runWith(world, WHOLE);
    const unset = Object.entries(world.opts)
      .filter(([, o]) => !o.model && !o.agentType)
      .map(([label]) => label);
    assert.deepEqual(unset, []);
  });

  it('falls back to the session’s model for a tier whose probe fails, and says so', async () => {
    const world = everyStage();
    world.dies = { 'probe:model:opus': 1 };
    const { logs, queue } = await runWith(world, WHOLE);
    assert.equal(world.opts['implement:A01'].model, undefined);
    assert.equal(
      world.opts['prepare-land:A01'].model,
      'sonnet',
      'the other tier is kept',
    );
    assert.ok(logs.some((l) => /opus model probe failed/.test(l)));
    assert.equal(queue.A01.status, 'done');
  });

  it("puts the config's agents over the pins and an agent type's own model, a reviewer's own over its role's", async () => {
    const world = everyStage();
    const lanes = P2P_PROJECT.lanes.map((l) =>
      l.id === 'platform'
        ? {
            ...l,
            reviewers: l.reviewers.map((r) =>
              r.key === 'tests' ? { ...r, model: 'haiku' } : r,
            ),
          }
        : l,
    );
    await runWith(world, {
      ...WHOLE,
      project: {
        ...P2P_PROJECT,
        lanes,
        agents: {
          plan: { effort: 'xhigh' },
          review: { model: 'sonnet', effort: 'high' },
          verify: { model: 'sonnet' },
        },
      },
    });
    const on = (label) => [world.opts[label].model, world.opts[label].effort];
    assert.deepEqual(on('plan:A04'), ['opus', 'xhigh']);
    assert.deepEqual(on('review:P01:staff-eng'), ['sonnet', 'high']);
    assert.deepEqual(on('review:A01:staff-eng'), ['sonnet', 'high']);
    assert.deepEqual(on('review:P01:tests'), ['haiku', 'high']);
    assert.deepEqual(on('verify:A01:tests:f1.ts'), ['sonnet', undefined]);
    assert.deepEqual(on('implement:A01'), ['opus', undefined]);
  });
});

describe('slot devices', () => {
  it('gives a slot its own AVD and emulator console when Setup found the AVD, and only then', async () => {
    const world = makeWorld({ avds: ['app'] });
    await runWith(world, { lanes: ['app', 'platform'], slots: { app: 1, platform: 1 } });
    assert.match(
      world.prompts['implement:A01'],
      /Android AVD "p2p-auto-app": `emulator -avd p2p-auto-app -port 5580`/,
    );
    assert.match(
      world.prompts['implement:P01'],
      /Android: Setup found no "p2p-auto-platform" AVD/,
    );
  });
});

describe('visual QA', () => {
  const sim = {
    slot: 'app',
    udid: 'C715CA10-4ABA-492A-9169-32A4A5CB1741',
    runtime: 'iOS 26.3',
  };
  const ui = (visualChecks) => ({
    implement: { A01: { ...doneImpl('A01'), touchedUi: true, visualChecks } },
    simulators: [sim],
  });

  it('captures the tabs flow and the brief’s own flows by script, then measures, before judging', async () => {
    const world = makeWorld(
      ui([
        {
          screen: 'Profile › Account',
          reach: 'tab-profile, then settings-account-link',
          states: 'signed out; signed in',
          lookFor: 'the sign-out sheet per brief 07',
          captureFlow: '.maestro/capture/account.yaml',
          tightCopy: true,
        },
        {
          screen: 'Home sync strip',
          reach: 'tab-home while a sync runs',
          states: 'running; done',
          lookFor: 'the strip under the header',
          captureFlow: 'apps/mobile/.maestro/capture/account.yaml',
          categoryColours: true,
        },
      ]),
    );
    await runWith(world, ONE);
    const prompt = world.prompts['review:A01:visual-qa'];
    assert.match(
      prompt,
      /node scripts\/qa-capture\.mjs --device C715CA10-4ABA-492A-9169-32A4A5CB1741 --out \/tmp\/qa\/app --metro 8091 apps\/mobile\/\.maestro\/capture\/tabs\.yaml apps\/mobile\/\.maestro\/capture\/account\.yaml`/,
      "the slot's Metro (the dev launcher needs it), then the tabs flow, then each named flow once, under apps/mobile",
    );
    assert.match(prompt, /node scripts\/qa-measure\.mjs \/tmp\/qa\/app/);
    assert.match(
      prompt,
      /1\. Profile › Account\n {3}Reach: tab-profile, then settings-account-link\n {3}States: signed out; signed in\n {3}Look for: the sign-out sheet per brief 07\n {3}Capture flow: \.maestro\/capture\/account\.yaml\n {3}Spanish copy may overflow here/,
    );
    assert.match(prompt, /2\. Home sync strip[^]*Category colours render here/);
    assert.ok(prompt.indexOf('qa-capture.mjs') < prompt.indexOf('qa-measure.mjs'));
    assert.ok(
      prompt.indexOf('qa-measure.mjs') < prompt.indexOf("IMPLEMENTER'S VISUAL BRIEF"),
    );
  });

  it('says when the implementer gave no brief, and still captures the tabs', async () => {
    const world = makeWorld(ui(undefined));
    await runWith(world, ONE);
    const prompt = world.prompts['review:A01:visual-qa'];
    assert.match(prompt, /the implementer gave none/);
    assert.match(
      prompt,
      /qa-capture\.mjs --device \S+ --out \/tmp\/qa\/app --metro \d+ apps\/mobile\/\.maestro\/capture\/tabs\.yaml`/,
    );
  });

  it('asks the implementer for the brief and a capture flow when UI changes', async () => {
    const world = makeWorld();
    await runWith(world, ONE);
    assert.match(world.prompts['implement:A01'], /Fill visualChecks/);
    assert.match(world.prompts['implement:A01'], /apps\/mobile\/\.maestro\/capture\//);
  });
});

describe('the implementer', () => {
  it('is told to prove each new test can fail before it reports done', async () => {
    const world = makeWorld();
    await runWith(world, ONE);
    assert.match(world.prompts['implement:A01'], /break the code it covers/);
    assert.match(
      world.prompts['implement:A01'],
      /name the test that covers it or write it/,
    );
  });
});

describe('the trunk', () => {
  it('is the branch queue-tool.mjs names: both read it from the project config', async () => {
    assert.equal(TRUNK, P2P_PROJECT.trunk);
    const world = makeWorld();
    await runWith(world, { ...ONE, project: { ...P2P_PROJECT, trunk: 'trunk-x' } });
    assert.match(world.prompts['wrap-up'], /It does not touch trunk-x/);
  });

  it('fails on a config placeholder no prompt supplies, rather than sending it to an agent', async () => {
    const project = {
      ...P2P_PROJECT,
      text: { ...P2P_PROJECT.text, network: 'a site waits for {{nobody}}' },
    };
    await assert.rejects(
      runWith(makeWorld(), { ...ONE, project }),
      /names \{\{nobody\}\}/,
    );
  });

  it('refuses to start without a project config, before any agent starts', async () => {
    const world = makeWorld();
    const { result } = await runWith(world, { project: undefined });
    assert.equal(result.error, 'no-project');
    assert.deepEqual(world.events, []);
  });

  it('fast-forwards dev only in a run launched with mergeToTrunk, and never touches staging or main', async () => {
    const asked = makeWorld();
    await runWith(asked, { ...ONE, mergeToTrunk: true });
    assert.match(
      asked.prompts['wrap-up'],
      /' finish [^\n]*--project-checkout '[^']+'[^\n]* --merge /,
    );
    assert.match(asked.prompts['wrap-up'], /fast-forwards dev to auto\/integration/);

    const plain = makeWorld();
    await runWith(plain, ONE);
    assert.doesNotMatch(plain.prompts['wrap-up'], /--merge/);
    assert.match(plain.prompts['wrap-up'], /does not touch dev/);

    for (const { prompts } of [asked, plain]) {
      const prompt = prompts['wrap-up'];
      assert.match(
        prompt,
        /Run nothing\s+else on dev, and nothing at all on staging or main\./,
      );
      // The tool fast-forwards. The agent's own git is a read and the tidy's add, and nothing
      // tells it to switch a checkout or merge by hand.
      assert.deepEqual(
        [...prompt.matchAll(/`git ([^`]+)`/g)].map((m) => m[1].replace(/^-C \S+ /, '')),
        ['log dev..auto/integration', 'add plan/expense-tracker-epic/QUEUE.md'],
      );
      assert.doesNotMatch(prompt, /\bswitch\b|merge auto\/integration/);
    }
  });

  it('has Setup create auto/integration from dev and leave merging dev to the first pick', async () => {
    const world = makeWorld();
    await runWith(world, ONE);
    assert.match(world.prompts.setup, /create the branch\s+from dev if it doesn't exist/);
    assert.match(world.prompts.setup, /Don't merge dev here: the first pick does/);
  });

  it('names dev in the review and merge commands a run hands back', async () => {
    const { result } = await runWith(makeWorld(), ONE);
    assert.match(result.review, /^git log --oneline dev\.\.auto\/integration /);
    assert.match(
      result.mergeSteps[0],
      /git switch dev && git merge --ff-only auto\/integration$/,
    );

    const merged = await runWith(makeWorld({ finishExtra: { merged: true } }), {
      ...ONE,
      mergeToTrunk: true,
    });
    assert.equal(merged.result.mergeSteps[0], 'dev fast-forwarded aaaaaaa..bbbbbbb');
    // By hand is one way; the next launch does it unasked, and the steps say so.
    const left =
      /^or leave it: the next launch's preflight \(\/silk, \/silkie:run\) brings dev up by itself/;
    assert.ok(
      result.mergeSteps.some((step) => left.test(step)),
      result.mergeSteps.join('\n'),
    );
    assert.ok(!merged.result.mergeSteps.some((step) => left.test(step)));
    // Not where the next preflight would stop as this wrap-up did: a conflict, or a guard.
    for (const finishExtra of [
      { ffPossible: false, trunkConflict: { files: ['plan/QUEUE.md'], queue: [] } },
      { mergeProblem: 'preMergeCheck "npm run leaks" failed (1): leak' },
      { mergeProblem: 'redactPaths: what dev would take names the home folder' },
    ]) {
      const held = await runWith(makeWorld({ finishExtra }), ONE);
      assert.ok(
        !held.result.mergeSteps.some((step) => left.test(step)),
        JSON.stringify(finishExtra),
      );
    }

    const diverged = await runWith(
      makeWorld({ finishExtra: { ffPossible: false, ffProblem: 'dev has commits' } }),
      ONE,
    );
    assert.match(
      diverged.result.mergeSteps[0],
      /git switch dev && git merge auto\/integration \(dev has commits\)$/,
    );
  });

  // "never main" alone would have permitted dev once it became the trunk. A prompt grants a
  // commit with "is authorized"; every other agent is told not to commit at all.
  it('tells every agent it authorizes to commit to stay off dev, staging and main', async () => {
    const world = makeWorld({ prep: { A01: [CONFLICT, {}] } });
    await runWith(world, ONE);
    const authorized = Object.keys(world.prompts).filter((label) =>
      /is authorized/.test(world.prompts[label]),
    );
    assert.deepEqual(authorized.sort(), [
      'prepare-land:A01',
      'prepare-land:A01:r2',
      'resolve:A01',
      'wrap-up',
    ]);
    for (const label of authorized) {
      assert.match(
        world.prompts[label],
        /never dev, staging or main[;,]\s+never push/,
        label,
      );
    }
  });
});

describe('deploys', () => {
  const PLATFORM_ONE = { lanes: ['platform'], maxItems: 1 };

  it('lets an item deploy to dev only when the run asked and Setup confirmed the profile', async () => {
    const allowed = makeWorld({ deployReady: true });
    await runWith(allowed, { ...PLATFORM_ONE, allowDeploy: true });
    assert.match(
      allowed.prompts.setup,
      /--profile p2p-dev-app` must return account 416392610810\./,
    );
    assert.match(
      allowed.prompts['implement:P01'],
      /deploy to the dev environment only: `--profile p2p-dev-app`[^]*returns account 416392610810\. Never any\nother account or profile/,
    );

    const unasked = makeWorld({ deployReady: true });
    await runWith(unasked, PLATFORM_ONE);
    assert.match(unasked.prompts['implement:P01'], /AWS: no deploys/);

    const signedOut = makeWorld();
    const { logs } = await runWith(signedOut, { ...PLATFORM_ONE, allowDeploy: true });
    assert.match(signedOut.prompts['implement:P01'], /AWS: no deploys/);
    assert.ok(logs.some((l) => /p2p-dev-app profile is not ready/.test(l)));
  });
});

describe('deploys that follow the login', () => {
  // P2P's config with a login check: each pick that starts a build checks it.
  const CHECKED = {
    ...P2P_PROJECT,
    deploy: {
      ...P2P_PROJECT.deploy,
      check: {
        command:
          'aws sts get-caller-identity --profile p2p-dev-app --query Account --output text',
        expect: '416392610810',
      },
    },
  };
  const APP_SERIAL = { project: CHECKED, lanes: ['app'], slots: { app: 1 }, maxItems: 3 };
  const deploys = (world, id) =>
    !/AWS: no deploys/.test(world.prompts[`implement:${id}`]);

  it('turns deploys on at the pick after a login made mid-run, and logs the change', async () => {
    const world = makeWorld({ deployReady: false, deployChecks: [false, true, true] });
    const { logs } = await runWith(world, { ...APP_SERIAL, allowDeploy: true });
    assert.match(world.prompts['pick:1'], / --deploy-check( |$)/m);
    assert.deepEqual(
      ['A01', 'A02', 'A04'].map((id) => deploys(world, id)),
      [false, true, true],
    );
    assert.ok(logs.some((l) => /Deploys wait for the p2p-dev-app profile/.test(l)));
    assert.equal(logs.filter((l) => /^Deploys on:/.test(l)).length, 1);
    assert.ok(!logs.some((l) => /^Deploys off:/.test(l)));
  });

  it('turns deploys off from the next pick when the login expires', async () => {
    const world = makeWorld({ deployReady: true, deployChecks: [true, false] });
    const { logs } = await runWith(world, {
      ...APP_SERIAL,
      maxItems: 2,
      allowDeploy: true,
    });
    assert.deepEqual(
      ['A01', 'A02'].map((id) => deploys(world, id)),
      [true, false],
    );
    assert.equal(logs.filter((l) => /^Deploys off:/.test(l)).length, 1);
  });

  it('asks for no check when the run is told no-deploy', async () => {
    const world = makeWorld({ deployReady: true, deployChecks: [true] });
    await runWith(world, { ...APP_SERIAL, maxItems: 1, allowDeploy: false });
    assert.doesNotMatch(world.prompts['pick:1'], /--deploy-check/);
    assert.equal(deploys(world, 'A01'), false);
  });

  it("keeps Setup's one answer for a config with no check", async () => {
    const world = makeWorld({ deployReady: true, deployChecks: [false] });
    await runWith(world, {
      ...APP_SERIAL,
      project: P2P_PROJECT,
      maxItems: 1,
      allowDeploy: true,
    });
    assert.doesNotMatch(world.prompts['pick:1'], /--deploy-check/);
    assert.equal(deploys(world, 'A01'), true);
  });
});

describe('the run’s arguments', () => {
  // One valid value for each key the script reads, so a key it starts reading has to be added
  // here, and to the list it accepts.
  const VALID = {
    project: P2P_PROJECT,
    maxItems: 1,
    slots: { app: 1 },
    lanes: ['app'],
    allowDeploy: false,
    mergeToTrunk: false,
    commitTrailer: 'Co-Authored-By: Test <t@example.com>',
    ignoreUncommittedPlans: false,
    planSlot: true,
    launchToken: 'tok-1',
  };
  const read = [
    ...new Set(
      [...source.matchAll(/\bARGS\.(\w+)/g)]
        .map((m) => m[1])
        .filter((k) => k !== 'length'),
    ),
  ].sort();

  for (const [why, args, unknown] of [
    ['a typo, which would otherwise be a run with no limit', { maxItem: 1 }, ['maxItem']],
    [
      'names from before the trunk moved, beside a key it does read',
      { maxItems: 1, mergeToMain: true, allowSandboxDeploy: true },
      ['mergeToMain', 'allowSandboxDeploy'],
    ],
  ]) {
    it(`refuses ${why}, before any agent starts`, async () => {
      const world = makeWorld();
      const { result, logs } = await runWith(world, args);
      assert.equal(result.error, 'unknown-args');
      assert.deepEqual(result.unknown, unknown);
      assert.deepEqual(world.events, []);
      const said = logs.join('\n');
      for (const key of [...unknown, 'maxItems']) assert.match(said, new RegExp(key));
    });
  }

  it('accepts every key the script reads, and lists exactly those when it refuses', async () => {
    assert.deepEqual(Object.keys(VALID).sort(), read);
    const world = makeWorld();
    const { result } = await runWith(world, VALID);
    assert.equal(result.error, undefined);
    assert.ok(world.events.includes('wrap-up'));

    const refused = await runWith(makeWorld(), { nope: true });
    assert.deepEqual([...refused.result.known].sort(), read);
  });

  it('refuses arguments that arrive as one string, saying how to launch again', async () => {
    const world = makeWorld();
    const logs = [];
    const result = await compile(source)(
      (prompt, opts) => world.agent(prompt, opts),
      parallel,
      pipeline,
      () => {},
      (m) => logs.push(m),
      JSON.stringify({ maxItems: 1, project: P2P_PROJECT }),
      { total: null, spent: () => 0, remaining: () => Infinity },
    );
    assert.equal(result.error, 'args-as-string');
    assert.deepEqual(world.events, []);
    assert.match(
      logs.join('\n'),
      /arrived as one string[^]*scriptPath the preflight prints and no `args`/,
    );
  });
});

describe("a launch's own copy of the script", () => {
  const copy = compile(
    source.replace(
      'const LAUNCH_ARGS = null;',
      `const LAUNCH_ARGS = ${JSON.stringify({ ...ONE, project: P2P_PROJECT, launchToken: 'tok-9' })};`,
    ),
  );
  const launch = async (world, args) => {
    const logs = [];
    const result = await copy(
      (prompt, opts) => world.agent(prompt, opts),
      parallel,
      pipeline,
      () => {},
      (m) => logs.push(m),
      args,
      { total: null, spent: () => 0, remaining: () => Infinity },
    );
    return { result, logs };
  };

  it('runs on its own arguments, and presents its token to run-start', async () => {
    const world = makeWorld();
    const { result } = await launch(world, undefined);
    assert.equal(result.error, undefined, JSON.stringify(result));
    assert.deepEqual(
      world.events.filter((e) => e.startsWith('start:')),
      ['start:A01'],
    );
    const first = world.prompts['probe:tool-runner'];
    assert.ok(
      first.includes(`--launch-file '${P2P_PROJECT.worktreeRoot}/LAUNCH'`),
      first,
    );
    assert.ok(first.includes("--launch-token 'tok-9'"));
  });

  for (const [why, args] of [
    ['an object', { maxItems: 9 }],
    ['a string', '{"maxItems":9}'],
  ]) {
    it(`refuses args given beside it as ${why}: ignored, they would change the run unsaid`, async () => {
      const world = makeWorld();
      const { result, logs } = await launch(world, args);
      assert.equal(result.error, 'args-with-launch-copy');
      assert.deepEqual(world.events, []);
      assert.match(logs.join('\n'), /Launch again with the scriptPath alone/);
    });
  }

  const staleAnswer = {
    ok: false,
    staleLaunch: true,
    problem: 'stale-launch: already used',
  };

  it('starts nothing when run-start calls it stale, and asks nothing twice', async () => {
    const world = makeWorld({ toolProbe: staleAnswer });
    const { result, logs } = await runWith(world, ONE);
    assert.equal(result.error, 'stale-launch');
    // No second run-start: asked again as "the same run", a second launch would be let in.
    assert.deepEqual(world.events, ['probe:tool-runner', 'run-end']);
    assert.match(logs.join('\n'), /not the launch the last preflight prepared/);
  });

  it('starts nothing when it is stale on the second try, after the first answer was lost', async () => {
    const world = makeWorld({ toolProbe: null, runStart: staleAnswer });
    const { result } = await runWith(world, ONE);
    assert.equal(result.error, 'stale-launch');
    assert.deepEqual(world.events, ['probe:tool-runner', 'run-start', 'run-end']);
  });

  it('asks run-start again as the same run only on the second try', async () => {
    const world = makeWorld({ toolProbe: null });
    await launch(world, undefined);
    assert.doesNotMatch(world.prompts['probe:tool-runner'], / --again/);
    assert.match(world.prompts['run-start'], / --again( |$)/m);
  });

  it('gives run-end and finish the name run-start gave it, and its token', async () => {
    const world = makeWorld({ dies: { 'wrap-up': 1 } });
    await launch(world, undefined);
    for (const flag of ["--run-nonce 'run-n1'", "--launch-token 'tok-9'"]) {
      assert.ok(world.prompts['run-end'].includes(flag), world.prompts['run-end']);
      const finish = /node [^\n]* finish [^\n]*/.exec(world.prompts['wrap-up'])[0];
      assert.ok(finish.includes(flag), finish);
    }
  });

  it('takes its name from the second try when the first answer was lost', async () => {
    const world = makeWorld({ toolProbe: null, dies: { 'wrap-up': 1 } });
    await launch(world, undefined);
    assert.ok(world.prompts['run-end'].includes("--run-nonce 'run-n2'"));
  });

  it("reads stale from the tool's words when the relay dropped the flag", async () => {
    const world = makeWorld({
      toolProbe: { ok: false, problem: 'stale-launch: this launch was already used' },
    });
    const { result } = await launch(world, undefined);
    assert.equal(result.error, 'stale-launch');
    assert.deepEqual(world.events, ['probe:tool-runner', 'run-end']);
  });

  it('a run that could not write its marker cleans up as a refused one: no name, no token', async () => {
    const failed = { ok: false, problem: 'EACCES: permission denied' };
    const world = makeWorld({ toolProbe: failed, runStart: failed });
    const { result } = await launch(world, undefined);
    assert.equal(result.error, 'run-marker-failed');
    assert.doesNotMatch(world.prompts['run-end'], /--run-nonce|--launch-token/);
  });

  for (const [why, options] of [
    [
      "finish left it: not this run's by name",
      { finishExtra: { runRemoved: false, runKept: "another run's marker" } },
    ],
    ['wrap-up died and the run-end died too', { dies: { 'wrap-up': 1, 'run-end': 1 } }],
  ]) {
    it(`says so when its marker stays (${why}), which would hold the next launch`, async () => {
      const world = makeWorld(options);
      const { result, logs } = await launch(world, undefined);
      assert.equal(result.markerLeft, `${P2P_PROJECT.worktreeRoot}/RUN`);
      // Ahead of the outcomes, where the notice's cut can't take it.
      const keys = Object.keys(result);
      assert.ok(keys.indexOf('markerLeft') < keys.indexOf('outcomes'), keys.join(', '));
      assert.equal(keys.at(-1), 'outcomes');
      assert.ok(logs.some((l) => /marker .* is still there/.test(l)));
      // It may be another run's: the owner is not told to delete it outright.
      assert.ok(logs.some((l) => /If no other run is going, delete that file/.test(l)));
    });
  }

  it('says nothing of the marker when it went', async () => {
    const { result, logs } = await launch(makeWorld(), undefined);
    assert.equal(result.markerLeft, undefined);
    assert.ok(!logs.some((l) => /is still there/.test(l)));
  });

  const KEPT = { ok: true, removed: false, kept: "another run's marker" };
  for (const [exit, options] of [
    ['setup-failed', { dies: { setup: 1 } }],
    ['agent-types-missing', { dies: { 'probe:finding-verifier': 1 } }],
    ['relayed-request', { relayed: 'yes' }],
    ['uncommitted-plan-changes', { planEdits: ['plan/QUEUE.md'] }],
    ['preflight-failed', { dies: { 'preflight:plans': 1 } }],
    [
      'run-marker-failed',
      {
        toolProbe: { ok: false, problem: 'EACCES' },
        runStart: { ok: false, problem: 'EACCES' },
      },
    ],
  ]) {
    it(`an early exit (${exit}) says so too, when the tool keeps the marker or the run-end dies`, async () => {
      // `dies` counts down as agents die, so each world gets its own.
      const fresh = (extra = {}) => ({ ...options, dies: { ...options.dies, ...extra } });
      for (const failing of [{ ...fresh(), runEnd: KEPT }, fresh({ 'run-end': 1 })]) {
        const world = makeWorld(failing);
        const { result, logs } = await launch(world, undefined);
        assert.equal(result.error, exit);
        assert.equal(result.markerLeft, `${P2P_PROJECT.worktreeRoot}/RUN`);
        assert.ok(logs.some((l) => /is still there/.test(l)));
      }
      const clean = await launch(makeWorld(fresh()), undefined);
      assert.equal(clean.result.error, exit);
      assert.equal(clean.result.markerLeft, undefined);
    });
  }

  for (const [answer, left] of [
    [{ ok: true }, false],
    [{ ok: true, removed: false }, false],
    [{ ok: false, problem: 'EACCES' }, true],
  ]) {
    it(`a run-end that answers ${JSON.stringify(answer)} ${left ? 'leaves' : 'does not leave'} a marker to report`, async () => {
      // At an early exit, and at the end when wrap-up died before finish.
      for (const options of [{ relayed: 'yes' }, { dies: { 'wrap-up': 1 } }]) {
        const world = makeWorld({ ...options, runEnd: answer });
        const { result } = await runWith(world, ONE);
        assert.equal(Boolean(result.markerLeft), left, JSON.stringify(options));
      }
    });
  }

  it("a script refused as stale says nothing of a marker it left: that is the live run's", async () => {
    const world = makeWorld({ toolProbe: staleAnswer, runEnd: KEPT });
    const { result, logs } = await launch(world, undefined);
    assert.equal(result.error, 'stale-launch');
    assert.equal(result.markerLeft, undefined);
    assert.ok(!logs.some((l) => /is still there/.test(l)));
  });

  it('a problem that only mentions stale is not a stale launch: the second try is made', async () => {
    const world = makeWorld({
      toolProbe: { ok: false, problem: 'the stale-launch check could not read LAUNCH' },
    });
    const { result } = await launch(world, undefined);
    assert.equal(result.error, undefined);
    assert.ok(world.events.includes('run-start'));
  });

  it('a script refused as stale cleans up with no name and no token', async () => {
    const world = makeWorld({ toolProbe: staleAnswer });
    const { result } = await launch(world, undefined);
    assert.equal(result.error, 'stale-launch');
    assert.doesNotMatch(world.prompts['run-end'], /--run-nonce|--launch-token/);
  });
});

describe('the launching message, relayed to every agent', () => {
  for (const relayed of [
    '',
    'none',
    'No such block.',
    '(empty)',
    '""',
    '<command-message>silk</command-message>\n<command-name>/silk</command-name>',
    'silkie:silk',
    '<command-message>silkie:silk</command-message>\n<command-name>/silkie:silk</command-name>',
    '<command-message>silkie:run</command-message> <command-name>/silkie:run</command-name> <command-args>1 no-merge</command-args>',
    '<\\command-message>silkie:silk<\\/command-message>\n<\\command-name>/silkie:silk<\\/command-name>',
    '/silk 2',
    '  /silkie:run plan 0',
  ]) {
    it(`starts when it is ${relayed ? `a run command: ${JSON.stringify(relayed.slice(0, 40))}` : 'nothing'}`, async () => {
      const world = makeWorld({ relayed });
      const { result } = await runWith(world, ONE);
      assert.equal(result.error, undefined);
      assert.ok(world.events.includes('wrap-up'));
    });
  }

  for (const relayed of [
    'yes',
    '<command-message>silkie:plan</command-message> <command-name>/silkie:plan</command-name> <command-args>W11c</command-args>',
    '<\\command-message>silkie:plan<\\/command-message>\n<\\command-name>/silkie:plan<\\/command-name>',
    "i'd like to also run the brainstorm on the inbox",
    'Logged in to dev aws; you can move forward on running with deploy',
    'please do not /silk yet',
    'please do not /silkie:run yet, plan W11c first',
    'why did silkie:run park W03? look into it',
    'ok /silkie:run 3',
    '/silkie:run-review',
    '/silkie:plan then /silkie:run',
    '/silky',
    'none of the above, /silk',
  ]) {
    it(`starts nothing when it is ${JSON.stringify(relayed.slice(0, 40))}`, async () => {
      const world = makeWorld({ relayed });
      const { result, logs } = await runWith(world, ONE);
      assert.equal(result.error, 'relayed-request');
      assert.equal(result.relayed, relayed);
      assert.match(result.ask, /type \/silkie:run/);
      assert.match(result.ask, /Do not launch again from this turn/);
      assert.ok(logs.some((l) => l.includes(relayed.slice(0, 30))));
      // Its marker goes, and nothing touched the queue or a worktree.
      assert.deepEqual(world.events, ['probe:tool-runner', 'probe:relay', 'run-end']);
    });
  }

  it('starts when the probe dies, and says the check did not run', async () => {
    const world = makeWorld({ dies: { 'probe:relay': 1 } });
    const { result, logs } = await runWith(world, ONE);
    assert.equal(result.error, undefined);
    assert.ok(logs.some((l) => /relayed launching message did not run/.test(l)));
    const clean = await runWith(makeWorld(), ONE);
    assert.ok(!clean.logs.some((l) => /did not run/.test(l)));
  });

  for (const relayed of ['"/silk 2"', '> /silkie:run', '`/silk`', '  \n ']) {
    it(`starts when the request comes back as ${JSON.stringify(relayed)}`, async () => {
      const { result } = await runWith(makeWorld({ relayed }), ONE);
      assert.equal(result.error, undefined);
    });
  }

  it('refuses a long message as it does a short one', async () => {
    const relayed = `${'please think about the inbox first. '.repeat(12)}then /silkie:run`;
    const { result } = await runWith(makeWorld({ relayed }), ONE);
    assert.equal(result.error, 'relayed-request');
    assert.equal(result.markerLeft, undefined);
  });

  it('says so when its marker could not be removed: it would hold the next launch', async () => {
    const world = makeWorld({ relayed: 'yes', dies: { 'run-end': 1 } });
    const { result } = await runWith(world, ONE);
    assert.equal(result.error, 'relayed-request');
    assert.equal(result.markerLeft, `${P2P_PROJECT.worktreeRoot}/RUN`);
  });

  it('asks on the steps model when the small one failed the tool probe', async () => {
    const world = makeWorld({ toolProbe: null });
    await runWith(world, ONE);
    assert.equal(world.opts['probe:relay'].model, 'sonnet');
  });

  it('asks the small agent only to report, on the tool model', async () => {
    const world = makeWorld();
    await runWith(world, ONE);
    assert.match(world.prompts['probe:relay'], /\[Workflow harness — user request\]/);
    assert.equal(world.opts['probe:relay'].model, 'haiku');
    assert.deepEqual(world.opts['probe:relay'].schema.required, ['relayed']);
  });
});

describe('a spec changed as an agent copied it', () => {
  it('goes to the tool with its length and hash', async () => {
    // Text past ASCII, so the runner's own sum is held to the tool's on every kind of unit.
    const world = makeWorld({
      implement: {
        A01: { ...doneImpl('A01'), summary: 'did A01: é “quoted” 🙂 \u2028' },
      },
    });
    await runWith(world, ONE);
    const prompt = world.prompts['land:A01'];
    const json = /<<'QUEUE_SPEC'\n(.*)\nQUEUE_SPEC/s.exec(prompt)[1];
    assert.ok(
      prompt.includes(
        `--spec-len ${json.length} --spec-hash ${specHash(json)} <<'QUEUE_SPEC'`,
      ),
      prompt.slice(0, 600),
    );
    // A command with no spec carries neither.
    assert.doesNotMatch(world.prompts['pick:1'], /--spec-/);
  });

  const draft = {
    outcome: 'planned',
    plan: 'this entry (planned by the plan slot)',
    dependsOn: '—',
    scope: 'a planned scope.',
    decideAlone: 'naming.',
    doneWhen: 'verify green.',
    decisions: [],
    questions: [],
    why: 'a summary',
  };
  for (const [label, options, id, status] of [
    ['land:A01', {}, 'A01', 'done'],
    [
      'park:A01',
      {
        implement: {
          A01: {
            ...doneImpl('A01'),
            status: 'blocked',
            questions: [{ question: 'q?', unblocks: 'u', proposal: 'p' }],
          },
        },
      },
      'A01',
      'blocked',
    ],
    [
      'record-plan:A04',
      {
        text: QUEUE.replace(
          '### A04 · Four\n- Status: ready',
          '### A04 · Four\n- Status: needs-plan',
        ),
        plans: { A04: [draft] },
        checks: { A04: [{ pass: true, gaps: [] }] },
      },
      'A04',
      'planned',
    ],
  ]) {
    it(`is sent once more, on the steps model: ${label}`, async () => {
      const world = makeWorld({ ...options, miscopies: { [label]: 1 } });
      const { logs, queue } = await runWith(world, ONE);
      assert.ok(world.events.includes(`${label}:retry`), world.events.join(' '));
      assert.equal(world.opts[`${label}:retry`].model, 'sonnet');
      assert.equal(world.prompts[`${label}:retry`], world.prompts[label]);
      assert.ok(
        logs.some((l) => l.startsWith(`${label}: its spec was changed in copying`)),
        logs.join('\n'),
      );
      assert.equal(world.opts[label].schema.properties.specMismatch.type, 'boolean');
      assert.equal(queue[id].status, status, 'the second copy was written');
    });
  }

  it('is not sent a third time; a land parks for its retry without preparing again', async () => {
    const world = makeWorld({ miscopies: { 'land:A01': 2 } });
    const { queue } = await runWith(world, ONE);
    assert.deepEqual(
      world.events.filter((e) => e.startsWith('land:A01')),
      ['land:A01', 'land:A01:retry'],
    );
    assert.equal(world.miscopies['land:A01'], 0, 'both copies were refused');
    assert.equal(
      world.prepAttempts.A01,
      1,
      'no second prepare-land, with its full verify',
    );
    assert.equal(queue.A01.status, 'land-retry');
    assert.match(queue.A01.statusText, /land spec did not reach the tool as sent, twice/);
  });

  it('a result that says it worked stands, whatever else the relay put in it', async () => {
    const world = makeWorld({
      land: { A01: [{ queueProblem: 'x', specMismatch: true }] },
    });
    await runWith(world, ONE);
    assert.ok(world.events.includes('landed:A01'));
    assert.ok(!world.events.includes('land:A01:retry'), world.events.join(' '));
  });

  it('a tool failure of another kind is not retried', async () => {
    const world = makeWorld({
      land: { A01: [{ landed: false, problem: 'verify is red' }] },
    });
    await runWith(world, ONE);
    assert.ok(world.events.includes('land:A01'));
    assert.ok(!world.events.includes('land:A01:retry'), world.events.join(' '));
  });
});
