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
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { loadConfig } from './config.mjs';
import {
  inProgressItems,
  notPlanned,
  parseRunArgs,
  parseStdinInput,
  preflight,
  projectConfig,
  questions,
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
      /main took changes no verify has run on, merged at a pick \(app\.txt\): run verify/,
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
    // The plan commit comes first, so the run's work then merges rather than fast-forwards.
    assert.match(r.notes.join('\n'), /would commit 1 plan files/);
    assert.match(
      r.notes.join('\n'),
      /would merge auto\/integration into main \(1 commits\)/,
    );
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
    writeFileSync(join(dir, 'plan/QUEUE.md'), `${QUEUE}\n<!-- note -->\n`);
    const head = git(dir, 'rev-parse', 'HEAD');
    const asked = await preflight(dir);
    assert.equal(asked.stop, 'uncommitted-plans', JSON.stringify(asked));
    assert.deepEqual(asked.files, ['plan/QUEUE.md']);
    assert.deepEqual(asked.moved, []);
    assert.equal(git(dir, 'rev-parse', 'HEAD'), head);

    const r = await preflight(dir, { commitPlans: true });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.moved, [
      'committed 1 plan files on main',
      'merged auto/integration into main (1 commits)',
    ]);
    const queue = readFileSync(join(dir, 'plan/QUEUE.md'), 'utf8');
    assert.match(queue, /<!-- note -->/, "the owner's edit is kept");
    assert.match(queue, /W01 · Sign-in page\n- Status: done/, "and the run's");
    assert.equal(git(dir, 'merge-base', '--is-ancestor', 'auto/integration', 'main'), '');
    assert.equal(git(dir, 'status', '--porcelain'), '');
    // Counted after the merge: W01 is done now, so only W03 is ready.
    assert.deepEqual(r.readyIds, ['W03']);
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

  it('refuses while a run has items in progress, unless forced', async () => {
    const dir = makeRepo();
    runLanded(dir, (q) => q.replace('Status: ready', 'Status: in-progress (web)'));
    const head = git(dir, 'rev-parse', 'HEAD');
    const r = await preflight(dir);
    assert.equal(r.stop, 'run-in-progress', JSON.stringify(r));
    assert.deepEqual(r.items, [{ id: 'W01', slot: 'web', where: 'auto/integration' }]);
    assert.match(r.problem, /--force/);
    assert.equal(git(dir, 'rev-parse', 'HEAD'), head, 'nothing moved');

    const forced = await preflight(dir, { force: true });
    assert.equal(forced.ok, true, JSON.stringify(forced));
    assert.match(
      forced.notes.join('\n'),
      /launched over in-progress items \(--force\): W01/,
    );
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
    assert.equal(r.args.maxItems, 1);
    assert.equal(
      r.args.commitTrailer,
      "Co-Authored-By: O'Brien Bot <bot@example.com>\nSession: https://example.com/a b",
    );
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
    const dir = makeRepo({ over: { gitEnv: { TZ: 'Pacific/Kiritimati' } } });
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

describe('stop', () => {
  it('writes STOP under the config worktree root', async () => {
    const dir = makeRepo();
    const r = await stopRun(dir);
    const cfg = await projectConfig(dir);
    assert.equal(r.file, join(cfg.worktreeRoot, 'STOP'));
    assert.ok(existsSync(r.file));
    assert.equal(r.worktreeRootExisted, false);
  });

  it('reads ~ in worktreeRoot as the home folder, as the preflight and runner do', async () => {
    const home = join(root, 'home');
    mkdirSync(home, { recursive: true });
    const saved = process.env.HOME;
    process.env.HOME = home;
    try {
      assert.equal(homedir(), home);
      const dir = makeRepo({ over: { worktreeRoot: '~/site-auto' } });
      const r = await stopRun(dir);
      assert.equal(r.file, join(home, 'site-auto', 'STOP'));
      assert.ok(existsSync(r.file));
      const pre = await preflight(dir, { argsText: '1' });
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
      assert.ok(world.prompts.setup.includes(`rm -f ${r.file}`));
    } finally {
      process.env.HOME = saved;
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
    assert.equal(r.running, true);
  });

  it('with --watch, says each new question once, and run-ended when nothing is in progress', async () => {
    const dir = makeRepo();
    let text = setStatus(QUEUE, 'W01', 'in-progress (web)');
    text = setStatus(text, 'W02', 'blocked: Sam (see Question)');
    onIntegration(dir, text);
    const said = [];
    let polls = 0;
    const steps = [
      // Second poll: the run parks W03 on a question.
      () => {
        git(dir, 'switch', '-q', 'auto/integration');
        writeFileSync(
          join(dir, 'plan/QUEUE.md'),
          setStatus(text, 'W03', 'blocked: Sam (see Question)'),
        );
        commitAll(dir, 'queue: W03 blocked');
        git(dir, 'switch', '-q', 'main');
      },
      // Third: W01 lands and the run ends.
      () => {
        git(dir, 'switch', '-q', 'auto/integration');
        const now = readFileSync(join(dir, 'plan/QUEUE.md'), 'utf8');
        writeFileSync(join(dir, 'plan/QUEUE.md'), setStatus(now, 'W01', 'done abc1234'));
        commitAll(dir, 'queue: W01 done');
        git(dir, 'switch', '-q', 'main');
      },
    ];
    const r = await questions(dir, {
      watch: 60,
      seen: [],
      say: (line) => said.push(line),
      wait: async () => steps[polls++]?.(),
    });
    assert.equal(r, null);
    assert.deepEqual(said, [
      'question W02 · Pricing page',
      'question W03 · Account page, after sign-in',
      'run-ended',
    ]);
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

  it('leaves out what --seen names, so a re-armed watch asks nothing twice', async () => {
    const dir = makeRepo();
    onIntegration(dir, setStatus(QUEUE, 'W02', 'blocked: Sam (see Question)'));
    const said = [];
    await questions(dir, { watch: 60, seen: ['W02'], say: (l) => said.push(l) });
    assert.deepEqual(said, ['run-ended']);
  });
});
