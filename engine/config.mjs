// The project config: everything that makes a run one project's rather than another's. A project
// keeps it at .claude/silkie.config.mjs as a default export; queue-tool loads it, and `/run` passes
// the resolved object to queue-run.js as `args.project`, since a workflow script can't read files.
//
// The resolved object is plain JSON: prompt text is strings, which a project's config module may
// read from its own fragment files. `{{name}}` placeholders in a template are filled by the runner
// (`render` in queue-run.js), and one it doesn't know fails the run rather than reaching an agent.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// The engine's own wording, for a project that doesn't give its own.
const engineText = (name) =>
  readFileSync(new URL(`./prompts/${name}.md`, import.meta.url), 'utf8').replace(
    /\n$/,
    '',
  );
const TEXT_DEFAULTS = () => ({
  timeLimits: engineText('time-limits'),
  network: engineText('network'),
  implementDecisions: engineText('implement-decisions'),
  ownerDecides: engineText('owner-decides'),
  planSettled: engineText('plan-settled'),
  planSources: engineText('plan-sources'),
  noDeploys: engineText('no-deploys'),
  planTiming: '',
  resolveGenerated: '',
  resolveCollide: '',
  touchedUi: 'Rendered UI changed.',
  userFacing: 'Behavior a user of the product would notice.',
  environment: '',
  commitMessage: engineText('commit-message'),
  handoffRules: engineText('handoff-rules'),
});
const TEXT_KEYS = Object.keys(TEXT_DEFAULTS());
// A lane that names no reviewers gets these, on the default agent with a lens each.
const DEFAULT_REVIEWERS = () => [
  {
    key: 'staff-eng',
    batch: true,
    prompt: `{{context}}\n\n${engineText('lens-staff-eng')}`,
  },
  { key: 'tests', batch: true, prompt: `{{context}}\n\n${engineText('lens-tests')}` },
  {
    key: 'product',
    when: 'userFacing',
    prompt: `{{context}}\n\n${engineText('lens-product')}`,
  },
];

export const CONFIG_REL = '.claude/silkie.config.mjs';

export async function loadConfig(root) {
  const file = join(root, CONFIG_REL);
  if (!existsSync(file)) throw new Error(`no ${CONFIG_REL} in ${root}`);
  const mod = await import(pathToFileURL(file).href);
  return resolveConfig(mod.default, { root: resolve(root) });
}

const LANE_ID = /^[a-z][a-z0-9]*$/; // no trailing "-<n>": that suffix numbers a lane's slots
// The words /silkie:run reads as arguments (launch.mjs parseRunArgs). A lane named one of them
// could never be picked by name, so a lane id may not be one.
export const RUN_ARG_WORDS = [
  'max',
  'maxitems',
  'lane',
  'lanes',
  'nomerge',
  'allowdeploy',
  'deploy',
  'plan',
  'planslot',
  'planslots',
  'updates',
  'none',
];
const PREFIX = /^[A-Z]+$/;

