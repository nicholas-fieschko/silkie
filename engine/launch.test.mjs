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
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { after, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { loadConfig } from './config.mjs';
import {
  clock,
  DEAD_AFTER_MS,
  inProgressItems,
  itemLaunch,
  launchFile,
  launchScript,
  mark,
  NEVER_STARTED_MS,
  notPlanned,
  parseCli,
  parseWake,
  parseRunArgs,
  parseStdinInput,
  preflight,
  projectConfig,
  questions,
  releaseBlockers,
  runFile,
  runLiveness,
  RUNNER,
  stopRun,
  ticketState,
  catchUp,
  TOOL,
  WAKE_GRACE_MS,
} from './launch.mjs';
import {
  configure,
  itemBlock,
  LAUNCH_TAKEN,
  NO_MERGE_FILE,
  parseQueue,
  run as queueTool,
} from './queue-tool.mjs';
import { compile, createHarness, doneImpl } from '../test/runner-harness.mjs';

const SAMPLE_DIR = fileURLToPath(new URL('../test/fixtures/sample', import.meta.url));
const SAMPLE = (
  await import(pathToFileURL(join(SAMPLE_DIR, '.claude/silkie.config.mjs')).href)
).default;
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

  it('deploys by default when the config says how, unless told no-deploy', () => {
    assert.match(parse('allowDeploy').problems[0], /no deploy section/);
    assert.equal(
      parse('').args.allowDeploy,
      undefined,
      'a project with no deploy section deployed',
    );
    const deploys = { ...config, deploy: { name: 'staging' } };
    assert.equal(
      parse('', deploys).args.allowDeploy,
      true,
      'the default run did not deploy',
    );
    assert.equal(parse('allowDeploy', deploys).args.allowDeploy, true);
    assert.equal(parse('no-deploy', deploys).args.allowDeploy, undefined);
    assert.equal(parse('deploy no-deploy', deploys).args.allowDeploy, undefined);
  });

  it('refuses a value on a switch rather than read it as the switch', () => {
    const deploys = { ...config, deploy: { name: 'staging' } };
    for (const text of ['allowDeploy=false', 'deploy=no', 'no-deploy=1']) {
      const r = parse(text, deploys);
      assert.equal(r.ok, false, text);
      assert.match(r.problems[0], /is a switch and takes no value/, text);
    }
    const r = parse('no-merge=false');
    assert.equal(r.ok, false);
    assert.equal(r.args.mergeToTrunk, true);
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
      ['no-merge=false', /no-merge is a switch and takes no value/],
      ['nomerge=true', /nomerge is a switch/],
      ['updates constructor', /updates is 15, 60 or none/],
      ['updates toString', /updates is 15, 60 or none/],
      ['updates=__proto__', /updates is 15, 60 or none/],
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

  it("names those in a lane the run doesn't take", () => {
    const mixed = [
      ...queue,
      ...parseQueue('# Q\n\n## Api lane\n\n### A01 · g\n- Status: needs-plan\n').map(
        (i) => ({ ...i, lane: 'api' }),
      ),
    ];
    assert.deepEqual(
      notPlanned(mixed, undefined, ['web']).find((i) => i.id === 'A01'),
      { id: 'A01', why: 'its lane (api) is not in this run' },
    );
    assert.equal(
      notPlanned(mixed, undefined, ['web', 'api']).find((i) => i.id === 'A01'),
      undefined,
    );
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

// For a test of how the trunk moves: archiving would add a line of its own to `moved`.
const NO_ARCHIVE = { archive: { afterDays: false } };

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
  // The tests compare file text byte for byte, so a Windows autocrlf mustn't reach the checkout.
  git(dir, 'config', 'core.autocrlf', 'false');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 't@example.com');
  commitAll(dir, 'start');
  return dir;
}

// A run's marker as a launch leaves it: RUN under the worktree root, naming a transcript folder
// whose newest file was written `quiet` ms ago. `agents: 0` is a launch that started none;
// `dir: false` a marker the session never ran `mark` for (the runner's own write alone).
const MINUTE = 60_000;
// Whenever the machine running these tests last woke, the runs below never slept.
clock.woke = () => 0;
async function markedRun(
  dir,
  { quiet = 0, agents = 1, markedAgo = quiet, runId = 'wf_test-1', dir: named } = {},
) {
  const cfg = await projectConfig(dir);
  mkdirSync(cfg.worktreeRoot, { recursive: true });
  const transcripts = join(cfg.worktreeRoot, 'transcripts', runId);
  const at = (ms) => new Date(Date.now() - ms);
  if (named !== false) {
    mkdirSync(transcripts, { recursive: true });
    const files = ['journal.jsonl', ...(agents ? ['agent-a1.jsonl'] : [])];
    for (const name of files) {
      writeFileSync(join(transcripts, name), '{}\n');
      utimesSync(join(transcripts, name), at(quiet), at(quiet));
    }
  }
  const marker =
    named === false
      ? { startedAt: at(markedAgo).toISOString() }
      : { runId, dir: transcripts, markedAt: at(markedAgo).toISOString() };
  writeFileSync(runFile(cfg), `${JSON.stringify(marker)}\n`);
  return { cfg, transcripts, file: runFile(cfg) };
}

// The run's integration worktree, on auto/integration, where the engine merges the trunk.
async function withIntegration(dir) {
  const cfg = await projectConfig(dir);
  mkdirSync(cfg.worktreeRoot, { recursive: true });
  const wt = join(cfg.worktreeRoot, 'integration');
  git(dir, 'worktree', 'add', '-q', wt, 'auto/integration');
  git(wt, 'config', 'user.name', 'Test');
  git(wt, 'config', 'user.email', 't@example.com');
  return wt;
}

// A bare origin the repo's main tracks, and a second clone that pushes to it.
function withOrigin(dir) {
  const bare = `${dir}.git`;
  git(root, 'clone', '-q', '--bare', dir, bare);
  git(dir, 'remote', 'add', 'origin', bare);
  git(dir, 'fetch', '-q', 'origin');
  git(dir, 'branch', '-q', '--set-upstream-to', 'origin/main', 'main');
  const other = `${dir}-other`;
  git(root, 'clone', '-q', '-c', 'core.autocrlf=false', bare, other);
  git(other, 'config', 'user.name', 'Other');
  git(other, 'config', 'user.email', 'o@example.com');
  return other;
}

describe('preflight', () => {
  it('refuses an attended project, which /silk builds in the session', async () => {
    const dir = makeRepo({ over: { run: 'attended', commits: 'owner' } });
    const head = git(dir, 'rev-parse', 'HEAD');
    const r = await preflight(dir, { commitPlans: true });
    assert.equal(r.stop, 'attended');
    assert.match(r.problem, /use \/silk/);
    assert.deepEqual(r.moved, []);
    assert.equal(git(dir, 'rev-parse', 'HEAD'), head);
  });

  it('leaves an attended project nothing launchable from when the runner built it', async () => {
    const dir = makeRepo({ over: { run: 'attended', commits: 'owner' } });
    const project = await projectConfig(dir);
    mkdirSync(project.worktreeRoot, { recursive: true });
    writeFileSync(launchFile(project), 'token\n');
    assert.equal((await preflight(dir)).stop, 'attended');
    assert.equal(existsSync(launchFile(project)), false);
  });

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
    // The launch's own copy of the runner, in the checkout's git folder, its arguments inside.
    assert.equal(r.scriptPath, join(realpathSync(dir), '.git/silkie/queue-run.js'));
    const written = readFileSync(r.scriptPath, 'utf8');
    assert.ok(written.includes(`const LAUNCH_ARGS = ${JSON.stringify(r.args)};`));
    assert.equal(
      written.replace(/const LAUNCH_ARGS = .*;\n/, 'const LAUNCH_ARGS = null;\n'),
      readFileSync(RUNNER, 'utf8'),
      'nothing else differs from the engine runner',
    );
    assert.equal(git(dir, 'status', '--porcelain'), '', "out of git's sight");
    assert.deepEqual(
      { ...r.args, project: undefined, launchToken: undefined },
      {
        mergeToTrunk: true,
        maxItems: 1,
        planSlot: false,
        project: undefined,
        launchToken: undefined,
        // The preflight made this check itself, a moment ago.
        ignoreUncommittedPlans: true,
      },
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

  it('says so when the fast-forward lands changes no verify ran on since the last item', async () => {
    const dir = makeRepo();
    git(dir, 'branch', 'auto/integration');
    git(dir, 'switch', '-q', 'auto/integration');
    writeFileSync(join(dir, 'landed.txt'), 'W01\n');
    commitAll(dir, 'Do W01\n\nQueue item W01.');
    git(dir, 'switch', '-q', 'main');

    const verified = await preflight(dir, { dryRun: true });
    assert.doesNotMatch(verified.notes.join('\n'), /no verify has run on/);

    // As a pick leaves it: the trunk's code merged in after the last landed item.
    git(dir, 'switch', '-q', 'auto/integration');
    writeFileSync(join(dir, 'app.txt'), 'merged at a pick\n');
    commitAll(dir, 'queue: pick W02');
    git(dir, 'switch', '-q', 'main');

    const r = await preflight(dir);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.moved, ['fast-forwarded main to auto/integration (2 commits)']);
    assert.match(
      r.notes.join('\n'),
      /main took changes no verify has run on, merged into auto\/integration at a pick or by this preflight \(app\.txt\): run verify/,
    );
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
    // The plan commit comes first, so the two have each moved: a merge, then the fast-forward.
    assert.match(r.notes.join('\n'), /would commit 1 plan files/);
    assert.match(
      r.notes.join('\n'),
      /would merge main into auto\/integration, which have each moved, before the fast-forward/,
    );
    assert.match(r.notes.join('\n'), /would fast-forward main by 1 commits/);
    assert.equal(git(dir, 'rev-parse', 'HEAD'), head);
  });

  // The last run's work on auto/integration, touching the queue as a run does.
  const runLanded = (dir, edit = (q) => q.replace('Status: ready', 'Status: done')) => {
    git(dir, 'branch', 'auto/integration');
    git(dir, 'switch', '-q', 'auto/integration');
    const file = join(dir, 'plan/QUEUE.md');
    writeFileSync(file, edit(readFileSync(file, 'utf8')));
    writeFileSync(join(dir, 'landed.txt'), 'W01\n');
    commitAll(dir, 'queue: W01 done');
    git(dir, 'switch', '-q', 'main');
  };

  it('asks about uncommitted plan edits before the fast-forward they would block', async () => {
    const dir = makeRepo({ over: NO_ARCHIVE });
    runLanded(dir);
    const wt = await withIntegration(dir);
    writeFileSync(join(dir, 'plan/QUEUE.md'), `${QUEUE}\n<!-- note -->\n`);
    const head = git(dir, 'rev-parse', 'HEAD');
    const asked = await preflight(dir);
    assert.equal(asked.stop, 'uncommitted-plans', JSON.stringify(asked));
    assert.deepEqual(asked.files, ['plan/QUEUE.md']);
    assert.deepEqual(asked.moved, []);
    assert.equal(git(dir, 'rev-parse', 'HEAD'), head);

    const r = await preflight(dir, { commitPlans: true });
    assert.equal(r.ok, true, JSON.stringify(r));
    // The plan commit left each with a commit the other lacks: they merge on the run's side.
    assert.deepEqual(r.moved, [
      'committed 1 plan files on main',
      'merged main into auto/integration (1 commits)',
      'fast-forwarded main to auto/integration (2 commits)',
    ]);
    const queue = readFileSync(join(dir, 'plan/QUEUE.md'), 'utf8');
    assert.match(queue, /<!-- note -->/, "the owner's edit is kept");
    assert.match(queue, /W01 · Sign-in page\n- Status: done/, "and the run's");
    assert.equal(
      git(dir, 'rev-parse', 'main'),
      git(dir, 'rev-parse', 'auto/integration'),
    );
    assert.equal(git(dir, 'status', '--porcelain'), '');
    assert.equal(git(wt, 'status', '--porcelain'), '');
    // Counted after the merge: W01 is done now, so only W03 is ready.
    assert.deepEqual(r.readyIds, ['W03']);
  });

  // The trunk and auto/integration each with commits the other lacks, as a session leaves them
  // when it commits a plan edit after its run has ended with the trunk behind.
  const WAITING = '## Waiting on Sam\n';
  const withWaiting = (q, line) => q.replace(WAITING, `${WAITING}\n- ${line}\n`);

  it('merges a trunk and a run that both added to the same list, and launches', async () => {
    const dir = makeRepo({ over: NO_ARCHIVE });
    runLanded(dir, (q) =>
      withWaiting(
        q.replace('Status: ready', 'Status: done'),
        'W03: a question from the run',
      ),
    );
    const wt = await withIntegration(dir);
    const file = join(dir, 'plan/QUEUE.md');
    writeFileSync(
      file,
      withWaiting(readFileSync(file, 'utf8'), 'W02: an answer is owed'),
    );
    commitAll(dir, 'queue: a line added while planning');
    // Plain git conflicts here: both sides added a line at the same place.
    assert.throws(() =>
      git(dir, 'merge-tree', '--write-tree', 'main', 'auto/integration'),
    );

    const r = await preflight(dir, {
      trailers: ['Co-Authored-By: Test <t@example.com>'],
    });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.moved, [
      'merged main into auto/integration (1 commits; plan/QUEUE.md merged item by item)',
      'fast-forwarded main to auto/integration (2 commits)',
    ]);
    assert.match(
      git(dir, 'log', '-1', '--format=%b', 'auto/integration'),
      /\n\nCo-Authored-By: Test <t@example\.com>\nQueue-Runner: queue-tool$/,
    );
    const queue = readFileSync(file, 'utf8');
    assert.match(queue, /- W03: a question from the run/);
    assert.match(queue, /- W02: an answer is owed/);
    assert.match(queue, /W01 · Sign-in page\n- Status: done/);
    assert.doesNotMatch(queue, /^[<=>]{7}/m);
    assert.equal(
      git(dir, 'rev-parse', 'main'),
      git(dir, 'rev-parse', 'auto/integration'),
    );
    assert.equal(git(dir, 'status', '--porcelain'), '');
    assert.equal(git(wt, 'status', '--porcelain'), '');
  });

  it('merges code the trunk took meanwhile too, and says no verify ran on the result', async () => {
    const dir = makeRepo({ over: NO_ARCHIVE });
    git(dir, 'branch', 'auto/integration');
    git(dir, 'switch', '-q', 'auto/integration');
    writeFileSync(join(dir, 'landed.txt'), 'W01\n');
    commitAll(dir, 'Do W01\n\nQueue item W01.');
    git(dir, 'switch', '-q', 'main');
    await withIntegration(dir);
    writeFileSync(join(dir, 'app.txt'), 'changed on the trunk\n');
    commitAll(dir, 'a fix made by hand');

    const r = await preflight(dir);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.moved, [
      'merged main into auto/integration (1 commits)',
      'fast-forwarded main to auto/integration (2 commits)',
    ]);
    assert.match(
      r.notes.join('\n'),
      /no verify has run on[^\n]*\(app\.txt\): run verify/,
    );
    assert.equal(readFileSync(join(dir, 'app.txt'), 'utf8'), 'changed on the trunk\n');
    assert.ok(existsSync(join(dir, 'landed.txt')));
  });

  it('stops on a change both sides made to one field, both branches as they were', async () => {
    const dir = makeRepo({ over: NO_ARCHIVE });
    runLanded(dir);
    const wt = await withIntegration(dir);
    const file = join(dir, 'plan/QUEUE.md');
    writeFileSync(
      file,
      readFileSync(file, 'utf8').replace('Status: ready', 'Status: blocked: rescoped'),
    );
    commitAll(dir, 'queue: W01 held');
    const before = [
      git(dir, 'rev-parse', 'main'),
      git(dir, 'rev-parse', 'auto/integration'),
    ];

    const r = await preflight(dir);
    assert.equal(r.stop, 'merge-failed', JSON.stringify(r));
    assert.deepEqual(r.conflict.files, ['plan/QUEUE.md']);
    assert.deepEqual(
      r.conflict.queue.map((c) => [c.where, c.run, c.trunk]),
      [['W01 · Status', '- Status: done', '- Status: blocked: rescoped']],
    );
    assert.match(r.problem, /the owner's to settle/);
    assert.deepEqual(r.moved, []);
    assert.deepEqual(
      [git(dir, 'rev-parse', 'main'), git(dir, 'rev-parse', 'auto/integration')],
      before,
    );
    assert.equal(git(wt, 'status', '--porcelain'), '', 'the merge was aborted');
    assert.throws(() => git(wt, 'rev-parse', '-q', '--verify', 'MERGE_HEAD'));
  });

  // The two each a commit on: the trunk's a plan edit git merges cleanly.
  const eachMoved = () => {
    const dir = makeRepo({ over: NO_ARCHIVE });
    runLanded(dir);
    writeFileSync(join(dir, 'plan/QUEUE.md'), `${QUEUE}\n<!-- note -->\n`);
    commitAll(dir, 'queue: a note');
    return dir;
  };

  it('makes the integration worktree again when it is gone, and merges there', async () => {
    const dir = eachMoved();
    const cfg = await projectConfig(dir);
    const wt = join(cfg.worktreeRoot, 'integration');
    assert.equal(existsSync(wt), false);
    const r = await preflight(dir);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.moved, [
      'merged main into auto/integration (1 commits)',
      'fast-forwarded main to auto/integration (2 commits)',
    ]);
    assert.equal(git(wt, 'symbolic-ref', '--short', 'HEAD'), 'auto/integration');
    assert.equal(existsSync(join(cfg.worktreeRoot, 'MERGING')), false);
  });

  it('stops, moving nothing, when the integration worktree is not fit to merge in', async () => {
    const dir = eachMoved();
    const before = [
      git(dir, 'rev-parse', 'main'),
      git(dir, 'rev-parse', 'auto/integration'),
    ];
    const same = () =>
      assert.deepEqual(
        [git(dir, 'rev-parse', 'main'), git(dir, 'rev-parse', 'auto/integration')],
        before,
      );
    // One holding work nobody committed is not merged into either.
    const wt = await withIntegration(dir);
    writeFileSync(join(wt, 'half.txt'), 'half done\n');
    const dirty = await preflight(dir);
    assert.equal(dirty.stop, 'trunk-diverged', JSON.stringify(dirty));
    assert.match(
      dirty.problem,
      /have each moved, and the integration worktree has uncommitted changes \(half\.txt\)/,
    );
    same();
    rmSync(join(wt, 'half.txt'));

    // Nor one that is not on the branch: the merge would go wherever it is.
    git(wt, 'switch', '-q', '--detach');
    const detached = await preflight(dir);
    assert.equal(detached.stop, 'trunk-diverged', JSON.stringify(detached));
    assert.match(detached.problem, /is on a detached HEAD, not auto\/integration/);
    same();
    git(wt, 'switch', '-q', '-c', 'elsewhere');
    const elsewhere = await preflight(dir);
    assert.equal(elsewhere.stop, 'trunk-diverged', JSON.stringify(elsewhere));
    assert.match(elsewhere.problem, /is on elsewhere, not auto\/integration/);
    same();
    assert.equal(git(wt, 'rev-parse', 'elsewhere'), before[1], 'nothing merged into it');
  });

  it('lets one session merge them at a time, and takes over a lock left behind', async () => {
    const dir = eachMoved();
    const cfg = await projectConfig(dir);
    await withIntegration(dir);
    const lock = join(cfg.worktreeRoot, 'MERGING');
    mkdirSync(lock);
    const before = git(dir, 'rev-parse', 'auto/integration');
    const busy = await preflight(dir);
    assert.equal(busy.stop, 'trunk-diverged', JSON.stringify(busy));
    assert.match(busy.problem, /another session is merging them at this moment/);
    assert.equal(git(dir, 'rev-parse', 'auto/integration'), before);
    assert.ok(existsSync(lock), "the other session's lock stays");

    // Left by a merge that was killed: minutes old, it holds nobody.
    const old = new Date(Date.now() - 10 * MINUTE);
    utimesSync(lock, old, old);
    const r = await preflight(dir);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(existsSync(lock), false);
  });

  it('says why in its own words when the merge fails with no conflict to settle', async () => {
    // A merge git makes cleanly, and a hook then refuses.
    const refused = eachMoved();
    const wt = await withIntegration(refused);
    writeFileSync(
      join(refused, '.git', 'hooks', 'pre-merge-commit'),
      '#!/bin/sh\necho "refused by a hook" >&2\nexit 1\n',
      { mode: 0o755 },
    );
    const r = await preflight(refused);
    assert.equal(r.stop, 'merge-failed', JSON.stringify(r));
    assert.deepEqual(r.conflict, { files: [], queue: [] });
    assert.equal(
      r.problem,
      'main does not merge into auto/integration: refused by a hook',
    );
    assert.equal(git(wt, 'status', '--porcelain'), '');

    // A merge the engine resolved, and a hook then refuses its commit: not a conflict either.
    const resolved = makeRepo({ over: NO_ARCHIVE });
    runLanded(resolved, (q) => withWaiting(q, 'W03: a question from the run'));
    const wt2 = await withIntegration(resolved);
    const file = join(resolved, 'plan/QUEUE.md');
    writeFileSync(
      file,
      withWaiting(readFileSync(file, 'utf8'), 'W02: an answer is owed'),
    );
    commitAll(resolved, 'queue: a line added while planning');
    writeFileSync(join(resolved, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n', {
      mode: 0o755,
    });
    const f = await preflight(resolved);
    assert.equal(f.stop, 'merge-failed', JSON.stringify(f));
    assert.match(f.problem, /: the engine could not complete the merge \(Command failed/);
    assert.doesNotMatch(f.problem, /the owner's to settle/);
    assert.equal(git(wt2, 'status', '--porcelain'), '');
    assert.throws(() => git(wt2, 'rev-parse', '-q', '--verify', 'MERGE_HEAD'));
  });

  it('says what it had committed when it stops on a conflict after its own plan commit', async () => {
    const dir = makeRepo({ over: NO_ARCHIVE });
    runLanded(dir);
    await withIntegration(dir);
    const file = join(dir, 'plan/QUEUE.md');
    writeFileSync(
      file,
      readFileSync(file, 'utf8').replace('Status: ready', 'Status: blocked: rescoped'),
    );
    const integration = git(dir, 'rev-parse', 'auto/integration');
    const r = await preflight(dir, { commitPlans: true });
    assert.equal(r.stop, 'merge-failed', JSON.stringify(r));
    assert.deepEqual(r.moved, ['committed 1 plan files on main']);
    assert.equal(r.conflict.queue[0].where, 'W01 · Status');
    assert.equal(git(dir, 'rev-parse', 'auto/integration'), integration);
    assert.equal(git(dir, 'log', '-1', '--format=%s'), 'queue: plan edits before run');
  });

  // What a no-merge run left said goes only once the trunk has taken that run's work.
  it('keeps NO-MERGE through a stop that left the trunk behind', async () => {
    const dir = makeRepo({ over: NO_ARCHIVE });
    runLanded(dir);
    await withIntegration(dir);
    const cfg = await projectConfig(dir);
    const held = join(cfg.worktreeRoot, NO_MERGE_FILE);
    writeFileSync(held, '');
    const file = join(dir, 'plan/QUEUE.md');
    writeFileSync(
      file,
      readFileSync(file, 'utf8').replace('Status: ready', 'Status: blocked: rescoped'),
    );
    commitAll(dir, 'queue: W01 held');
    const stopped = await preflight(dir);
    assert.equal(stopped.stop, 'merge-failed', JSON.stringify(stopped));
    assert.ok(existsSync(held), 'the trunk has not taken the run: still held');
    // Settled as the run has it, catch-up still leaves the trunk to the owner's launch.
    writeFileSync(file, readFileSync(file, 'utf8').replace('blocked: rescoped', 'done'));
    commitAll(dir, 'queue: W01 as the run has it');
    assert.equal((await catchUp(dir)).stop, 'no-merge');
    const launched = await preflight(dir);
    assert.equal(launched.ok, true, JSON.stringify(launched));
    assert.equal(existsSync(held), false);
  });

  it('commits no plan edit that leaves the queue with a problem it did not have', async () => {
    const dir = makeRepo({ over: NO_ARCHIVE });
    const file = join(dir, 'plan/QUEUE.md');
    writeFileSync(file, QUEUE.replace('### W03 ·', '### W01 ·'));
    const head = git(dir, 'rev-parse', 'HEAD');
    const r = await preflight(dir, { commitPlans: true });
    assert.equal(r.stop, 'queue-problems', JSON.stringify(r));
    assert.deepEqual(r.problems, ['W01: two items share this id']);
    assert.deepEqual(r.files, ['plan/QUEUE.md']);
    assert.equal(git(dir, 'rev-parse', 'HEAD'), head, 'nothing was committed');
    assert.match(git(dir, 'status', '--porcelain'), /plan\/QUEUE\.md/);

    // A problem the committed queue already has is not this edit's: it is committed over.
    git(dir, ...IDENTITY, 'commit', '-q', '-m', 'queue: two W01s', '--', 'plan/QUEUE.md');
    writeFileSync(file, `${readFileSync(file, 'utf8')}\n<!-- note -->\n`);
    const again = await preflight(dir, { commitPlans: true });
    assert.equal(again.ok, true, JSON.stringify(again));
    assert.deepEqual(again.moved, ['committed 1 plan files on main']);
  });

  it('checks the queue also when git lists its folder, not the file', async () => {
    const dir = makeRepo({ over: NO_ARCHIVE });
    // A plan folder git does not track yet: status prints the folder, never the queue.
    git(dir, 'rm', '-r', '-q', '--cached', 'plan');
    git(dir, ...IDENTITY, 'commit', '-q', '-m', 'plan folder untracked');
    writeFileSync(join(dir, 'plan/QUEUE.md'), QUEUE.replace('### W03 ·', '### W01 ·'));
    assert.equal(git(dir, 'status', '--porcelain', '--', 'plan/'), '?? plan/');
    const head = git(dir, 'rev-parse', 'HEAD');
    const r = await preflight(dir, { commitPlans: true });
    assert.equal(r.stop, 'queue-problems', JSON.stringify(r));
    assert.deepEqual(r.problems, ['W01: two items share this id']);
    assert.equal(git(dir, 'rev-parse', 'HEAD'), head, 'nothing was committed');
  });

  it('counts ready items after the upstream merges, not before', async () => {
    const dir = makeRepo({ queue: QUEUE.replaceAll('Status: ready', 'Status: planned') });
    const other = withOrigin(dir);
    const file = join(other, 'plan/QUEUE.md');
    writeFileSync(
      file,
      readFileSync(file, 'utf8').replace(
        '### W01 · Sign-in page\n- Status: planned',
        '### W01 · Sign-in page\n- Status: ready',
      ),
    );
    commitAll(other, 'queue: W01 ready');
    git(other, 'push', '-q', 'origin', 'main');

    const r = await preflight(dir);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.moved, ['merged origin/main into main']);
    assert.deepEqual(r.readyIds, ['W01']);
  });

  it('still says nothing is ready after the trunk moved, with what moved', async () => {
    const dir = makeRepo({ over: NO_ARCHIVE });
    runLanded(dir, (q) => q.replaceAll('Status: ready', 'Status: done'));
    const r = await preflight(dir);
    assert.equal(r.stop, 'nothing-ready');
    assert.deepEqual(r.moved, ['fast-forwarded main to auto/integration (1 commits)']);
    assert.equal(r.counts.done, 2);
  });

  const IN_PROGRESS = (q) => q.replace('Status: ready', 'Status: in-progress (web)');

  it('refuses while a run is live, unless forced, and --force clears its marker', async () => {
    const dir = makeRepo();
    runLanded(dir, IN_PROGRESS);
    const { file } = await markedRun(dir, { quiet: 5 * MINUTE });
    const head = git(dir, 'rev-parse', 'HEAD');
    const r = await preflight(dir);
    assert.equal(r.stop, 'run-in-progress', JSON.stringify(r));
    assert.deepEqual(r.items, [{ id: 'W01', slot: 'web', where: 'auto/integration' }]);
    assert.match(r.problem, /run wf_test-1 is going[^]*written 5 minutes ago/);
    assert.match(r.problem, /--force/);
    assert.equal(git(dir, 'rev-parse', 'HEAD'), head, 'nothing moved');
    assert.ok(existsSync(file), 'the live run keeps its marker');

    const forced = await preflight(dir, { force: true });
    assert.equal(forced.ok, true, JSON.stringify(forced));
    assert.match(
      forced.notes.join('\n'),
      /launched over run wf_test-1 \(--force\), in progress: W01/,
    );
    assert.equal(forced.resumedDeadRun, undefined, 'forced, not judged dead');
    assert.equal(existsSync(file), false, 'the new run writes its own marker');
  });

  it('refuses a live run between picks, with no item in progress', async () => {
    const dir = makeRepo();
    await markedRun(dir, { quiet: MINUTE });
    const r = await preflight(dir);
    assert.equal(r.stop, 'run-in-progress', JSON.stringify(r));
    assert.deepEqual(r.items, []);
    assert.doesNotMatch(r.problem, /in progress:/);
  });

  it('a run just short of the quiet threshold is still live', async () => {
    const dir = makeRepo();
    runLanded(dir, IN_PROGRESS);
    await markedRun(dir, { quiet: DEAD_AFTER_MS - MINUTE });
    assert.equal((await preflight(dir)).stop, 'run-in-progress');
  });

  it('resumes the items of a run gone quiet, naming it, with no --force', async () => {
    const dir = makeRepo();
    runLanded(dir, IN_PROGRESS);
    const { file } = await markedRun(dir, { quiet: DEAD_AFTER_MS + 2 * MINUTE });
    const r = await preflight(dir);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.resumedDeadRun.runId, 'wf_test-1');
    assert.equal(r.resumedDeadRun.quietMinutes, 32);
    assert.deepEqual(
      r.resumedDeadRun.items.map((i) => i.id),
      ['W01'],
    );
    assert.match(
      r.notes.join('\n'),
      /resumed-dead-run: W01 [^\n]*left in progress by run wf_test-1 \(its transcript folder has been quiet for 32 minutes\)/,
    );
    assert.equal(existsSync(file), false, 'the dead marker is cleared at launch');
  });

  it('keeps a dead marker when it stops short of a launch, so the next try still names the run', async () => {
    const dir = makeRepo();
    runLanded(dir, IN_PROGRESS);
    const { file } = await markedRun(dir, { quiet: DEAD_AFTER_MS + MINUTE });
    writeFileSync(join(dir, 'plan/QUEUE.md'), `${QUEUE}\n<!-- edit -->\n`);
    const r = await preflight(dir);
    assert.equal(r.stop, 'uncommitted-plans', JSON.stringify(r));
    assert.ok(existsSync(file));
    const dry = await preflight(dir, { commitPlans: true, dryRun: true });
    assert.equal(dry.resumedDeadRun.runId, 'wf_test-1', JSON.stringify(dry));
    assert.ok(existsSync(file), 'a dry run clears nothing');
  });

  it('resumes items in progress with no marker at all: that run ended', async () => {
    const dir = makeRepo();
    runLanded(dir, IN_PROGRESS);
    const r = await preflight(dir);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.resumedDeadRun.runId, null);
    assert.equal(r.resumedDeadRun.quietMinutes, undefined);
    assert.match(r.resumedDeadRun.why, /no run marker/);
    assert.match(r.notes.join('\n'), /resumed-dead-run: W01 /);
    assert.doesNotMatch(r.notes.join('\n'), /stopped by/);
  });

  it('says which step a fast stop left an item at', async () => {
    const dir = makeRepo();
    runLanded(dir, IN_PROGRESS);
    const cfg = await projectConfig(dir);
    mkdirSync(join(cfg.worktreeRoot, 'checkpoints'), { recursive: true });
    writeFileSync(
      join(cfg.worktreeRoot, 'checkpoints', 'W01.json'),
      JSON.stringify({ id: 'W01', slot: 'web', at: 'review', record: {} }),
    );
    const r = await preflight(dir);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.resumedDeadRun.items[0].stoppedAt, 'review');
    assert.equal(
      r.resumedDeadRun.why,
      'stopped by /silkie:stop; each resumes where it stopped',
    );
    assert.match(
      r.notes.join('\n'),
      /resumed-dead-run: W01 \([^)]*, stopped by \/silkie:stop before review\)/,
    );
  });

  it('says a run ended without finishing when not every item a fast stop left', async () => {
    const dir = makeRepo();
    runLanded(dir, (q) =>
      IN_PROGRESS(q).replace('Status: ready', 'Status: in-progress (web-2)'),
    );
    const cfg = await projectConfig(dir);
    mkdirSync(join(cfg.worktreeRoot, 'checkpoints'), { recursive: true });
    writeFileSync(
      join(cfg.worktreeRoot, 'checkpoints', 'W01.json'),
      JSON.stringify({ id: 'W01', slot: 'web', at: 'review', record: {} }),
    );
    const r = await preflight(dir);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.resumedDeadRun.items.length, 2);
    assert.match(r.resumedDeadRun.why, /no run marker: that run ended without finishing/);
  });

  it('asks, as before, about a marker that names no transcript folder', async () => {
    const dir = makeRepo();
    runLanded(dir, IN_PROGRESS);
    const { file } = await markedRun(dir, { dir: false, markedAgo: 3 * 60 * MINUTE });
    const r = await preflight(dir);
    assert.equal(r.stop, 'run-in-progress', JSON.stringify(r));
    assert.equal(r.run.state, 'unknown');
    assert.match(r.problem, /recorded no transcript folder[^]*--force/);
    assert.ok(existsSync(file));
    assert.equal((await preflight(dir, { force: true })).ok, true);
  });

  it('a launch that never started an agent soon stops counting as a run', async () => {
    const dir = makeRepo();
    const fresh = await markedRun(dir, { agents: 0, quiet: NEVER_STARTED_MS - 10_000 });
    assert.equal(runLiveness(fresh.cfg).state, 'live', 'still starting');
    // What an agent leaves beside its transcript is not one.
    writeFileSync(join(fresh.transcripts, 'agent-a1.meta.json'), '{}');
    const { cfg, file } = await markedRun(dir, {
      agents: 0,
      quiet: NEVER_STARTED_MS + 10_000,
    });
    const run = runLiveness(cfg);
    assert.equal(run.state, 'dead');
    assert.match(run.why, /never started an agent/);
    const r = await preflight(dir);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.resumedDeadRun, undefined, 'nothing was in progress to resume');
    assert.equal(existsSync(file), false);
  });

  it('a marker whose folder is gone is live only while the launch is fresh', async () => {
    const dir = makeRepo();
    const { cfg, transcripts } = await markedRun(dir, { quiet: 5_000 });
    rmSync(transcripts, { recursive: true });
    assert.equal(runLiveness(cfg).state, 'live');
    assert.equal(runLiveness(cfg, Date.now() + NEVER_STARTED_MS).state, 'dead');
  });

  it('a run quiet through a sleep is live until it has stayed quiet awake too', async () => {
    const dir = makeRepo();
    runLanded(dir, IN_PROGRESS);
    const { cfg } = await markedRun(dir, { quiet: 3 * 60 * MINUTE });
    const now = Date.now();
    const justWoke = runLiveness(cfg, now, now - 2 * MINUTE);
    assert.equal(justWoke.state, 'live');
    assert.equal(justWoke.wokeMinutes, 2);
    assert.equal(runLiveness(cfg, now, now - WAKE_GRACE_MS - MINUTE).state, 'dead');
    clock.woke = () => Date.now() - 2 * MINUTE;
    try {
      const r = await preflight(dir);
      assert.equal(r.stop, 'run-in-progress', JSON.stringify(r));
      assert.match(
        r.problem,
        /may still be going[^]*quiet for 180 minutes, but this machine woke 2 minutes ago/,
      );
      // The watch and stop read the same clock: no run-died, and a stop request is written.
      const said = [];
      let polls = 0;
      await questions(dir, {
        watch: 60,
        say: (l) => said.push(l),
        wait: async () => {
          if (++polls === 2) clock.woke = () => Date.now() - WAKE_GRACE_MS - MINUTE;
        },
      });
      assert.deepEqual(said, [
        'run-died wf_test-1 (its transcript folder has been quiet for 180 minutes)',
      ]);
      assert.equal(polls, 2, 'live while just woken, dead once the grace has passed');
      clock.woke = () => Date.now() - 2 * MINUTE;
      assert.equal((await stopRun(dir)).written, true);
    } finally {
      clock.woke = () => 0;
    }
  });

  it("reads the machine's last wake from kern.waketime, in milliseconds", () => {
    assert.equal(
      parseWake('{ sec = 1795827475, usec = 240320 } Fri Nov 27 19:57:55 2026\n'),
      1795827475000,
    );
    assert.equal(parseWake(''), 0, 'no such sysctl: never woke, so no grace');
    assert.equal(parseWake('sysctl: unknown oid'), 0);
  });

  it('one file that vanishes as the folder is read does not hide the others', async () => {
    const dir = makeRepo();
    const { cfg, transcripts } = await markedRun(dir, {
      quiet: MINUTE,
      markedAgo: 20 * MINUTE,
    });
    symlinkSync(join(transcripts, 'gone'), join(transcripts, '.aaa.tmp'));
    const run = runLiveness(cfg);
    assert.equal(run.state, 'live', JSON.stringify(run));
    assert.equal(run.quietMinutes, 1);
  });

  it('keeps a dead marker at a nothing-ready stop too', async () => {
    const dir = makeRepo({
      queue: QUEUE.replace(/Status: ready/g, 'Status: needs-plan'),
    });
    const { file } = await markedRun(dir, { quiet: DEAD_AFTER_MS + MINUTE });
    const r = await preflight(dir);
    assert.equal(r.stop, 'nothing-ready', JSON.stringify(r));
    assert.ok(existsSync(file));
  });

  it('counts a resumed item at the plan-edits stop, and not one in a lane the run leaves out', async () => {
    const dir = makeRepo({
      queue: QUEUE.replace(/Status: ready/g, 'Status: needs-plan'),
      over: { lanes: twoLanes.lanes },
    });
    runLanded(dir, (q) => q.replace('Status: needs-plan', 'Status: in-progress (web)'));
    assert.equal((await preflight(dir, { argsText: 'api' })).stop, 'nothing-ready');
    writeFileSync(
      join(dir, 'plan/QUEUE.md'),
      `${readFileSync(join(dir, 'plan/QUEUE.md'), 'utf8')}\n<!-- edit -->\n`,
    );
    const r = await preflight(dir);
    assert.equal(r.stop, 'uncommitted-plans', JSON.stringify(r));
    assert.deepEqual(r.readyIds, ['W01']);
  });

  it('counts the items it resumes as work, when nothing else is ready', async () => {
    const dir = makeRepo({
      queue: QUEUE.replace(/Status: ready/g, 'Status: needs-plan'),
    });
    runLanded(dir, (q) => q.replace('Status: needs-plan', 'Status: in-progress (web)'));
    const r = await preflight(dir);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.readyIds, ['W01']);
    assert.deepEqual(r.ready, { web: 1 });
    assert.equal(r.resumedDeadRun.items[0].id, 'W01');
  });

  it('says so when it replaces a dead run that left nothing in progress', async () => {
    const dir = makeRepo();
    await markedRun(dir, { quiet: DEAD_AFTER_MS + MINUTE });
    const r = await preflight(dir);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.match(
      r.notes.join('\n'),
      /run wf_test-1 died with nothing in progress \(its transcript folder has been quiet for 31 minutes\)/,
    );
  });

  it('removes a STOP no live run owns, and leaves a live run its own', async () => {
    const dir = makeRepo();
    const cfg = await projectConfig(dir);
    const stopFile = join(cfg.worktreeRoot, 'STOP');
    mkdirSync(cfg.worktreeRoot, { recursive: true });
    writeFileSync(stopFile, '');
    const dry = await preflight(dir, { dryRun: true });
    assert.match(dry.notes.join('\n'), /would remove a stale .*STOP/);
    assert.ok(existsSync(stopFile), 'a dry run removes nothing');
    const r = await preflight(dir);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.match(r.notes.join('\n'), /removed a stale .*STOP: no live run owned it/);
    assert.equal(existsSync(stopFile), false);

    writeFileSync(stopFile, '');
    await markedRun(dir, { quiet: MINUTE });
    assert.equal((await preflight(dir)).stop, 'run-in-progress');
    assert.ok(existsSync(stopFile), "the live run's stop request stands");
    // --force says that run is over: its stop request goes with it.
    assert.equal((await preflight(dir, { force: true })).ok, true);
    assert.equal(existsSync(stopFile), false);
  });

  it('finds in-progress items in the integration worktree too', async () => {
    const dir = makeRepo();
    const cfg = await projectConfig(dir);
    const file = join(cfg.worktreeRoot, 'integration', 'plan/QUEUE.md');
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, QUEUE.replace('Status: ready', 'Status: in-progress (web)'));
    assert.deepEqual(
      inProgressItems(dir, cfg).map((i) => [i.id, i.where]),
      [['W01', 'the integration worktree']],
    );
  });

  it('takes its arguments and attribution on stdin, past any quoting', () => {
    const dir = makeRepo();
    const input = [
      'args: 1 plan 0 updates none',
      "trailer: Co-Authored-By: O'Brien Bot <bot@example.com>",
      'trailer: Session: https://example.com/a b',
      '',
    ].join('\n');
    assert.deepEqual(parseStdinInput(input), {
      argsText: '1 plan 0 updates none',
      trailers: [
        "Co-Authored-By: O'Brien Bot <bot@example.com>",
        'Session: https://example.com/a b',
      ],
    });
    assert.throws(() => parseStdinInput('maxItems 2'), /stdin line not understood/);
    const cli = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL('./launch.mjs', import.meta.url)),
        'preflight',
        '--repo',
        dir,
        '--stdin',
      ],
      { input, encoding: 'utf8' },
    );
    const r = JSON.parse(cli.stdout);
    assert.equal(r.ok, true, cli.stdout);
    // What was passed, for the start note; the config stays in the script, unprinted.
    assert.equal(r.args, undefined);
    assert.deepEqual(r.passed, {
      mergeToTrunk: true,
      maxItems: 1,
      planSlot: false,
      commitTrailer:
        "Co-Authored-By: O'Brien Bot <bot@example.com>\nSession: https://example.com/a b",
    });
    assert.doesNotMatch(cli.stdout, /"verifier"/);
    assert.match(
      readFileSync(r.scriptPath, 'utf8'),
      /O'Brien Bot <bot@example\.com>\\nSession/,
    );
  });

  it('a dry run prepares no launch: no script, no token, and no path to launch', async () => {
    const dir = makeRepo();
    const real = await preflight(dir, { argsText: '1' });
    const before = readFileSync(real.scriptPath, 'utf8');
    const token = readFileSync(launchFile(real.args.project), 'utf8');
    const r = await preflight(dir, { argsText: '5', dryRun: true });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.scriptPath, undefined);
    assert.equal(
      readFileSync(real.scriptPath, 'utf8'),
      before,
      'and it leaves the last one',
    );
    assert.equal(readFileSync(launchFile(real.args.project), 'utf8'), token);
  });

  it('says what the arguments asked for on a stop too, once they are read', async () => {
    const empty = makeRepo({
      queue: QUEUE.replace(/Status: ready/g, 'Status: needs-plan'),
    });
    const nothing = await preflight(empty, { argsText: '3 no-merge' });
    assert.equal(nothing.stop, 'nothing-ready');
    assert.deepEqual(nothing.passed, { mergeToTrunk: false, maxItems: 3 });

    const dir = makeRepo();
    await markedRun(dir, { quiet: MINUTE });
    const live = await preflight(dir, { argsText: '2' });
    assert.equal(live.stop, 'run-in-progress');
    assert.deepEqual(live.passed, { mergeToTrunk: true, maxItems: 2 });

    const bad = await preflight(dir, { argsText: 'no-merg' });
    assert.equal(bad.stop, 'arguments');
    assert.equal(bad.passed, undefined, 'nothing was understood to pass');

    // And through the CLI, where a session reads it.
    const withArgs = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL('./launch.mjs', import.meta.url)),
        'preflight',
        '--repo',
        empty,
        '--stdin',
      ],
      { input: 'args: 3 nomerge\n', encoding: 'utf8' },
    );
    assert.deepEqual(JSON.parse(withArgs.stdout).passed, {
      mergeToTrunk: false,
      maxItems: 3,
    });
  });

  it('a preflight that stops leaves nothing launchable from the one before', async () => {
    const dir = makeRepo();
    const ok = await preflight(dir, { argsText: '1' });
    assert.ok(existsSync(ok.scriptPath) && existsSync(launchFile(ok.args.project)));
    writeFileSync(join(dir, 'plan/QUEUE.md'), `${QUEUE}\n<!-- edit -->\n`);
    assert.equal((await preflight(dir)).stop, 'uncommitted-plans');
    assert.equal(existsSync(ok.scriptPath), false);
    assert.equal(existsSync(launchFile(ok.args.project)), false);
  });

  // Each early stop on its own, before the trunk or liveness is looked at.
  const earlyStops = {
    arguments: { argsText: 'two' },
    'no-queue': { before: (dir) => rmSync(join(dir, 'plan/QUEUE.md')) },
    'not-on-trunk': { before: (dir) => git(dir, 'switch', '-q', '-c', 'feature') },
  };
  for (const [reason, { argsText, before }] of Object.entries(earlyStops)) {
    it(`a preflight that stops at ${reason} leaves nothing launchable from the one before`, async () => {
      const dir = makeRepo();
      const ok = await preflight(dir, { argsText: '1' });
      before?.(dir);
      assert.equal((await preflight(dir, { argsText })).stop, reason);
      assert.equal(existsSync(launchFile(ok.args.project)), false, 'the token');
      assert.equal(existsSync(ok.scriptPath), false, 'the launch copy');
    });
  }

  it('a preflight that stops at not-a-repo removes the token, with no git folder to look in', async () => {
    const dir = makeRepo();
    const ok = await preflight(dir, { argsText: '1' });
    rmSync(join(dir, '.git'), { recursive: true, force: true });
    assert.equal((await preflight(dir)).stop, 'not-a-repo');
    assert.equal(existsSync(launchFile(ok.args.project)), false);
  });

  it("an early stop leaves a live run's launch alone", async () => {
    const dir = makeRepo();
    const ok = await preflight(dir, { argsText: '1' });
    await markedRun(dir, { quiet: 5_000 });
    assert.equal((await preflight(dir, { argsText: 'two' })).stop, 'arguments');
    assert.ok(
      existsSync(launchFile(ok.args.project)),
      'its first command may yet take it',
    );
    assert.ok(existsSync(ok.scriptPath));
  });

  it('a preflight with --force over a live run clears its launch, even at a later stop', async () => {
    const dir = makeRepo();
    const ok = await preflight(dir, { argsText: '1' });
    await markedRun(dir, { quiet: 5_000 });
    writeFileSync(join(dir, 'plan/QUEUE.md'), `${QUEUE}\n<!-- edit -->\n`);
    assert.equal((await preflight(dir, { force: true })).stop, 'uncommitted-plans');
    assert.equal(existsSync(launchFile(ok.args.project)), false);
  });

  it("a refusal for a live run leaves that run's launch alone", async () => {
    const dir = makeRepo();
    const ok = await preflight(dir, { argsText: '1' });
    await markedRun(dir, { quiet: 5_000 });
    assert.equal((await preflight(dir)).stop, 'run-in-progress');
    assert.ok(
      existsSync(launchFile(ok.args.project)),
      'its first command may yet take it',
    );
    assert.ok(existsSync(ok.scriptPath));
  });

  it('prepares one launch: the token in the script is the one waiting, new each time', async () => {
    const dir = makeRepo();
    const first = await preflight(dir, { argsText: '1' });
    const waiting = () => readFileSync(launchFile(first.args.project), 'utf8').trim();
    assert.match(first.args.launchToken, /^[0-9a-f]{16}$/);
    assert.equal(waiting(), first.args.launchToken);
    assert.ok(
      readFileSync(first.scriptPath, 'utf8').includes(`"launchToken":"${waiting()}"`),
    );
    const second = await preflight(dir, { argsText: '1' });
    assert.notEqual(second.args.launchToken, first.args.launchToken);
    assert.equal(waiting(), second.args.launchToken);
  });

  it('each launch writes its own arguments over the last', async () => {
    const dir = makeRepo();
    const first = await preflight(dir, { argsText: '1' });
    const second = await preflight(dir, { argsText: '2 no-merge' });
    assert.equal(second.scriptPath, first.scriptPath);
    const written = readFileSync(second.scriptPath, 'utf8');
    assert.match(written, /const LAUNCH_ARGS = \{"mergeToTrunk":false,"maxItems":2,/);
  });

  it('writes arguments no JSON-in-JavaScript trap can change', () => {
    const args = {
      project: { text: 'a $& $1 `tick` ${x} \u2028 \u2029 </script> \\ "q" é' },
    };
    const text = launchScript(
      args,
      'before\nconst LAUNCH_ARGS = null;\nreturn LAUNCH_ARGS;\n',
    );
    assert.doesNotMatch(text, /[\u2028\u2029]/);
    const back = new Function(text.replace('before\n', ''))();
    assert.deepEqual(back, args);
    assert.throws(
      () => launchScript(args, 'no such line'),
      /no single "const LAUNCH_ARGS = null;"/,
    );
    assert.throws(
      () => launchScript(args, 'const LAUNCH_ARGS = null;\nconst LAUNCH_ARGS = null;'),
      /no single/,
    );
  });

  it('the script it writes launches the runner with no args given (stub agents, no tokens)', async () => {
    const dir = makeRepo();
    const r = await preflight(dir, { argsText: '1' });
    assert.equal(r.ok, true, JSON.stringify(r));
    const { makeWorld, runWith } = createHarness({
      project: r.args.project,
      queue: readFileSync(join(dir, 'plan/QUEUE.md'), 'utf8'),
      run: compile(readFileSync(r.scriptPath, 'utf8')),
    });
    const world = makeWorld({ implement: { W01: [doneImpl('W01')] } });
    const { result } = await runWith(world, null);
    assert.equal(result.error, undefined, JSON.stringify(result));
    assert.deepEqual(
      world.events.filter((e) => e.startsWith('start:')),
      ['start:W01'],
      'maxItems came from the script',
    );
    assert.ok(
      !world.events.includes('preflight:plans'),
      "the run doesn't repeat the preflight's plan-edits check against a planning session",
    );
    assert.ok(world.events.includes('probe:silkie:finding-verifier'));
    assert.ok(world.events.includes('setup'));
    assert.ok(world.prompts.setup.includes(`AUTO DIR: ${r.worktreeRoot}\n`));
  });
});

