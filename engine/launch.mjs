// What /silkie:run and /silkie:stop compute, so the skills hold no logic a test can't reach.
//
//   node launch.mjs preflight --repo . [--args '<the skill's arguments>'] [--commit-plans]
//                             [--trailer '<line>']... [--dry-run]
//   node launch.mjs stop --repo .
//
// `preflight` reads the run's arguments, counts the startable items, and brings the owner's trunk
// up to date the way P2P's /start-queue did by hand: fast-forward it to auto/integration, merge
// in what its upstream holds, then the config's `alsoMerge` refs, then commit uncommitted plan
// edits when asked. It never pushes, stashes, resets or resolves anything; a merge that doesn't
// complete is aborted only when one is in progress, and the launch stops with git's words. On
// success it prints the Workflow's `scriptPath` and `args` (with `project`, the resolved config);
// the session adds only `commitTrailer`. `--dry-run` changes nothing and says what it would do.
//
// `stop` writes STOP under the config's worktree root, which the running run reads at its next
// pick.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { loadConfig } from './config.mjs';
import {
  configure,
  countStatuses,
  lintQueue,
  loadHooks,
  parseQueue,
} from './queue-tool.mjs';

export const RUNNER = fileURLToPath(new URL('./queue-run.js', import.meta.url));
export const TOOL = fileURLToPath(new URL('./queue-tool.mjs', import.meta.url));
const INTEGRATION_BRANCH = 'auto/integration';
const MAX_PLAN_SLOTS = 3; // the runner's MAX_SLOTS_PER_LANE
const UPDATES = { 15: 15, 60: 60, none: null };
const DEFAULT_UPDATES = 60;
// An item that started, or will, by the time a planner reads the code it depends on.
const UNDER_WAY = new Set(['done', 'done-partial', 'ready', 'in-progress', 'land-retry']);

// The skill's arguments, in any order: a number is maxItems; a lane id runs that lane only;
// `no-merge` leaves the trunk where it is at wrap-up; `allowDeploy` (or `deploy`) lets items
// deploy as the config's deploy rules say; `plan N` runs N planners (0 none); `updates 15|60|none`
// sets the progress notes' cadence, which is the session's and never reaches the run. A word not
// understood is refused, as the run refuses a key it doesn't read: ignored, `no-merg` would merge.
export function parseRunArgs(text, config) {
  const words = String(text || '')
    .split(/[\s,]+/)
    .filter(Boolean);
  const laneIds = config.lanes.map((l) => l.id);
  const args = { mergeToTrunk: true };
  let updates = DEFAULT_UPDATES;
  const problems = [];
  const lanes = [];
  const valueAfter = (n, word) => {
    const eq = /^[\w-]+=(.*)$/.exec(word);
    return eq ? { value: eq[1], next: n } : { value: words[n + 1], next: n + 1 };
  };
  for (let n = 0; n < words.length; n++) {
    const word = words[n];
    const key = word.split('=')[0].toLowerCase();
    if (/^\d+$/.test(word) || key === 'maxitems' || key === 'max') {
      const { value, next } = /^\d+$/.test(word)
        ? { value: word, next: n }
        : valueAfter(n, word);
      n = next;
      const count = Number(value);
      if (!/^\d+$/.test(value || '') || count < 1) {
        problems.push(`maxItems is a number of items, at least 1 (got "${value ?? ''}")`);
      } else if (args.maxItems !== undefined) {
        problems.push(`two item counts: ${args.maxItems} and ${count}`);
      } else args.maxItems = count;
    } else if (laneIds.includes(word)) {
      if (!lanes.includes(word)) lanes.push(word);
    } else if (key === 'lane' || key === 'lanes') {
      const { value, next } = valueAfter(n, word);
      n = next;
      if (laneIds.includes(value)) {
        if (!lanes.includes(value)) lanes.push(value);
      } else {
        problems.push(`no lane "${value ?? ''}"; the lanes are ${laneIds.join(', ')}`);
      }
    } else if (key === 'no-merge' || key === 'nomerge') {
      args.mergeToTrunk = false;
    } else if (key === 'allowdeploy' || key === 'deploy') {
      if (!config.deploy) {
        problems.push('allowDeploy: this project has no deploy section in its config');
      } else args.allowDeploy = true;
    } else if (key === 'no-deploy') {
      delete args.allowDeploy;
    } else if (key === 'plan' || key === 'planslot' || key === 'planslots') {
      const { value, next } = valueAfter(n, word);
      n = next;
      const count = Number(value);
      if (!/^\d+$/.test(value || '') || count > MAX_PLAN_SLOTS) {
        problems.push(
          `plan takes 0 to ${MAX_PLAN_SLOTS} planners (got "${value ?? ''}")`,
        );
      } else if (count !== 1) {
        // 1 is the run's own default, so it goes unsaid.
        args.planSlot = count === 0 ? false : count;
      }
    } else if (key === 'updates') {
      const { value, next } = valueAfter(n, word);
      n = next;
      if (!(value in UPDATES)) {
        problems.push(`updates is 15, 60 or none (got "${value ?? ''}")`);
      } else updates = UPDATES[value];
    } else {
      problems.push(
        `not understood: "${word}"; the arguments are a number (maxItems), a lane (${laneIds.join(', ')}), no-merge, allowDeploy, plan 0-${MAX_PLAN_SLOTS} and updates 15|60|none`,
      );
    }
  }
  if (lanes.length && lanes.length < laneIds.length) args.lanes = lanes;
  return { ok: !problems.length, args, updates, problems };
}

