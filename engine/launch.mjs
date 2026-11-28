// What /silkie:run and /silkie:stop compute, so the skills hold no logic a test can't reach.
//
//   node launch.mjs preflight --repo . [--stdin] [--args '<the skill's arguments>']
//                             [--trailer '<line>']... [--commit-plans] [--force] [--dry-run]
//   node launch.mjs stop --repo .
//   node launch.mjs questions --repo . [--watch <seconds>] [--seen <id,id>]
//
// `preflight` reads the run's arguments and brings the owner's trunk up to date the way P2P's
// /start-queue did by hand, refusing first when a run is already working (in-progress items; the
// owner overrides with --force once they know it ended): commit uncommitted plan edits when asked
// (before anything moves the trunk, since git won't fast-forward over them), fast-forward it to
// auto/integration (a merge, after that commit), merge in what its upstream holds, then the
// config's `alsoMerge` refs; then it counts the startable items. It never pushes, stashes, resets
// or resolves anything; a merge that doesn't complete is aborted only when one is in progress,
// and the launch stops with git's words. On success it prints the Workflow's `scriptPath` and
// `args` (with `project`, the resolved config, and `commitTrailer`, the attribution lines it was
// given). `--stdin` takes the arguments and those lines on stdin (`args: …`, `trailer: …`), so
// no shell quoting can break them. `--dry-run` changes nothing and says what it would do.
//
// `stop` writes STOP under the config's worktree root, which the running run reads at its next
// pick.
//
// `questions` lists the items waiting on the owner's answer (`blocked: <owner> (see Question)`,
// or the implementer's `blocked: question for <owner> …`) on auto/integration, where a run writes
// them, and on the trunk, and whether a run still has items in progress. With `--watch` it polls
// every <seconds> and prints one line per question not yet seen (`question <id> · <title>`),
// then `run-ended` and exits once no item is in progress: a Monitor's event stream for
// /silkie:plan's watch.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { keepTrailers, loadConfig } from './config.mjs';
import {
  configure,
  countStatuses,
  lintQueue,
  loadHooks,
  parseQueue,
  run as runTool,
  trunkGuards,
  unverifiedSince,
} from './queue-tool.mjs';

export const RUNNER = fileURLToPath(new URL('./queue-run.js', import.meta.url));
export const TOOL = fileURLToPath(new URL('./queue-tool.mjs', import.meta.url));
const INTEGRATION_BRANCH = 'auto/integration';
const MAX_PLAN_SLOTS = 3; // the runner's MAX_SLOTS_PER_LANE
const UPDATES = { 15: 15, 60: 60, none: null };
const DEFAULT_UPDATES = 60;
const SWITCHES = new Set(['no-merge', 'nomerge', 'allowdeploy', 'deploy', 'no-deploy']);
// An item that started, or will, by the time a planner reads the code it depends on.
const UNDER_WAY = new Set([
  'done',
  'done-partial',
  'ready',
  'in-progress',
  'land-retry',
  'fix-retry',
]);

// The skill's arguments, in any order: a number is maxItems; a lane id runs that lane only;
// `no-merge` leaves the trunk where it is at wrap-up; a project whose config has a deploy section
// deploys as its rules say unless told `no-deploy` (the owner, 2026-11-21), and Setup's check of
// the deploy login turns deploys off for the run when the session isn't signed in; `allowDeploy`
// (or `deploy`) is accepted and says the default; `plan N` runs N planners (0 none); `updates 15|60|none`
// sets the progress notes' cadence, which is the session's and never reaches the run. A word not
// understood is refused, as the run refuses a key it doesn't read: ignored, `no-merg` would merge.
// So is a value on a switch: `no-merge=false` would otherwise read as no-merge.
export function parseRunArgs(text, config) {
  const words = String(text || '')
    .split(/[\s,]+/)
    .filter(Boolean);
  const laneIds = config.lanes.map((l) => l.id);
  const args = { mergeToTrunk: true, ...(config.deploy ? { allowDeploy: true } : {}) };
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
    } else if (SWITCHES.has(key) && word.includes('=')) {
      problems.push(
        `${word.split('=')[0]} is a switch and takes no value (got "${word}"): give it, or leave it out`,
      );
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
      if (typeof value !== 'string' || !Object.hasOwn(UPDATES, value)) {
        problems.push(`updates is 15, 60 or none (got "${value ?? ''}")`);
      } else updates = UPDATES[value];
    } else {
      problems.push(
        `not understood: "${word}"; the arguments are a number (maxItems), a lane (${laneIds.join(', ')}), no-merge, no-deploy, plan 0-${MAX_PLAN_SLOTS} and updates 15|60|none`,
      );
    }
  }
  if (lanes.length && lanes.length < laneIds.length) args.lanes = lanes;
  return { ok: !problems.length, args, updates, problems };
}

