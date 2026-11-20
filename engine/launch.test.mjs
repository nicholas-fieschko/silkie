// What /silkie:run and /silkie:stop compute (launch.mjs): the arguments, the preflight that brings
// the trunk up to date, and the Workflow args it hands the session. The preflight runs against
// temporary git repos made from test/fixtures/sample; the last test takes its args through the
// runner on stub agents, which is the launch without spending a token.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { loadConfig } from './config.mjs';
import {
  notPlanned,
  parseRunArgs,
  preflight,
  projectConfig,
  RUNNER,
  stopRun,
  TOOL,
} from './launch.mjs';
import { configure, parseQueue } from './queue-tool.mjs';
import { createHarness, doneImpl } from '../test/runner-harness.mjs';

const SAMPLE_DIR = fileURLToPath(new URL('../test/fixtures/sample', import.meta.url));
const SAMPLE = (await import(join(SAMPLE_DIR, '.claude/silkie.config.mjs'))).default;
const config = await loadConfig(SAMPLE_DIR);
configure(config);
const twoLanes = {
  ...config,
  lanes: [...config.lanes, { ...config.lanes[0], id: 'api', prefix: 'A' }],
};

describe('the run arguments', () => {
  const parse = (text, c = config) => parseRunArgs(text, c);

  it('defaults to merging at wrap-up, the config slots and hourly updates', () => {
    assert.deepEqual(parse(''), {
      ok: true,
      args: { mergeToTrunk: true },
      updates: 60,
      problems: [],
    });
  });

  it('reads each argument, in any order', () => {
    const r = parse('updates 15, plan 0 no-merge 1 api', twoLanes);
    assert.deepEqual(r.problems, []);
    assert.deepEqual(r.args, {
      mergeToTrunk: false,
      planSlot: false,
      maxItems: 1,
      lanes: ['api'],
    });
    assert.equal(r.updates, 15);
    assert.deepEqual(parse('maxItems=3 plan=2 updates none').args, {
      mergeToTrunk: true,
      maxItems: 3,
      planSlot: 2,
    });
    assert.equal(parse('updates none').updates, null);
  });

  it("leaves out what the run's defaults already say: one planner, every lane", () => {
    assert.deepEqual(parse('plan 1').args, { mergeToTrunk: true });
    assert.deepEqual(parse('web api', twoLanes).args, { mergeToTrunk: true });
    assert.deepEqual(parse('lane web', twoLanes).args.lanes, ['web']);
  });

  it('allows deploys only when the config says how', () => {
    assert.match(parse('allowDeploy').problems[0], /no deploy section/);
    const deploys = { ...config, deploy: { name: 'staging' } };
    assert.equal(parse('allowDeploy', deploys).args.allowDeploy, true);
    assert.equal(parse('deploy', deploys).args.allowDeploy, true);
    assert.equal(parse('deploy no-deploy', deploys).args.allowDeploy, undefined);
  });

  it('refuses what it does not understand, rather than run without it', () => {
    for (const [text, problem] of [
      ['no-merg', /not understood: "no-merg"/],
      ['ios', /not understood: "ios"/],
      ['plan 4', /plan takes 0 to 3/],
      ['plan', /plan takes 0 to 3/],
      ['0', /at least 1/],
      ['2 3', /two item counts/],
      ['updates 30', /updates is 15, 60 or none/],
      ['lane mobile', /no lane "mobile"/],
    ]) {
      const r = parse(text);
      assert.equal(r.ok, false, text);
      assert.match(r.problems.join('\n'), problem, text);
    }
  });
});

describe('the needs-plan items a run will not plan', () => {
  const items = (text) =>
    parseQueue(`# Q\n\n## Web lane\n\n${text}`).map((i) => ({ ...i, lane: 'web' }));
  const queue = items(`### W01 · a
- Status: blocked: deferred
### W02 · b
- Status: needs-plan
- Depends on: W01
### W03 · c
- Status: needs-plan
- Planning note: needs a stage-planning session: too big
### W04 · d
- Status: needs-plan
- Depends on: W05
### W05 · e
- Status: ready
### W06 · f
- Status: needs-plan
- Depends on: W09
`);

  it('names each, with what holds it', () => {
    assert.deepEqual(notPlanned(queue, undefined), [
      { id: 'W02', why: 'depends on W01 (blocked)' },
      { id: 'W03', why: 'has a Planning note' },
      { id: 'W06', why: 'depends on W09 (not in the queue)' },
    ]);
  });

  it('names every one when the run has no plan slot', () => {
    assert.deepEqual(
      notPlanned(queue, false).map((i) => i.id),
      ['W02', 'W03', 'W04', 'W06'],
    );
  });
});

// ============ PREFLIGHT ============

const root = mkdtempSync(join(tmpdir(), 'silkie-launch-'));
after(() => rmSync(root, { recursive: true, force: true }));
let repoCount = 0;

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