const TOP = {
  root: 'string', // the project's checkout; the session passes its own
  tool: 'string', // queue-tool.mjs as installed; `config` fills it in
  verifier: 'string', // the agent type that tries to refute each finding
  alsoMerge: 'array', // refs /silkie:run merges into the trunk before launch
  worktreeRoot: 'string',
  protectedBranches: 'array',
  devices: 'object',
  queue: 'string',
  planDir: 'string',
  trunk: 'string',
  owner: 'string',
  verifiedInPlan: 'object',
  lanes: 'array',
  verify: 'object',
  deploy: 'object',
  text: 'object',
  postMerge: 'array',
  landHooks: 'array',
  refresh: 'object',
  commitTrailers: 'array', // the attribution trailer keys commits keep; default: every line
  gitEnv: 'object', // environment for every git command the engine runs, and agents commit with
  redactPaths: 'boolean', // local paths out of agent text and out of what reaches the trunk
  preMergeCheck: 'string', // run in the integration worktree before the trunk fast-forwards
  archive: 'object', // { afterDays, dir }: landed entries moved out of the queue at each launch
  run: 'string', // workflow: /silkie:run's unattended runner; attended: /silk builds in the session
  commits: 'string', // silkie: the engine and skills commit; owner: nothing does; items: each attended item
  ticket: 'object', // { key, read, base }: the tracker ticket the queue breaks down
  handoff: 'array', // [{ key, out, exemplars }]: what /silkie:handoff drafts by default
  agents: 'object', // { <role>: { model, effort } }: what each kind of agent runs on
};
// What /silkie:handoff can draft (skills/handoff/SKILL.md).
export const HANDOFF_KEYS = ['review', 'walkthrough', 'commit', 'pr', 'qa', 'localTest'];
// The kinds of agent `agents` sets: the planner and its readiness check, an item's implementer,
// reviewers, verifiers, fixer and gate, and the handoff's drafters and readers.
export const AGENT_ROLES = [
  'plan',
  'check',
  'implement',
  'review',
  'verify',
  'fix',
  'gate',
  'draft',
  'read',
];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const GIT_ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const TRAILER_KEY = /^[A-Za-z][\w-]*$/;

