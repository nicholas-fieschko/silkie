// item-run.js on stub agents: one attended item through implement, review, verify, fix and gate,
// without a token spent. What the stubs can't show is whether a model follows the prompts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { resolveConfig } from './config.mjs';
import { parallel, pipeline } from '../test/runner-harness.mjs';

const source = readFileSync(new URL('./item-run.js', import.meta.url), 'utf8').replace(
  'export const meta',
  'const meta',
);
const AsyncFunction = (async () => {}).constructor;
const script = new AsyncFunction(
  'agent',
  'parallel',
  'pipeline',
  'phase',
  'log',
  'args',
  'budget',
  source,
);

const project = {
  ...resolveConfig(
    {
      worktreeRoot: '/tmp/ticket-auto',
      queue: 'docs/ABC-1/QUEUE.md',
      planDir: 'docs/ABC-1/',
      trunk: 'sam/ABC-1',
      owner: 'Sam',
      lanes: [{ id: 'work', prefix: 'T' }],
      run: 'attended',
      commits: 'owner',
      ticket: { key: 'ABC-1' },
    },
    { root: '/home/sam/site' },
  ),
  tool: '/opt/silkie/engine/queue-tool.mjs',
};
const TREE = 'a'.repeat(40);
const FIX_TREE = 'b'.repeat(40);
const ITEM = { id: 'T01', title: 'Sign-in page', lane: 'work' };

const done = (over = {}) => ({
  status: 'done',
  summary: 'did T01',
  questions: [],
  decisionsMade: [],
  forOwner: [],
  unmetCriteria: [],
  followUps: [],
  userFacing: false,
  verifyPassed: true,
  commitMessage: 'Add the sign-in page',
  ...over,
});
const clean = { issues: [], summary: 'fine', confidence: 'ship-it' };
const finding = (over = {}) => ({
  severity: 'must-fix',
  file: 'src/sign-in.ts',
  line: '12',
  description: 'the error path is never reached',
  suggestion: 'return early on a failed login',
  evidence: 'read src/sign-in.ts:12',
  ...over,
});

// world: { implement: [answers], review: { key: answer }, verdicts: { label: verdict },
// fix: [answers], gate: [answers] }; anything else gets a clean answer.
async function runWith(world, over = {}) {
  const calls = [];
  const agent = async (prompt, opts) => {
    calls.push({ label: opts.label, prompt, opts });
    const kind = opts.label.split(':')[0];
    if (kind === 'implement')
      return (world.implement || []).length ? world.implement.shift() : done();
    if (kind === 'review') return (world.review || {})[opts.label.split(':')[2]] || clean;
    if (kind === 'verify') {
      return (
        (world.verdicts || {})[opts.label] || {
          real: true,
          reasoning: 'seen',
          fixIsSound: true,
        }
      );
    }
    if (kind === 'fix') {
      return (
        (world.fix || []).shift() || {
          preFixTree: FIX_TREE,
          fixed: ['the error path'],
          skipped: [],
          verifyPassed: true,
        }
      );
    }
    if (kind === 'gate')
      return (world.gate || []).shift() || { ...clean, verifyPassed: true };
    throw new Error(`no stub for ${opts.label}`);
  };
  const result = await script(
    agent,
    parallel,
    pipeline,
    () => {},
    () => {},
    {
      project,
      item: ITEM,
      before: TREE,
      ...over,
    },
    { total: null },
  );
  return { result, calls, labels: calls.map((c) => c.label) };
}