// `env` is the config's gitEnv, over the inherited environment.
function git(repo, argv, env) {
  const r = spawnSync('git', ['-C', repo, ...argv], {
    encoding: 'utf8',
    // A long-lived queue outgrew Node's 1 MB default; a cut-short read then looked like an
    // absent branch, and the run's parked questions were missed.
    maxBuffer: 64 * 1024 * 1024,
    ...(env && Object.keys(env).length ? { env: { ...process.env, ...env } } : {}),
  });
  // A spawn that failed (a buffer overrun, git missing) is not git answering "no".
  if (r.error) throw r.error;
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

// The needs-plan items no planner of this run will take, with why: a lane this run doesn't take, a
// Planning note (the slot gave up, or a person wrote one), a dependency not under way, or no plan
// slot at all. `lanes` is the run's lanes; left out, every lane.
export function notPlanned(items, planSlot, lanes) {
  const statusOf = Object.fromEntries(items.map((i) => [i.id, i.status]));
  return items
    .filter((i) => i.status === 'needs-plan')
    .map((i) => {
      if (lanes && !lanes.includes(i.lane)) {
        return { id: i.id, why: `its lane (${i.lane}) is not in this run` };
      }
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

// Items a run is working on: `in-progress` on auto/integration (where a run records it) or on the
// trunk. The runner keeps no other marker, and a run that died leaves them too, which the next run
// resumes; so the owner, who knows whether the last run is still going, can override with force.
export function inProgressItems(repo, project) {
  const found = new Map();
  const look = (text, where) => {
    if (!text) return;
    for (const i of parseQueue(text)) {
      if (i.status === 'in-progress' && !found.has(i.id)) {
        found.set(i.id, { id: i.id, slot: i.slot, where });
      }
    }
  };
  const shown = git(
    repo,
    ['show', `${INTEGRATION_BRANCH}:${project.queue}`],
    project.gitEnv,
  );
  if (shown.ok) look(shown.raw, INTEGRATION_BRANCH);
  const integrationQueue = join(project.worktreeRoot, 'integration', project.queue);
  if (existsSync(integrationQueue)) {
    look(readFileSync(integrationQueue, 'utf8'), 'the integration worktree');
  }
  const trunkQueue = join(project.root, project.queue);
  if (existsSync(trunkQueue)) look(readFileSync(trunkQueue, 'utf8'), project.trunk);
  return [...found.values()];
}

const QUESTION = /\(see Question\)/;

// Question items on auto/integration first (where a run parks them), then the trunk's own.
export function questionItems(repo, project) {
  const found = new Map();
  const look = (text, where) => {
    if (!text) return;
    for (const i of parseQueue(text)) {
      if (i.status === 'blocked' && QUESTION.test(i.statusText) && !found.has(i.id)) {
        found.set(i.id, { id: i.id, title: i.title, where });
      }
    }
  };
  const shown = git(
    repo,
    ['show', `${INTEGRATION_BRANCH}:${project.queue}`],
    project.gitEnv,
  );
  if (shown.ok) look(shown.raw, INTEGRATION_BRANCH);
  const trunkQueue = join(project.root, project.queue);
  if (existsSync(trunkQueue)) look(readFileSync(trunkQueue, 'utf8'), project.trunk);
  return [...found.values()];
}

export async function questions(repo, o = {}) {
  const project = await projectConfig(repo);
  const now = () => ({
    items: questionItems(repo, project),
    running: inProgressItems(repo, project).length > 0,
  });
  if (!o.watch) return { ok: true, ...now() };
  const seen = new Set(o.seen);
  const say = o.say || ((line) => process.stdout.write(`${line}\n`));
  const wait = o.wait || ((ms) => new Promise((r) => setTimeout(r, ms)));
  for (;;) {
    const { items, running } = now();
    for (const q of items.filter((i) => !seen.has(i.id))) {
      seen.add(q.id);
      say(`question ${q.id} · ${q.title}`);
    }
    if (!running) {
      say('run-ended');
      return null;
    }
    await wait(o.watch * 1000);
  }
}

// The startable items in the run's lanes, counted on the trunk's queue as it stands now.
function queueSummary(project, args, notes) {
  const queueText = readFileSync(join(project.root, project.queue), 'utf8');
  const items = parseQueue(queueText);
  const lint = lintQueue(queueText);
  if (lint.length) notes.push(...lint.map((p) => `queue: ${p}`));
  const lanes = args.lanes || project.lanes.map((l) => l.id);
  const startable = items.filter(
    (i) =>
      lanes.includes(i.lane) && ['ready', 'land-retry', 'fix-retry'].includes(i.status),
  );
  return {
    ready: Object.fromEntries(
      lanes.map((lane) => [lane, startable.filter((i) => i.lane === lane).length]),
    ),
    readyIds: startable.map((i) => i.id),
    counts: countStatuses(items),
    notPlanned: notPlanned(items, args.planSlot, lanes),
  };
}

export async function preflight(
  repo,
  {
    argsText = '',
    commitPlans = false,
    trailers = [],
    dryRun = false,
    force = false,
  } = {},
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
  const g = (argv) => git(repo, argv, project.gitEnv);
  // The session's attribution lines, as many as the config's commitTrailers keeps.
  const attribution = keepTrailers(trailers, project.commitTrailers);

  // 1. A queue, a checkout on the trunk, and no run already working in it.
  if (!existsSync(join(project.root, project.queue))) {
    return stop('no-queue', { problem: `no ${project.queue}` });
  }
  if (!g(['rev-parse', '--is-inside-work-tree']).ok) {
    return stop('not-a-repo', { problem: `${repo} is not a git checkout` });
  }
  const branch = g(['symbolic-ref', '--short', 'HEAD']);
  if (!branch.ok || branch.out !== project.trunk) {
    return stop('not-on-trunk', {
      problem: `the checkout is on ${branch.ok ? branch.out : 'a detached HEAD'}, not ${project.trunk}`,
    });
  }
  const live = inProgressItems(repo, project);
  if (live.length) {
    const list = live.map((i) => `${i.id} (${i.slot}, on ${i.where})`).join(', ');
    if (!force) {
      return stop('run-in-progress', {
        items: live,
        problem: `a run looks to be in progress: ${list} ${live.length > 1 ? 'are' : 'is'} in-progress. A second run would share its worktrees and slots. If that run has ended (died, or its session closed), launch again with --force; the new run resumes ${live.length > 1 ? 'them' : 'it'}.`,
      });
    }
    notes.push(`launched over in-progress items (--force): ${list}`);
  }

  const has = (ref) => g(['rev-parse', '-q', '--verify', `${ref}^{commit}`]).ok;
  const isAncestor = (ref, of = project.trunk) =>
    g(['merge-base', '--is-ancestor', ref, of]).ok;

  // 2. Plan edits first: an uncommitted QUEUE.md makes git refuse the fast-forward below (the run
  // edits the same file), which would read as a diverged trunk. Committed before the trunk moves.
  const dirty = g(['status', '--porcelain', '--', project.planDir]).raw;
  const planFiles = dirty
    .split('\n')
    .filter(Boolean)
    .map((l) => l.slice(3));
  const integrationAhead = has(INTEGRATION_BRANCH)
    ? g(['rev-list', '--count', `${project.trunk}..${INTEGRATION_BRANCH}`]).out
    : '0';
  const ahead = Number(integrationAhead) || 0;
  // The trunk could fast-forward to the run's work before this preflight committed anything.
  const couldFastForward = ahead > 0 && isAncestor(project.trunk, INTEGRATION_BRANCH);
  let committedPlans = false;
  if (planFiles.length) {
    if (!commitPlans) {
      return stop('uncommitted-plans', {
        ...queueSummary(project, args, notes),
        files: planFiles,
      });
    }
    if (dryRun) notes.push(`would commit ${planFiles.length} plan files`);
    else {
      // By pathspec, so a file the owner staged elsewhere stays out of this commit.
      const add = g(['add', '--', project.planDir]);
      const commit = add.ok
        ? g([
            'commit',
            '-q',
            '-m',
            'queue: plan edits before run',
            ...(attribution.length ? ['-m', attribution.join('\n')] : []),
            '--',
            project.planDir,
          ])
        : add;
      if (!commit.ok) return stop('plan-commit-failed', { problem: commit.err });
      committedPlans = true;
      moved.push(`committed ${planFiles.length} plan files on ${project.trunk}`);
    }
  }

  // 3. What the trunk's remote holds, fetched.
  const remotes = g(['remote']).out.split('\n').filter(Boolean);
  const upstream = g([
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
    const fetched = g(['fetch', remote]);
    if (!fetched.ok) return stop('fetch-failed', { problem: fetched.err });
    notes.push(`fetched ${remote}`);
  }

  // 4. The run's own work next, so auto/integration can still fast-forward onto the trunk: a
  // merge commit on the trunk before it would leave the two diverged. After this preflight's own
  // plan commit the trunk can't fast-forward, so it merges instead.
  if (ahead) {
    // What the config asks of anything reaching the trunk (redactPaths, preMergeCheck).
    const guard = dryRun
      ? ''
      : trunkGuards(repo, project.trunk, join(project.worktreeRoot, 'integration'));
    if (guard) return stop('pre-merge-check', { problem: guard });
    // Wrap-up refuses this fast-forward and says to verify; here the trunk still moves, so the
    // two copies of the queue stay one, and the owner is told what wrap-up would have said.
    const unverified = unverifiedSince(repo, project.trunk, INTEGRATION_BRANCH).files;
    if (unverified.length) {
      notes.push(
        `${project.trunk} ${dryRun ? 'would take' : 'took'} changes no verify has run on, merged at a pick (${unverified.slice(0, 5).join(', ')}): run verify before relying on it`,
      );
    }
    const merging = couldFastForward && (committedPlans || (dryRun && planFiles.length));
    if (dryRun) {
      notes.push(
        merging
          ? `would merge ${INTEGRATION_BRANCH} into ${project.trunk} (${ahead} commits)`
          : `would fast-forward ${project.trunk} by ${ahead} commits`,
      );
    } else if (merging) {
      const merge = g(['merge', '--no-edit', INTEGRATION_BRANCH]);
      if (!merge.ok) {
        const inProgress = g(['rev-parse', '-q', '--verify', 'MERGE_HEAD']).ok;
        if (inProgress) g(['merge', '--abort']);
        return stop('merge-failed', {
          problem: `merging ${INTEGRATION_BRANCH} into ${project.trunk} after the plan commit did not complete${inProgress ? ' (aborted)' : ''}: ${merge.err}`,
        });
      }
      moved.push(`merged ${INTEGRATION_BRANCH} into ${project.trunk} (${ahead} commits)`);
    } else {
      const ff = g(['merge', '--ff-only', INTEGRATION_BRANCH]);
      if (!ff.ok) {
        return stop('trunk-diverged', {
          problem: `${project.trunk} can't fast-forward to ${INTEGRATION_BRANCH}: ${ff.err}`,
        });
      }
      moved.push(
        `fast-forwarded ${project.trunk} to ${INTEGRATION_BRANCH} (${ahead} commits)`,
      );
    }
  }

  // 5. Its upstream, then the refs the config names (P2P: its release branch, merged back).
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
    const merge = g(['merge', '--no-edit', ref]);
    if (!merge.ok) {
      const inProgress = g(['rev-parse', '-q', '--verify', 'MERGE_HEAD']).ok;
      if (inProgress) g(['merge', '--abort']);
      return stop('merge-failed', {
        problem: `merging ${ref} into ${project.trunk} did not complete${inProgress ? ' (aborted)' : ''}: ${merge.err}`,
      });
    }
    moved.push(`merged ${ref} into ${project.trunk}`);
  }

  // 5b. Landed entries out of the queue (queue-tool archive), now that the trunk holds the last
  // run's work and nothing is in progress: the run's first merge of the trunk is then one-sided.
  // Over items in progress (--force) it waits for a launch without them. A failure is a note:
  // the queue is only bigger than it needs to be.
  const waitsFor = [
    ...(planFiles.length ? ['the plan edits are committed'] : []),
    ...(ahead ? [`${project.trunk} has taken ${INTEGRATION_BRANCH}`] : []),
  ];
  if (!live.length && project.archive.afterDays !== false && dryRun && waitsFor.length) {
    // The tool would refuse uncommitted plan edits or a trunk that hasn't taken auto/integration,
    // which only the moves above (not made on a dry run) would settle.
    notes.push(`would archive landed entries once ${waitsFor.join(' and ')}`);
  } else if (!live.length && project.archive.afterDays !== false) {
    const archived = runTool([
      'archive',
      '--repo',
      repo,
      ...(dryRun ? ['--dry-run'] : []),
      ...attribution.flatMap((t) => ['--trailer', t]),
    ]);
    if (!archived.ok) notes.push(`queue not archived: ${archived.problem}`);
    else if (archived.moved.length) {
      const what = `${archived.moved.length} landed entries to ${archived.file} (${project.queue} ${Math.round(archived.bytesBefore / 1024)} KB to ${Math.round(archived.bytesAfter / 1024)} KB)`;
      if (dryRun) notes.push(`would archive ${what}`);
      else moved.push(`archived ${what}`);
    }
  }

  // 6. Something to start, counted on the trunk as it now stands: the run's own work and what
  // the upstream brought can both make an item ready.
  const summary = queueSummary(project, args, notes);
  if (dryRun && notes.some((n) => /^would (fast-forward|merge)/.test(n))) {
    notes.push(`counted on ${project.trunk} as it is: the moves above may change it`);
  }
  if (!summary.readyIds.length) return stop('nothing-ready', summary);

  return {
    ok: true,
    ...summary,
    moved,
    notes,
    updates,
    worktreeRoot: project.worktreeRoot,
    integration: join(project.worktreeRoot, 'integration'),
    scriptPath: RUNNER,
    args: {
      ...args,
      ...(attribution.length ? { commitTrailer: attribution.join('\n') } : {}),
      project,
    },
  };
}

export async function stopRun(repo) {
  const project = await projectConfig(repo);
  const root = project.worktreeRoot;
  const file = join(root, 'STOP');
  const running = existsSync(join(root, 'integration'));
  if (!existsSync(root)) mkdirSync(root, { recursive: true });
  writeFileSync(file, '');
  return { ok: true, file, worktreeRootExisted: running };
}

// The skill's input on stdin, one per line, so no quoting can break it: `args: <the arguments>`
// and `trailer: <an attribution line>` (repeated). Other lines are refused.
export function parseStdinInput(text) {
  const o = { argsText: [], trailers: [] };
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue;
    const m = /^(args|trailer):\s?(.*)$/.exec(line);
    if (!m)
      throw new Error(
        `stdin line not understood: "${line}"; lines start args: or trailer:`,
      );
    if (m[1] === 'args') o.argsText.push(m[2]);
    else if (m[2].trim()) o.trailers.push(m[2].trim());
  }
  return { argsText: o.argsText.join(' '), trailers: o.trailers };
}

function parseCli(argv) {
  const [command, ...rest] = argv;
  const o = {
    trailers: [],
    commitPlans: false,
    dryRun: false,
    force: false,
    watch: 0,
    seen: [],
    argsText: '',
    stdin: false,
  };
  for (let n = 0; n < rest.length; n++) {
    const flag = rest[n];
    if (flag === '--commit-plans') o.commitPlans = true;
    else if (flag === '--dry-run') o.dryRun = true;
    else if (flag === '--force') o.force = true;
    else if (flag === '--stdin') o.stdin = true;
    else if (['--repo', '--args', '--trailer', '--watch', '--seen'].includes(flag)) {
      const value = rest[++n];
      if (value === undefined) throw new Error(`${flag} needs a value`);
      if (flag === '--repo') o.repo = value;
      else if (flag === '--watch') {
        o.watch = Number(value);
        if (!(o.watch >= 5)) throw new Error('--watch takes seconds, 5 or more');
      } else if (flag === '--seen') o.seen = value.split(',').filter(Boolean);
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
    if (o.stdin) {
      const input = parseStdinInput(readFileSync(0, 'utf8'));
      o.argsText = [o.argsText, input.argsText].filter(Boolean).join(' ');
      o.trailers.push(...input.trailers);
    }
    if (command === 'preflight') result = await preflight(o.repo, o);
    else if (command === 'stop') result = await stopRun(o.repo);
    else if (command === 'questions') {
      result = await questions(o.repo, o);
      if (result === null) process.exit(0);
    } else
      throw new Error(`unknown command "${command}"; one of preflight, stop, questions`);
  } catch (e) {
    result = { ok: false, problem: String(e.message || e).trim() };
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.exitCode = result.ok ? 0 : 1;
}