export function resolveConfig(raw, { root } = {}) {
  if (!raw || typeof raw !== 'object')
    throw new Error('the config must export an object');
  const unknown = Object.keys(raw).filter((k) => !(k in TOP));
  if (unknown.length) {
    throw new Error(
      `config keys not understood: ${unknown.join(', ')}; it takes ${Object.keys(TOP).join(', ')}`,
    );
  }
  for (const [key, type] of Object.entries(TOP)) {
    const v = raw[key];
    if (v === undefined || v === null) continue;
    const ok =
      type === 'array' ? Array.isArray(v) : typeof v === type && !Array.isArray(v);
    if (!ok) throw new Error(`config ${key} is a ${type}`);
  }
  const c = { ...raw, root: raw.root || root };
  for (const key of ['root', 'worktreeRoot', 'queue', 'planDir', 'trunk', 'owner']) {
    if (typeof c[key] !== 'string' || !c[key]) throw new Error(`config needs ${key}`);
  }
  if (!c.planDir.endsWith('/')) throw new Error('config planDir ends with "/"');
  c.run = c.run || 'workflow';
  if (!['workflow', 'attended'].includes(c.run)) {
    throw new Error(`config run is workflow or attended, not "${c.run}"`);
  }
  c.commits = c.commits || 'silkie';
  if (!['silkie', 'owner', 'items'].includes(c.commits)) {
    throw new Error(`config commits is silkie, owner or items, not "${c.commits}"`);
  }
  if (c.commits !== 'silkie' && c.run !== 'attended') {
    throw new Error(
      `config commits: '${c.commits}' needs run: 'attended': the workflow runner lands each item as a commit`,
    );
  }
  // Resolved once here, so /silkie:stop, the preflight and the runner's STOP file agree on it.
  c.worktreeRoot = expandHome(c.worktreeRoot);
  if (!isAbsolute(c.worktreeRoot)) {
    throw new Error(
      `config worktreeRoot is an absolute path (or starts with ~/), not "${c.worktreeRoot}"`,
    );
  }
  c.worktreeRoot = resolve(c.worktreeRoot);
  if (!Array.isArray(c.lanes) || !c.lanes.length) throw new Error('config needs lanes');
  const seen = { id: new Set(), prefix: new Set() };
  c.lanes = c.lanes.map((lane) => {
    if (!LANE_ID.test(lane.id || ''))
      throw new Error(`lane id not understood: ${lane.id}`);
    if (RUN_ARG_WORDS.includes(lane.id)) {
      throw new Error(
        `lane id ${lane.id} is a /silkie:run argument word (${RUN_ARG_WORDS.join(', ')}): name the lane otherwise`,
      );
    }
    if (!PREFIX.test(lane.prefix || ''))
      throw new Error(`lane ${lane.id} needs a prefix (A, P)`);
    for (const k of ['id', 'prefix']) {
      if (seen[k].has(lane[k])) throw new Error(`two lanes share the ${k} ${lane[k]}`);
      seen[k].add(lane[k]);
    }
    return {
      heading: `${lane.id[0].toUpperCase()}${lane.id.slice(1)} lane`,
      slots: 1,
      reviewers: DEFAULT_REVIEWERS(),
      ...lane,
    };
  });
  // An attended build runs the checks each item's Done when names, so a project may have no
  // project-wide command.
  if (c.run === 'workflow' && (!c.verify || !c.verify.quick || !c.verify.full)) {
    throw new Error('config needs verify.quick and verify.full');
  }
  c.verify = {
    quick: '',
    full: '',
    rules: engineText('verify-rules'),
    finish: engineText('verify-finish'),
    landing: engineText('verify-landing'),
    sinceNote: '',
    resumes: 0,
    ...c.verify,
  };
  const unknownText = Object.keys(c.text || {}).filter((k) => !TEXT_KEYS.includes(k));
  if (unknownText.length) {
    throw new Error(
      `text keys not understood: ${unknownText.join(', ')}; it takes ${TEXT_KEYS.join(', ')}`,
    );
  }
  c.text = { ...TEXT_DEFAULTS(), ...(c.text || {}) };
  for (const lane of c.lanes) {
    // A lane with no reviewer would land every item unreviewed.
    if (!Array.isArray(lane.reviewers) || !lane.reviewers.length) {
      throw new Error(
        `lane ${lane.id} has no reviewers: leave reviewers out for the engine's`,
      );
    }
    for (const r of lane.reviewers) {
      if (!r.key || !r.prompt)
        throw new Error(`lane ${lane.id}: a reviewer needs key and prompt`);
      if (!r.prompt.includes('{{context}}')) {
        throw new Error(
          `lane ${lane.id}: reviewer ${r.key}'s prompt has no {{context}}, so no item`,
        );
      }
      placeholders(`lane ${lane.id} reviewer ${r.key}`, r.prompt, [
        'context',
        ...(r.when === 'visual' ? ['visualQa'] : []),
      ]);
      if (r.when && !['userFacing', 'visual'].includes(r.when)) {
        throw new Error(
          `lane ${lane.id}: reviewer ${r.key}: when is userFacing or visual`,
        );
      }
      if (r.when === 'visual' && !(c.devices && c.devices.visualQa)) {
        throw new Error(
          `lane ${lane.id}: reviewer ${r.key} is visual, and devices.visualQa is not set`,
        );
      }
      checkOn(`lane ${lane.id} reviewer ${r.key}`, {
        ...(r.model !== undefined ? { model: r.model } : {}),
        ...(r.effort !== undefined ? { effort: r.effort } : {}),
      });
    }
  }
  c.verifiedInPlan = { dirs: [], files: [], ...(c.verifiedInPlan || {}) };
  c.postMerge = c.postMerge || [];
  c.landHooks = c.landHooks || [];
  c.deploy = c.deploy || null;
  c.devices = c.devices || null;
  // The plugin's own agent (agents/finding-verifier.md); a plugin agent's type is <plugin>:<name>.
  c.verifier = c.verifier || 'silkie:finding-verifier';
  c.protectedBranches = c.protectedBranches || [];
  c.alsoMerge = c.alsoMerge || [];
  if (!c.alsoMerge.every((r) => typeof r === 'string' && r)) {
    throw new Error(
      'config alsoMerge is a list of refs to merge, such as a remote branch',
    );
  }
  if (!c.protectedBranches.every((b) => typeof b === 'string' && b)) {
    throw new Error('config protectedBranches is a list of branch names');
  }
  if (c.deploy) {
    for (const k of ['name', 'allowed', 'denied', 'setup']) {
      if (typeof c.deploy[k] !== 'string') throw new Error(`config deploy needs ${k}`);
      placeholders(`deploy.${k}`, c.deploy[k], []);
    }
    // Optional: a command whose output says the deploy login is live, run at every pick, so
    // deploys follow the login through the run rather than Setup's one answer.
    const check = c.deploy.check;
    if (check !== undefined) {
      if (!check || typeof check.command !== 'string' || !check.command.trim()) {
        throw new Error('config deploy.check needs command, a shell command');
      }
      if (check.expect !== undefined && typeof check.expect !== 'string') {
        throw new Error(
          'config deploy.check.expect is the output the command must print',
        );
      }
      const extra = Object.keys(check).filter((k) => !['command', 'expect'].includes(k));
      if (extra.length)
        throw new Error(`config deploy.check: unknown ${extra.join(', ')}`);
    }
  }
  if (c.devices) checkDevices(c.devices);
  c.ticket = checkTicket(c.ticket);
  c.handoff = checkHandoff(c.handoff, c.root);
  checkTemplates(c);
  checkIdentity(c);
  c.archive = resolveArchive(c);
  c.agents = checkAgents(c.agents);
  return c;
}