describe('preflight, archiving landed entries', () => {
  const LANDED = QUEUE.replace(
    '## Web lane\n',
    '## Web lane\n\n### W00 · Landed by hand\n- Status: done (committed by hand)\n- Lane: web\n- Scope: old work.\n',
  );

  it('moves them out before counting, and says so', async () => {
    const dir = makeRepo({ queue: LANDED });
    const r = await preflight(dir, { trailers: ['Co-Authored-By: T <t@example.com>'] });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.match(
      r.moved.join('\n'),
      /^archived 1 landed entries to plan\/archive\/QUEUE-\d{4}-\d{2}\.md/m,
    );
    const queue = readFileSync(join(dir, 'plan/QUEUE.md'), 'utf8');
    assert.match(
      queue,
      /### W00 · Landed by hand\n- Status: done \(committed by hand\)\n- Lane: web\n- Archived: /,
    );
    assert.doesNotMatch(queue, /old work/);
    assert.equal(git(dir, 'status', '--porcelain'), '');
    assert.match(
      git(dir, 'log', '-1', '--format=%B'),
      /Co-Authored-By: T <t@example.com>/,
    );
  });

  it('only says what it would move on a dry run', async () => {
    const dir = makeRepo({ queue: LANDED });
    const r = await preflight(dir, { dryRun: true });
    assert.match(r.notes.join('\n'), /would archive 1 landed entries/);
    assert.match(readFileSync(join(dir, 'plan/QUEUE.md'), 'utf8'), /old work/);
  });

  it("says it would archive after the fast-forward, which a dry run doesn't make", async () => {
    const dir = makeRepo({ queue: LANDED });
    git(dir, 'switch', '-q', '-c', 'auto/integration');
    writeFileSync(join(dir, 'landed.txt'), 'W01\n');
    commitAll(dir, 'W01 landed');
    git(dir, 'switch', '-q', 'main');
    const r = await preflight(dir, { dryRun: true });
    assert.match(
      r.notes.join('\n'),
      /would archive landed entries once main has taken auto\/integration/,
    );
    assert.doesNotMatch(r.notes.join('\n'), /queue not archived/);
  });

  it('says it would archive once uncommitted plan edits are committed', async () => {
    const dir = makeRepo({ queue: LANDED });
    writeFileSync(join(dir, 'plan/QUEUE.md'), `${LANDED}\n<!-- note -->\n`);
    const r = await preflight(dir, { dryRun: true, commitPlans: true });
    assert.match(
      r.notes.join('\n'),
      /would archive landed entries once the plan edits are committed/,
    );
    assert.doesNotMatch(r.notes.join('\n'), /queue not archived/);
  });

  it('leaves them over items in progress (--force), and when the config says never', async () => {
    const forced = makeRepo({
      queue: LANDED.replace('- Status: needs-plan', '- Status: in-progress (web)'),
    });
    const r = await preflight(forced, { force: true });
    assert.deepEqual(
      r.moved.filter((m) => m.startsWith('archived')),
      [],
    );
    const never = makeRepo({ queue: LANDED, over: { archive: { afterDays: false } } });
    const n = await preflight(never);
    assert.equal(n.ok, true, JSON.stringify(n));
    assert.match(readFileSync(join(never, 'plan/QUEUE.md'), 'utf8'), /old work/);
  });
});