const git = (cwd, ...args) =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
const IDENTITY = ['-c', 'user.name=Test', '-c', 'user.email=t@example.com'];
const commitAll = (cwd, message) => {
  git(cwd, 'add', '-A');
  git(cwd, ...IDENTITY, 'commit', '-q', '-m', message);
};

// A repo made from the sample fixture, its worktree root inside the test's temp folder.
function makeRepo({ queue = QUEUE, over = {} } = {}) {
  const dir = join(root, `repo-${++repoCount}`);
  mkdirSync(join(dir, '.claude'), { recursive: true });
  mkdirSync(join(dir, 'plan'), { recursive: true });
  const cfg = { ...SAMPLE, worktreeRoot: join(root, `auto-${repoCount}`), ...over };
  writeFileSync(
    join(dir, '.claude/silkie.config.mjs'),
    `export default ${JSON.stringify(cfg, null, 2)};\n`,
  );
  writeFileSync(join(dir, 'plan/QUEUE.md'), queue);
  writeFileSync(join(dir, 'app.txt'), 'app\n');
  git(root, 'init', '-q', '-b', 'main', dir);
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 't@example.com');
  commitAll(dir, 'start');
  return dir;
}

// A bare origin the repo's main tracks, and a second clone that pushes to it.
function withOrigin(dir) {
  const bare = `${dir}.git`;
  git(root, 'clone', '-q', '--bare', dir, bare);
  git(dir, 'remote', 'add', 'origin', bare);
  git(dir, 'fetch', '-q', 'origin');
  git(dir, 'branch', '-q', '--set-upstream-to', 'origin/main', 'main');
  const other = `${dir}-other`;
  git(root, 'clone', '-q', bare, other);
  git(other, 'config', 'user.name', 'Other');
  git(other, 'config', 'user.email', 'o@example.com');
  return other;
}