// Unset, an agent runs on the model and effort it always has: the runner's pin or the session's.
function checkAgents(agents) {
  const a = agents || {};
  const unknown = Object.keys(a).filter((k) => !AGENT_ROLES.includes(k));
  if (unknown.length) {
    throw new Error(
      `config agents: roles not understood: ${unknown.join(', ')}; it takes ${AGENT_ROLES.join(', ')}`,
    );
  }
  for (const [role, on] of Object.entries(a)) checkOn(`agents.${role}`, on);
  return a;
}

function checkOn(where, on) {
  if (!on || typeof on !== 'object' || Array.isArray(on)) {
    throw new Error(`config ${where} is { model, effort }`);
  }
  const extra = Object.keys(on).filter((k) => !['model', 'effort'].includes(k));
  if (extra.length)
    throw new Error(`config ${where} takes model and effort, not ${extra.join(', ')}`);
  if (on.model !== undefined && (typeof on.model !== 'string' || !on.model.trim())) {
    throw new Error(`config ${where}.model is a model name, such as sonnet`);
  }
  if (on.effort !== undefined && !EFFORTS.includes(on.effort)) {
    throw new Error(`config ${where}.effort is ${EFFORTS.join(', ')}`);
  }
}

function checkTicket(t) {
  if (!t) return null;
  if (typeof t.key !== 'string' || !t.key.trim()) {
    throw new Error(
      'config ticket needs key, the ticket this queue breaks down (ABC-123)',
    );
  }
  if (t.read !== undefined && (typeof t.read !== 'string' || !t.read.trim())) {
    throw new Error('config ticket.read is a shell command that prints the ticket');
  }
  if (t.base !== undefined && (typeof t.base !== 'string' || !t.base.trim())) {
    throw new Error(
      'config ticket.base is the ref its pull request targets, such as origin/<branch>',
    );
  }
  if (
    t.aliases !== undefined &&
    (!Array.isArray(t.aliases) ||
      !t.aliases.every((a) => typeof a === 'string' && a.trim()))
  ) {
    throw new Error(
      'config ticket.aliases is a list of the other keys the ticket went by (ABC-123)',
    );
  }
  const extra = Object.keys(t).filter(
    (k) => !['key', 'read', 'base', 'aliases'].includes(k),
  );
  if (extra.length) throw new Error(`config ticket: unknown ${extra.join(', ')}`);
  placeholders('ticket.read', t.read || '', ['key']);
  return { read: null, base: null, aliases: [], ...t };
}