describe('preflight, with the opt-in identity keys', () => {
  const ATTRIBUTION = [
    'Co-Authored-By: Test <t@example.com>',
    'Claude-Session: https://x.test/s',
  ];

  it('commitTrailers keeps only the listed lines, in the plan commit and commitTrailer', async () => {
    const dir = makeRepo({ over: { commitTrailers: ['Co-Authored-By'] } });
    writeFileSync(join(dir, 'plan/QUEUE.md'), `${QUEUE}\n<!-- note -->\n`);
    const r = await preflight(dir, { commitPlans: true, trailers: ATTRIBUTION });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.args.commitTrailer, 'Co-Authored-By: Test <t@example.com>');
    assert.equal(
      git(dir, 'log', '-1', '--format=%B'),
      'queue: plan edits before run\n\nCo-Authored-By: Test <t@example.com>',
    );
    const unset = await preflight(makeRepo(), { trailers: ATTRIBUTION });
    assert.equal(unset.args.commitTrailer, ATTRIBUTION.join('\n'));
  });

  it('gitEnv reaches the git commands it runs', async () => {
    const dir = makeRepo({ over: { gitEnv: { TZ: 'UTC-14' } } });
    writeFileSync(join(dir, 'plan/QUEUE.md'), `${QUEUE}\n<!-- note -->\n`);
    const r = await preflight(dir, { commitPlans: true });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.match(git(dir, 'log', '-1', '--format=%ai'), /\+1400$/);
  });

  // The last run's work, with a file naming `text`, and its integration worktree.
  const landed = (dir, text) => {
    git(dir, 'branch', 'auto/integration');
    git(dir, 'switch', '-q', 'auto/integration');
    writeFileSync(join(dir, 'landed.txt'), `${text}\n`);
    commitAll(dir, 'queue: W01 done');
    git(dir, 'switch', '-q', 'main');
  };

  it('redactPaths keeps a local path the run committed off the trunk', async () => {
    const dir = makeRepo({ over: { redactPaths: true } });
    const cfg = await projectConfig(dir);
    landed(dir, `log at ${cfg.worktreeRoot}/web/out.log`);
    const head = git(dir, 'rev-parse', 'HEAD');
    const r = await preflight(dir);
    assert.equal(r.stop, 'pre-merge-check', JSON.stringify(r));
    assert.match(r.problem, /redactPaths: .* names the worktree root/);
    assert.equal(git(dir, 'rev-parse', 'HEAD'), head);

    const clean = makeRepo({ over: { redactPaths: true } });
    landed(clean, 'W01');
    assert.equal((await preflight(clean)).ok, true);
  });

  it('preMergeCheck runs in the integration worktree before the trunk takes the run', async () => {
    const dir = makeRepo({ over: { preMergeCheck: 'test -f landed.txt && exit 4' } });
    const cfg = await projectConfig(dir);
    landed(dir, 'W01');
    const head = git(dir, 'rev-parse', 'HEAD');
    const missing = await preflight(dir);
    assert.equal(missing.stop, 'pre-merge-check');
    assert.match(missing.problem, /no integration worktree/);
    git(
      dir,
      'worktree',
      'add',
      '-q',
      join(cfg.worktreeRoot, 'integration'),
      'auto/integration',
    );
    const r = await preflight(dir);
    assert.equal(r.stop, 'pre-merge-check', JSON.stringify(r));
    assert.match(r.problem, /preMergeCheck .* failed \(4\)/);
    assert.equal(git(dir, 'rev-parse', 'HEAD'), head);
  });
});

