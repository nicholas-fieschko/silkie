// What /silkie:run and /silkie:stop compute, so the skills hold no logic a test can't reach.
//
//   node launch.mjs preflight --repo . [--stdin] [--args '<the skill's arguments>']
//                             [--trailer '<line>']... [--commit-plans] [--force] [--dry-run]
//   node launch.mjs mark --repo . --run <run id> --dir <transcript dir>
//   node launch.mjs stop --repo . [--drain]
//   node launch.mjs questions --repo . [--watch <seconds>] [--seen <id,id>]
//   node launch.mjs catch-up --repo . [--trailer '<line>']...
//   node launch.mjs item --repo . [--id <id>] [--resume | --fix] [--away]
//   node launch.mjs ticket --repo .
//
// `preflight` reads the run's arguments and brings the owner's trunk up to date the way P2P's
// /start-queue did by hand, refusing first while a run is live (its RUN marker stands and its
// transcript folder is being written; `runLiveness` below). Items left in progress by a run that
// ended or died are resumed without asking (`resumedDeadRun`); the owner overrides a refusal
// with --force once they know the run ended. Then: commit uncommitted plan edits when asked
// (before anything moves the trunk, since git won't fast-forward over them), fast-forward it to
// auto/integration (first merging the trunk into auto/integration, in the integration worktree,
// when each has commits the other lacks: `mergeIntoIntegration`), merge in what its upstream
// holds, then the config's `alsoMerge` refs; then it counts the startable items. It never pushes,
// stashes or resets anything, and resolves only what a pick resolves (queue-tool mergeTrunk: the
// queue item by item, lines both sides added to a plan file); a merge that doesn't complete is
// aborted, and the launch stops with what conflicted. On success it writes this launch's own copy of the
// runner, with its arguments in it (`project`, the resolved config, and `commitTrailer`, the
// attribution lines it was given), and prints that copy's path as the Workflow's `scriptPath`:
// the session passes no `args`, so no model copies them. `--stdin` takes the arguments and those lines on stdin (`args: …`, `trailer: …`), so
// no shell quoting can break them. `--dry-run` changes nothing and says what it would do.
//
// `mark` records the launched run's id and transcript folder in its RUN marker, right after the
// Workflow call that gave them: the runner's script can't know either.
//
// `stop` writes STOP under the config's worktree root, holding `now`: a fast stop. The run
// starts nothing new, and each item in flight stops at its next step boundary, its progress
// recorded for the next run to resume from (queue-tool's checkpoint). With `--drain` STOP is
// empty: items in flight finish, land or park. A STOP already there is rewritten, so either
// can follow the other. With no live run it writes nothing.
//
// `questions` lists the items waiting on the owner's answer (`blocked: <owner> (see Question)`,
// or the implementer's `blocked: question for <owner> …`) on auto/integration, where a run writes
// them, and on the trunk, and whether a run still has items in progress. With `--watch` it polls
// every <seconds> and prints one line per question not yet seen (`question <id> · <title>`),
// then `run-ended` and exits once the run's marker is gone, or `run-died <id>` once the marker's
// transcript folder has gone quiet: a Monitor's event stream for /silkie:plan's watch.
//
// `item` prepares an attended project's next build (`itemLaunch` below) and prints the scriptPath
// /silk's Workflow call takes. `ticket` says where its ticket stands (`ticketState`).
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { keepTrailers, loadConfig } from './config.mjs';
import {
  affectsVerify,
  checkpointFile,
  configure,
  countStatuses,
  ITEM_MARKER,
  itemBlock,
  LAUNCH_TAKEN,
  lintQueue,
  loadHooks,
  mergeTrunk,
  NO_MERGE_FILE,
  parseQueue,
  pickOrder,
  readRunMarker,
  readText,
  STOP_NOW,
  run as runTool,
  writeRunMarker,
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

// ============ THE LAUNCH'S OWN RUNNER ============
//
// The run reads no file, so everything it knows comes in its arguments: 6 to 24 KB of resolved
// config. Copied by the launching model into the Workflow call, they arrived as a string four
// times (one stray brace, and the harness refuses a string that long before the script starts).
// So each launch gets a copy of queue-run.js with its arguments written into it, under the
// checkout's git folder: inside the project (unless the checkout is a linked worktree, whose
// git folder is the main checkout's), where the Workflow tool reads without being asked, and
// out of git's sight.
const LAUNCH_ARGS_LINE = 'const LAUNCH_ARGS = null;';
export function launchScript(args, source = readFileSync(RUNNER, 'utf8')) {
  if (source.split(LAUNCH_ARGS_LINE).length !== 2) {
    throw new Error(
      `the script has no single "${LAUNCH_ARGS_LINE}" line to write the arguments on`,
    );
  }
  // U+2028 and U+2029 end a line in older JavaScript sources; JSON leaves them bare.
  const json = JSON.stringify(args).replace(
    /[\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16)}`,
  );
  return source.replace(LAUNCH_ARGS_LINE, () => `const LAUNCH_ARGS = ${json};`);
}
// The token of the launch a preflight prepared, which that run's first command takes once
// (queue-tool run-start): the script is launchable for that one launch, not from memory later.
export const launchFile = (project) => join(project.worktreeRoot, 'LAUNCH');
export function launchScriptPath(repo, env, name = 'queue-run.js') {
  const dir = git(repo, ['rev-parse', '--absolute-git-dir'], env);
  if (!dir.ok) throw new Error(`no git folder for ${repo}: ${dir.err}`);
  return join(dir.out, 'silkie', name);
}

// ============ AN ATTENDED ITEM'S LAUNCH ============
//
// What comes before /silk's Workflow call for one item of an attended project: the item (the next
// ready one whose dependencies are done, or the one being resumed or fixed), the snapshot its diff
// starts from, its status, and the launch's own copy of item-run.js with all of that inside, so no
// model copies the config, a tree sha or the findings into the call.
export const ITEM_RUNNER = fileURLToPath(new URL('./item-run.js', import.meta.url));
const BUILDING = /^in-progress \(attended\)/;
const BEFORE_FIELD = /^- Before: ([0-9a-f]{40})$/m;
export async function itemLaunch(
  repo,
  { id, resume = false, fix = false, away = false } = {},
) {
  const project = await projectConfig(repo);
  const refuse = (stop, problem, detail = {}) => ({
    ok: false,
    stop,
    problem,
    ...detail,
  });
  if (project.run !== 'attended') {
    return refuse(
      'not-attended',
      "item launches an attended project's build (config run: 'attended'); this project's runs start with /silkie:run",
    );
  }
  if (resume && fix)
    return refuse('arguments', '--resume and --fix are one or the other');
  const queueText = readText(join(project.root, project.queue));
  const items = parseQueue(queueText);
  const building = items.filter((i) => BUILDING.test(i.statusText));
  let item;
  let before;
  let archived = { ok: true, moved: [] };
  if (resume || fix) {
    item = items.find((i) => i.id === id);
    if (!item) {
      return refuse(
        'arguments',
        `--${resume ? 'resume' : 'fix'} takes --id <an item in ${project.queue}>`,
      );
    }
    if (!building.includes(item)) {
      return refuse(
        'not-building',
        `${item.id} is "${item.statusText}", not in-progress (attended)`,
      );
    }
    const at = BEFORE_FIELD.exec(itemBlock(queueText, item.id));
    if (!at)
      return refuse(
        'no-before',
        `${item.id} has no Before field: the snapshot its build started at`,
      );
    before = at[1];
    if (fix && !item.mustFixLeft.length) {
      return refuse(
        'nothing-to-fix',
        `${item.id} has no Left to fix field: the findings to fix`,
      );
    }
  } else {
    if (building.length) {
      return refuse(
        'building',
        `${building.map((i) => i.id).join(', ')} ${building.length > 1 ? 'are' : 'is'} in progress (attended): one item builds at a time`,
        { items: building.map((i) => i.id) },
      );
    }
    const landed = new Set(
      items.filter((i) => ['done', 'done-partial'].includes(i.status)).map((i) => i.id),
    );
    const startable = pickOrder(items).filter(
      (i) => i.status === 'ready' && i.dependsOn.every((d) => landed.has(d)),
    );
    item = id ? startable.find((i) => i.id === id) : startable[0];
    if (!item) {
      return refuse(
        id ? 'not-ready' : 'nothing-ready',
        id
          ? `${id} is not ready, or waits on an item not done`
          : 'no item is ready with its dependencies done',
        { counts: countStatuses(items) },
      );
    }
    if (project.archive.afterDays !== false)
      archived = runTool(['archive', '--repo', repo]);
    const snapshot = runTool(['snapshot', '--repo', repo]);
    if (!snapshot.ok) return refuse('snapshot', snapshot.problem);
    before = snapshot.tree;
    const marked = runTool(['write', '--repo', repo], () =>
      JSON.stringify({
        id: item.id,
        status: 'in-progress (attended)',
        fields: { Before: before },
      }),
    );
    if (!marked.ok) return refuse('write', marked.problem);
  }
  const scriptPath = launchScriptPath(repo, project.gitEnv, 'item-run.js');
  mkdirSync(join(scriptPath, '..'), { recursive: true });
  const launched = { id: item.id, title: item.title, lane: item.lane };
  writeFileSync(
    scriptPath,
    launchScript(
      {
        project,
        item: launched,
        before,
        resume,
        fix: fix ? item.mustFixLeft : null,
        away,
      },
      readFileSync(ITEM_RUNNER, 'utf8'),
    ),
  );
  return {
    ok: true,
    scriptPath,
    item: launched,
    before,
    started: !(resume || fix),
    resume,
    fix: fix ? item.mustFixLeft.length : 0,
    away,
    archived: archived.ok ? archived.moved : [],
    ...(archived.ok ? {} : { notArchived: archived.problem }),
  };
}

// ============ WHERE AN ATTENDED TICKET STANDS ============
//
// What /silk reads before it decides anything (§ A1b): the ticket as it reads now, saved as
// <planDir>ticket.md for every later step and agent to read, with whether it changed since the
// last read; the plan folder and its queue; the branch's work against the ticket's base;
// uncommitted work outside the plan folder; and branches or commits elsewhere that name the
// ticket, by its key or a key it went by before.
const TICKET_READ_TIMEOUT_MS = 120_000;
const LISTED = 30;
const escaped = (key) => key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// The key as a word: BDREB-4457 and nfieschk/bdreb-4457-try, not BDREB-44570.
const keyPattern = (key) => `(^|[^[:alnum:]])${escaped(key)}($|[^[:alnum:]])`;
const namesKey = (key) => new RegExp(`(^|[^a-z0-9])${escaped(key)}($|[^a-z0-9])`, 'i');
export async function ticketState(repo) {
  const project = await projectConfig(repo);
  const refuse = (stop, problem) => ({ ok: false, stop, problem });
  if (project.run !== 'attended' || !project.ticket) {
    return refuse(
      'not-attended',
      "ticket reads an attended project's ticket (config run: 'attended' and ticket)",
    );
  }
  const { key, read, base, aliases } = project.ticket;
  const g = (argv) => git(repo, argv, project.gitEnv);
  const planDir = join(project.root, project.planDir);

  let ticket = null;
  if (read) {
    const command = read.replaceAll('{{key}}', key);
    const r = spawnSync('sh', ['-c', command], {
      cwd: project.root,
      encoding: 'utf8',
      timeout: TICKET_READ_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (r.error || r.status !== 0 || !(r.stdout || '').trim()) {
      const why = r.error
        ? String(r.error.message || r.error)
        : (r.stderr || '').trim().split('\n').slice(-3).join(' ') ||
          `exit ${r.status}, nothing printed`;
      return refuse('ticket-read', `${command} failed: ${why}`);
    }
    const text = `${r.stdout.replace(/\r\n/g, '\n').trimEnd()}\n`;
    const file = join(planDir, 'ticket.md');
    const previous = existsSync(file) ? readText(file) : null;
    const changed = previous === null ? 'new' : previous === text ? 'same' : 'changed';
    mkdirSync(planDir, { recursive: true });
    if (changed === 'changed')
      writeFileSync(join(planDir, 'ticket.previous.md'), previous);
    if (changed !== 'same') writeFileSync(file, text);
    ticket = {
      file: `${project.planDir}ticket.md`,
      changed,
      ...(changed === 'changed'
        ? { previous: `${project.planDir}ticket.previous.md` }
        : {}),
    };
  }

  const queueFile = join(project.root, project.queue);
  const items = existsSync(queueFile) ? parseQueue(readText(queueFile)) : null;
  const plan = {
    dir: project.planDir,
    files: existsSync(planDir)
      ? readdirSync(planDir, { recursive: true })
          .map((f) => String(f).replaceAll('\\', '/'))
          .filter((f) => statSync(join(planDir, f)).isFile())
          .sort()
      : [],
    queue: items && {
      counts: countStatuses(items),
      items: items.map(({ id, title, statusText }) => ({
        id,
        title,
        status: statusText,
      })),
    },
  };

  const head = g(['symbolic-ref', '--short', 'HEAD']);
  const branch = { name: head.ok ? head.out : null, base: base || null };
  if (base) {
    const at = g(['merge-base', 'HEAD', base]);
    if (!at.ok) return refuse('no-base', `no common history with ${base}: ${at.err}`);
    const commits = g([
      'log',
      '--first-parent',
      '--format=%h%x1f%s%x1f%B%x1e',
      `${at.out}..HEAD`,
    ]).out;
    branch.mergeBase = at.out.slice(0, 10);
    branch.ahead = commits
      .split('\x1e')
      .map((c) => c.replace(/^\n/, ''))
      .filter(Boolean)
      .map((c) => {
        const [short, subject, body] = c.split('\x1f');
        const marker = ITEM_MARKER.exec(body);
        return { short, subject, item: marker ? marker[1] : null };
      });
    branch.behind = Number(g(['rev-list', '--count', `HEAD..${base}`]).out) || 0;
  }

  const inPlan = (path) => path.startsWith(project.planDir);
  const uncommitted = g(['status', '--porcelain', '--untracked-files=all'])
    .raw.split('\n')
    .filter(Boolean)
    .filter((l) => !inPlan(l.slice(3).replace(/^"|"$/g, '')));

  const names = [key, ...aliases];
  const branches = g([
    'for-each-ref',
    '--format=%(refname:short)',
    '--no-merged=HEAD',
    'refs/heads',
    'refs/remotes',
  ])
    .out.split('\n')
    .filter((ref) => ref && ref !== branch.name)
    .filter((ref) => names.some((n) => namesKey(n).test(ref)));
  const commits = g([
    'log',
    '--all',
    '--source',
    '-E',
    '-i',
    ...names.flatMap((n) => ['--grep', keyPattern(n)]),
    '--format=%h%x1f%S%x1f%s',
    '-n',
    String(LISTED),
    '--not',
    'HEAD',
  ])
    .out.split('\n')
    .filter(Boolean)
    .map((l) => {
      const [short, ref, subject] = l.split('\x1f');
      return { short, ref, subject };
    });

  return {
    ok: true,
    key,
    ticket,
    plan,
    branch,
    uncommitted: uncommitted.slice(0, LISTED),
    elsewhere: { branches: branches.slice(0, LISTED), commits },
  };
}

// ============ IS A RUN LIVE ============
//
// A run writes RUN under the worktree root as its first command and removes it as wrap-up's last
// (queue-tool run-start, finish), and the launching session records the run's transcript folder
// in it (`mark`). A workflow run writes its agents' transcripts there for as long as it works,
// so a marker whose folder has gone quiet is a run that died.
//
// How quiet is dead, measured 2026-11-28 over the 133 runs with transcripts in two projects
// (the gap between consecutive transcript lines, any agent): the longest in a run that went on
// working was 18.1 minutes; seven runs had one of 15 to 18 (a model request that stalled and
// was retried while no other agent worked), and nine sat at the 10-minute ceiling of a single
// command. Three runs slept with the machine for 2 to 5 hours and went on afterwards, so quiet
// alone is not dead while the machine has only just woken: a run gets WAKE_GRACE_MS awake to
// write again (a guess: nothing recorded says how soon a woken run writes).
export const DEAD_AFTER_MS = 30 * 60_000;
export const WAKE_GRACE_MS = 5 * 60_000;
// When this machine last woke, in ms (macOS's kern.waketime); 0 where nothing says.
export const parseWake = (text) => {
  const sec = /\bsec = (\d+)/.exec(String(text || ''));
  return sec ? Number(sec[1]) * 1000 : 0;
};
export function lastWake() {
  const r = spawnSync('sysctl', ['-n', 'kern.waketime'], { encoding: 'utf8' });
  return r.error ? 0 : parseWake(r.stdout);
}
// A launch that failed before its first agent (arguments the runner refused) leaves a marked
// folder with no agent transcript in it. A run that works starts its first agent as the script
// starts: in every folder looked at, the first transcript was born in the folder's own second.
export const NEVER_STARTED_MS = 20_000;

export const runFile = (project) => join(project.worktreeRoot, 'RUN');

// { state: 'none' }: no marker, so no run. 'unknown': a marker with no transcript folder (the
// session never ran `mark`), which only the owner can judge. 'live', or 'dead' with why.
// What the liveness check reads of the machine, so a test can set both.
export const clock = { now: () => Date.now(), woke: lastWake };

export function runLiveness(project, now = clock.now(), woke = clock.woke()) {
  const marker = readRunMarker(runFile(project));
  if (!marker) return { state: 'none' };
  const runId = typeof marker.runId === 'string' ? marker.runId : null;
  if (typeof marker.dir !== 'string' || !marker.dir) return { state: 'unknown', runId };
  let newest = 0;
  let agents = 0;
  let names = [];
  try {
    names = readdirSync(marker.dir);
  } catch {
    // No such folder counts as holding nothing.
  }
  for (const name of names) {
    try {
      newest = Math.max(newest, statSync(join(marker.dir, name)).mtimeMs);
      if (/^agent-.*\.jsonl$/.test(name)) agents++;
    } catch {
      // One file that went as it was read says nothing about the others.
    }
  }
  const markedAt = Date.parse(marker.markedAt) || 0;
  const quietMs = Math.max(0, now - Math.max(newest, markedAt));
  const quietMinutes = Math.round(quietMs / 60_000);
  const base = { runId, dir: marker.dir, quietMinutes };
  if (!agents && now - markedAt > NEVER_STARTED_MS) {
    return { state: 'dead', ...base, why: 'it never started an agent' };
  }
  if (agents && quietMs > DEAD_AFTER_MS) {
    // Quiet through a sleep: live until it has also been quiet for a while awake.
    if (now - woke < WAKE_GRACE_MS) {
      return { state: 'live', ...base, wokeMinutes: Math.round((now - woke) / 60_000) };
    }
    return {
      state: 'dead',
      ...base,
      why: `its transcript folder has been quiet for ${quietMinutes} minutes`,
    };
  }
  return { state: 'live', ...base };
}

// The launching session's half of the marker: the run id and transcript folder the Workflow call
// returned. The runner's own write (run-start) may come before or after; each keeps the other's.
export async function mark(repo, { run, dir } = {}) {
  if (!run || !/^wf_[\w-]+$/.test(run)) {
    throw new Error(`--run takes the Workflow call's run id (wf_…), got "${run ?? ''}"`);
  }
  if (!dir || !isAbsolute(dir)) {
    throw new Error(
      `--dir takes the Workflow call's transcript dir, an absolute path (got "${dir ?? ''}")`,
    );
  }
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    throw new Error(
      `--dir: no folder at ${dir}; copy the Workflow call's "Transcript dir"`,
    );
  }
  // A run's transcript folder is named for it. Any other folder (its parent, another run's)
  // would never show this run's agents, and a live run would read dead.
  if (basename(dir) !== run) {
    throw new Error(
      `--dir is not run ${run}'s folder: a run's transcript dir ends in its run id (got "${dir}")`,
    );
  }
  const project = await projectConfig(repo);
  const file = runFile(project);
  // A marker that holds a launch's token and another run's id is a run going now. This call
  // is for a different launch (one its run-start refused as stale), and must not rename it.
  const there = readRunMarker(file) || {};
  if (there.launch && there.runId && there.runId !== run) {
    return {
      ok: true,
      written: false,
      file,
      runId: run,
      why: `the marker is run ${there.runId}'s, which is going`,
    };
  }
  // A run that has already ended (it removed its marker, or is about to) gets none back: marked
  // now, it would read live for as long as its folder stays fresh. Its journal says so.
  let journal = '';
  try {
    journal = readFileSync(join(dir, 'journal.jsonl'), 'utf8');
  } catch {
    // no journal yet: a run just launched
  }
  if (/"label":"(run-end|wrap-up)"/.test(journal)) {
    return {
      ok: true,
      written: false,
      file,
      runId: run,
      why: 'the run has already ended',
    };
  }
  writeRunMarker(file, {
    ...readRunMarker(file),
    runId: run,
    dir,
    markedAt: new Date().toISOString(),
  });
  return { ok: true, written: true, file, runId: run, dir };
}

