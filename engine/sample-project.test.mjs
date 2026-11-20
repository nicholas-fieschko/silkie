// The engine under a project that isn't P2P: the smallest config (test/fixtures/sample), with
// the engine's own reviewers and wording, no devices and no deploys. Every path that builds a
// prompt runs, and nothing of P2P may reach an agent: a P2P word here is coupling the extraction
// missed, and a placeholder the sample config can't fill throws before any agent sees it.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { loadConfig } from './config.mjs';
import { configure, loadHooks } from './queue-tool.mjs';
import { createHarness, doneImpl } from '../test/runner-harness.mjs';

const SAMPLE = await loadConfig(
  fileURLToPath(new URL('../test/fixtures/sample', import.meta.url)),
);
configure(SAMPLE, await loadHooks(SAMPLE));
const project = { ...SAMPLE, root: '/home/sam/site', tool: '/opt/engine/queue-tool.mjs' };

const QUEUE = `# Work queue

## Waiting on Sam

## For Sam (non-blocking)

## Web lane

### W01 · Sign-in page
- Status: ready
- Lane: web
- Depends on: —

### W02 · Pricing page
- Status: needs-plan
- Lane: web
- Depends on: —

### W03 · Account page, after sign-in
- Status: ready
- Lane: web
- Depends on: W01
`;

const { makeWorld, runWith } = createHarness({ project, queue: QUEUE });

const finding = {
  severity: 'must-fix',
  file: 'src/signin.ts',
  line: 3,
  description: 'the error state is never shown',
  suggestion: 'render it',
  evidence: 'line 3 drops it',
};
const draft = {
  outcome: 'planned',
  plan: 'this entry',
  dependsOn: '—',
  scope: 's',
  decideAlone: 'd',
  doneWhen: 'w',
  decisions: [],
  questions: [{ question: 'Which plans?', unblocks: 'the table', proposal: 'two' }],
  why: 'small',
};

// The runs between them reach every prompt the runner builds without devices: setup, picks,
// implement, each reviewer, verifiers, fix, gate, prepare-land, a conflict's resolver and gate,
// land, park, the plan slot's planner and check, and wrap-up with a merge.
async function everyPrompt() {
  const worlds = [
    makeWorld({
      implement: { W01: { ...doneImpl('W01'), userFacing: true, touchedUi: true } },
      review: { W01: { issues: [finding], summary: '', confidence: 'needs-work' } },
      prep: { W03: [{ ready: false, conflictFiles: ['a.ts'], problem: 'conflict' }, {}] },
      plans: { W02: [draft] },
      checks: { W02: [{ pass: true, gaps: [] }] },
    }),
    makeWorld({
      implement: {
        W01: {
          ...doneImpl('W01'),
          status: 'blocked',
          questions: [{ question: 'q?', unblocks: 'u', proposal: 'p' }],
        },
      },
    }),
  ];
  const results = [
    await runWith(worlds[0], { mergeToTrunk: true, allowDeploy: true }),
    await runWith(worlds[1], { planSlot: false }),
  ];
  return { worlds, results };
}

const P2P_WORDS =
  /\b(Nick|Elisabeth|learners?|facilitators?|p2p|P2P|Plan2Prosper|expense|Expo|Metro|Maestro|simulators?|AVDs?|iOS|Android|emulator|xcodebuild|CocoaPods|DSQL|Cognito|CDK|cdk-nag|AWS|staging|dev|fingerprint|decisions doc|en\/es|Spanish|Portal)\b|apps\/mobile|expense-tracker-epic|scripts\/verify\.mjs/;