// plan § 1b, mid-run: the trunk takes the run's work only where wrap-up's own merge would.
describe('catch-up', () => {
  // A live run whose marker records its merge setting, and a landing it made: a commit the
  // runner's landing marks, so verify has seen it.
  const going = async (dir, merge) => {
    const { file } = await markedRun(dir, { quiet: 5_000 });
    const marker = JSON.parse(readFileSync(file, 'utf8'));
    if (merge !== undefined) marker.merge = merge;
    writeFileSync(file, `${JSON.stringify(marker)}\n`);
  };
  const landedRun = (dir, { file = 'landed.txt', marked = true } = {}) => {
    git(dir, 'branch', 'auto/integration');
    git(dir, 'switch', '-q', 'auto/integration');
    writeFileSync(join(dir, file), 'W01\n');
    git(dir, 'add', '-A');
    git(
      dir,
      ...IDENTITY,
      'commit',
      '-q',
      '-m',
      'W01: landed',
      ...(marked ? ['-m', 'Queue item W01.'] : []),
    );
    git(dir, 'switch', '-q', 'main');
  };
  const head = (dir) => git(dir, 'rev-parse', 'main');

  it("fast-forwards the trunk to the run's landed work when the run may merge", async () => {
    const dir = makeRepo();
    landedRun(dir);
    await going(dir, true);
    const r = await catchUp(dir);
    assert.equal(r.ok, true, JSON.stringify(r));
    const sha = git(dir, 'rev-parse', 'auto/integration');
    assert.deepEqual(r.moved, [
      `fast-forwarded main to auto/integration at ${sha.slice(0, 7)} (1 commits)`,
    ]);
    assert.equal(head(dir), sha);
  });

  it('leaves the trunk under no-merge', async () => {
    const dir = makeRepo();
    landedRun(dir);
    await going(dir, false);
    const before = head(dir);
    const r = await catchUp(dir);
    assert.equal(r.stop, 'no-merge');
    assert.equal(head(dir), before);
  });

  it("leaves the trunk when the marker doesn't say (an older engine's run)", async () => {
    const dir = makeRepo();
    landedRun(dir);
    await going(dir);
    const before = head(dir);
    assert.equal((await catchUp(dir)).stop, 'no-merge');
    assert.equal(head(dir), before);
  });

  it('leaves the trunk while a change on auto/integration is unverified', async () => {
    const dir = makeRepo();
    landedRun(dir, { marked: false });
    await going(dir, true);
    const before = head(dir);
    const r = await catchUp(dir);
    assert.equal(r.stop, 'unverified', JSON.stringify(r));
    assert.match(r.problem, /landed\.txt/);
    assert.equal(head(dir), before);
  });

  it("leaves the trunk when the config's guards refuse", async () => {
    const dir = makeRepo({ over: { redactPaths: true } });
    const cfg = await projectConfig(dir);
    landedRun(dir);
    git(dir, 'switch', '-q', 'auto/integration');
    writeFileSync(join(dir, 'landed.txt'), `log at ${cfg.worktreeRoot}/web/out.log\n`);
    git(dir, 'add', '-A');
    git(dir, ...IDENTITY, 'commit', '-q', '-m', 'W02: landed', '-m', 'Queue item W02.');
    git(dir, 'switch', '-q', 'main');
    await going(dir, true);
    const before = head(dir);
    const r = await catchUp(dir);
    assert.equal(r.stop, 'pre-merge-check', JSON.stringify(r));
    assert.match(r.problem, /redactPaths/);
    assert.equal(head(dir), before);
  });

  // The run commits while a preMergeCheck runs: here the check itself stands in for it,
  // committing in the run's worktree, beside the one it is checking in.
  const integrationWorktree = (dir, cfg) =>
    git(
      dir,
      'worktree',
      'add',
      '-q',
      join(cfg.worktreeRoot, 'integration'),
      'auto/integration',
    );

  it('moves the trunk to the commit it checked, not to what the run committed since', async () => {
    const commitLater =
      "cd ../integration && printf 'x\\n' > code.js && git add -A && git -c user.name=T -c user.email=t@e commit -qm later";
    const dir = makeRepo({ over: { preMergeCheck: commitLater } });
    const cfg = await projectConfig(dir);
    landedRun(dir);
    const checked = git(dir, 'rev-parse', 'auto/integration');
    integrationWorktree(dir, cfg);
    await going(dir, true);
    const r = await catchUp(dir);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.notEqual(
      git(dir, 'rev-parse', 'auto/integration'),
      checked,
      'the run moved on',
    );
    assert.equal(head(dir), checked);
  });

  it("runs preMergeCheck on the commit itself, not on the run's worktree as it is", async () => {
    const dir = makeRepo({ over: { preMergeCheck: 'test ! -f landed.txt' } });
    const cfg = await projectConfig(dir);
    landedRun(dir);
    integrationWorktree(dir, cfg);
    // The run, mid-landing, has the file out of its worktree; the commit still holds it.
    rmSync(join(cfg.worktreeRoot, 'integration', 'landed.txt'));
    await going(dir, true);
    const before = head(dir);
    const r = await catchUp(dir);
    assert.equal(r.stop, 'pre-merge-check', JSON.stringify(r));
    assert.match(r.problem, /failed \(1\)/);
    assert.equal(head(dir), before);
    assert.deepEqual(
      readdirSync(cfg.worktreeRoot).filter((f) => f.startsWith('catch-up-')),
      [],
      'its worktree is gone',
    );
  });

  it('clears a check worktree a killed catch-up left behind', async () => {
    const dir = makeRepo({ over: { preMergeCheck: 'true' } });
    const cfg = await projectConfig(dir);
    landedRun(dir);
    const left = join(cfg.worktreeRoot, 'catch-up-0000dead');
    git(dir, 'worktree', 'add', '-q', '--detach', left, 'main');
    await going(dir, true);
    assert.equal((await catchUp(dir)).ok, true);
    assert.equal(existsSync(left), false);
    assert.doesNotMatch(git(dir, 'worktree', 'list'), /catch-up-/);
  });

  // The run commits a fix after catch-up took its commit: a hook on the check's own checkout
  // stands in for it. redactPaths must still see the leak in the commit the trunk moves to.
  it('redactPaths reads the commit the trunk would move to, not the branch after it', async () => {
    const dir = makeRepo({ over: { redactPaths: true, preMergeCheck: 'true' } });
    const cfg = await projectConfig(dir);
    git(dir, 'branch', 'auto/integration');
    git(dir, 'switch', '-q', 'auto/integration');
    writeFileSync(join(dir, 'landed.txt'), `log at ${cfg.worktreeRoot}/web/out.log\n`);
    git(dir, 'add', '-A');
    git(dir, ...IDENTITY, 'commit', '-q', '-m', 'W01: landed', '-m', 'Queue item W01.');
    git(dir, 'switch', '-q', 'main');
    const leaky = git(dir, 'rev-parse', 'auto/integration');
    git(
      dir,
      'worktree',
      'add',
      '-q',
      join(cfg.worktreeRoot, 'integration'),
      'auto/integration',
    );
    const hook = join(dir, '.git', 'hooks', 'post-checkout');
    writeFileSync(
      hook,
      `#!/bin/sh\ncase "$PWD" in *catch-up-*) cd ../integration && printf 'clean\\n' > landed.txt && git add -A && git -c user.name=T -c user.email=t@e commit -qm fix ;; esac\n`,
      { mode: 0o755 },
    );
    await going(dir, true);
    const r = await catchUp(dir);
    assert.notEqual(git(dir, 'rev-parse', 'auto/integration'), leaky, 'the run moved on');
    assert.equal(r.stop, 'pre-merge-check', JSON.stringify(r));
    assert.match(r.problem, /redactPaths/);
  });

  it('refuses while the trunk has commits the run has not merged yet', async () => {
    const dir = makeRepo();
    landedRun(dir);
    writeFileSync(join(dir, 'plan/QUEUE.md'), `${QUEUE}\n<!-- an answer -->\n`);
    commitAll(dir, 'plan: an answer');
    await going(dir, true);
    const before = head(dir);
    const r = await catchUp(dir);
    assert.equal(r.stop, 'trunk-diverged', JSON.stringify(r));
    assert.match(r.problem, /next pick or status write merges them/);
    assert.equal(head(dir), before);
  });

  it('says the trunk is up to date when the run has nothing it lacks', async () => {
    const dir = makeRepo();
    git(dir, 'branch', 'auto/integration');
    await going(dir, true);
    const r = await catchUp(dir);
    assert.deepEqual([r.ok, r.moved, r.why], [true, [], 'main is up to date']);
  });

  it('refuses over a run that died, the trunk behind', async () => {
    const dir = makeRepo();
    landedRun(dir);
    const { file } = await markedRun(dir, { quiet: DEAD_AFTER_MS + MINUTE });
    const marker = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, `${JSON.stringify({ ...marker, merge: true })}\n`);
    const before = head(dir);
    const r = await catchUp(dir);
    assert.equal(r.stop, 'no-run', JSON.stringify(r));
    assert.match(r.problem, /reads as dead/);
    assert.equal(head(dir), before);
  });

  it('with no run going, moves a trunk the wrap-up left behind', async () => {
    const dir = makeRepo();
    landedRun(dir);
    const sha = git(dir, 'rev-parse', 'auto/integration');
    const r = await catchUp(dir);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.moved, [
      `fast-forwarded main to auto/integration at ${sha.slice(0, 7)} (1 commits)`,
    ]);
    assert.equal(head(dir), sha);
    assert.deepEqual((await catchUp(dir)).moved, []);
    assert.equal((await catchUp(dir)).why, 'no run is going and main is up to date');
  });

  it('with no run going, merges plan commits made after the run ended, then moves', async () => {
    const dir = makeRepo();
    landedRun(dir);
    const wt = await withIntegration(dir);
    writeFileSync(join(dir, 'plan/QUEUE.md'), `${QUEUE}\n<!-- an answer -->\n`);
    commitAll(dir, 'plan: an answer');
    const r = await catchUp(dir);
    assert.equal(r.ok, true, JSON.stringify(r));
    const sha = git(dir, 'rev-parse', 'auto/integration');
    assert.deepEqual(r.moved, [
      'merged main into auto/integration (1 commits)',
      `fast-forwarded main to auto/integration at ${sha.slice(0, 7)} (2 commits)`,
    ]);
    assert.equal(head(dir), sha);
    assert.match(readFileSync(join(dir, 'plan/QUEUE.md'), 'utf8'), /<!-- an answer -->/);
    assert.ok(existsSync(join(dir, 'landed.txt')));
    assert.equal(git(wt, 'status', '--porcelain'), '');
  });

  it('with no run going, says what it merged when a guard then keeps the trunk', async () => {
    const dir = makeRepo({ over: { preMergeCheck: 'exit 1' } });
    landedRun(dir);
    await withIntegration(dir);
    writeFileSync(join(dir, 'plan/QUEUE.md'), `${QUEUE}\n<!-- an answer -->\n`);
    commitAll(dir, 'plan: an answer');
    const before = head(dir);
    const r = await catchUp(dir);
    assert.equal(r.stop, 'pre-merge-check', JSON.stringify(r));
    assert.deepEqual(r.moved, ['merged main into auto/integration (1 commits)']);
    assert.equal(head(dir), before);
    assert.equal(git(dir, 'merge-base', '--is-ancestor', 'main', 'auto/integration'), '');
  });

  it('with no run going, says so when the integration worktree is not fit to merge in', async () => {
    const dir = makeRepo();
    landedRun(dir);
    const wt = await withIntegration(dir);
    writeFileSync(join(wt, 'half.txt'), 'half done\n');
    writeFileSync(join(dir, 'plan/QUEUE.md'), `${QUEUE}\n<!-- an answer -->\n`);
    commitAll(dir, 'plan: an answer');
    const before = [head(dir), git(dir, 'rev-parse', 'auto/integration')];
    const r = await catchUp(dir);
    assert.equal(r.stop, 'trunk-diverged', JSON.stringify(r));
    assert.match(r.problem, /integration worktree has uncommitted changes \(half\.txt\)/);
    assert.equal(r.conflict, undefined);
    assert.deepEqual([head(dir), git(dir, 'rev-parse', 'auto/integration')], before);
  });

  // A run that landed and asked a question, and a line a session added at the same place once
  // it had ended: a merge git conflicts on and the engine commits, so the commit is its own.
  const bothAsked = async () => {
    const dir = makeRepo();
    const waiting = '## Waiting on Sam\n';
    const asks = (line) => QUEUE.replace(waiting, `${waiting}\n- ${line}\n`);
    git(dir, 'branch', 'auto/integration');
    git(dir, 'switch', '-q', 'auto/integration');
    writeFileSync(join(dir, 'plan/QUEUE.md'), asks('W03: a question from the run'));
    writeFileSync(join(dir, 'landed.txt'), 'W01\n');
    commitAll(dir, 'W01: landed\n\nQueue item W01.');
    git(dir, 'switch', '-q', 'main');
    await withIntegration(dir);
    writeFileSync(join(dir, 'plan/QUEUE.md'), asks('W02: an answer is owed'));
    commitAll(dir, 'plan: a line of the session');
    return dir;
  };
  const ATTRIBUTED =
    /\n\nCo-Authored-By: Test <t@example\.com>\nQueue-Runner: queue-tool$/;

  it("with no run going, signs a merge it resolves with the session's attribution", async () => {
    const dir = await bothAsked();
    const r = await catchUp(dir, { trailers: ['Co-Authored-By: Test <t@example.com>'] });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.match(r.moved[0], /plan\/QUEUE\.md merged item by item\)$/);
    assert.match(git(dir, 'log', '-1', '--format=%B', 'auto/integration'), ATTRIBUTED);
    const queue = readFileSync(join(dir, 'plan/QUEUE.md'), 'utf8');
    assert.match(queue, /- W03: a question from the run/);
    assert.match(queue, /- W02: an answer is owed/);
  });

  it('takes the attribution lines on stdin, as the preflight does', async () => {
    const dir = await bothAsked();
    const out = spawnSync(
      'node',
      [
        fileURLToPath(new URL('./launch.mjs', import.meta.url)),
        'catch-up',
        '--repo',
        dir,
        '--stdin',
      ],
      { encoding: 'utf8', input: 'trailer: Co-Authored-By: Test <t@example.com>\n' },
    );
    assert.equal(out.status, 0, out.stdout + out.stderr);
    assert.match(git(dir, 'log', '-1', '--format=%B', 'auto/integration'), ATTRIBUTED);
  });

  it('with no run going, leaves code the trunk took for the next launch to merge', async () => {
    const dir = makeRepo();
    landedRun(dir);
    await withIntegration(dir);
    writeFileSync(join(dir, 'app.txt'), 'changed on the trunk\n');
    commitAll(dir, 'a fix made by hand');
    const before = [head(dir), git(dir, 'rev-parse', 'auto/integration')];
    const r = await catchUp(dir);
    assert.equal(r.stop, 'unverified', JSON.stringify(r));
    assert.match(r.problem, /verify can see \(app\.txt\)/);
    assert.deepEqual([head(dir), git(dir, 'rev-parse', 'auto/integration')], before);
  });

  it('with no run going, leaves the trunk where a no-merge run left it', async () => {
    const dir = makeRepo();
    landedRun(dir);
    const cfg = await projectConfig(dir);
    mkdirSync(cfg.worktreeRoot, { recursive: true });
    const held = join(cfg.worktreeRoot, NO_MERGE_FILE);
    writeFileSync(held, '');
    const before = head(dir);
    const r = await catchUp(dir);
    assert.equal(r.stop, 'no-merge', JSON.stringify(r));
    assert.match(r.problem, /last run was launched with no-merge/);
    assert.equal(head(dir), before);

    // The next launch takes that run's work, and with it the file.
    const launched = await preflight(dir);
    assert.equal(launched.ok, true, JSON.stringify(launched));
    assert.equal(existsSync(held), false);
    assert.notEqual(head(dir), before);
  });

  it('with no run going, waits while a prepared launch may be starting', async () => {
    const dir = makeRepo();
    landedRun(dir);
    const cfg = await projectConfig(dir);
    mkdirSync(cfg.worktreeRoot, { recursive: true });
    writeFileSync(launchFile(cfg), 'token\n');
    const before = head(dir);
    const r = await catchUp(dir);
    assert.equal(r.stop, 'no-run', JSON.stringify(r));
    assert.match(r.problem, /a launch is prepared/);
    assert.equal(head(dir), before);

    // The same while a run-start holds the token it has just taken, its marker not yet written.
    const taken = `${launchFile(cfg)}${LAUNCH_TAKEN}`;
    renameSync(launchFile(cfg), taken);
    assert.equal((await catchUp(dir)).stop, 'no-run');
    assert.equal(head(dir), before);
    // One left by a start that died there is cleared by the next preflight, with the launch.
    const launched = await preflight(dir);
    assert.equal(launched.ok, true, JSON.stringify(launched));
    assert.equal(existsSync(taken), false);
  });

  it('with no run going, hands back a change both sides made, both as they were', async () => {
    const dir = makeRepo();
    git(dir, 'branch', 'auto/integration');
    git(dir, 'switch', '-q', 'auto/integration');
    const file = join(dir, 'plan/QUEUE.md');
    writeFileSync(file, QUEUE.replace('Status: ready', 'Status: done'));
    commitAll(dir, 'W01: landed\n\nQueue item W01.');
    git(dir, 'switch', '-q', 'main');
    const wt = await withIntegration(dir);
    writeFileSync(file, QUEUE.replace('Status: ready', 'Status: blocked: rescoped'));
    commitAll(dir, 'queue: W01 held');
    const before = [head(dir), git(dir, 'rev-parse', 'auto/integration')];
    const r = await catchUp(dir);
    assert.equal(r.stop, 'merge-failed', JSON.stringify(r));
    assert.equal(r.conflict.queue[0].where, 'W01 · Status');
    assert.deepEqual([head(dir), git(dir, 'rev-parse', 'auto/integration')], before);
    assert.equal(git(wt, 'status', '--porcelain'), '');
  });

  it('is a command of the CLI', () => {
    const dir = makeRepo();
    const out = spawnSync(
      'node',
      [
        fileURLToPath(new URL('./launch.mjs', import.meta.url)),
        'catch-up',
        '--repo',
        dir,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(out.status, 0, out.stdout + out.stderr);
    assert.equal(JSON.parse(out.stdout).ok, true);
  });

  it('refuses off the trunk', async () => {
    const dir = makeRepo();
    landedRun(dir);
    await going(dir, true);
    git(dir, 'switch', '-q', '-c', 'feature');
    assert.equal((await catchUp(dir)).stop, 'not-on-trunk');
  });
});