// The step a fast stop (/silkie:stop) recorded for an item, if it left a checkpoint in the slot
// the item is in progress in. One for an item started afresh since is retired by that pick.
function stoppedAt(project, id, slot) {
  try {
    const body = JSON.parse(
      readFileSync(checkpointFile(project.worktreeRoot, id), 'utf8'),
    );
    return body.at && body.slot === slot ? { stoppedAt: body.at } : {};
  } catch {
    return {};
  }
}

// What keeps `npm run release` from moving the copy projects load (scripts/release.mjs): a run
// that is live, or may be (an edit reaches it mid-item), and an item in progress that no fast
// stop recorded (a run that died: its next launch resumes it, under the version it started on).
// Items a fast stop left resume from their checkpoints under the new version, so they don't
// hold a release; that makes the checkpoint's format one a release must keep reading.
export function releaseBlockers(repo, project) {
  const run = runLiveness(project);
  const items = inProgressItems(repo, project);
  const unrecorded = items.filter((i) => !i.stoppedAt);
  const blockers = [];
  if (run.state === 'live' || run.state === 'unknown') {
    blockers.push(`a run is going (${run.runId || 'its marker names no run'})`);
  }
  if (unrecorded.length) {
    blockers.push(
      `in progress with no fast stop's record: ${unrecorded.map((i) => `${i.id} (${i.slot})`).join(', ')}`,
    );
  }
  return {
    blockers,
    resumes: items
      .filter((i) => i.stoppedAt)
      .map((i) => `${i.id} (${i.slot}, before ${i.stoppedAt})`),
  };
}

