import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { gitEnvLine, keepTrailers, resolveConfig, RUN_ARG_WORDS } from './config.mjs';

const minimal = (over = {}) => ({
  worktreeRoot: '/tmp/auto',
  queue: 'plan/QUEUE.md',
  planDir: 'plan/',
  trunk: 'main',
  owner: 'Sam',
  lanes: [{ id: 'web', prefix: 'W' }],
  verify: { quick: 'npm test', full: 'npm test' },
  ...over,
});
const resolve = (over) => resolveConfig(minimal(over), { root: '/home/sam/site' });

describe('the project config', () => {
  it('fills what a small project leaves out: heading, slots, reviewers, wording, verifier', () => {
    const c = resolve();
    assert.equal(c.root, '/home/sam/site');
    assert.deepEqual(
      c.lanes.map((l) => [l.heading, l.slots, l.reviewers.map((r) => r.key)]),
      [['Web lane', 1, ['staff-eng', 'tests', 'product']]],
    );
    assert.match(c.text.network, /waits for \{\{owner\}\}/);
    assert.match(c.verify.finish, /\{\{verifyQuick\}\}/);
    assert.equal(c.verify.sinceNote, '');
    assert.equal(c.verifier, 'silkie:finding-verifier');
    assert.deepEqual(c.alsoMerge, []);
    assert.deepEqual([c.devices, c.deploy, c.protectedBranches], [null, null, []]);
  });

  it('resolves ~ in worktreeRoot once, to an absolute path', () => {
    assert.equal(
      resolve({ worktreeRoot: '~/site-auto' }).worktreeRoot,
      join(homedir(), 'site-auto'),
    );
    assert.equal(
      resolve({ worktreeRoot: '/tmp/auto/' }).worktreeRoot,
      resolvePath('/tmp/auto'),
    );
  });

  it('refuses a lane id /silkie:run would read as one of its own words', () => {
    for (const id of RUN_ARG_WORDS) {
      assert.throws(
        () => resolve({ lanes: [{ id, prefix: 'W' }] }),
        /is a \/silkie:run argument word/,
        id,
      );
    }
    for (const id of ['plan', 'deploy', 'updates', 'allowdeploy', 'nomerge']) {
      assert.ok(RUN_ARG_WORDS.includes(id), id);
    }
  });

  it('leaves the identity keys unset unless given, and takes them when they are', () => {
    const c = resolve();
    for (const k of ['commitTrailers', 'gitEnv', 'redactPaths', 'preMergeCheck']) {
      assert.equal(c[k], undefined, k);
    }
    const given = resolve({
      commitTrailers: ['Co-Authored-By'],
      gitEnv: { TZ: 'UTC' },
      redactPaths: true,
      preMergeCheck: 'npm run check:paths',
    });
    assert.deepEqual(given.commitTrailers, ['Co-Authored-By']);
    assert.equal(given.preMergeCheck, 'npm run check:paths');
  });

  it('archives landed entries after three days beside the queue, unless told otherwise', () => {
    assert.deepEqual(resolve().archive, { afterDays: 3, dir: 'plan/archive/' });
    // A queue outside planDir archives under planDir, where next-id reads plan documents' ids.
    assert.deepEqual(resolve({ queue: 'QUEUE.md' }).archive.dir, 'plan/archive/');
    assert.throws(
      () => resolve({ archive: { dir: 'archive/' } }),
      /archive.dir is under planDir \(plan\/\), not archive\//,
    );
    assert.deepEqual(resolve({ archive: { afterDays: false } }).archive.afterDays, false);
    assert.deepEqual(resolve({ archive: { afterDays: 0, dir: 'plan/old/' } }).archive, {
      afterDays: 0,
      dir: 'plan/old/',
    });
    assert.throws(
      () => resolve({ archive: { afterDays: -1 } }),
      /archive.afterDays is a number/,
    );
    assert.throws(
      () => resolve({ archive: { after: 3 } }),
      /takes afterDays and dir, not after/,
    );
    for (const dir of ['old', '/abs/', '../out/']) {
      assert.throws(
        () => resolve({ archive: { dir } }),
        /archive.dir is a folder in the repo/,
        dir,
      );
    }
  });

  it("runs each role's agents on what it always has, unless agents or a reviewer names a model or effort", () => {
    assert.deepEqual(resolve().agents, {});
    const on = {
      implement: { effort: 'xhigh' },
      verify: { model: 'sonnet', effort: 'high' },
    };
    assert.deepEqual(resolve({ agents: on }).agents, on);
    assert.throws(
      () => resolve({ agents: { reviewers: {} } }),
      /roles not understood: reviewers/,
    );
    assert.throws(
      () => resolve({ agents: { verify: { effort: 'huge' } } }),
      /verify.effort is low/,
    );
    assert.throws(
      () => resolve({ agents: { verify: { model: '' } } }),
      /verify.model is a model/,
    );
    assert.throws(
      () => resolve({ agents: { fix: { tier: 'opus' } } }),
      /takes model and effort, not tier/,
    );
    const lane = (r) => [
      { id: 'web', prefix: 'W', reviewers: [{ key: 'x', prompt: '{{context}}', ...r }] },
    ];
    assert.equal(
      resolve({ lanes: lane({ model: 'sonnet' }) }).lanes[0].reviewers[0].model,
      'sonnet',
    );
    assert.throws(
      () => resolve({ lanes: lane({ effort: 'none' }) }),
      /reviewer x.effort is low/,
    );
  });

  it('keeps the attribution lines whose key commitTrailers lists, every line when unset', () => {
    const lines = ['Co-Authored-By: A <a@x.test>\nClaude-Session: https://x.test', ''];
    assert.deepEqual(keepTrailers(lines, ['co-authored-by']), [
      'Co-Authored-By: A <a@x.test>',
    ]);
    assert.deepEqual(keepTrailers(lines, undefined), [
      'Co-Authored-By: A <a@x.test>',
      'Claude-Session: https://x.test',
    ]);
    assert.deepEqual(keepTrailers(lines, []), []);
  });

  it('writes gitEnv as a shell prefix, quoting what needs it', () => {
    assert.equal(gitEnvLine({ TZ: 'UTC' }), 'TZ=UTC');
    assert.equal(gitEnvLine({ A: "it's $x" }), `A='it'\\''s $x'`);
    assert.equal(gitEnvLine(undefined), '');
  });

  it('keeps what the project gives over the defaults', () => {
    const c = resolve({
      text: { ownerDecides: 'pricing' },
      verify: { quick: 'q', full: 'f', rules: 'R' },
    });
    assert.equal(c.text.ownerDecides, 'pricing');
    assert.equal(c.verify.rules, 'R');
    assert.match(c.text.timeLimits, /TIME LIMITS/, 'the rest of the text still defaults');
  });

  for (const [why, over, problem] of [
    [
      'a key it does not read, which would change nothing silently',
      { lane: [] },
      /keys not understood: lane/,
    ],
    [
      'a text key it does not read',
      { text: { netwrok: 'x' } },
      /text keys not understood: netwrok/,
    ],
    ['no trunk', { trunk: '' }, /needs trunk/],
    [
      'a trailer key written as a whole line',
      { commitTrailers: ['Co-Authored-By: someone'] },
      /commitTrailers is a list of trailer keys/,
    ],
    ['a gitEnv value that is not a string', { gitEnv: { TZ: 0 } }, /gitEnv maps/],
    ['a gitEnv name a shell could not set', { gitEnv: { 'A-B': 'x' } }, /gitEnv maps/],
    ['redactPaths as a word', { redactPaths: 'yes' }, /redactPaths is a boolean/],
    ['an empty preMergeCheck', { preMergeCheck: '' }, /preMergeCheck is a command/],
    [
      'a relative worktreeRoot, which each reader would place differently',
      { worktreeRoot: 'site-auto' },
      /worktreeRoot is an absolute path/,
    ],
    ['a worktreeRoot of another user', { worktreeRoot: '~sam/auto' }, /absolute path/],
    ['a plan folder without its slash', { planDir: 'plan' }, /planDir ends with/],
    [
      'a lane id that looks like a numbered slot',
      { lanes: [{ id: 'web-2', prefix: 'W' }] },
      /lane id not understood/,
    ],
    ['a lane without a prefix', { lanes: [{ id: 'web' }] }, /needs a prefix/],
    [
      'two lanes sharing a prefix, whose ids would collide',
      {
        lanes: [
          { id: 'web', prefix: 'W' },
          { id: 'worker', prefix: 'W' },
        ],
      },
      /share the prefix W/,
    ],
    [
      'no verify commands',
      { verify: { quick: 'npm test' } },
      /verify\.quick and verify\.full/,
    ],
    [
      'a value of the wrong type, which would be spread into letters',
      { protectedBranches: 'main' },
      /protectedBranches is a array/,
    ],
    [
      'a lane with no reviewers, whose every item would land unreviewed',
      { lanes: [{ id: 'web', prefix: 'W', reviewers: [] }] },
      /has no reviewers/,
    ],
    [
      'a reviewer prompt with no {{context}}, which would review nothing',
      { lanes: [{ id: 'web', prefix: 'W', reviewers: [{ key: 'r', prompt: 'look' }] }] },
      /has no \{\{context\}\}/,
    ],
    [
      'a placeholder its prompt never supplies, which would throw mid-run',
      { verify: { quick: 'npm test{{since}}', full: 'npm test' } },
      /verify\.quick names \{\{since\}\}/,
    ],
    [
      'a slot field in verify.full that queue-tool verify has no way to fill',
      { verify: { quick: 'npm test', full: 'npm test --lane {{slot.lane}}' } },
      /verify\.full names \{\{slot\.lane\}\}/,
    ],
    [
      'a text placeholder nobody fills',
      { text: { network: 'ask {{boss}}' } },
      /text\.network names \{\{boss\}\}/,
    ],
    [
      'devices missing what a slot prompt needs',
      {
        devices: { prefix: 'x-', metroBase: 1, emulatorBase: 2, rules: 'r', setup: 's' },
      },
      /devices\.ios\.withSim is a string/,
    ],
    [
      'a deploy rule that reaches agents as "undefined"',
      { deploy: { name: 'n', allowed: 'a', denied: 'd' } },
      /deploy needs setup/,
    ],
    [
      'a deploy check with no command to run',
      {
        deploy: {
          name: 'n',
          allowed: 'a',
          denied: 'd',
          setup: 's',
          check: { expect: '1' },
        },
      },
      /deploy\.check needs command/,
    ],
    [
      'a deploy check with a key it does not read',
      {
        deploy: {
          name: 'n',
          allowed: 'a',
          denied: 'd',
          setup: 's',
          check: { command: 'true', timeout: 5 },
        },
      },
      /deploy\.check: unknown timeout/,
    ],
    [
      'a visual reviewer with no devices to look on',
      {
        lanes: [
          {
            id: 'web',
            prefix: 'W',
            reviewers: [{ key: 'v', when: 'visual', prompt: '{{context}}' }],
          },
        ],
      },
      /devices\.visualQa is not set/,
    ],
    [
      'a run mode it has no executor for',
      { run: 'overnight' },
      /run is workflow or attended/,
    ],
    [
      'commits left to the owner under the runner, which lands each item as a commit',
      { commits: 'owner' },
      /commits: 'owner' needs run: 'attended'/,
    ],
    [
      'item commits under the runner, which makes its own',
      { commits: 'items' },
      /commits: 'items' needs run: 'attended'/,
    ],
    [
      'a commit mode it has no rule for',
      { run: 'attended', commits: 'sometimes' },
      /commits is silkie, owner or items/,
    ],
    ['a ticket with no key', { ticket: { read: 'cat t.md' } }, /ticket needs key/],
    [
      'a ticket read command naming what it is not given',
      { ticket: { key: 'ABC-1', read: 'show {{id}}' } },
      /ticket\.read names \{\{id\}\}/,
    ],
    [
      'a ticket key it does not read',
      { ticket: { key: 'ABC-1', url: 'https://x.test' } },
      /ticket: unknown url/,
    ],
    [
      'ticket aliases that are not a list of keys',
      { ticket: { key: 'ABC-1', aliases: 'OLD-1' } },
      /ticket\.aliases is a list/,
    ],
    [
      'a ticket alias that names no key',
      { ticket: { key: 'ABC-1', aliases: ['OLD-1', ' '] } },
      /ticket\.aliases is a list/,
    ],
    [
      'a handoff it has no draft for',
      { handoff: [{ key: 'release-notes' }] },
      /handoff: each key is one of/,
    ],
    [
      'a handoff named twice',
      { handoff: [{ key: 'qa' }, { key: 'qa' }] },
      /handoff names qa twice/,
    ],
    [
      'a handoff exemplar that is not there to read',
      { handoff: [{ key: 'qa', exemplars: ['/nowhere/qa-plan.md'] }] },
      /exemplar \/nowhere\/qa-plan\.md doesn't exist/,
    ],
  ]) {
    it(`refuses ${why}`, () => {
      assert.throws(() => resolve(over), problem);
    });
  }

  it('leaves a project that names no mode as it was: the runner, silkie committing', () => {
    const c = resolve();
    assert.deepEqual(
      [c.run, c.commits, c.ticket, c.handoff],
      ['workflow', 'silkie', null, []],
    );
    assert.equal(c.text.environment, '');
    assert.match(c.text.commitMessage, /No trailers/);
  });

  it('lets an attended project, whose items name their own checks, leave verify out', () => {
    const { verify: _v, ...rest } = minimal();
    const c = resolveConfig(
      { ...rest, run: 'attended', commits: 'owner', ticket: { key: 'ABC-1' } },
      { root: '/home/sam/site' },
    );
    assert.deepEqual([c.verify.quick, c.verify.full], ['', '']);
    assert.deepEqual(c.ticket, { read: null, base: null, aliases: [], key: 'ABC-1' });
    assert.throws(
      () => resolveConfig({ ...rest }, { root: '/home/sam/site' }),
      /needs verify\.quick and verify\.full/,
    );
  });

  it('fills a handoff entry, an exemplar found from the checkout', () => {
    const dir = mkdtempSync(join(tmpdir(), 'silkie-handoff-'));
    try {
      writeFileSync(join(dir, 'qa.md'), '# a QA plan\n');
      const c = resolveConfig(
        {
          ...minimal(),
          handoff: [{ key: 'qa', exemplars: ['qa.md'] }, { key: 'commit' }],
        },
        { root: dir },
      );
      assert.deepEqual(c.handoff, [
        { out: null, key: 'qa', exemplars: ['qa.md'] },
        { out: null, key: 'commit', exemplars: [] },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the queue-tool CLI', () => {
  const tool = fileURLToPath(new URL('./queue-tool.mjs', import.meta.url));
  const cli = (...args) => {
    const r = spawnSync(process.execPath, [tool, ...args], { encoding: 'utf8' });
    return JSON.parse(r.stdout);
  };
  const configFile = (dir, lanes) => {
    mkdirSync(join(dir, '.claude'), { recursive: true });
    writeFileSync(
      join(dir, '.claude/silkie.config.mjs'),
      `export default ${JSON.stringify({
        worktreeRoot: '/tmp/auto',
        queue: 'QUEUE.md',
        planDir: 'plan/',
        trunk: 'main',
        owner: 'Sam',
        lanes,
        verify: { quick: 'q', full: 'f' },
      })};`,
    );
  };

  it('reads the config from --project, not from the worktree it works in', () => {
    const root = mkdtempSync(join(tmpdir(), 'queue-cli-'));
    try {
      const project = join(root, 'project');
      const integration = join(root, 'integration');
      configFile(project, [{ id: 'web', prefix: 'W' }]);
      // auto/integration from before the config existed, as P2P's is at the switch
      mkdirSync(integration, { recursive: true });
      writeFileSync(
        join(integration, 'QUEUE.md'),
        '## Web lane\n\n### W01 · One\n- Status: ready\n',
      );
      const out = cli('read', '--repo', integration, '--project', project);
      assert.equal(out.ok, true, out.problem);
      assert.deepEqual(
        out.items.map((i) => [i.id, i.lane]),
        [['W01', 'web']],
      );
      // and a config committed differently in the worktree is not the one used
      configFile(integration, [{ id: 'api', prefix: 'P' }]);
      assert.equal(
        cli('read', '--repo', integration, '--project', project).items[0].lane,
        'web',
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses in `config` what a run would only fail on later: a land hook that is missing', () => {
    const root = mkdtempSync(join(tmpdir(), 'queue-cli-'));
    try {
      mkdirSync(join(root, '.claude'), { recursive: true });
      writeFileSync(
        join(root, '.claude/silkie.config.mjs'),
        `export default ${JSON.stringify({
          worktreeRoot: '/tmp/auto',
          queue: 'QUEUE.md',
          planDir: 'plan/',
          trunk: 'main',
          owner: 'Sam',
          lanes: [{ id: 'web', prefix: 'W' }],
          verify: { quick: 'q', full: 'f' },
          landHooks: [{ file: 'x.json', module: 'missing-hook.mjs' }],
        })};`,
      );
      const out = cli('config', '--repo', root);
      assert.equal(out.ok, false);
      assert.match(out.problem, /missing-hook\.mjs/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