const expandHome = (path) =>
  path === '~' || path.startsWith('~/') ? join(homedir(), path.slice(1)) : path;

function git(repo, argv) {
  const r = spawnSync('git', ['-C', repo, ...argv], { encoding: 'utf8' });
  return {
    ok: r.status === 0,
    out: (r.stdout || '').trim(),
    raw: r.stdout || '',
    err: ((r.stderr || '') + (r.stdout || '')).trim(),
  };
}

// The config as the run will see it: loaded, configured into queue-tool (so a bad pattern or land
// hook fails here) and with `tool` set, exactly what `queue-tool.mjs config` prints.
export async function projectConfig(repo) {
  const config = await loadConfig(repo);
  configure(config, await loadHooks(config));
  return { ...config, tool: TOOL };
}

// The needs-plan items no planner of this run will take, with why: a Planning note (the slot gave
// up, or a person wrote one), a dependency not under way, or no plan slot at all.
export function notPlanned(items, planSlot) {
  const statusOf = Object.fromEntries(items.map((i) => [i.id, i.status]));
  return items
    .filter((i) => i.status === 'needs-plan')
    .map((i) => {
      if (planSlot === false) return { id: i.id, why: 'no plan slot this run' };
      if (i.planNote) return { id: i.id, why: 'has a Planning note' };
      const held = i.dependsOn.filter((d) => !UNDER_WAY.has(statusOf[d]));
      if (held.length) {
        return {
          id: i.id,
          why: `depends on ${held.map((d) => `${d} (${statusOf[d] || 'not in the queue'})`).join(', ')}`,
        };
      }
      return null;
    })
    .filter(Boolean);
}