// Items a run is working on: `in-progress` on auto/integration (where a run records it) or on the
// trunk. A run that ended or died leaves them too, and the next run resumes them; whether a run
// is live is the marker's to say (runLiveness), not theirs.
export function inProgressItems(repo, project) {
  const found = new Map();
  const look = (text, where) => {
    if (!text) return;
    for (const i of parseQueue(text)) {
      if (i.status === 'in-progress' && !found.has(i.id)) {
        found.set(i.id, {
          id: i.id,
          slot: i.slot,
          where,
          ...stoppedAt(project, i.id, i.slot),
        });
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
    look(readText(integrationQueue), 'the integration worktree');
  }
  const trunkQueue = join(project.root, project.queue);
  if (existsSync(trunkQueue)) look(readText(trunkQueue), project.trunk);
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
  if (existsSync(trunkQueue)) look(readText(trunkQueue), project.trunk);
  return [...found.values()];
}

const ABSENT_FOR_S = 60;
export async function questions(repo, o = {}) {
  const project = await projectConfig(repo);
  const now = () => {
    const run = runLiveness(project, o.now ? o.now() : clock.now());
    return {
      items: questionItems(repo, project),
      // The marker says it, not the queue: no item is in progress before the first pick, between
      // picks, or while only planners work, and a run that ended can leave one behind.
      running: run.state === 'live' || run.state === 'unknown',
      run,
    };
  };
  if (!o.watch) return { ok: true, ...now() };
  const seen = new Set(o.seen);
  const say = o.say || ((line) => process.stdout.write(`${line}\n`));
  const wait = o.wait || ((ms) => new Promise((r) => setTimeout(r, ms)));
  let absent = 0;
  for (;;) {
    const { items, run } = now();
    for (const q of items.filter((i) => !seen.has(i.id))) {
      seen.add(q.id);
      say(`question ${q.id} · ${q.title}`);
    }
    if (run.state === 'dead') {
      say(`run-died ${run.runId || 'unknown'} (${run.why})`);
      return null;
    }
    // No marker for a minute of polls running, and two at least: one alone is also a run just
    // launched, whose first command (which writes the marker) hasn't finished, in a session
    // that skipped `mark`.
    absent = run.state === 'none' ? absent + 1 : 0;
    if (absent >= 2 && (absent - 1) * o.watch >= ABSENT_FOR_S) {
      say('run-ended');
      return null;
    }
    await wait(o.watch * 1000);
  }
}

// The startable items in the run's lanes, counted on the trunk's queue as it stands now.
// `resuming`: the items in progress, when no live run owns them (or --force says so); the run
// this launch starts resumes them, so they count as work for it.
function queueSummary(project, args, notes, resuming = []) {
  const queueText = readText(join(project.root, project.queue));
  const items = parseQueue(queueText);
  const lint = lintQueue(queueText);
  if (lint.length) notes.push(...lint.map((p) => `queue: ${p}`));
  const lanes = args.lanes || project.lanes.map((l) => l.id);
  const startable = items.filter(
    (i) =>
      lanes.includes(i.lane) &&
      (['ready', 'land-retry', 'fix-retry'].includes(i.status) ||
        resuming.includes(i.id)),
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

// A trunk and an auto/integration that have each moved (plan commits made on the trunk while it
// was behind: a session planning after its run ended, or the preflight's own plan commit) come
// together on the run's side, as at every pick: the trunk is merged into auto/integration in the
// integration worktree (queue-tool mergeTrunk), so the trunk still only ever fast-forwards.
// Four hand merges in five days of use were this (2026-12-03 to 12-07), each one mergeTrunk
// resolves by itself.
//
// Only with no run working in that worktree. Catch-up calls this with no marker at all; the
// preflight also over a run that reads dead or that --force says has ended, which is the
// judgment it launches a whole new run on, seconds later, in the same worktree.
const MERGE_LOCK_STALE_MS = 2 * 60_000;
function mergeIntoIntegration(project, trailers) {
  const dir = join(project.worktreeRoot, 'integration');
  const env = project.gitEnv;
  const cant = (why) => ({
    ok: false,
    problem: `${project.trunk} and ${INTEGRATION_BRANCH} have each moved, and ${why}`,
  });
  // One session at a time: a second merge in the same worktree would abort the first's.
  mkdirSync(project.worktreeRoot, { recursive: true });
  const lock = join(project.worktreeRoot, 'MERGING');
  try {
    mkdirSync(lock);
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    let age = Infinity;
    try {
      age = clock.now() - statSync(lock).mtimeMs;
    } catch {
      // gone as it was looked at: taken below
    }
    if (age < MERGE_LOCK_STALE_MS) {
      return cant('another session is merging them at this moment: try again');
    }
    // Left by a merge that was killed: nothing else removes it.
    rmSync(lock, { recursive: true, force: true });
    mkdirSync(lock);
  }
  try {
    // A run's Setup makes this worktree; one that was removed is made again as Setup would.
    if (!existsSync(dir)) {
      git(project.root, ['worktree', 'prune'], env);
      const added = git(
        project.root,
        ['worktree', 'add', '-q', dir, INTEGRATION_BRANCH],
        env,
      );
      if (!added.ok) {
        return cant(
          `no integration worktree could be made at ${dir} to merge them in: ${added.err}`,
        );
      }
    }
    const on = git(dir, ['symbolic-ref', '--short', 'HEAD'], env);
    if (!on.ok || on.out !== INTEGRATION_BRANCH) {
      return cant(
        `${dir} is on ${on.ok ? on.out : 'a detached HEAD'}, not ${INTEGRATION_BRANCH}`,
      );
    }
    const dirty = git(dir, ['status', '--porcelain'], env)
      .raw.split('\n')
      .filter(Boolean)
      .map((l) => l.slice(3));
    if (dirty.length) {
      return cant(
        `the integration worktree has uncommitted changes (${dirty.slice(0, 5).join(', ')})`,
      );
    }
    let merged;
    try {
      merged = mergeTrunk(dir, trailers);
    } catch (e) {
      return cant(`the merge failed: ${String(e.message || e).trim()}`);
    }
    if (merged.ok) return merged;
    // Three ways not to merge, and each says its own: something stopped a merge the engine had
    // resolved; files conflict in a way it does not resolve; or git refused with none in
    // conflict, for the reason its own words (the problem) give.
    const why = merged.failed
      ? `the engine could not complete the merge (${merged.failed})`
      : merged.conflict.files.length
        ? "a conflict the engine does not resolve, which is the owner's to settle"
        : '';
    return {
      ok: false,
      problem: why ? `${merged.problem}: ${why}` : merged.problem,
      conflict: merged.conflict,
    };
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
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
  // What the arguments asked for, once they are read: on a stop too, since a session reads an
  // item count or no-merge from it whether or not this preflight hands over a launch.
  let passed;
  const stop = (reason, detail = {}) => ({
    ok: false,
    stop: reason,
    ...detail,
    ...(passed ? { passed } : {}),
    moved,
    notes,
  });

  let project;
  try {
    project = await projectConfig(repo);
  } catch (e) {
    return stop('config', { problem: String(e.message || e).trim() });
  }

  // Whatever an earlier preflight prepared is no longer the launch: this one decides afresh, at
  // whichever stop it comes to. An early stop leaves it to a run that reads as going, which may
  // not have taken its token yet; past the liveness check none does but --force, which says
  // that run has ended. (A config that doesn't load names no worktree root: nothing to clear.)
  const clearLaunch = () => {
    if (dryRun) return;
    rmSync(launchFile(project), { force: true });
    // One a run-start left when it died between taking the token and writing its marker.
    rmSync(`${launchFile(project)}${LAUNCH_TAKEN}`, { force: true });
    try {
      rmSync(launchScriptPath(repo, project.gitEnv), { force: true });
    } catch {
      // not a git checkout: there is no launch copy, and the stop below says why
    }
  };
  const stopFresh = (reason, detail) => {
    if (!['live', 'unknown'].includes(runLiveness(project).state)) clearLaunch();
    return stop(reason, detail);
  };

  if (project.run === 'attended') {
    return stopFresh('attended', {
      problem: `this project builds in the session (config run: 'attended'): use /silk, which never launches the runner`,
    });
  }

  const parsed = parseRunArgs(argsText, project);
  if (!parsed.ok) return stopFresh('arguments', { problems: parsed.problems });
  const { args, updates } = parsed;
  passed = { ...args };
  const g = (argv) => git(repo, argv, project.gitEnv);
  // The session's attribution lines, as many as the config's commitTrailers keeps.
  const attribution = keepTrailers(trailers, project.commitTrailers);

  // 1. A queue, a checkout on the trunk, and no run already working in it.
  if (!existsSync(join(project.root, project.queue))) {
    return stopFresh('no-queue', { problem: `no ${project.queue}` });
  }
  if (!g(['rev-parse', '--is-inside-work-tree']).ok) {
    return stopFresh('not-a-repo', { problem: `${repo} is not a git checkout` });
  }
  const branch = g(['symbolic-ref', '--short', 'HEAD']);
  if (!branch.ok || branch.out !== project.trunk) {
    return stopFresh('not-on-trunk', {
      problem: `the checkout is on ${branch.ok ? branch.out : 'a detached HEAD'}, not ${project.trunk}`,
    });
  }
  const live = inProgressItems(repo, project);
  const list = live
    .map(
      (i) =>
        `${i.id} (${i.slot}, on ${i.where}${i.stoppedAt ? `, stopped by /silkie:stop before ${i.stoppedAt === 'implement' ? 'its next implement round' : i.stoppedAt}` : ''})`,
    )
    .join(', ');
  const liveness = runLiveness(project);
  const resuming = live.map((i) => i.id);
  const runName = liveness.runId ? `run ${liveness.runId}` : 'a run';
  let resumedDeadRun = null;
  if (liveness.state === 'live' || liveness.state === 'unknown') {
    if (!force) {
      const seen =
        liveness.state === 'live' && liveness.wokeMinutes !== undefined
          ? `${runName} may still be going: its transcript folder has been quiet for ${liveness.quietMinutes} minutes, but this machine woke ${liveness.wokeMinutes} minutes ago, and a run that slept with it goes on; it reads as dead once it has stayed quiet ${WAKE_GRACE_MS / 60_000} minutes awake`
          : liveness.state === 'live'
            ? `${runName} is going: its transcript folder was written ${liveness.quietMinutes} minutes ago`
            : `${runName} has its marker (${runFile(project)}) but recorded no transcript folder, so nothing here can tell whether it is still going`;
      return stop('run-in-progress', {
        items: live,
        run: liveness,
        problem: `${seen}${live.length ? `; in progress: ${list}` : ''}. A second run would share its worktrees and slots. If that run has ended (died, or its session closed), launch again with --force; the new run resumes what it left.`,
      });
    }
    notes.push(
      `launched over ${runName} (--force)${live.length ? `, in progress: ${list}` : ''}`,
    );
  } else if (live.length) {
    // No live run owns them: the run that started them ended without finishing (no marker), or
    // died (a marker gone quiet). The new run resumes them, as --force always did.
    resumedDeadRun = {
      runId: liveness.runId || null,
      // A run a fast stop ended wraps up like any other, and leaves each item a checkpoint.
      why:
        liveness.state === 'dead'
          ? liveness.why
          : live.every((i) => i.stoppedAt)
            ? 'stopped by /silkie:stop; each resumes where it stopped'
            : 'no run marker: that run ended without finishing',
      ...(liveness.state === 'dead' ? { quietMinutes: liveness.quietMinutes } : {}),
      items: live,
    };
    notes.push(
      `resumed-dead-run: ${list} ${live.length > 1 ? 'were' : 'was'} left in progress by ${runName} (${resumedDeadRun.why}); this run resumes ${live.length > 1 ? 'them' : 'it'}`,
    );
  } else if (liveness.state === 'dead') {
    notes.push(
      `${runName} died with nothing in progress (${liveness.why}); its marker goes at this launch`,
    );
  }
  clearLaunch();
  // A stop request belongs to the run it was made for, and none is live (or --force says so).
  const stopFile = join(project.worktreeRoot, 'STOP');
  if (existsSync(stopFile)) {
    if (dryRun) notes.push(`would remove a stale ${stopFile}`);
    else {
      rmSync(stopFile);
      notes.push(`removed a stale ${stopFile}: no live run owned it`);
    }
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
  if (planFiles.length) {
    if (!commitPlans) {
      return stop('uncommitted-plans', {
        ...queueSummary(project, args, notes, resuming),
        files: planFiles,
      });
    }
    // A typed launch commits these without asking, so not a queue the edits have broken: a
    // problem its committed copy doesn't have (two items sharing an id, a status not
    // understood) is an edit half made, here or by another session in this checkout.
    // Asked of the queue file itself, not of the list above: git prints a folder not yet
    // tracked as the folder, and quotes a path with a space in it.
    {
      const head = g(['show', `HEAD:${project.queue}`]);
      const had = head.ok ? lintQueue(head.raw) : [];
      const fresh = lintQueue(
        readFileSync(join(project.root, project.queue), 'utf8'),
      ).filter((p) => !had.includes(p));
      if (fresh.length) {
        return stop('queue-problems', {
          files: planFiles,
          problems: fresh,
          problem: `the uncommitted edits to ${project.queue} leave it with problems it didn't have, so nothing was committed: ${fresh.join('; ')}`,
        });
      }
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
  // merge commit on the trunk before it would leave the two diverged. Where the trunk has
  // commits of its own (this preflight's plan commit, or a session's after its run ended), they
  // are merged into auto/integration first, so what follows is still a fast-forward.
  // This launch takes the last run's work, whatever that run was told about merging: once it
  // has, what a no-merge run left to say so (NO-MERGE) goes. A stop before that keeps it.
  const taken = () => {
    if (!dryRun) rmSync(join(project.worktreeRoot, NO_MERGE_FILE), { force: true });
  };
  if (!ahead) taken();
  if (ahead) {
    const count = (range) => Number(g(['rev-list', '--count', range]).out) || 0;
    const trunkOnly = count(`${INTEGRATION_BRANCH}..${project.trunk}`);
    if (trunkOnly || (dryRun && planFiles.length)) {
      if (dryRun) {
        notes.push(
          `would merge ${project.trunk} into ${INTEGRATION_BRANCH}, which have each moved, before the fast-forward`,
        );
      } else {
        const merged = mergeIntoIntegration(project, attribution);
        if (!merged.ok) {
          return stop(merged.conflict ? 'merge-failed' : 'trunk-diverged', {
            problem: merged.problem,
            ...(merged.conflict ? { conflict: merged.conflict } : {}),
          });
        }
        moved.push(
          `merged ${project.trunk} into ${INTEGRATION_BRANCH} (${trunkOnly} commits${merged.resolved.length ? `; ${merged.resolved.join('; ')}` : ''})`,
        );
      }
    }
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
        `${project.trunk} ${dryRun ? 'would take' : 'took'} changes no verify has run on, merged into ${INTEGRATION_BRANCH} at a pick or by this preflight (${unverified.slice(0, 5).join(', ')}): run verify before relying on it`,
      );
    }
    if (dryRun) {
      notes.push(`would fast-forward ${project.trunk} by ${ahead} commits`);
    } else {
      const taking = count(`${project.trunk}..${INTEGRATION_BRANCH}`);
      const ff = g(['merge', '--ff-only', INTEGRATION_BRANCH]);
      if (!ff.ok) {
        return stop('trunk-diverged', {
          problem: `${project.trunk} can't fast-forward to ${INTEGRATION_BRANCH}: ${ff.err}`,
        });
      }
      moved.push(
        `fast-forwarded ${project.trunk} to ${INTEGRATION_BRANCH} (${taking} commits)`,
      );
      taken();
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
  const summary = queueSummary(project, args, notes, resuming);
  if (dryRun && notes.some((n) => /^would (fast-forward|merge)/.test(n))) {
    notes.push(`counted on ${project.trunk} as it is: the moves above may change it`);
  }
  if (!summary.readyIds.length) return stop('nothing-ready', summary);

  // The marker of the run this launch replaces (dead, or overridden with --force) goes only
  // now: an earlier stop keeps it, so the next preflight can still name that run.
  if (!dryRun && existsSync(runFile(project))) rmSync(runFile(project));

  const launchArgs = {
    ...args,
    ...(attribution.length ? { commitTrailer: attribution.join('\n') } : {}),
    project,
    launchToken: randomBytes(8).toString('hex'),
    // This preflight has just refused uncommitted plan edits. The run's own check, seconds
    // later, would only meet the next ones of a session planning beside it (/silk), and end
    // the run for them; each pick still names plan files it could not take.
    ignoreUncommittedPlans: true,
  };
  const scriptPath = launchScriptPath(repo, project.gitEnv);
  if (!dryRun) {
    mkdirSync(join(scriptPath, '..'), { recursive: true });
    writeFileSync(scriptPath, launchScript(launchArgs));
    mkdirSync(project.worktreeRoot, { recursive: true });
    writeFileSync(launchFile(project), `${launchArgs.launchToken}\n`);
  }

  return {
    ok: true,
    ...summary,
    ...(resumedDeadRun ? { resumedDeadRun } : {}),
    moved,
    notes,
    updates,
    worktreeRoot: project.worktreeRoot,
    integration: join(project.worktreeRoot, 'integration'),
    // The launch's own copy of the runner, its arguments inside: the Workflow call takes this
    // path and no `args`. A dry run wrote none, so it names none to launch.
    ...(dryRun ? {} : { scriptPath }),
    args: launchArgs,
  };
}

// A stop request with no live run to read it would wait for the next run and stop that one.
export async function stopRun(repo, { drain = false } = {}) {
  const project = await projectConfig(repo);
  const file = join(project.worktreeRoot, 'STOP');
  const run = runLiveness(project);
  if (run.state === 'none' || run.state === 'dead') {
    return {
      ok: true,
      written: false,
      file,
      run,
      why:
        run.state === 'none'
          ? 'no run is going (no RUN marker)'
          : `run ${run.runId || 'unknown'} died (${run.why})`,
    };
  }
  writeFileSync(file, drain ? '' : `${STOP_NOW}\n`);
  return { ok: true, written: true, file, mode: drain ? 'drain' : 'now', run };
}

// Planning beside a run (plan § 1b): the trunk takes the run's work before an edit, so an answer
// lands on the run's copy of the item and the next pick merges it cleanly. It moves only where
// the run's own wrap-up would move it (finish): the run was launched with mergeToTrunk, no
// verify-relevant change is unverified, and the config's guards pass. Otherwise it says why, and
// the trunk waits for wrap-up or the next launch.
//
// With no run going and the trunk behind (wrap-up's fast-forward was refused over uncommitted
// plan edits, or the session committed after the run ended), it does what that wrap-up would
// have: merges the trunk's plan commits into auto/integration, then fast-forwards, under the
// same three conditions. So the questions a run parked can be answered before the next launch.
export async function catchUp(repo, { trailers = [] } = {}) {
  const project = await projectConfig(repo);
  const g = (argv) => git(repo, argv, project.gitEnv);
  const { trunk } = project;
  const refuse = (stop, problem, more = {}) => ({
    ok: false,
    stop,
    problem,
    moved: [],
    ...more,
  });
  const count = (range) => {
    const n = g(['rev-list', '--count', range]);
    return n.ok ? Number(n.out) || 0 : 0;
  };
  const branch = g(['symbolic-ref', '--short', 'HEAD']);
  if (!branch.ok || branch.out !== trunk) {
    return refuse(
      'not-on-trunk',
      `the checkout is on ${branch.ok ? branch.out : 'a detached HEAD'}, not ${trunk}`,
    );
  }
  // The trunk moves to one commit, checked: nothing verify can see is unverified in it, and the
  // config's guards pass, run in a worktree of their own at that commit (a live run goes on
  // changing the branch and its worktree; a preMergeCheck may take minutes).
  const moveTo = (sha, run, moved = []) => {
    const ahead = count(`${trunk}..${sha}`);
    const unverified = unverifiedSince(repo, trunk, sha).files;
    if (unverified.length) {
      return refuse(
        'unverified',
        `${INTEGRATION_BRANCH} has changes no verify has run on (${unverified.slice(0, 5).join(', ')}): ${trunk} waits for the next landing`,
        { moved },
      );
    }
    let checkDir;
    if (project.preMergeCheck) {
      // One a catch-up killed mid-check left (a Bash call timing out): nothing else removes it.
      if (existsSync(project.worktreeRoot)) {
        for (const f of readdirSync(project.worktreeRoot)) {
          if (f.startsWith('catch-up-')) {
            g(['worktree', 'remove', '--force', join(project.worktreeRoot, f)]);
            rmSync(join(project.worktreeRoot, f), { recursive: true, force: true });
          }
        }
        g(['worktree', 'prune']);
      }
      checkDir = join(project.worktreeRoot, `catch-up-${randomBytes(4).toString('hex')}`);
      const added = g(['worktree', 'add', '-q', '--detach', checkDir, sha]);
      if (!added.ok)
        return refuse(
          'pre-merge-check',
          `no worktree to check ${sha.slice(0, 7)} in: ${added.err}`,
          { moved },
        );
    }
    let guard;
    try {
      guard = trunkGuards(repo, trunk, checkDir, sha);
    } finally {
      if (checkDir) g(['worktree', 'remove', '--force', checkDir]);
    }
    if (guard) return refuse('pre-merge-check', guard, { moved });
    const ff = g(['merge', '--ff-only', sha]);
    if (!ff.ok) {
      return refuse('trunk-diverged', `${trunk} can't fast-forward: ${ff.err}`, {
        moved,
      });
    }
    return {
      ok: true,
      moved: [
        ...moved,
        `fast-forwarded ${trunk} to ${INTEGRATION_BRANCH} at ${sha.slice(0, 7)} (${ahead} commits)`,
      ],
      run,
    };
  };
  const tip = () => g(['rev-parse', '-q', '--verify', `${INTEGRATION_BRANCH}^{commit}`]);

  const run = runLiveness(project);
  if (run.state === 'none' || run.state === 'dead') {
    const behind = count(`${trunk}..${INTEGRATION_BRANCH}`);
    if (!behind) {
      return {
        ok: true,
        moved: [],
        run,
        why: `no run is going and ${trunk} is up to date`,
      };
    }
    const lag = `${trunk} is ${behind} commits behind ${INTEGRATION_BRANCH}`;
    // Dead is a judgment from silence: a run that only slept may still write that worktree.
    if (run.state === 'dead') {
      return refuse(
        'no-run',
        `run ${run.runId || 'unknown'} reads as dead (${run.why}), and ${lag}: the next launch's preflight brings it up`,
      );
    }
    // A launch a preflight prepared: its run may be starting, with no marker yet (the token
    // waiting, or just taken by a run-start that has not written its marker).
    if (
      existsSync(launchFile(project)) ||
      existsSync(`${launchFile(project)}${LAUNCH_TAKEN}`)
    ) {
      return refuse(
        'no-run',
        `a launch is prepared and its run may be starting, and ${lag}: catch up again once it is going`,
      );
    }
    if (existsSync(join(project.worktreeRoot, NO_MERGE_FILE))) {
      return refuse(
        'no-merge',
        `the last run was launched with no-merge, and ${lag}: ${trunk} takes its work at the next launch, not now`,
      );
    }
    const moved = [];
    const trunkOnly = count(`${INTEGRATION_BRANCH}..${trunk}`);
    if (trunkOnly) {
      // Wrap-up merges the trunk's commits only when verify can't see them (finish).
      const base = g(['merge-base', trunk, INTEGRATION_BRANCH]).out;
      const seen = affectsVerify(
        g(['diff', '--name-only', base, trunk, '--']).out.split('\n').filter(Boolean),
      );
      if (seen.length) {
        return refuse(
          'unverified',
          `${trunk} has commits ${INTEGRATION_BRANCH} lacks that verify can see (${seen.slice(0, 5).join(', ')}), and ${lag}: the next launch's preflight merges them`,
        );
      }
      const merged = mergeIntoIntegration(
        project,
        keepTrailers(trailers, project.commitTrailers),
      );
      if (!merged.ok) {
        return refuse(
          merged.conflict ? 'merge-failed' : 'trunk-diverged',
          merged.problem,
          merged.conflict ? { conflict: merged.conflict } : {},
        );
      }
      moved.push(
        `merged ${trunk} into ${INTEGRATION_BRANCH} (${trunkOnly} commits${merged.resolved.length ? `; ${merged.resolved.join('; ')}` : ''})`,
      );
    }
    return moveTo(tip().out, run, moved);
  }
  const marker = readRunMarker(runFile(project)) || {};
  if (marker.merge !== true) {
    return refuse(
      'no-merge',
      marker.merge === false
        ? `the run was launched with no-merge: ${trunk} takes its work at the next launch, not now`
        : `the run's marker doesn't say whether it may merge (an engine from before run-start recorded it, or a run not started yet): ${trunk} waits`,
    );
  }
  // The run goes on committing while this checks (a preMergeCheck may take minutes): every
  // check is of this one commit, and the trunk moves to it, not to wherever the branch is by then.
  const at = tip();
  if (!at.ok) return { ok: true, moved: [], run, why: `no ${INTEGRATION_BRANCH} yet` };
  const sha = at.out;
  if (!count(`${trunk}..${sha}`)) {
    return { ok: true, moved: [], run, why: `${trunk} is up to date` };
  }
  if (!g(['merge-base', '--is-ancestor', trunk, sha]).ok) {
    return refuse(
      'trunk-diverged',
      `${trunk} has commits ${INTEGRATION_BRANCH} lacks (this session's own, if it just committed): the run's next pick or status write merges them, then catch up again`,
    );
  }
  return moveTo(sha, run);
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

export function parseCli(argv) {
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
    else if (flag === '--resume') o.resume = true;
    else if (flag === '--fix') o.fix = true;
    else if (flag === '--away') o.away = true;
    else if (flag === '--drain') o.drain = true;
    else if (
      [
        '--repo',
        '--args',
        '--trailer',
        '--watch',
        '--seen',
        '--run',
        '--dir',
        '--id',
      ].includes(flag)
    ) {
      // `--seen` with no ids after it is none seen: a session's first watch.
      if (
        flag === '--seen' &&
        (rest[n + 1] === undefined || rest[n + 1].startsWith('--'))
      ) {
        o.seen = [];
        continue;
      }
      const value = rest[++n];
      if (value === undefined) throw new Error(`${flag} needs a value`);
      if (flag === '--repo') o.repo = value;
      else if (flag === '--watch') {
        o.watch = Number(value);
        if (!(o.watch >= 5)) throw new Error('--watch takes seconds, 5 or more');
      } else if (flag === '--seen') o.seen = value.split(',').filter(Boolean);
      else if (flag === '--run') o.run = value;
      else if (flag === '--dir') o.dir = value;
      else if (flag === '--id') o.id = value;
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
    else if (command === 'stop') result = await stopRun(o.repo, o);
    else if (command === 'mark') result = await mark(o.repo, o);
    else if (command === 'catch-up') result = await catchUp(o.repo, o);
    else if (command === 'item') result = await itemLaunch(o.repo, o);
    else if (command === 'ticket') result = await ticketState(o.repo);
    else if (command === 'questions') {
      result = await questions(o.repo, o);
      if (result === null) process.exit(0);
    } else
      throw new Error(
        `unknown command "${command}"; one of preflight, mark, stop, questions, catch-up, item, ticket`,
      );
  } catch (e) {
    result = { ok: false, problem: String(e.message || e).trim() };
  }
  // The arguments are in the script the session launches. Printed, the config would only be
  // 24 KB for the session to read and be tempted to pass along.
  if (result.args) {
    const { project, launchToken, ignoreUncommittedPlans, ...passed } = result.args;
    result = { ...result, args: undefined, passed };
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.exitCode = result.ok ? 0 : 1;
}