describe('a project that is not P2P', () => {
  it('runs every stage under the smallest config, and no agent reads a word of P2P', async () => {
    const { worlds, results } = await everyPrompt();
    for (const { result } of results)
      assert.equal(result.error, undefined, result.problem);
    const calls = worlds.flatMap((w) => w.calls);
    const labels = new Set(calls.map((c) => c.label.split(':')[0]));
    for (const kind of [
      'setup',
      'pick',
      'implement',
      'review',
      'verify',
      'fix',
      'gate',
      'prepare-land',
      'resolve',
      'land',
      'park',
      'plan',
      'plan-check',
      'record-plan',
      'wrap-up',
    ]) {
      assert.ok(labels.has(kind), `no ${kind} agent ran, so its prompt went unchecked`);
    }
    const leaks = calls.flatMap((c) => {
      const text = `${c.prompt}\n${JSON.stringify(c.opts.schema || {})}`;
      const m = P2P_WORDS.exec(text);
      if (!m) return [];
      const at = text.indexOf(m[0]);
      return [`${c.label}: "${m[0]}" in …${text.slice(Math.max(0, at - 60), at + 40)}…`];
    });
    assert.deepEqual(leaks, []);
  });

  it('names the sample owner, trunk and lane where P2P would name its own', async () => {
    const { worlds } = await everyPrompt();
    const prompts = worlds[0].prompts;
    assert.match(prompts['implement:W01'], /Sam is not available/);
    assert.match(prompts['implement:W01'], /DEPLOYS: none\./);
    assert.match(
      prompts['wrap-up'],
      /TIDY "## For Sam \(non-blocking\)" in plan\/QUEUE\.md/,
    );
    assert.match(prompts['wrap-up'], /fast-forwards main to auto\/integration/);
    assert.match(prompts['review:W01:staff-eng'], /You are a senior staff engineer/);
    assert.match(prompts.setup, /4\. Devices: none in this project/);
  });

  it('detects P2P wording, and spares the sample’s own', () => {
    for (const [leaks, text] of [
      [true, 'a site outside the allowlist waits for Nick'],
      [true, 'checks that need one go under forNick on the iOS simulator'],
      [true, 'never dev, staging or main'],
      [true, 'run node scripts/verify.mjs --quick'],
      [false, 'a site outside the allowlist waits for Sam'],
      [false, 'never main, never push; forOwner lines'],
    ]) {
      assert.equal(P2P_WORDS.test(text), leaks, text);
    }
  });
});

describe('the opt-in identity keys, in what agents read', () => {
  const run = async (over, args = {}) => {
    const harness = createHarness({ project: { ...project, ...over }, queue: QUEUE });
    const world = harness.makeWorld({ implement: { W01: doneImpl('W01') } });
    const { result } = await harness.runWith(world, {
      maxItems: 1,
      planSlot: false,
      mergeToTrunk: true,
      commitTrailer:
        'Co-Authored-By: Bot <bot@example.com>\nClaude-Session: https://x.test/s',
      ...args,
    });
    assert.equal(result.error, undefined, result.problem);
    return world;
  };
  const committing = (world) =>
    Object.entries(world.prompts)
      .filter(([label]) => /^(prepare-land|wrap-up)/.test(label))
      .map(([, prompt]) => prompt);

  it('commitTrailers keeps only the listed attribution lines, in prompts and tool flags', async () => {
    const world = await run({ commitTrailers: ['Co-Authored-By'] });
    const all = Object.values(world.prompts).join('\n');
    assert.match(all, /Co-Authored-By: Bot <bot@example.com>/);
    assert.doesNotMatch(all, /Claude-Session/);
    const unset = await run({});
    assert.match(Object.values(unset.prompts).join('\n'), /Claude-Session/);
  });

  it('gitEnv is named, in one sentence, where an agent commits, and only when set', async () => {
    const prompts = committing(await run({ gitEnv: { TZ: 'UTC' } }));
    assert.ok(prompts.length >= 2);
    for (const prompt of prompts) {
      assert.match(prompt, /with TZ=UTC set: `TZ=UTC git …`/);
    }
    for (const prompt of committing(await run({}))) {
      assert.doesNotMatch(prompt, /TZ=UTC|makes a commit here/);
    }
  });
});