export async function preflight(
  repo,
  { argsText = '', commitPlans = false, trailers = [], dryRun = false } = {},
) {
  const notes = [];
  const moved = [];
  const stop = (reason, detail = {}) => ({
    ok: false,
    stop: reason,
    ...detail,
    moved,
    notes,
  });

  let project;
  try {
    project = await projectConfig(repo);
  } catch (e) {
    return stop('config', { problem: String(e.message || e).trim() });
  }

  const parsed = parseRunArgs(argsText, project);
  if (!parsed.ok) return stop('arguments', { problems: parsed.problems });
  const { args, updates } = parsed;

  // 1. Something to start, in the lanes this run takes.
  const queueFile = join(project.root, project.queue);
  if (!existsSync(queueFile)) return stop('no-queue', { problem: `no ${project.queue}` });
  const queueText = readFileSync(queueFile, 'utf8');
  const items = parseQueue(queueText);
  const lint = lintQueue(queueText);
  if (lint.length) notes.push(...lint.map((p) => `queue: ${p}`));
  const lanes = args.lanes || project.lanes.map((l) => l.id);
  const startable = items.filter(
    (i) => lanes.includes(i.lane) && ['ready', 'land-retry'].includes(i.status),
  );
  const ready = Object.fromEntries(
    lanes.map((lane) => [lane, startable.filter((i) => i.lane === lane).length]),
  );
  const summary = {
    ready,
    readyIds: startable.map((i) => i.id),
    counts: countStatuses(items),
    notPlanned: notPlanned(items, args.planSlot),
  };
  if (!startable.length) return stop('nothing-ready', summary);

  // 2. On the trunk, and what its remote holds fetched.
  if (!git(repo, ['rev-parse', '--is-inside-work-tree']).ok) {
    return stop('not-a-repo', { ...summary, problem: `${repo} is not a git checkout` });
  }
  const branch = git(repo, ['symbolic-ref', '--short', 'HEAD']);
  if (!branch.ok || branch.out !== project.trunk) {
    return stop('not-on-trunk', {
      ...summary,
      problem: `the checkout is on ${branch.ok ? branch.out : 'a detached HEAD'}, not ${project.trunk}`,
    });
  }
  const remotes = git(repo, ['remote']).out.split('\n').filter(Boolean);
  const upstream = git(repo, [
    'rev-parse',
    '--abbrev-ref',
    '--symbolic-full-name',
    `${project.trunk}@{upstream}`,
  ]);
  const upstreamRef = upstream.ok ? upstream.out : null;
  const remoteOf = (ref) => remotes.find((r) => ref.startsWith(`${r}/`)) || null;
  const toFetch = [
    ...new Set(
      [upstreamRef, ...project.alsoMerge].map((r) => r && remoteOf(r)).filter(Boolean),
    ),
  ];
  if (!remotes.length) notes.push('no remote: nothing fetched or merged from one');
  else if (!upstreamRef)
    notes.push(`${project.trunk} tracks no upstream: nothing merged from one`);
  for (const remote of toFetch) {
    if (dryRun) {
      notes.push(`would fetch ${remote}`);
      continue;
    }
    const fetched = git(repo, ['fetch', remote]);
    if (!fetched.ok) return stop('fetch-failed', { ...summary, problem: fetched.err });
    notes.push(`fetched ${remote}`);
  }

  const has = (ref) => git(repo, ['rev-parse', '-q', '--verify', `${ref}^{commit}`]).ok;
  const isAncestor = (ref) =>
    git(repo, ['merge-base', '--is-ancestor', ref, project.trunk]).ok;

  // 3. The run's own work first, so auto/integration can still fast-forward onto the trunk: a
  // merge commit on the trunk before it would leave the two diverged.
  if (has(INTEGRATION_BRANCH)) {
    const ahead = git(repo, [
      'log',
      '--oneline',
      `${project.trunk}..${INTEGRATION_BRANCH}`,
    ]).out;
    if (ahead) {
      const count = ahead.split('\n').length;
      if (dryRun) notes.push(`would fast-forward ${project.trunk} by ${count} commits`);
      else {
        const ff = git(repo, ['merge', '--ff-only', INTEGRATION_BRANCH]);
        if (!ff.ok) {
          return stop('trunk-diverged', {
            ...summary,
            problem: `${project.trunk} can't fast-forward to ${INTEGRATION_BRANCH}: ${ff.err}`,
          });
        }
        moved.push(
          `fast-forwarded ${project.trunk} to ${INTEGRATION_BRANCH} (${count} commits)`,
        );
      }
    }
  }

  // 4. Its upstream, then the refs the config names (P2P: its release branch, merged back).
  const merges = [upstreamRef, ...project.alsoMerge].filter(Boolean);
  for (const ref of [...new Set(merges)]) {
    if (!has(ref)) {
      notes.push(`${ref} does not exist here: not merged`);
      continue;
    }
    if (isAncestor(ref)) continue;
    if (dryRun) {
      notes.push(`would merge ${ref} into ${project.trunk}`);
      continue;
    }
    const merge = git(repo, ['merge', '--no-edit', ref]);
    if (!merge.ok) {
      const inProgress = git(repo, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']).ok;
      if (inProgress) git(repo, ['merge', '--abort']);
      return stop('merge-failed', {
        ...summary,
        problem: `merging ${ref} into ${project.trunk} did not complete${inProgress ? ' (aborted)' : ''}: ${merge.err}`,
      });
    }
    moved.push(`merged ${ref} into ${project.trunk}`);
  }

  // 5. Plan edits the run would otherwise refuse to start over.
  const dirty = git(repo, ['status', '--porcelain', '--', project.planDir]).raw;
  if (dirty.trim()) {
    const files = dirty
      .split('\n')
      .filter(Boolean)
      .map((l) => l.slice(3));
    if (!commitPlans) return stop('uncommitted-plans', { ...summary, files });
    if (dryRun) notes.push(`would commit ${files.length} plan files`);
    else {
      // By pathspec, so a file the owner staged elsewhere stays out of this commit.
      const add = git(repo, ['add', '--', project.planDir]);
      const commit = add.ok
        ? git(repo, [
            'commit',
            '-q',
            '-m',
            'queue: plan edits before run',
            ...(trailers.length ? ['-m', trailers.join('\n')] : []),
            '--',
            project.planDir,
          ])
        : add;
      if (!commit.ok)
        return stop('plan-commit-failed', { ...summary, problem: commit.err });
      moved.push(`committed ${files.length} plan files on ${project.trunk}`);
    }
  }

  return {
    ok: true,
    ...summary,
    moved,
    notes,
    updates,
    worktreeRoot: project.worktreeRoot,
    integration: join(project.worktreeRoot, 'integration'),
    scriptPath: RUNNER,
    args: { ...args, project },
  };
}

export async function stopRun(repo) {
  const project = await projectConfig(repo);
  const root = expandHome(project.worktreeRoot);
  const file = join(root, 'STOP');
  const running = existsSync(join(root, 'integration'));
  if (!existsSync(root)) mkdirSync(root, { recursive: true });
  writeFileSync(file, '');
  return { ok: true, file, worktreeRootExisted: running };
}

function parseCli(argv) {
  const [command, ...rest] = argv;
  const o = { trailers: [], commitPlans: false, dryRun: false, argsText: '' };
  for (let n = 0; n < rest.length; n++) {
    const flag = rest[n];
    if (flag === '--commit-plans') o.commitPlans = true;
    else if (flag === '--dry-run') o.dryRun = true;
    else if (['--repo', '--args', '--trailer'].includes(flag)) {
      const value = rest[++n];
      if (value === undefined) throw new Error(`${flag} needs a value`);
      if (flag === '--repo') o.repo = value;
      else if (flag === '--args') o.argsText = value;
      else o.trailers.push(value);
    } else throw new Error(`unexpected argument: ${flag}`);
  }
  if (!o.repo) throw new Error('--repo is required');
  return { command, o };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let result;
  try {
    const { command, o } = parseCli(process.argv.slice(2));
    if (command === 'preflight') result = await preflight(o.repo, o);
    else if (command === 'stop') result = await stopRun(o.repo);
    else throw new Error(`unknown command "${command}"; one of preflight, stop`);
  } catch (e) {
    result = { ok: false, problem: String(e.message || e).trim() };
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.exitCode = result.ok ? 0 : 1;
}