describe('releaseBlockers', () => {
  // W01 left in progress on auto/integration, as a stopped or dead run leaves it.
  const runLanded = (dir) => {
    git(dir, 'branch', 'auto/integration');
    git(dir, 'switch', '-q', 'auto/integration');
    const file = join(dir, 'plan/QUEUE.md');
    writeFileSync(
      file,
      readFileSync(file, 'utf8').replace('Status: ready', 'Status: in-progress (web)'),
    );
    commitAll(dir, 'queue: W01 in progress (web)');
    git(dir, 'switch', '-q', 'main');
  };
  const checkpoint = async (dir, id, at) => {
    const cfg = await projectConfig(dir);
    mkdirSync(join(cfg.worktreeRoot, 'checkpoints'), { recursive: true });
    writeFileSync(
      join(cfg.worktreeRoot, 'checkpoints', `${id}.json`),
      JSON.stringify({ id, slot: 'web', at, record: {} }),
    );
    return cfg;
  };

  it('lets a release through over items a fast stop left, naming them', async () => {
    const dir = makeRepo();
    runLanded(dir);
    const cfg = await checkpoint(dir, 'W01', 'review');
    const r = releaseBlockers(dir, cfg);
    assert.deepEqual(r.blockers, []);
    assert.match(r.resumes.join(), /^W01 \([^)]+, before review\)$/);
  });

  it('holds it for an item whose checkpoint is from another slot', async () => {
    const dir = makeRepo();
    runLanded(dir);
    const cfg = await checkpoint(dir, 'W01', 'review');
    const file = join(cfg.worktreeRoot, 'checkpoints', 'W01.json');
    writeFileSync(file, JSON.stringify({ id: 'W01', slot: 'web-2', at: 'review' }));
    assert.match(
      releaseBlockers(dir, cfg).blockers.join(),
      /no fast stop's record: W01 /,
    );
  });

  it('holds it for an item in progress that no fast stop recorded', async () => {
    const dir = makeRepo();
    runLanded(dir);
    const r = releaseBlockers(dir, await projectConfig(dir));
    assert.match(r.blockers.join(), /in progress with no fast stop's record: W01 /);
    assert.deepEqual(r.resumes, []);
  });

  it('holds it while a run is going, even with nothing in progress', async () => {
    const dir = makeRepo();
    const { cfg } = await markedRun(dir, { quiet: MINUTE });
    assert.match(
      releaseBlockers(dir, cfg).blockers.join(),
      /a run is going \(wf_test-1\)/,
    );
  });

  it('holds it for a run that may be going: its marker names no transcript folder', async () => {
    const dir = makeRepo();
    const { cfg } = await markedRun(dir, { dir: false });
    assert.match(
      releaseBlockers(dir, cfg).blockers.join(),
      /a run is going \(its marker names no run\)/,
    );
  });

  it('holds it for a fast-stopped item while its run is still going', async () => {
    const dir = makeRepo();
    runLanded(dir);
    await markedRun(dir, { quiet: MINUTE });
    const cfg = await checkpoint(dir, 'W01', 'fix');
    const r = releaseBlockers(dir, cfg);
    assert.equal(r.blockers.length, 1);
    assert.match(r.blockers[0], /a run is going/);
  });

  it('lets it through with nothing going and nothing in progress', async () => {
    const dir = makeRepo();
    assert.deepEqual(releaseBlockers(dir, await projectConfig(dir)), {
      blockers: [],
      resumes: [],
    });
  });
});