describe('an attended item', () => {
  it('refuses a project the runner builds, and an item with no snapshot to diff from', async () => {
    const workflow = await script(
      async () => null,
      parallel,
      pipeline,
      () => {},
      () => {},
      {
        project: { ...project, run: 'workflow' },
        item: ITEM,
        before: TREE,
      },
    );
    assert.equal(workflow.error, 'no-project');
    const { result } = await runWith({}, { before: 'HEAD' });
    assert.equal(result.error, 'no-before');
  });

  it('implements, reviews and returns done, with the commit message for the owner', async () => {
    const { result, labels } = await runWith({});
    assert.equal(result.result, 'done');
    assert.equal(result.commitMessage, 'Add the sign-in page');
    // The product lens only for a user-facing change.
    assert.deepEqual(labels, [
      'implement:T01',
      'review:T01:staff-eng',
      'review:T01:tests',
    ]);
  });

  it('stops at a question for the owner, with nothing reviewed', async () => {
    const question = {
      question: 'One account per household?',
      unblocks: 'T01',
      proposal: 'yes',
    };
    const { result, labels } = await runWith({
      implement: [done({ status: 'blocked', questions: [question] })],
    });
    assert.equal(result.result, 'blocked');
    assert.deepEqual(result.questions, [question]);
    assert.deepEqual(labels, ['implement:T01']);
  });

  it('fixes a confirmed finding and gates only what the fix changed', async () => {
    const { result, calls } = await runWith({
      review: { tests: { ...clean, issues: [finding()] } },
    });
    assert.equal(result.result, 'done');
    assert.deepEqual(result.fixed, ['the error path']);
    assert.equal(result.review.confirmed, 1);
    const gate = calls.find((c) => c.label === 'gate:T01:r1');
    assert.match(gate.prompt, new RegExp(`diff ${FIX_TREE} <the tree it prints>`));
  });

  it('drops a refuted finding without a fix', async () => {
    const { result, labels } = await runWith({
      review: { 'staff-eng': { ...clean, issues: [finding()] } },
      verdicts: {
        'verify:T01:staff-eng:sign-in.ts': {
          real: false,
          reasoning: 'guarded',
          fixIsSound: true,
        },
      },
    });
    assert.equal(result.result, 'done');
    assert.equal(result.review.refuted, 1);
    assert.ok(!labels.some((l) => l.startsWith('fix:')));
  });

  it("asks the owner when the last gate leaves a must-fix that is theirs, and retries one that isn't", async () => {
    const mustFix = (ownerDecides) => ({
      ...clean,
      verifyPassed: true,
      issues: [finding({ ownerDecides })],
    });
    const theirs = await runWith({
      review: { tests: { ...clean, issues: [finding()] } },
      gate: [mustFix(true), mustFix(true)],
    });
    assert.equal(theirs.result.result, 'blocked');
    assert.match(theirs.result.questions[0].question, /Sam's to decide/);
    const ours = await runWith({
      review: { tests: { ...clean, issues: [finding()] } },
      gate: [mustFix(false), mustFix(false)],
    });
    assert.equal(ours.result.result, 'fix-retry');
    assert.equal(ours.result.left.length, 1);
  });

  it('fixes what it is handed, without implementing again', async () => {
    const { result, labels } = await runWith(
      {},
      { fix: ['[must-fix] [a.ts] a finding left'] },
    );
    assert.equal(result.result, 'done');
    assert.deepEqual(labels, ['fix:T01:r1', 'gate:T01:r1']);
  });

  it('parks red checks and a dead implementer for review', async () => {
    const red = await runWith({
      implement: [done({ verifyPassed: false, summary: 'tests red' })],
    });
    assert.deepEqual([red.result.result, red.result.why], ['needs-review', 'tests red']);
    const { result } = await runWith({ implement: [null] });
    assert.equal(result.result, 'needs-review');
  });

  it("tells every agent to leave the owner's git alone and to diff from the snapshot", async () => {
    const { calls } = await runWith({
      review: { tests: { ...clean, issues: [finding()] } },
    });
    for (const { label, prompt } of calls) {
      assert.match(
        prompt,
        /Never commit,\s+stage, stash, reset, check out or switch branches/,
        label,
      );
      assert.doesNotMatch(
        prompt,
        /auto\/integration|merge --ff-only|The runner commits/,
        label,
      );
    }
    for (const { label, prompt } of calls.filter((c) =>
      /^(review|gate):/.test(c.label),
    )) {
      assert.match(prompt, /queue-tool\.mjs' snapshot --repo '\/home\/sam\/site'/, label);
    }
  });

  it("gives the implementer the runner's own test-proving paragraph, word for word", async () => {
    const runner = readFileSync(new URL('./queue-run.js', import.meta.url), 'utf8');
    const paragraph =
      /- \*\*Prove your tests before you return "done"\.\*\*[^]*?coverage number\./.exec(
        runner,
      )[0];
    const { calls } = await runWith({});
    assert.ok(calls[0].prompt.includes(paragraph));
  });

  it('continues after an answer, and while the owner is away makes the easy-to-reverse calls', async () => {
    const resumed = await runWith({}, { resume: true });
    assert.match(
      resumed.calls[0].prompt,
      /CONTINUATION, after Sam's answer on the entry/,
    );
    assert.doesNotMatch(resumed.calls[0].prompt, /Sam is away/);
    const away = await runWith({}, { away: true });
    assert.match(away.calls[0].prompt, /\*\*Sam is away\.\*\*/);
    assert.match(away.calls[0].prompt, /to undo: <what to\s+change>/);
  });
});