describe('preflight', () => {
  it('stops before anything when nothing is ready, saying what waits', async () => {
    const dir = makeRepo({ queue: QUEUE.replaceAll('Status: ready', 'Status: planned') });
    const r = await preflight(dir);
    assert.equal(r.stop, 'nothing-ready');
    assert.deepEqual(r.ready, { web: 0 });
    assert.equal(r.counts.planned, 2);
  });

  it('stops on bad arguments, naming them', async () => {
    const r = await preflight(makeRepo(), { argsText: 'two' });
    assert.equal(r.stop, 'arguments');
    assert.match(r.problems[0], /not understood: "two"/);
  });

  it('stops off the trunk', async () => {
    const dir = makeRepo();
    git(dir, 'switch', '-q', '-c', 'feature');
    const r = await preflight(dir);
    assert.equal(r.stop, 'not-on-trunk');
    assert.match(r.problem, /on feature, not main/);
  });

  it('with no remote, fetches nothing, says so, and hands over the launch', async () => {
    const dir = makeRepo();
    const head = git(dir, 'rev-parse', 'HEAD');
    const r = await preflight(dir, { argsText: '1 plan 0 updates none' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.ready, { web: 2 });
    assert.deepEqual(r.readyIds, ['W01', 'W03']);
    assert.deepEqual(r.moved, []);
    assert.match(r.notes.join('\n'), /no remote: nothing fetched/);
    assert.equal(r.updates, null);
    assert.equal(r.scriptPath, RUNNER);
    assert.deepEqual(
      { ...r.args, project: undefined },
      { mergeToTrunk: true, maxItems: 1, planSlot: false, project: undefined },
    );
    assert.deepEqual(r.args.project, await projectConfig(dir));
    assert.equal(r.args.project.tool, TOOL);
    assert.equal(r.args.project.verifier, 'silkie:finding-verifier');
    assert.deepEqual(
      r.notPlanned.map((i) => i.id),
      ['W02'],
    );
    assert.equal(git(dir, 'rev-parse', 'HEAD'), head);
  });

  it('asks before committing plan edits, then commits only those', async () => {
    const dir = makeRepo();
    writeFileSync(join(dir, 'plan/QUEUE.md'), `${QUEUE}\n<!-- note -->\n`);
    writeFileSync(join(dir, 'app.txt'), 'staged\n');
    git(dir, 'add', 'app.txt');
    const asked = await preflight(dir);
    assert.equal(asked.stop, 'uncommitted-plans');
    assert.deepEqual(asked.files, ['plan/QUEUE.md']);

    const r = await preflight(dir, {
      commitPlans: true,
      trailers: ['Co-Authored-By: Test <t@example.com>'],
    });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.moved, ['committed 1 plan files on main']);
    assert.equal(
      git(dir, 'log', '-1', '--format=%B'),
      'queue: plan edits before run\n\nCo-Authored-By: Test <t@example.com>',
    );
    assert.equal(git(dir, 'show', '--name-only', '--format=', 'HEAD'), 'plan/QUEUE.md');
    assert.equal(git(dir, 'diff', '--cached', '--name-only'), 'app.txt');
  });

  it("fast-forwards the trunk to the run's work before merging its upstream", async () => {
    const dir = makeRepo();
    const other = withOrigin(dir);
    git(dir, 'branch', 'auto/integration');
    git(dir, 'switch', '-q', 'auto/integration');
    writeFileSync(join(dir, 'landed.txt'), 'W01\n');
    commitAll(dir, 'queue: W01 done');
    git(dir, 'switch', '-q', 'main');
    writeFileSync(join(other, 'pushed.txt'), 'from elsewhere\n');
    commitAll(other, 'pushed from another checkout');
    git(other, 'push', '-q', 'origin', 'main');

    const r = await preflight(dir);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.moved, [
      'fast-forwarded main to auto/integration (1 commits)',
      'merged origin/main into main',
    ]);
    assert.ok(existsSync(join(dir, 'landed.txt')));
    assert.ok(existsSync(join(dir, 'pushed.txt')));
    assert.equal(git(dir, 'merge-base', '--is-ancestor', 'auto/integration', 'main'), '');
  });

  it("merges the config's alsoMerge refs, and skips one that isn't there", async () => {
    const dir = makeRepo({ over: { alsoMerge: ['origin/release', 'origin/gone'] } });
    const other = withOrigin(dir);
    git(other, 'switch', '-q', '-c', 'release');
    writeFileSync(join(other, 'release.txt'), 'v1\n');
    commitAll(other, 'release v1');
    git(other, 'push', '-q', 'origin', 'release');

    const r = await preflight(dir);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.moved, ['merged origin/release into main']);
    assert.match(r.notes.join('\n'), /origin\/gone does not exist here/);
    assert.ok(existsSync(join(dir, 'release.txt')));
  });

  it('stops on a merge that conflicts, aborted, saying what already moved', async () => {
    const dir = makeRepo();
    const other = withOrigin(dir);
    git(dir, 'branch', 'auto/integration');
    git(dir, 'switch', '-q', 'auto/integration');
    writeFileSync(join(dir, 'app.txt'), 'ours\n');
    commitAll(dir, 'queue: W01 done');
    git(dir, 'switch', '-q', 'main');
    writeFileSync(join(other, 'app.txt'), 'theirs\n');
    commitAll(other, 'theirs');
    git(other, 'push', '-q', 'origin', 'main');

    const r = await preflight(dir);
    assert.equal(r.stop, 'merge-failed');
    assert.match(
      r.problem,
      /merging origin\/main into main did not complete \(aborted\)/,
    );
    assert.deepEqual(r.moved, ['fast-forwarded main to auto/integration (1 commits)']);
    assert.equal(git(dir, 'status', '--porcelain'), '');
    assert.throws(() => git(dir, 'rev-parse', '-q', '--verify', 'MERGE_HEAD'));
  });

  it('stops when the fetch fails', async () => {
    const dir = makeRepo();
    withOrigin(dir);
    git(dir, 'remote', 'set-url', 'origin', join(root, 'no-such-remote.git'));
    const r = await preflight(dir);
    assert.equal(r.stop, 'fetch-failed');
  });

  it('a dry run moves nothing and says what it would do', async () => {
    const dir = makeRepo();
    git(dir, 'branch', 'auto/integration');
    git(dir, 'switch', '-q', 'auto/integration');
    writeFileSync(join(dir, 'landed.txt'), 'W01\n');
    commitAll(dir, 'queue: W01 done');
    git(dir, 'switch', '-q', 'main');
    writeFileSync(join(dir, 'plan/QUEUE.md'), `${QUEUE}\n<!-- note -->\n`);
    const head = git(dir, 'rev-parse', 'HEAD');
    const r = await preflight(dir, { dryRun: true, commitPlans: true });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.moved, []);
    assert.match(r.notes.join('\n'), /would fast-forward main by 1 commits/);
    assert.match(r.notes.join('\n'), /would commit 1 plan files/);
    assert.equal(git(dir, 'rev-parse', 'HEAD'), head);
  });

  it('the args it hands over launch the runner (stub agents, no tokens)', async () => {
    const dir = makeRepo();
    const r = await preflight(dir, { argsText: '1' });
    assert.equal(r.ok, true, JSON.stringify(r));
    const { makeWorld, runWith } = createHarness({
      project: r.args.project,
      queue: readFileSync(join(dir, 'plan/QUEUE.md'), 'utf8'),
    });
    const world = makeWorld({ implement: { W01: [doneImpl('W01')] } });
    const result = await runWith(world, r.args);
    assert.equal(result.error, undefined, JSON.stringify(result));
    assert.ok(world.events.includes('probe:silkie:finding-verifier'));
    assert.ok(world.events.includes('setup'));
    assert.match(world.prompts.setup, new RegExp(`AUTO DIR: ${r.worktreeRoot}`));
  });
});

describe('stop', () => {
  it('writes STOP under the config worktree root', async () => {
    const dir = makeRepo();
    const r = await stopRun(dir);
    const cfg = await projectConfig(dir);
    assert.equal(r.file, join(cfg.worktreeRoot, 'STOP'));
    assert.ok(existsSync(r.file));
    assert.equal(r.worktreeRootExisted, false);
  });
});