describe('stop', () => {
  it('writes STOP under the config worktree root, for a live run', async () => {
    const dir = makeRepo();
    const { cfg } = await markedRun(dir, { quiet: MINUTE });
    const r = await stopRun(dir);
    assert.equal(r.file, join(cfg.worktreeRoot, 'STOP'));
    assert.equal(r.written, true);
    assert.equal(r.mode, 'now');
    assert.equal(readFileSync(r.file, 'utf8').trim(), 'now', 'a fast stop');
  });

  it('writes an empty STOP for a drain, and either rewrites the other', async () => {
    const dir = makeRepo();
    await markedRun(dir, { quiet: MINUTE });
    const drain = await stopRun(dir, { drain: true });
    assert.equal(drain.mode, 'drain');
    assert.equal(readFileSync(drain.file, 'utf8'), '');
    await stopRun(dir);
    assert.equal(readFileSync(drain.file, 'utf8').trim(), 'now');
    await stopRun(dir, { drain: true });
    assert.equal(readFileSync(drain.file, 'utf8'), '');
  });

  it('takes --drain on the command line', () => {
    assert.equal(parseCli(['stop', '--repo', '.', '--drain']).o.drain, true);
    assert.equal(parseCli(['stop', '--repo', '.']).o.drain, undefined);
  });

  it('writes it for a run whose marker names no folder: it may well be going', async () => {
    const dir = makeRepo();
    await markedRun(dir, { dir: false });
    const r = await stopRun(dir);
    assert.equal(r.written, true, JSON.stringify(r));
    assert.ok(existsSync(r.file));
  });

  it('writes nothing with no run going, so no later run is stopped by it', async () => {
    const dir = makeRepo();
    const r = await stopRun(dir);
    assert.equal(r.ok, true);
    assert.equal(r.written, false);
    assert.match(r.why, /no run is going/);
    assert.equal(existsSync(r.file), false);
  });

  it('writes nothing for a run that died', async () => {
    const dir = makeRepo();
    await markedRun(dir, { quiet: DEAD_AFTER_MS + MINUTE });
    const r = await stopRun(dir);
    assert.equal(r.written, false);
    assert.match(r.why, /run wf_test-1 died/);
    assert.equal(existsSync(r.file), false);
  });

  it('reads ~ in worktreeRoot as the home folder, as the preflight and runner do', async () => {
    const home = join(root, 'home');
    mkdirSync(home, { recursive: true });
    const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    // homedir() reads USERPROFILE on Windows and HOME elsewhere.
    Object.assign(process.env, { HOME: home, USERPROFILE: home });
    try {
      assert.equal(homedir(), home);
      const dir = makeRepo({ over: { worktreeRoot: '~/site-auto' } });
      const { file: marker } = await markedRun(dir, { quiet: MINUTE });
      assert.equal(marker, join(home, 'site-auto', 'RUN'));
      const r = await stopRun(dir);
      assert.equal(r.file, join(home, 'site-auto', 'STOP'));
      assert.ok(existsSync(r.file));
      const pre = await preflight(dir, { argsText: '1', force: true });
      assert.equal(pre.ok, true, JSON.stringify(pre));
      assert.equal(pre.integration, join(home, 'site-auto', 'integration'));
      assert.equal(pre.args.project.worktreeRoot, join(home, 'site-auto'));
      // The runner's STOP file is under the same root.
      const { makeWorld, runWith } = createHarness({
        project: pre.args.project,
        queue: readFileSync(join(dir, 'plan/QUEUE.md'), 'utf8'),
      });
      const world = makeWorld({ implement: { W01: [doneImpl('W01')] } });
      await runWith(world, pre.args);
      // The runner joins its paths with "/", not Windows' "\": r.file and marker differ there.
      const auto = join(home, 'site-auto');
      assert.ok(world.prompts['wrap-up'].includes(`--stop-file '${auto}/STOP'`));
      // And its marker: written first, removed by wrap-up's finish.
      assert.ok(world.prompts['probe:tool-runner'].includes(`--run-file '${auto}/RUN'`));
      assert.ok(world.prompts['wrap-up'].includes(`--run-file '${auto}/RUN'`));
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});

describe("questions, for /silkie:plan's watch", () => {
  // The trunk as the run's integration branch would hold it: W01 in progress, W02 parked on a
  // question; then the run parks W03 on one too, and lands W01.
  const onIntegration = (dir, text) => {
    git(dir, 'switch', '-q', '-c', 'auto/integration');
    writeFileSync(join(dir, 'plan/QUEUE.md'), text);
    commitAll(dir, 'queue: run');
    git(dir, 'switch', '-q', 'main');
  };
  const setStatus = (text, id, status) =>
    text.replace(new RegExp(`(### ${id} [^]*?- Status: )[^\\n]*`), `$1${status}`);

  it("lists the items waiting on an answer, on the run's branch and the trunk", async () => {
    const dir = makeRepo({
      queue: setStatus(QUEUE, 'W03', 'blocked: question for Sam (see Question)'),
    });
    let text = setStatus(QUEUE, 'W01', 'in-progress (web)');
    text = setStatus(text, 'W02', 'blocked: Sam (see Question)');
    onIntegration(dir, text);
    const r = await questions(dir);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(
      r.items.map((i) => `${i.id}@${i.where}`),
      ['W02@auto/integration', 'W03@main'],
    );
  });

  // The watch over scripted polls: each wait runs the next step; with none left it is still
  // watching, which ends the test's patience rather than the watch.
  const STILL_WATCHING = new Error('still watching');
  const watch = async (dir, steps = [], o = {}) => {
    const said = [];
    let polls = 0;
    const ended = await questions(dir, {
      watch: 60,
      seen: [],
      say: (line) => said.push(line),
      wait: async () => {
        if (polls >= steps.length) throw STILL_WATCHING;
        await steps[polls++]();
      },
      ...o,
    }).then(
      () => true,
      (e) => {
        if (e !== STILL_WATCHING) throw e;
        return false;
      },
    );
    return { said, ended, polls };
  };
  const nothing = () => {};
  const commitOnIntegration = (dir, edit, message) => {
    git(dir, 'switch', '-q', 'auto/integration');
    const now = readFileSync(join(dir, 'plan/QUEUE.md'), 'utf8');
    writeFileSync(join(dir, 'plan/QUEUE.md'), edit(now));
    commitAll(dir, message);
    git(dir, 'switch', '-q', 'main');
  };

  it('with --watch and no marker, nothing in progress: run-ended', async () => {
    const dir = makeRepo();
    const r = await watch(dir, [nothing]);
    assert.deepEqual(r, { said: ['run-ended'], ended: true, polls: 1 });
  });

  it('one poll without a marker is not the end: a run just launched has yet to write it', async () => {
    const dir = makeRepo();
    const r = await watch(dir, [() => markedRun(dir, { dir: false }), nothing, nothing]);
    assert.deepEqual(r, { said: [], ended: false, polls: 3 });
  });

  it('two polls without a marker end it only when they follow each other', async () => {
    const dir = makeRepo();
    let file;
    const r = await watch(dir, [
      async () => ({ file } = await markedRun(dir, { dir: false })),
      () => rmSync(file),
      nothing,
    ]);
    // Absent, present, absent, absent: the first absence doesn't count toward the end.
    assert.deepEqual(r, { said: ['run-ended'], ended: true, polls: 3 });
  });

  it('polling faster than a minute still waits a minute without a marker', async () => {
    const dir = makeRepo();
    // Thirteen polls five seconds apart span the minute: twelve waits.
    const short = await watch(dir, Array(11).fill(nothing), { watch: 5 });
    assert.deepEqual(short, { said: [], ended: false, polls: 11 });
    const enough = await watch(dir, Array(13).fill(nothing), { watch: 5 });
    assert.deepEqual(enough, { said: ['run-ended'], ended: true, polls: 12 });
  });

  it('keeps watching while the marker stands with nothing in progress (between picks)', async () => {
    const dir = makeRepo();
    await markedRun(dir, { quiet: MINUTE });
    const r = await watch(dir, [nothing, nothing, nothing]);
    assert.deepEqual(r, { said: [], ended: false, polls: 3 });
  });

  it('keeps watching while the marker stands with an item in progress', async () => {
    const dir = makeRepo();
    onIntegration(dir, setStatus(QUEUE, 'W01', 'in-progress (web)'));
    await markedRun(dir, { quiet: MINUTE });
    const r = await watch(dir, [nothing, nothing]);
    assert.deepEqual(r, { said: [], ended: false, polls: 2 });
  });

  it('ends on the marker, not the queue: an item left in progress by a run that ended', async () => {
    const dir = makeRepo();
    onIntegration(dir, setStatus(QUEUE, 'W01', 'in-progress (web)'));
    const r = await watch(dir, [nothing]);
    assert.deepEqual(r.said, ['run-ended']);
  });

  it('says a question that appears while the marker stands, once, then run-ended when it goes', async () => {
    const dir = makeRepo();
    let text = setStatus(QUEUE, 'W01', 'in-progress (web)');
    text = setStatus(text, 'W02', 'blocked: Sam (see Question)');
    onIntegration(dir, text);
    const { file } = await markedRun(dir, { quiet: MINUTE });
    const r = await watch(dir, [
      // The run parks W03 on a question.
      () =>
        commitOnIntegration(
          dir,
          (q) => setStatus(q, 'W03', 'blocked: Sam (see Question)'),
          'queue: W03 blocked',
        ),
      nothing, // both questions still there: neither is said again
      // W01 lands; the run goes on to wrap-up, its marker still there.
      () =>
        commitOnIntegration(
          dir,
          (q) => setStatus(q, 'W01', 'done abc1234'),
          'queue: W01 done',
        ),
      () => rmSync(file), // wrap-up's finish
      nothing,
    ]);
    assert.deepEqual(r.said, [
      'question W02 · Pricing page',
      'question W03 · Account page, after sign-in',
      'run-ended',
    ]);
    assert.equal(r.polls, 5, 'two polls without the marker end it');
  });

  it('says run-died, with the run and why, once the marked folder has gone quiet', async () => {
    const dir = makeRepo();
    onIntegration(dir, setStatus(QUEUE, 'W02', 'blocked: Sam (see Question)'));
    await markedRun(dir, { quiet: DEAD_AFTER_MS - MINUTE });
    let clock = Date.now();
    const r = await watch(dir, [nothing, () => (clock += 2 * MINUTE)], {
      now: () => clock,
    });
    assert.deepEqual(r.said, [
      'question W02 · Pricing page',
      'run-died wf_test-1 (its transcript folder has been quiet for 31 minutes)',
    ]);
    assert.equal(r.polls, 2, 'live on the first two polls');
  });

  it('without --watch, says whether a run is going by its marker', async () => {
    const dir = makeRepo();
    onIntegration(dir, setStatus(QUEUE, 'W01', 'in-progress (web)'));
    const none = await questions(dir);
    assert.equal(none.running, false, 'an item in progress is not a run');
    assert.equal(none.run.state, 'none');
    await markedRun(dir, { quiet: MINUTE });
    const live = await questions(dir);
    assert.equal(live.running, true);
    assert.equal(live.run.runId, 'wf_test-1');
    // A marker nobody can judge is a run until the owner says otherwise.
    await markedRun(dir, { dir: false });
    const unknown = await questions(dir);
    assert.equal(unknown.run.state, 'unknown');
    assert.equal(unknown.running, true);
    // One that can't be read is the same, not no run at all.
    writeFileSync(runFile(await projectConfig(dir)), '["not", "a marker"]');
    assert.equal((await questions(dir)).run.state, 'unknown');
    writeFileSync(runFile(await projectConfig(dir)), 'not json');
    assert.equal((await questions(dir)).run.state, 'unknown');
  });

  it("reads the run's queue past 1 MB, Node's default output buffer", async () => {
    // A long-lived project's queue reached 5.2 MB; spawnSync's default maxBuffer cut the read
    // short and the run's parked questions were silently missed.
    const dir = makeRepo();
    const padded = setStatus(QUEUE, 'W02', 'blocked: Sam (see Question)').replace(
      /(### W02 [^\n]*\n)/,
      `$1- Note: ${'x'.repeat(1_500_000)}\n`,
    );
    onIntegration(dir, padded);
    const r = await questions(dir);
    assert.deepEqual(
      r.items.map((i) => `${i.id}@${i.where}`),
      ['W02@auto/integration'],
    );
  });

  it('--seen with no ids after it is none seen: the first watch of a session', async () => {
    const dir = makeRepo();
    onIntegration(dir, setStatus(QUEUE, 'W02', 'blocked: Sam (see Question)'));
    const launchMjs = fileURLToPath(new URL('./launch.mjs', import.meta.url));
    for (const argv of [
      ['questions', '--repo', dir, '--seen'],
      ['questions', '--seen', '--repo', dir],
    ]) {
      const r = spawnSync(process.execPath, [launchMjs, ...argv], { encoding: 'utf8' });
      const out = JSON.parse(r.stdout);
      assert.equal(out.ok, true, r.stdout);
      assert.deepEqual(
        out.items.map((i) => i.id),
        ['W02'],
      );
    }
    // A flag that does take a value still says so.
    const bad = spawnSync(
      process.execPath,
      [launchMjs, 'questions', '--repo', dir, '--watch'],
      {
        encoding: 'utf8',
      },
    );
    assert.match(JSON.parse(bad.stdout).problem, /--watch needs a value/);
  });

  it('leaves out what --seen names, so a re-armed watch asks nothing twice', async () => {
    const dir = makeRepo();
    onIntegration(dir, setStatus(QUEUE, 'W02', 'blocked: Sam (see Question)'));
    const r = await watch(dir, [nothing], { seen: ['W02'] });
    assert.deepEqual(r.said, ['run-ended']);
    const unseen = await watch(dir, [nothing]);
    assert.deepEqual(unseen.said, ['question W02 · Pricing page', 'run-ended']);
  });
});

describe('mark, which records the launched run in its marker', () => {
  const cli = (dir, ...argv) => {
    const r = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('./launch.mjs', import.meta.url)), argv[0], '--repo', dir]
        // The flags under test last, so one with no value has nothing after it to take.
        .concat(argv.slice(1)),
      { encoding: 'utf8' },
    );
    return { status: r.status, out: JSON.parse(r.stdout) };
  };
  const transcriptDir = (name) => {
    const d = join(root, name);
    mkdirSync(d, { recursive: true });
    return d;
  };

  it('writes the run id and transcript folder, making the worktree root if need be', async () => {
    const dir = makeRepo();
    const cfg = await projectConfig(dir);
    const folder = transcriptDir('wf_4885c1b4-c61');
    assert.equal(existsSync(cfg.worktreeRoot), false);
    const r = cli(dir, 'mark', '--run', 'wf_4885c1b4-c61', '--dir', folder);
    assert.equal(r.status, 0, JSON.stringify(r.out));
    assert.equal(r.out.written, true);
    assert.equal(r.out.file, runFile(cfg));
    const marker = JSON.parse(readFileSync(runFile(cfg), 'utf8'));
    assert.equal(marker.runId, 'wf_4885c1b4-c61');
    assert.equal(marker.dir, folder);
    assert.ok(Date.now() - Date.parse(marker.markedAt) < MINUTE);
    assert.equal(runLiveness(cfg).state, 'live', 'a fresh launch, no agent yet');
  });

  // The runner's first command, for a launch the preflight prepared.
  const runStart = (dir, cfg, token = 'tok-1') => {
    mkdirSync(cfg.worktreeRoot, { recursive: true });
    writeFileSync(launchFile(cfg), token);
    return queueTool([
      'run-start',
      '--repo',
      dir,
      '--run-file',
      runFile(cfg),
      '--launch-file',
      launchFile(cfg),
      '--launch-token',
      token,
    ]);
  };

  it("run-start drops a marker `mark` made long ago: another run's", async () => {
    const dir = makeRepo();
    const { cfg } = await markedRun(dir, { quiet: DEAD_AFTER_MS + MINUTE });
    assert.equal(runStart(dir, cfg).ok, true);
    const marker = JSON.parse(readFileSync(runFile(cfg), 'utf8'));
    assert.deepEqual(Object.keys(marker), ['startedAt', 'launch', 'run', 'merge']);
    assert.equal(runLiveness(cfg).state, 'unknown');
  });

  it("keeps the runner's own write, whichever comes first", async () => {
    const dir = makeRepo();
    const cfg = await projectConfig(dir);
    const folder = transcriptDir('wf_b');
    assert.equal(runStart(dir, cfg).ok, true);
    const startedAt = JSON.parse(readFileSync(runFile(cfg), 'utf8')).startedAt;
    assert.ok(startedAt);
    await mark(dir, { run: 'wf_b', dir: folder });
    assert.equal(JSON.parse(readFileSync(runFile(cfg), 'utf8')).startedAt, startedAt);
    // The other order, for the next launch: the session's mark, then the runner's first command.
    rmSync(runFile(cfg));
    await mark(dir, { run: 'wf_b', dir: folder });
    assert.equal(runStart(dir, cfg, 'tok-2').probe, 'queue-tool-probe');
    const marker = JSON.parse(readFileSync(runFile(cfg), 'utf8'));
    assert.equal(marker.runId, 'wf_b');
    assert.equal(marker.dir, folder);
    assert.equal(marker.launch, 'tok-2');
  });

  it("leaves a going run's marker alone when asked to mark another run over it", async () => {
    const dir = makeRepo();
    const cfg = await projectConfig(dir);
    const live = transcriptDir('wf_live');
    await mark(dir, { run: 'wf_live', dir: live });
    assert.equal(runStart(dir, cfg, 'tok-live').ok, true);
    const before = readFileSync(runFile(cfg), 'utf8');
    // A second launch of the script, refused as stale by run-start, is marked by its session.
    const r = await mark(dir, { run: 'wf_stale', dir: transcriptDir('wf_stale') });
    assert.equal(r.written, false);
    assert.match(r.why, /the marker is run wf_live's, which is going/);
    assert.equal(readFileSync(runFile(cfg), 'utf8'), before);
    // The run's own id, marked again, is no other run.
    assert.equal((await mark(dir, { run: 'wf_live', dir: live })).written, true);
  });

  it('a stale launch that its session marked does not hold the next launch', async () => {
    const dir = makeRepo();
    const cfg = await projectConfig(dir);
    const folder = transcriptDir('wf_stale2');
    writeFileSync(join(folder, 'agent-a1.jsonl'), '{}\n');
    await mark(dir, { run: 'wf_stale2', dir: folder });
    assert.equal(runLiveness(cfg).state, 'live', 'as the mark alone reads');
    // What the runner does for a script refused as stale: run-end with no name and no token.
    const ended = queueTool(['run-end', '--repo', dir, '--run-file', runFile(cfg)]);
    assert.equal(ended.removed, true, JSON.stringify(ended));
    assert.equal((await preflight(dir)).ok, true);
  });

  it("marks a run whose run-start came first, and not another run over a mark that isn't its own", async () => {
    const dir = makeRepo();
    const cfg = await projectConfig(dir);
    // run-start first: the marker holds the launch's token and no run id yet.
    assert.equal(runStart(dir, cfg, 'tok-first').ok, true);
    const mine = await mark(dir, { run: 'wf_mine', dir: transcriptDir('wf_mine') });
    assert.equal(mine.written, true, JSON.stringify(mine));
    // A marker that is only a mark (no launch took a token) is replaced by the next mark.
    rmSync(runFile(cfg));
    await mark(dir, { run: 'wf_old', dir: transcriptDir('wf_old') });
    const next = await mark(dir, { run: 'wf_new', dir: transcriptDir('wf_new') });
    assert.equal(next.written, true, JSON.stringify(next));
    assert.equal(JSON.parse(readFileSync(runFile(cfg), 'utf8')).runId, 'wf_new');
  });

  for (const label of ['run-end', 'wrap-up']) {
    it(`writes no marker for a run whose journal already holds its ${label}`, async () => {
      const dir = makeRepo();
      const folder = transcriptDir(`wf_over-${label}`);
      const journal = (l) =>
        writeFileSync(
          join(folder, 'journal.jsonl'),
          `{"type":"launched"}\n{"type":"started","agentId":"a1","label":"${l}","phase":"Setup"}\n`,
        );
      journal(label);
      const r = await mark(dir, { run: `wf_over-${label}`, dir: folder });
      assert.equal(r.written, false);
      assert.match(r.why, /already ended/);
      const cfg = await projectConfig(dir);
      assert.equal(existsSync(runFile(cfg)), false);
      // The same folder mid-run is marked.
      journal('pick:1');
      assert.equal(
        (await mark(dir, { run: `wf_over-${label}`, dir: folder })).written,
        true,
      );
    });
  }

  it("refuses a folder that is not the run's own, which would never show its agents", async () => {
    const dir = makeRepo();
    const folder = transcriptDir('wf_mine');
    const r = cli(dir, 'mark', '--run', 'wf_mine', '--dir', join(folder, '..'));
    assert.equal(r.status, 1);
    assert.match(r.out.problem, /--dir is not run wf_mine's folder/);
    assert.equal(existsSync(runFile(await projectConfig(dir))), false);
  });

  for (const [why, argv, problem] of [
    ['no run id', ['--dir', '/tmp'], /--run takes the Workflow call's run id/],
    [
      'a run id that is not one',
      ['--run', 'wx5hqb8st', '--dir', '/tmp'],
      /--run takes the Workflow call's run id \(wf_…\), got "wx5hqb8st"/,
    ],
    ['no folder', ['--run', 'wf_a'], /--dir takes the Workflow call's transcript dir/],
    [
      'a relative folder',
      ['--run', 'wf_a', '--dir', 'subagents/wf_a'],
      /an absolute path \(got "subagents\/wf_a"\)/,
    ],
    [
      'a folder that is not there',
      ['--run', 'wf_a', '--dir', '/nonexistent/wf_a'],
      /no folder at \/nonexistent\/wf_a/,
    ],
    [
      'a file where the folder should be',
      ['--run', 'wf_file', '--dir', join(root, 'wf_file')],
      /no folder at .*wf_file/,
    ],
    ['a flag with no value', ['--run'], /--run needs a value/],
  ]) {
    it(`refuses ${why}, and writes no marker`, async () => {
      writeFileSync(join(root, 'wf_file'), '');
      const dir = makeRepo();
      const r = cli(dir, 'mark', ...argv);
      assert.equal(r.status, 1);
      assert.match(r.out.problem, problem);
      assert.equal(existsSync(runFile(await projectConfig(dir))), false);
    });
  }
});

describe("item, which prepares an attended item's build", () => {
  after(() => configure(config));
  const ATTENDED = { run: 'attended', commits: 'owner' };
  const launchArgsOf = (scriptPath) =>
    JSON.parse(/^const LAUNCH_ARGS = (.*);$/m.exec(readFileSync(scriptPath, 'utf8'))[1]);
  const queueOf = (dir) => readFileSync(join(dir, 'plan/QUEUE.md'), 'utf8');

  it('marks the next ready item in progress from a fresh snapshot, and writes its launch copy', async () => {
    const dir = makeRepo({ over: ATTENDED });
    const head = git(dir, 'rev-parse', 'HEAD');
    writeFileSync(join(dir, 'app.txt'), 'edited\n');
    const r = await itemLaunch(dir);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.item, { id: 'W01', title: 'Sign-in page', lane: 'web' });
    assert.equal(git(dir, 'show', `${r.before}:app.txt`), 'edited');
    const queue = queueOf(dir);
    assert.ok(
      queue.includes('### W01 · Sign-in page\n- Status: in-progress (attended)\n'),
      queue,
    );
    assert.ok(queue.includes(`- Depends on: —\n- Before: ${r.before}\n\n### W02`), queue);
    assert.equal(git(dir, 'rev-parse', 'HEAD'), head);
    assert.equal(
      r.scriptPath,
      join(git(dir, 'rev-parse', '--absolute-git-dir'), 'silkie', 'item-run.js'),
    );
    const args = launchArgsOf(r.scriptPath);
    assert.deepEqual(
      [args.item, args.before, args.resume, args.fix, args.away, args.project.run],
      [r.item, r.before, false, null, false, 'attended'],
    );
  });

  it('builds one item at a time, and an item only once its dependencies are done', async () => {
    const dir = makeRepo({ over: ATTENDED });
    assert.equal((await itemLaunch(dir, { id: 'W03' })).stop, 'not-ready');
    assert.equal((await itemLaunch(dir, { id: 'W02' })).stop, 'not-ready');
    assert.equal((await itemLaunch(dir)).item.id, 'W01');
    const second = await itemLaunch(dir);
    assert.equal(second.stop, 'building');
    assert.deepEqual(second.items, ['W01']);
    writeFileSync(
      join(dir, 'plan/QUEUE.md'),
      queueOf(dir).replace('in-progress (attended)', 'done (uncommitted)'),
    );
    assert.equal((await itemLaunch(dir)).item.id, 'W03');
  });

  it('resumes or fixes the item being built from its own Before, the findings from its entry', async () => {
    const dir = makeRepo({ over: ATTENDED });
    const first = await itemLaunch(dir);
    writeFileSync(join(dir, 'app.txt'), 'built\n');
    const resumed = await itemLaunch(dir, { id: 'W01', resume: true });
    assert.equal(resumed.ok, true, JSON.stringify(resumed));
    assert.equal(resumed.before, first.before);
    assert.equal(launchArgsOf(resumed.scriptPath).resume, true);
    assert.equal(
      (await itemLaunch(dir, { id: 'W01', fix: true })).stop,
      'nothing-to-fix',
    );
    const left = ['[must-fix] [a.ts] one', '[should-fix] [b.ts] two'];
    const wrote = queueTool(['write', '--repo', dir], () =>
      JSON.stringify({ id: 'W01', fields: { 'Left to fix': left } }),
    );
    assert.equal(wrote.ok, true, wrote.problem);
    const fixing = await itemLaunch(dir, { id: 'W01', fix: true });
    assert.deepEqual(
      [fixing.before, fixing.fix, launchArgsOf(fixing.scriptPath).fix],
      [first.before, 2, left],
    );
    assert.equal(
      (await itemLaunch(dir, { id: 'W03', resume: true })).stop,
      'not-building',
    );
    assert.equal(
      (await itemLaunch(dir, { id: 'W01', resume: true, fix: true })).stop,
      'arguments',
    );
  });

  it('refuses a project the runner builds, and says what the queue holds when nothing is ready', async () => {
    assert.equal((await itemLaunch(makeRepo())).stop, 'not-attended');
    const none = await itemLaunch(
      makeRepo({
        over: ATTENDED,
        queue: QUEUE.replaceAll('Status: ready', 'Status: planned'),
      }),
    );
    assert.equal(none.stop, 'nothing-ready');
    assert.equal(none.counts.planned, 2);
  });

  it('prints the scriptPath and what it launches, never the config', () => {
    const dir = makeRepo({ over: ATTENDED });
    const cli = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL('./launch.mjs', import.meta.url)),
        'item',
        '--repo',
        dir,
        '--away',
      ],
      { encoding: 'utf8' },
    );
    const out = JSON.parse(cli.stdout);
    assert.equal(out.ok, true, cli.stdout);
    assert.deepEqual([out.item.id, out.away, out.started], ['W01', true, true]);
    assert.equal(launchArgsOf(out.scriptPath).away, true);
    assert.ok(!cli.stdout.includes('"project"'));
  });

  it('moves each committed item to the archive before the next build, uncommitted, the uncommitted ones left', async () => {
    const dir = makeRepo({
      over: { ...ATTENDED, commits: 'items', archive: { afterDays: 0 } },
      queue: QUEUE.replace(
        '### W02 · Pricing page\n- Status: needs-plan',
        '### W02 · Pricing page\n- Status: ready',
      ),
    });
    assert.deepEqual((await itemLaunch(dir, { id: 'W01' })).archived, []);
    const entry = itemBlock(queueOf(dir), 'W01');
    writeFileSync(join(dir, 'app.txt'), 'signed in\n');
    git(dir, ...IDENTITY, 'commit', '-q', '-am', 'Add the sign-in page');
    const sha = git(dir, 'rev-parse', '--short', 'HEAD');
    const done = (id, status) =>
      queueTool(['write', '--repo', dir], () => JSON.stringify({ id, status }));
    assert.equal(done('W01', `done ${sha}`).ok, true);
    const next = await itemLaunch(dir, { id: 'W02' });
    assert.deepEqual(next.archived, ['W01'], JSON.stringify(next));
    assert.equal(git(dir, 'rev-parse', '--short', 'HEAD'), sha);
    const file = itemBlock(queueOf(dir), 'W01').match(/^- Archived: (.+)$/m)[1];
    assert.equal(
      itemBlock(readFileSync(join(dir, file), 'utf8'), 'W01'),
      entry.replace('in-progress (attended)', `done ${sha}`),
    );
    assert.equal(done('W02', 'done (uncommitted)').ok, true);
    assert.deepEqual((await itemLaunch(dir, { id: 'W03' })).archived, []);
    assert.match(itemBlock(queueOf(dir), 'W02'), /- Before: /);
  });
});

describe('ticket, which says where an attended ticket stands', () => {
  after(() => configure(config));
  const source = join(root, 'ticket-ABC-1.md');
  const ticketed = (over = {}) => ({
    run: 'attended',
    commits: 'items',
    ticket: {
      key: 'ABC-1',
      read: `cat '${join(root, 'ticket-{{key}}.md').replaceAll('\\', '/')}'`,
      base: 'base',
      aliases: ['OLD-1'],
      ...over,
    },
  });
  const withBase = () => {
    const dir = makeRepo({ over: ticketed() });
    git(dir, 'branch', 'base');
    return dir;
  };

  it('saves the ticket for every later step, and says when it changed since the last read', async () => {
    writeFileSync(source, '# ABC-1\n\nAC 1: one\n');
    const dir = withBase();
    const first = await ticketState(dir);
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.deepEqual(first.ticket, { file: 'plan/ticket.md', changed: 'new' });
    assert.equal(
      readFileSync(join(dir, 'plan/ticket.md'), 'utf8'),
      '# ABC-1\n\nAC 1: one\n',
    );
    assert.equal((await ticketState(dir)).ticket.changed, 'same');
    writeFileSync(source, '# ABC-1\n\nAC 1: one\nAC 2: two\n');
    const changed = await ticketState(dir);
    assert.deepEqual(changed.ticket, {
      file: 'plan/ticket.md',
      changed: 'changed',
      previous: 'plan/ticket.previous.md',
    });
    assert.equal(
      readFileSync(join(dir, 'plan/ticket.previous.md'), 'utf8'),
      '# ABC-1\n\nAC 1: one\n',
    );
    assert.match(readFileSync(join(dir, 'plan/ticket.md'), 'utf8'), /AC 2: two/);
    assert.deepEqual(changed.plan.files, ['QUEUE.md', 'ticket.md', 'ticket.previous.md']);
    assert.equal(changed.plan.queue.counts.ready, 2);
  });

  it("reads the branch against its base, items' commits marked, and work outside the plan folder", async () => {
    writeFileSync(source, '# ABC-1\n');
    const dir = withBase();
    git(dir, 'switch', '-q', 'base');
    writeFileSync(join(dir, 'other.txt'), 'theirs\n');
    commitAll(dir, 'a change on the base');
    git(dir, 'switch', '-q', 'main');
    writeFileSync(join(dir, 'mine.txt'), 'mine\n');
    commitAll(dir, 'my change');
    writeFileSync(join(dir, 'app.txt'), 'built\n');
    commitAll(dir, 'W01 - the item\n\nQueue item W01.');
    writeFileSync(join(dir, 'app.txt'), 'edited\n');
    writeFileSync(join(dir, 'plan/notes.md'), 'a plan note\n');
    const r = await ticketState(dir);
    assert.deepEqual(
      r.branch.ahead.map(({ subject, item }) => [subject, item]),
      [
        ['W01 - the item', 'W01'],
        ['my change', null],
      ],
    );
    assert.deepEqual(
      [r.branch.name, r.branch.base, r.branch.behind],
      ['main', 'base', 1],
    );
    assert.deepEqual(r.uncommitted, [' M app.txt']);
  });

  it('finds the work elsewhere that names the ticket, by its key or an alias, and no other', async () => {
    writeFileSync(source, '# ABC-1\n');
    const dir = withBase();
    const onBranch = (name, subject) => {
      git(dir, 'switch', '-q', '-c', name, 'base');
      writeFileSync(join(dir, `${name.replaceAll('/', '-')}.txt`), `${name}\n`);
      commitAll(dir, subject);
      git(dir, 'switch', '-q', 'main');
    };
    onBranch('feature/abc-1-try', 'ABC-1 - an earlier try');
    onBranch('abc-10-other', 'ABC-10 - another ticket');
    onBranch('old', 'OLD-1: started under the old key');
    git(dir, 'branch', 'abc-1-merged');
    const r = await ticketState(dir);
    assert.deepEqual(r.elsewhere.branches, ['feature/abc-1-try']);
    assert.deepEqual(r.elsewhere.commits.map((c) => c.subject).sort(), [
      'ABC-1 - an earlier try',
      'OLD-1: started under the old key',
    ]);
  });

  it('refuses a project with no ticket, and a read that fails, writing nothing', async () => {
    assert.equal((await ticketState(makeRepo())).stop, 'not-attended');
    const dir = makeRepo({ over: ticketed({ read: 'echo no such ticket >&2; exit 3' }) });
    const r = await ticketState(dir);
    assert.equal(r.stop, 'ticket-read');
    assert.match(r.problem, /no such ticket/);
    assert.equal(existsSync(join(dir, 'plan/ticket.md')), false);
  });
});