// An exemplar is read for its shape and voice, so a missing one fails here, not mid-draft.
function checkHandoff(list, root) {
  const seen = new Set();
  return (list || []).map((h) => {
    if (!h || !HANDOFF_KEYS.includes(h.key)) {
      throw new Error(`config handoff: each key is one of ${HANDOFF_KEYS.join(', ')}`);
    }
    if (seen.has(h.key)) throw new Error(`config handoff names ${h.key} twice`);
    seen.add(h.key);
    const extra = Object.keys(h).filter((k) => !['key', 'out', 'exemplars'].includes(k));
    if (extra.length)
      throw new Error(`config handoff ${h.key}: unknown ${extra.join(', ')}`);
    if (h.out !== undefined && (typeof h.out !== 'string' || !h.out.trim())) {
      throw new Error(`config handoff ${h.key}: out is the file it is written to`);
    }
    const exemplars = h.exemplars || [];
    if (
      !Array.isArray(exemplars) ||
      !exemplars.every((p) => typeof p === 'string' && p)
    ) {
      throw new Error(`config handoff ${h.key}: exemplars is a list of file paths`);
    }
    for (const p of exemplars) {
      if (!existsSync(isAbsolute(p) ? p : join(root, p))) {
        throw new Error(`config handoff ${h.key}: exemplar ${p} doesn't exist`);
      }
    }
    return { out: null, ...h, exemplars };
  });
}

const expandHome = (path) =>
  path === '~' || path.startsWith('~/') ? join(homedir(), path.slice(1)) : path;

// The opt-in identity keys: unset, a run behaves as it always has.
function checkIdentity(c) {
  if (c.commitTrailers) {
    if (!c.commitTrailers.every((k) => typeof k === 'string' && TRAILER_KEY.test(k))) {
      throw new Error(
        'config commitTrailers is a list of trailer keys, such as Co-Authored-By (no colon)',
      );
    }
  }
  if (c.gitEnv) {
    for (const [k, v] of Object.entries(c.gitEnv)) {
      if (!GIT_ENV_NAME.test(k) || typeof v !== 'string') {
        throw new Error(
          `config gitEnv maps variable names to strings, such as { TZ: 'UTC' } (got ${k})`,
        );
      }
    }
  }
  if (c.preMergeCheck === '') {
    throw new Error('config preMergeCheck is a command; leave it out for none');
  }
}

// Landed entries three days old leave the queue at each launch, for a monthly file beside it
// (queue-tool archive). `afterDays: false` keeps them; 0 archives each as soon as a launch sees it.
export function resolveArchive(c) {
  const besideQueue = `${dirname(c.queue) === '.' ? '' : `${dirname(c.queue)}/`}archive/`;
  const a = {
    afterDays: 3,
    dir: besideQueue.startsWith(c.planDir) ? besideQueue : `${c.planDir}archive/`,
    ...(c.archive || {}),
  };
  const unknown = Object.keys(a).filter((k) => !['afterDays', 'dir'].includes(k));
  if (unknown.length)
    throw new Error(`config archive takes afterDays and dir, not ${unknown.join(', ')}`);
  if (!(a.afterDays === false || (Number.isFinite(a.afterDays) && a.afterDays >= 0))) {
    throw new Error(
      'config archive.afterDays is a number of days (0 or more), or false for never',
    );
  }
  if (
    typeof a.dir !== 'string' ||
    !a.dir.endsWith('/') ||
    isAbsolute(a.dir) ||
    a.dir.startsWith('..')
  ) {
    throw new Error(
      'config archive.dir is a folder in the repo, relative to its root, ending with "/"',
    );
  }
  // next-id counts the ids plan documents name (planIds reads planDir), and an archived entry's
  // body can hold the only mention of a reserved id; under planDir it is also verify-exempt.
  if (!a.dir.startsWith(c.planDir)) {
    throw new Error(`config archive.dir is under planDir (${c.planDir}), not ${a.dir}`);
  }
  return a;
}

// The attribution lines a commit keeps: those whose key the config's commitTrailers lists, or
// every line when it lists none.
export function keepTrailers(lines, keys) {
  const all = []
    .concat(lines || [])
    .flatMap((l) => String(l).split('\n'))
    .filter((l) => l.trim());
  if (!Array.isArray(keys)) return all;
  const allowed = keys.map((k) => k.toLowerCase());
  return all.filter((l) => {
    const m = /^([\w-]+):/.exec(l.trim());
    return Boolean(m) && allowed.includes(m[1].toLowerCase());
  });
}

// What a prompt names as the environment to commit with: "TZ=UTC LANG=C"; empty when unset.
export const gitEnvLine = (env) =>
  Object.entries(env || {})
    .map(
      ([k, v]) =>
        `${k}=${/^[\w@%+=:,./-]*$/.test(v) ? v : `'${v.replace(/'/g, `'\\''`)}'`}`,
    )
    .join(' ');

// What each template's prompt supplies (`render` in queue-run.js). A name outside it would
// throw while an item's prompt is built, mid-run; here it stops `config`, before Setup.
const SLOT = 'slot.';
const SIM = 'sim.';
function placeholders(where, text, allowed) {
  for (const [, name] of String(text).matchAll(/\{\{([\w.]+)\}\}/g)) {
    const ok = allowed.some((a) => (a.endsWith('.') ? name.startsWith(a) : name === a));
    if (!ok) {
      throw new Error(
        `${where} names {{${name}}}; it can use ${allowed.map((a) => (a.endsWith('.') ? `${a}*` : a)).join(', ') || 'none'}`,
      );
    }
  }
}
function checkTemplates(c) {
  const v = c.verify;
  placeholders('verify.quick', v.quick, [SLOT]);
  // queue-tool verify fills verify.full from the slot's branch and directory alone.
  placeholders('verify.full', v.full, ['slot.id', 'slot.dir', 'slot.branch', 'since']);
  placeholders('verify.rules', v.rules, ['owner', SLOT]);
  placeholders('verify.finish', v.finish, ['verifyQuick', 'verifyFull']);
  placeholders('verify.sinceNote', v.sinceNote, []);
  placeholders('verify.landing', v.landing, ['resumes']);
  if (!Number.isInteger(v.resumes) || v.resumes < 0) {
    throw new Error(
      'config verify.resumes is a count of --resume runs (0 when verify has none)',
    );
  }
  if (c.refresh) {
    for (const k of ['file', 'command']) {
      if (typeof c.refresh[k] !== 'string' || !c.refresh[k])
        throw new Error(`config refresh needs ${k}`);
    }
  }
  for (const [k, text] of Object.entries(c.text)) {
    if (typeof text !== 'string') throw new Error(`config text.${k} is a string`);
    placeholders(`text.${k}`, text, [
      'owner',
      'ownerDecides',
      ...(k === 'timeLimits' ? [SLOT] : []),
    ]);
  }
}
function checkDevices(d) {
  const need = {
    prefix: 'string',
    metroBase: 'number',
    emulatorBase: 'number',
    rules: 'string',
    setup: 'string',
  };
  for (const [k, type] of Object.entries(need)) {
    if (typeof d[k] !== type) throw new Error(`config devices.${k} is a ${type}`);
  }
  for (const [k, cases] of [
    ['ios', ['withSim', 'none']],
    ['android', ['withAvd', 'none']],
  ]) {
    for (const x of cases) {
      if (typeof (d[k] || {})[x] !== 'string')
        throw new Error(`config devices.${k}.${x} is a string`);
      placeholders(`devices.${k}.${x}`, d[k][x], [SLOT, SIM, 'simulatorKind']);
    }
  }
  placeholders('devices.rules', d.rules, [
    SLOT,
    SIM,
    'ios',
    'android',
    'butSim',
    'simOr',
  ]);
  placeholders('devices.setup', d.setup, ['worktreeRoot', 'firstDevice', 'simulator.']);
  if (d.simulator) {
    for (const k of ['name', 'type', 'display']) {
      if (typeof d.simulator[k] !== 'string')
        throw new Error(`config devices.simulator.${k} is a string`);
    }
  }
  placeholders('devices.implementBrief', d.implementBrief || '', []);
  if (d.visualQa) {
    placeholders('devices.visualQa.prompt', d.visualQa.prompt, [
      SLOT,
      'out',
      'udidOrPlaceholder',
      'flows',
      'brief',
    ]);
    placeholders('devices.visualQa.out', d.visualQa.out, [SLOT]);
  }
}
