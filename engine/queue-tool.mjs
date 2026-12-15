#!/usr/bin/env node
// Deterministic QUEUE.md and git operations for queue-run.js. A workflow script has no file or
// shell access, so each of these used to be a model reading or hand-editing a 1,600-line file
// under the run's lock. An agent now runs one command and returns the JSON it prints.
//
//   node queue-tool.mjs <archive|read|pick|apply|park|rebase|verify|land|plan-changes|finish|next-id|write|snapshot|stage|item-commits> --repo <integration> …
//
// Every command prints one JSON object, { ok: false, problem } included, and exits 1 on failure.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { keepTrailers, loadConfig, resolveArchive } from './config.mjs';

const INTEGRATION_BRANCH = 'auto/integration';

// The project's config (config.mjs) sets these before any command runs: the CLI loads it from
// --repo, and a test calls configure() with a fixture's. They are live bindings, so an importer
// sees the configured values.
export let QUEUE_REL;
let PLAN_DIR_REL;
// The branch the owner commits on and a run fast-forwards. Nothing here writes to any other
// branch of the project's but the runner's own (auto/*, wip/*).
export let TRUNK;
let OWNER;
let FOR_NICK;
let WAITING;
let LIST_SECTIONS;
let LANES; // [{ id, prefix, heading }]
let ID_ALT; // the lanes' prefixes as a regex alternation
let ID_MENTION;
let LEGACY_RUNNER_SUBJECT;
export let VERIFIED_PLAN_DIRS;
export let VERIFIED_PLAN_FILES;
let VERIFY_EXEMPT;
let POST_MERGE;
let LAND_HOOKS; // [{ file, onLand }]
let REFRESH; // { file, command, cwd } or null
// The opt-in identity keys (config.mjs): unset, each changes nothing.
let GIT_ENV; // extra environment for every git command, or null
let TRAILER_KEYS; // the attribution keys commits keep, or null for every line
let REDACT; // [[pattern, placeholder]], longest path first, or null
let PRE_MERGE_CHECK; // a command, or null
let VERIFY_FULL; // the config's verify.full template
let DEPLOY_CHECK; // the config's deploy.check: { command, expect? }, or null
let ARCHIVE_DIR; // where archive files go, from the repo root (ends with /)
let ARCHIVE_AFTER_DAYS; // a landed entry this many days old is archived; false: never
let ATTENDED; // config run: 'attended': /silk builds in the session from this checkout's queue
let OWNER_COMMITS; // config commits: 'owner': nothing here may commit or move a ref
let ITEMS_COMMIT; // config commits: 'items': the session commits each attended item, nothing else

// `hooks` maps a land hook's module path to the module, loaded by loadHooks: run() is
// synchronous, so nothing is imported once a command has started.
export function configure(config, hooks = {}) {
  QUEUE_REL = config.queue;
  PLAN_DIR_REL = config.planDir;
  TRUNK = config.trunk;
  OWNER = config.owner;
  FOR_NICK = `For ${OWNER} (non-blocking)`;
  WAITING = `Waiting on ${OWNER}`;
  LIST_SECTIONS = new Set([WAITING, FOR_NICK]);
  LANES = config.lanes.map(({ id, prefix, heading }) => ({ id, prefix, heading }));
  ID_ALT = LANES.map((l) => l.prefix).join('|');
  ID_MENTION = new RegExp(`\\b(${ID_ALT})(\\d{2,})(?=[a-z]?\\d?\\b)`, 'g');
  LEGACY_RUNNER_SUBJECT = new RegExp(
    `^queue: (?:(?:${ID_ALT})\\d+\\w* (?:in progress|done|done-partial|blocked|needs-review)\\b|tidy For ${OWNER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} after run$)`,
  );
  VERIFIED_PLAN_DIRS = config.verifiedInPlan.dirs;
  VERIFIED_PLAN_FILES = config.verifiedInPlan.files;
  VERIFY_EXEMPT = config.verifiedInPlan.exempt || PLAN_DIR_REL;
  POST_MERGE = config.postMerge.map(({ match, step }) => ({
    match: match ? new RegExp(match) : null,
    step,
  }));
  REFRESH = config.refresh || null;
  GIT_ENV = config.gitEnv && Object.keys(config.gitEnv).length ? config.gitEnv : null;
  TRAILER_KEYS = Array.isArray(config.commitTrailers) ? config.commitTrailers : null;
  REDACT = config.redactPaths ? redactions(config) : null;
  PRE_MERGE_CHECK = config.preMergeCheck || null;
  VERIFY_FULL = config.verify.full;
  DEPLOY_CHECK = (config.deploy && config.deploy.check) || null;
  // A config resolved by config.mjs has archive filled in; a test's bare fixture may not.
  ({ dir: ARCHIVE_DIR, afterDays: ARCHIVE_AFTER_DAYS } =
    config.archive || resolveArchive(config));
  ATTENDED = config.run === 'attended';
  OWNER_COMMITS = config.commits === 'owner';
  ITEMS_COMMIT = config.commits === 'items';
  LAND_HOOKS = config.landHooks.map(({ file, module }) => {
    const mod = hooks[module];
    if (!mod || typeof mod.onLand !== 'function') {
      throw new Error(`land hook ${module} is not loaded or exports no onLand`);
    }
    return { file, onLand: mod.onLand };
  });
}

export async function loadHooks(config) {
  const hooks = {};
  for (const { module } of config.landHooks) {
    hooks[module] = await import(pathToFileURL(join(config.root, module)).href);
  }
  return hooks;
}

// The local paths that config redactPaths keeps out of the queue: the worktree root, the
// project's checkout and the home folder, the longest first, since the first two sit in the third.
// Each also in its dashed form: Claude Code names a session's temp and project folders by the path
// with every other character a dash (/Users/sam/dev/site in /private/tmp/claude-501/-Users-sam-dev-site/…).
function redactions(config) {
  const strip = (p) => String(p || '').replace(/\/+$/, '');
  const roots = [
    [strip(config.worktreeRoot), '<worktree-root>'],
    [strip(config.root), '<project>'],
    [strip(homedir()), '~'],
  ].filter(([path]) => path && path !== '/');
  return [
    ...roots.map(([path, to]) => [path, pathRe(path), to]),
    ...roots.map(([path, to]) => {
      const key = path.replace(/[^A-Za-z0-9]/g, '-');
      return [key, dashedRe(key), to];
    }),
  ]
    .sort((a, b) => b[0].length - a[0].length)
    .map(([, re, to]) => [re, to]);
}
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// A path where it is one: not the start of a longer name (/Users/sam in /Users/samuel).
const pathRe = (path) => new RegExp(`${escapeRe(path)}(?![\\w.-])`, 'g');
// In the dashed form a dash also separates folders, so only a letter or digit extends the name.
const dashedRe = (key) => new RegExp(`${escapeRe(key)}(?![A-Za-z0-9])`, 'g');

// Agent text with the local paths replaced, when the config asks; anything else as it is.
export function redact(value) {
  if (!REDACT) return value;
  if (typeof value === 'string') {
    return REDACT.reduce((t, [re, to]) => t.replace(re, to), value);
  }
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v)]));
  }
  return value;
}

const laneById = (id) => LANES.find((l) => l.id === id);

// done-partial first: `done\b` also matches "done-partial". `planned` is the plan slot's
// output: a plan nobody has read yet, so nothing builds from it until Nick sets `ready`.
// `land-retry` is finished, reviewed work whose landing failed for a reason outside the change
// (a verify deadline, landing races, a verify the rebase turned red): the next pick lands it
// again without rebuilding it. `fix-retry` is reviewed work with must-fix findings left after
// the fix rounds, none of them the owner's to decide: the next pick runs one more fix round on
// it, then lands it.
const STATUS_RE =
  /^(done-partial|done|ready|planned|needs-plan|blocked|in-progress|needs-review|land-retry|fix-retry)\b/;
// A retry in progress: its slot holds the parked work, not an implementer's.
export const LANDING_AGAIN = 'landing again';
export const FIXING_AGAIN = 'fixing again';
const RETRIES = new Set(['land-retry', 'fix-retry']);
const UNBLOCKS = new Set(['done', 'done-partial']);

// A slot is one worker in a lane: "app", "app-2", "platform". queue-run.js names them; the lane
// is the id without its number.
export const laneOf = (slot) => slot.replace(/-\d+$/, '');

// ============ PARSING ============

function rawItems(lines) {
  const items = [];
  let section = '';
  let current = null;
  let field = null;
  const close = (end) => {
    if (!current) return;
    let last = end - 1;
    while (last > current.start && lines[last].trim() === '') last--;
    items.push({ ...current, end, last });
    current = null;
  };
  lines.forEach((line, n) => {
    if (line.startsWith('## ')) {
      close(n);
      section = line.slice(3).trim();
      return;
    }
    const heading = /^### (\S+) · (.*)$/.exec(line);
    if (heading) {
      close(n);
      current = {
        id: heading[1],
        title: heading[2].trim(),
        section,
        start: n,
        fields: {},
        lists: {}, // a field's "  - " lines, one value each, as written
      };
      field = null;
      return;
    }
    if (!current) return;
    const f = /^- ([A-Z][\w ]*?):(?: (.*))?$/.exec(line);
    if (f) {
      field = f[1];
      if (!(field in current.fields)) current.fields[field] = f[2] || '';
      else field = null; // a repeated field: keep the first, don't extend it
    } else if (field && line.startsWith('  ')) {
      current.fields[field] += ` ${line.trim()}`;
      const sub = /^ {2}-(?: (.*))?$/.exec(line);
      if (sub) (current.lists[field] ||= []).push(sub[1] ?? '');
    } else {
      field = null;
    }
  });
  close(lines.length);
  return items.filter((i) => /lane$/i.test(i.section));
}

// Ids carry a letter and then a number for sub-items (A18a2, A19b1), not only a letter (P33b):
// with `[a-z]?\b` those failed to match and their dependencies silently vanished.
const parseDepends = (value) =>
  (value || '')
    .replace(/\([^)]*\)/g, '')
    .match(new RegExp(`\\b(?:${ID_ALT})\\d+(?:[a-z]\\d*)?\\b`, 'g')) || [];

// The files a landing's plan check watches for the owner's edits (plan-changes). A PROGRESS.md
// is not one: it holds notes and readiness records that any item of the feature appends to, so
// another item's record there parked an item whose Plan field named the file (S18, 2026-11-24).
const parsePlanFiles = (value) => [
  ...new Set(
    ((value || '').match(/\b(?:features|references)\/[\w./-]+\.md\b/g) || [])
      .filter((p) => !/(?:^|\/)PROGRESS\.md$/.test(p))
      .map((p) => PLAN_DIR_REL + p),
  ),
];

export function parseQueue(text) {
  return rawItems(text.split('\n')).map((raw) => {
    const statusText = (raw.fields.Status || '').trim();
    const match = STATUS_RE.exec(statusText);
    const status = match ? match[1] : 'unknown';
    const lane =
      (raw.fields.Lane || '').trim().split(/\s/)[0] ||
      (LANES.find((l) => l.heading === raw.section) || LANES[0]).id;
    const slotMatch = /^in-progress\s*\(([^)]+)\)/.exec(statusText);
    return {
      id: raw.id,
      title: raw.title,
      lane,
      status,
      statusText,
      // "in-progress" with no slot predates slots: the lane's first slot holds it.
      slot: status === 'in-progress' ? (slotMatch ? slotMatch[1].trim() : lane) : null,
      dependsOn: parseDepends(raw.fields['Depends on']),
      planFiles: parsePlanFiles(raw.fields.Plan),
      // The plan slot leaves this when an item needs a stage-planning session, so the next run
      // doesn't plan it again.
      planNote: Boolean((raw.fields['Planning note'] || '').trim()),
      priorityText: (raw.fields.Priority || '').trim(),
      high: /^high\b/.test((raw.fields.Priority || '').trim()),
      // What a land retry records once it lands: `done`, or `done-partial: unmet …`.
      landAs: (raw.fields['Land as'] || '').trim(),
      partialWork: (raw.fields['Partial work'] || '').trim(),
      landingAgain: status === 'in-progress' && statusText.includes(`) ${LANDING_AGAIN}`),
      fixingAgain: status === 'in-progress' && statusText.includes(`) ${FIXING_AGAIN}`),
      // What a fix retry needs from the run that parked it: the findings it fixes, and the
      // commit message the item lands with.
      mustFixLeft: raw.lists['Left to fix'] || [],
      commitMessage: (raw.lists['Commit message'] || []).join('\n').trim(),
      // Why a retry was parked, for the agent that tries again.
      retryWhy: RETRIES.has(status) ? statusText.replace(/^[\w-]+:\s*/, '') : '',
    };
  });
}

// A hand edit the parser can't read leaves an item silently never picked, so picks report these.
export function lintQueue(text) {
  const problems = [];
  let section = '';
  for (const line of text.split('\n')) {
    if (line.startsWith('## ')) section = line.slice(3).trim();
    else if (
      /lane$/i.test(section) &&
      line.startsWith('### ') &&
      !/^### (\S+) · (.*)$/.test(line)
    ) {
      problems.push(`heading not "### <id> · <title>": ${line}`);
    }
  }
  for (const item of parseQueue(text)) {
    if (item.status === 'unknown') {
      problems.push(
        `${item.id}: status not understood: "${item.statusText || '(missing)'}"`,
      );
    }
    if (item.priorityText && !item.high) {
      problems.push(`${item.id}: priority not understood: "${item.priorityText}"`);
    }
    if (!laneById(item.lane)) {
      problems.push(`${item.id}: lane not understood: "${item.lane}"`);
    }
  }
  for (const id of duplicateIds(parseQueue(text))) {
    problems.push(`${id}: two items share this id`);
  }
  return problems;
}

// Two sessions numbering follow-ups at once can both take the next id, and git merges the two
// blocks without a conflict (A54, 2026-10-29). Every status edit finds the first, so the second
// would be silently skipped or overwritten.
export const duplicateIds = (items) => [
  ...new Set(items.map((i) => i.id).filter((id, n, all) => all.indexOf(id) !== n)),
];

export function itemBlock(text, id) {
  const lines = text.split('\n');
  const item = rawItems(lines).find((i) => i.id === id);
  return item ? lines.slice(item.start, item.last + 1).join('\n') : null;
}

// The plan slot reads an item's block at the pick and writes its plan minutes later. A rescope
// Nick committed in between changes the hash, and the plan is dropped rather than written over it.
export const blockHash = (text, id) =>
  createHash('sha1')
    .update(itemBlock(text, id) || '')
    .digest('hex')
    .slice(0, 12);

export function countStatuses(items) {
  const counts = {};
  items.forEach((i) => (counts[i.status] = (counts[i.status] || 0) + 1));
  return counts;
}

// ============ SCHEDULING ============

// High-priority items first, then the rest, each in file order. An unlanded dependency of a
// high item, direct or through others, counts as high itself: otherwise marking the last item
// of a chain high would lift nothing, since the chain's head is what can start.
export function pickOrder(items) {
  const landed = new Set(items.filter((i) => UNBLOCKS.has(i.status)).map((i) => i.id));
  const index = new Map(items.map((i) => [i.id, i]));
  const high = new Set();
  const lift = (id) => {
    if (high.has(id) || landed.has(id) || !index.has(id)) return;
    high.add(id);
    index.get(id).dependsOn.forEach(lift);
  };
  items.filter((i) => i.high).forEach((i) => lift(i.id));
  return [
    ...items.filter((i) => high.has(i.id)),
    ...items.filter((i) => !high.has(i.id)),
  ];
}

// Resumes first: an in-progress item goes back to the slot whose worktree holds its work, and a
// high priority never displaces it. Then a land retry in the slot's lane: finished, reviewed
// work that only has to land, so it goes before anything new. Then, per free slot, the first
// ready item in its lane, in pickOrder, whose dependencies landed.
// A free slot with leftover work and no in-progress item gets nothing: starting a new item on
// top of someone else's changes would mix them.
// A plan slot takes the first needs-plan item in planLanes whose dependencies landed: it plans
// against the code on auto/integration, where an unlanded dependency's files don't exist yet.
// It builds nothing, so max, which counts builds, doesn't apply.
export function assignSlots(
  items,
  {
    slots,
    planSlots = [],
    planLanes = LANES.map((l) => l.id),
    busy = [],
    exclude = [],
    dirty = [],
    max = Infinity,
  },
) {
  const landed = new Set(items.filter((i) => UNBLOCKS.has(i.status)).map((i) => i.id));
  const ordered = pickOrder(items);
  const taken = new Set(exclude);
  const assignments = [];
  const skippedDirty = [];
  const brief = (i) => ({ id: i.id, title: i.title, lane: i.lane });
  const retry = (i) =>
    i.status === 'fix-retry' || i.fixingAgain
      ? {
          fixRetry: true,
          landAs: i.landAs || 'done',
          mustFixLeft: i.mustFixLeft,
          commitMessage: i.commitMessage,
        }
      : { landRetry: true, landAs: i.landAs || 'done', retryWhy: i.retryWhy };
  for (const slot of slots) {
    if (busy.includes(slot) || assignments.length >= max) continue;
    const resumed = items.find(
      (i) => i.status === 'in-progress' && i.slot === slot && !taken.has(i.id),
    );
    if (resumed) {
      taken.add(resumed.id);
      assignments.push({
        slot,
        ...brief(resumed),
        resumed: true,
        ...(resumed.landingAgain || resumed.fixingAgain ? retry(resumed) : {}),
      });
      continue;
    }
    if (dirty.includes(slot)) {
      skippedDirty.push(slot);
      continue;
    }
    const again = ordered.find(
      (i) => i.lane === laneOf(slot) && RETRIES.has(i.status) && !taken.has(i.id),
    );
    if (again) {
      taken.add(again.id);
      assignments.push({
        slot,
        ...brief(again),
        resumed: false,
        ...retry(again),
        partialWork: again.partialWork,
      });
      continue;
    }
    const next = ordered.find(
      (i) =>
        i.lane === laneOf(slot) &&
        i.status === 'ready' &&
        !taken.has(i.id) &&
        i.dependsOn.every((d) => landed.has(d)),
    );
    if (next) {
      taken.add(next.id);
      assignments.push({ slot, ...brief(next), resumed: false });
    }
  }
  for (const slot of planSlots) {
    if (busy.includes(slot)) continue;
    const next = ordered.find(
      (i) =>
        i.status === 'needs-plan' &&
        !i.planNote &&
        planLanes.includes(i.lane) &&
        !taken.has(i.id) &&
        i.dependsOn.every((d) => landed.has(d)),
    );
    if (next) {
      taken.add(next.id);
      assignments.push({ slot, ...brief(next), resumed: false, plan: true });
    }
  }
  const known = new Set(slots);
  const orphaned = items
    .filter((i) => i.status === 'in-progress' && !known.has(i.slot))
    .map((i) => ({ id: i.id, slot: i.slot }));
  const waiting = ordered
    .filter(
      (i) =>
        i.status === 'ready' &&
        !taken.has(i.id) &&
        i.dependsOn.every((d) => landed.has(d)),
    )
    .map((i) => i.id);
  return { assignments, skippedDirty, orphaned, waiting };
}

// ============ EDITING ============

const oneLine = (s) =>
  String(s)
    .replace(/\s*\n\s*/g, ' ')
    .trim();

function renderField(name, value) {
  if (Array.isArray(value))
    return [`- ${name}:`, ...value.map((v) => `  - ${oneLine(v)}`)];
  return [`- ${name}: ${oneLine(value)}`];
}

export function setField(text, id, name, value) {
  const lines = text.split('\n');
  const matches = rawItems(lines).filter((i) => i.id === id);
  if (!matches.length) throw new Error(`no item ${id} in ${QUEUE_REL}`);
  // The first of two would be a guess, and on 2026-10-29 it was the wrong one.
  if (matches.length > 1) throw new Error(`two items share the id ${id} in ${QUEUE_REL}`);
  const [item] = matches;
  const rendered = renderField(name, value);
  const at = lines.findIndex(
    (l, n) => n > item.start && n <= item.last && l.startsWith(`- ${name}:`),
  );
  if (at === -1) {
    lines.splice(item.last + 1, 0, ...rendered);
  } else {
    let end = at + 1;
    while (end <= item.last && lines[end].startsWith('  ')) end++;
    lines.splice(at, end - at, ...rendered);
  }
  return lines.join('\n');
}

export function removeField(text, id, name) {
  const lines = text.split('\n');
  const item = rawItems(lines).find((i) => i.id === id);
  if (!item) throw new Error(`no item ${id} in ${QUEUE_REL}`);
  const at = lines.findIndex(
    (l, n) => n > item.start && n <= item.last && l.startsWith(`- ${name}:`),
  );
  if (at === -1) return text;
  let end = at + 1;
  while (end <= item.last && lines[end].startsWith('  ')) end++;
  lines.splice(at, end - at);
  return lines.join('\n');
}

function appendToSection(text, prefix, newLines) {
  if (!newLines.length) return text;
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`## ${prefix}`));
  if (start === -1) throw new Error(`no "## ${prefix}" section in ${QUEUE_REL}`);
  let end = lines.findIndex((l, n) => n > start && l.startsWith('## '));
  if (end === -1) end = lines.length;
  let last = end - 1;
  while (last > start && lines[last].trim() === '') last--;
  lines.splice(last + 1, 0, ...newLines);
  return lines.join('\n');
}

function insertBlock(lines, at, block) {
  const before = at > 0 && lines[at - 1].trim() !== '' ? [''] : [];
  const after = at < lines.length && lines[at].trim() !== '' ? [''] : [];
  lines.splice(at, 0, ...before, ...block, ...after);
}

// An id a plan names is taken even with no entry: features/28 reserved P58 and P59 for deferred
// items, and a follow-up numbered from the entries alone took both (2026-11-10). So the next id
// is past every mention, in the queue's prose and in `reserved` (planIds), entry or not.
export const nextId = (sources, lane) => {
  const { prefix } = laneById(lane);
  return `${prefix}${String(highestMentioned(sources, prefix) + 1).padStart(2, '0')}`;
};
const highestMentioned = (sources, prefix) =>
  Math.max(
    0,
    ...sources.flatMap((s) =>
      [...s.matchAll(ID_MENTION)].filter((m) => m[1] === prefix).map((m) => Number(m[2])),
    ),
  );

function addFollowUps(text, fromId, followUps, reserved = []) {
  const added = [];
  let after = fromId;
  for (const up of followUps) {
    const lines = text.split('\n');
    const items = rawItems(lines);
    const id = nextId([text, ...reserved], up.lane);
    const block = [
      `### ${id} · ${oneLine(up.title)}`,
      '- Status: needs-plan',
      `- Lane: ${up.lane}`,
      `- Plan: (stage planning) proposed by ${fromId}: ${oneLine(up.why)}`,
      `- Depends on: ${up.dependsOn && up.dependsOn.length ? up.dependsOn.join(', ') : '—'}`,
      `- Scope: ${oneLine(up.scope)}`,
      `- Done when: ${oneLine(up.doneWhen)}`,
    ];
    const anchor = items.find((i) => i.id === after);
    const sameLane =
      anchor && parseQueue(text).find((i) => i.id === after).lane === up.lane;
    let at;
    if (sameLane) {
      at = anchor.end;
    } else {
      const heading = `## ${laneById(up.lane).heading}`;
      const start = lines.findIndex((l) => l.startsWith(heading));
      if (start === -1) throw new Error(`no "${heading}" section in ${QUEUE_REL}`);
      at = lines.findIndex((l, n) => n > start && l.startsWith('## '));
      if (at === -1) at = lines.length;
      while (at > start + 1 && lines[at - 1].trim() === '') at--;
    }
    insertBlock(lines, at, block);
    text = lines.join('\n');
    added.push(id);
    if (sameLane) after = id;
  }
  return { text, added };
}

const substitute = (value, vars) =>
  typeof value === 'string'
    ? value.replace(/\{(\w+)\}/g, (whole, k) => (k in vars ? vars[k] : whole))
    : Array.isArray(value)
      ? value.map((v) => substitute(v, vars))
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.entries(value).map(([k, v]) => [k, substitute(v, vars)]),
          )
        : value;

// spec: { id, status?, fields?: { Name: string | string[] }, removeFields?: [Name], forOwner?: [], waitingOnOwner?: [],
// followUps?: [{ title, lane, why, scope, doneWhen, dependsOn }], expectBlock? }. "{name}" placeholders in any
// string take vars (the landed sha, the wip branch).
export function applySpec(text, rawSpec, vars = {}, reserved = []) {
  const spec = substitute(rawSpec, vars);
  const { id } = spec;
  if (spec.expectBlock && blockHash(text, id) !== spec.expectBlock) {
    throw Object.assign(
      new Error(`${id}'s entry changed on ${TRUNK} since it was picked`),
      {
        stale: true,
      },
    );
  }
  if (spec.status) text = setField(text, id, 'Status', spec.status);
  for (const name of spec.removeFields || []) text = removeField(text, id, name);
  for (const [name, value] of Object.entries(spec.fields || {})) {
    if (value !== null && value !== undefined && value !== '') {
      text = setField(text, id, name, value);
    }
  }
  const forOwner = (spec.forOwner || []).filter(Boolean);
  if (forOwner.length) {
    text = appendToSection(
      text,
      FOR_NICK,
      forOwner.map((l) => `- ${id}: ${oneLine(l)}`),
    );
    text = setField(text, id, `For ${OWNER}`, `see ## ${FOR_NICK}`);
  }
  const waiting = (spec.waitingOnOwner || []).filter(Boolean);
  text = appendToSection(
    text,
    WAITING,
    waiting.map((l) => `- ${id}: ${oneLine(l)}`),
  );
  const ups = addFollowUps(text, id, spec.followUps || [], reserved);
  return { text: ups.text, added: ups.added };
}

// ============ ARCHIVING ============

// A long-lived queue is mostly landed history (P2P, 2026-11-28: 5.6 MB, of which 5.2 MB was
// done entries), and every planner, agent and merge paid for it. `archive` moves a landed entry
// whole into a monthly file beside the queue and leaves a stub in its place: the heading, its
// Status line as it was, its Lane, and where the entry went. So every reader of statuses
// (dependencies, next-id, the lints, For-owner lines naming an id) works on the stub unchanged,
// and an agent that wants the entry follows the Archived line.
const LANDED_SHA = /^(?:done|done-partial)\s+([0-9a-f]{4,40})\b/i;

// The UTC month, like the dates of a project that commits in UTC (fan-platform's gitEnv): a
// launch late on the 30th in New York writes to the next month's file.
export const archiveFileFor = (now) =>
  `${ARCHIVE_DIR}QUEUE-${new Date(now * 1000).toISOString().slice(0, 7)}.md`;

const isStub = (raw) => 'Archived' in raw.fields;

// Which landed entries to move: each landed at least afterDays ago. Nothing else keeps one in
// place. An open item that names it ("follow A18's plan") finds the stub, which says where the
// entry is; a rule keeping named entries held back 47 of fan-platform's 61 (2026-11-28), since
// its plans cite landed work throughout. `landedAt(id, statusText)` is the unix time of the
// item's landing commit, or null when its status names none (an old hand landing: archived,
// unless `committedOnly`).
export function archivePlan(text, { now, afterDays, landedAt, committedOnly = false }) {
  const raws = rawItems(text.split('\n'));
  const items = parseQueue(text);
  const move = [];
  let young = 0;
  raws.forEach((raw, n) => {
    const item = items[n];
    // A lane the config doesn't name has no section in the archive file to go to: it stays.
    if (!UNBLOCKS.has(item.status) || isStub(raw) || !laneById(item.lane)) return;
    const at = landedAt(item.id, item.statusText);
    if (at === null && committedOnly) return;
    if (at !== null && now - at < afterDays * 86400) young++;
    else move.push(item.id);
  });
  return { move, young };
}

// Replaces each entry in `ids` with its stub; returns the new queue text and the entries, in file
// order, each with its lane.
export function stubEntries(text, ids, archivedIn) {
  const lines = text.split('\n');
  const raws = rawItems(lines);
  const items = parseQueue(text);
  const wanted = new Set(ids);
  const entries = [];
  for (let n = raws.length - 1; n >= 0; n--) {
    const raw = raws[n];
    if (!wanted.has(raw.id)) continue;
    entries.unshift({
      id: raw.id,
      lane: items[n].lane,
      block: lines.slice(raw.start, raw.last + 1),
    });
    const stub = [
      lines[raw.start],
      `- Status: ${items[n].statusText}`,
      ...('Lane' in raw.fields ? [`- Lane: ${raw.fields.Lane.trim()}`] : []),
      `- Archived: ${archivedIn}`,
    ];
    lines.splice(raw.start, raw.last + 1 - raw.start, ...stub);
  }
  return { text: lines.join('\n'), entries };
}

// Adds entries to an archive file's lane sections (made as needed, in the config's lane order),
// after what each already holds.
export function addToArchive(existing, entries, month) {
  let text =
    existing ??
    `# Archived queue entries, ${month}\n\nLanded entries \`queue-tool archive\` moved out of ${QUEUE_REL}, whole and in its format. Each left a stub there with its Status and an Archived line naming this file.\n`;
  for (const lane of LANES) {
    const blocks = entries.filter((e) => e.lane === lane.id).map((e) => e.block);
    if (!blocks.length) continue;
    const heading = `## ${lane.heading}`;
    if (!text.split('\n').some((l) => l === heading)) {
      text = `${text.replace(/\n*$/, '')}\n\n${heading}\n`;
    }
    const lines = text.split('\n');
    const start = lines.indexOf(heading);
    let end = lines.findIndex((l, n) => n > start && l.startsWith('## '));
    if (end === -1) end = lines.length;
    let last = end - 1;
    while (last > start && lines[last].trim() === '') last--;
    lines.splice(last + 1, 0, ...blocks.flatMap((b) => ['', ...b]));
    text = lines.join('\n');
  }
  return `${text.replace(/\n*$/, '')}\n`;
}

// ============ MERGING QUEUE.md ============
//
// git merges QUEUE.md line by line, so the run's status edit and Nick's edit to the next item,
// or two lines appended at the end of For Nick, conflict although they don't touch each other.
// Merged item by item and field by field instead, a change made on one side only is simply
// taken. What both sides changed differently (the same field, an item added twice under one
// id, a change against a deletion) is a real conflict, returned for Nick to settle.

const blankTail = (ls) => {
  let end = ls.length;
  while (end > 0 && ls[end - 1].trim() === '') end--;
  return end;
};

const uniqueKeys = (units) => {
  const seen = new Map();
  return units.map((u) => {
    const n = (seen.get(u.key) || 0) + 1;
    seen.set(u.key, n);
    return n === 1 ? u : { ...u, key: `${u.key}#${n}` };
  });
};

// Chunks in file order: the preamble, each "## " heading with the text under it, each item, and
// each bullet of the two list sections, which both sides append to. A chunk remembers the blank
// lines before it and what preceded it, so a merge writes the file back as each side wrote it.
function queueChunks(text) {
  const chunks = [];
  let section = '';
  let current = null;
  const open = (key, kind, line) => {
    current = { key, kind, lines: [line] };
    chunks.push(current);
  };
  for (const line of text.split('\n')) {
    const item = /^### (\S+) · /.exec(line);
    if (line.startsWith('## ')) {
      section = line.slice(3).trim();
      open(`S:${section}`, 'S', line);
    } else if (item) {
      open(`I:${item[1]}`, 'I', line);
    } else if (LIST_SECTIONS.has(section) && line.startsWith('- ')) {
      open(`B:${section}:${line}`, 'B', line);
    } else if (current) {
      current.lines.push(line);
    } else {
      open('P', 'P', line);
    }
  }
  let blanksBefore = 0;
  const keyed = uniqueKeys(
    chunks.map((c) => {
      const end = blankTail(c.lines);
      const chunk = {
        key: c.key,
        kind: c.kind,
        id: c.kind === 'I' ? c.key.slice(2) : null,
        text: c.lines.slice(0, end).join('\n'),
        blanksBefore,
      };
      blanksBefore = c.lines.length - end;
      return chunk;
    }),
  );
  return keyed.map((c, n) => ({ ...c, after: n ? keyed[n - 1].key : null }));
}

// A chunk beside the neighbour it had keeps its own spacing; one that moved gets the file's usual
// spacing: bullets on consecutive lines, a blank line around everything else. The file ends as
// the trunk's copy does.
const separator = (prev, c) =>
  c.after === prev.key ? c.blanksBefore : c.kind === 'B' && prev.kind === 'B' ? 0 : 1;
const renderChunks = (chunks, endOf) =>
  chunks
    .map((c, n) => (n === 0 ? '' : '\n'.repeat(separator(chunks[n - 1], c) + 1)) + c.text)
    .join('') + '\n'.repeat(endOf.split('\n').length - blankTail(endOf.split('\n')));

function fieldUnits(text) {
  const units = [];
  text.split('\n').forEach((line, n) => {
    const field = n === 0 ? null : /^- ([A-Z][\w ]*?):/.exec(line);
    if (n === 0) units.push({ key: 'heading', lines: [line] });
    else if (field) units.push({ key: `F:${field[1]}`, lines: [line] });
    else units[units.length - 1].lines.push(line);
  });
  return uniqueKeys(units.map((u) => ({ key: u.key, text: u.lines.join('\n') })));
}

const clip = (s) =>
  s === undefined ? '(absent)' : s.length > 400 ? `${s.slice(0, 400)}…` : s;

// Three-way merge of keyed units, in the trunk's order: file order is pick order, Nick moves
// items to reprioritize, and the run never moves one. A unit only the run added goes after its
// nearest predecessor on the run's side. mergeBoth settles a unit both sides changed.
function mergeOrdered(base, ours, theirs, mergeBoth, describe, conflicts) {
  const B = new Map(base.map((u) => [u.key, u]));
  const O = new Map(ours.map((u) => [u.key, u]));
  const T = new Map(theirs.map((u) => [u.key, u]));
  const result = [];
  for (const t of theirs) {
    const o = O.get(t.key);
    const b = B.get(t.key);
    if (!o) {
      if (b && t.text !== b.text) {
        conflicts.push({
          where: describe(t),
          why: `deleted by the run, changed on ${TRUNK}`,
          base: clip(b.text),
          run: '(deleted)',
          trunk: clip(t.text),
        });
      } else if (!b) {
        result.push(t);
      }
      continue;
    }
    if (o.text === t.text || (b && t.text === b.text)) result.push(o);
    else if (b && o.text === b.text) result.push(t);
    else result.push(mergeBoth(b, o, t));
  }
  ours.forEach((o, n) => {
    if (T.has(o.key)) return;
    const b = B.get(o.key);
    if (b) {
      if (o.text !== b.text) {
        conflicts.push({
          where: describe(o),
          why: `changed by the run, deleted on ${TRUNK}`,
          base: clip(b.text),
          run: clip(o.text),
          trunk: '(deleted)',
        });
      }
      return;
    }
    let at = 0;
    for (let k = n - 1; k >= 0; k--) {
      const i = result.findIndex((r) => r.key === ours[k].key);
      if (i !== -1) {
        at = i + 1;
        break;
      }
    }
    result.splice(at, 0, o);
  });
  return result;
}

export function mergeQueueText(base, ours, theirs) {
  const conflicts = [];
  const resolved = [];
  const versions = { base, [INTEGRATION_BRANCH]: ours, [TRUNK]: theirs };
  for (const [name, text] of Object.entries(versions)) {
    for (const id of duplicateIds(parseQueue(text))) {
      conflicts.push({
        where: id,
        why: `two items share this id on ${name}`,
      });
    }
  }
  if (conflicts.length) return { text: null, conflicts, resolved };

  const describeChunk = (c) =>
    c.kind === 'I'
      ? c.id
      : c.kind === 'B'
        ? `a "${c.key.split(':')[1]}" line: ${c.text.slice(0, 80)}`
        : c.kind === 'S'
          ? `the "${c.key.slice(2)}" section's text`
          : 'the preamble';
  const bothChanged = (where, b, o, t) =>
    conflicts.push({
      where,
      why: b ? 'changed differently on both sides' : 'added on both sides',
      base: clip(b && b.text),
      run: clip(o.text),
      trunk: clip(t.text),
    });
  const mergeBoth = (b, o, t) => {
    if (o.kind !== 'I' || !b) {
      bothChanged(describeChunk(o), b, o, t);
      return o;
    }
    const fieldName = (f) =>
      `${o.id} · ${f.key === 'heading' ? 'heading' : f.key.slice(2)}`;
    const before = conflicts.length;
    const fields = mergeOrdered(
      fieldUnits(b.text),
      fieldUnits(o.text),
      fieldUnits(t.text),
      (fb, fo, ft) => {
        bothChanged(fieldName(fo), fb, fo, ft);
        return fo;
      },
      fieldName,
      conflicts,
    );
    if (conflicts.length === before)
      resolved.push(`${o.id}: both sides edited it, different fields`);
    return { ...o, text: fields.map((f) => f.text).join('\n') };
  };
  const merged = mergeOrdered(
    queueChunks(base),
    queueChunks(ours),
    queueChunks(theirs),
    mergeBoth,
    describeChunk,
    conflicts,
  );
  return conflicts.length
    ? { text: null, conflicts, resolved }
    : { text: renderChunks(merged, theirs), conflicts, resolved };
}

// ============ GIT ============

// Config gitEnv, over the inherited environment; unset, git inherits it as it is.
const gitEnv = () => (GIT_ENV ? { env: { ...process.env, ...GIT_ENV } } : {});

const git = (cwd, args) =>
  execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
    ...gitEnv(),
  }).trimEnd();

function tryGit(cwd, args) {
  try {
    return { ok: true, out: git(cwd, args) };
  } catch (e) {
    return {
      ok: false,
      out: String(e.stdout || ''),
      err: String(e.stderr || e.message).trim(),
    };
  }
}

const isAncestor = (cwd, a, b) => tryGit(cwd, ['merge-base', '--is-ancestor', a, b]).ok;
const lines = (s) => s.split('\n').filter(Boolean);

function assertClean(cwd, what) {
  const dirty = git(cwd, ['status', '--porcelain']);
  if (dirty)
    throw new Error(`${what} has uncommitted changes: ${lines(dirty).join(', ')}`);
}

// An editor on Windows saves CRLF, and the parser reads "\n" lines: every heading would be lost.
export const readText = (path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');

const readQueueFile = (repo) => readText(`${repo}/${QUEUE_REL}`);

// Every plan document's text, for the ids it names (addFollowUps).
export const planIds = (repo) =>
  readdirSync(`${repo}/${PLAN_DIR_REL}`, { recursive: true })
    .filter((f) => String(f).endsWith('.md'))
    .map((f) => readText(`${repo}/${PLAN_DIR_REL}${f}`));
const writeQueueFile = (repo, text) => writeFileSync(`${repo}/${QUEUE_REL}`, text);

// Marks the runner's status commits structurally. Nick writes "queue: …" subjects on the trunk
// too (edf1cc5 "queue: drop stale stop notes; A03a ready; …" rewrote item plans), so the
// subject alone can't tell his edits from the runner's.
export const RUNNER_TRAILER = 'Queue-Runner: queue-tool';

function commitQueue(repo, subject, trailers) {
  git(repo, ['add', QUEUE_REL]);
  if (tryGit(repo, ['diff', '--cached', '--quiet']).ok) return null;
  git(repo, ['commit', '-m', subject, '-m', [...trailers, RUNNER_TRAILER].join('\n')]);
  return git(repo, ['rev-parse', '--short', 'HEAD']);
}

// Changes verify can see. Under plan/ that is references/, which
// outcome-instruments.parity.test.ts reads, and constitution.md, whose bundle figure
// bundle-budget.test.ts pins, and features/32's proposal.json, which
// expense-type.parity.test.ts compares the catalog with; the rest (the queue, plans, PROGRESS notes) is prose no test
// opens, and queue-tool.test.mjs fails if code starts reading it. Exempting it keeps a
// stage-planning commit on the trunk from re-verifying every item in flight.
export const affectsVerify = (files) =>
  files.filter(
    (f) =>
      !f.startsWith(VERIFY_EXEMPT) ||
      VERIFIED_PLAN_DIRS.some((d) => f.startsWith(d)) ||
      VERIFIED_PLAN_FILES.includes(f),
  );

// Commits are separated by \x1e and fields by \x1f, so a body can hold anything.
function commitsIn(cwd, range, paths = [], options = []) {
  const out = git(cwd, [
    'log',
    '--no-merges',
    ...options,
    '--format=%H%x1f%h%x1f%ct%x1f%s%x1f%B%x1e',
    range,
    ...(paths.length ? ['--', ...paths] : []),
  ]);
  return out
    .split('\x1e')
    .map((c) => c.replace(/^\n/, ''))
    .filter(Boolean)
    .map((c) => {
      const [sha, short, time, subject, body] = c.split('\x1f');
      return { sha, short, time: Number(time), subject, body };
    });
}

// The runner's own commits: status edits, which carry the trailer, and item commits, whose body
// has "Queue item <id>.". Runs before the trailer used "queue: …" subjects with free-form
// endings that only a pattern can tell from Nick's, so the pattern is trusted only for commits
// older than the first trailered one.
export const ITEM_MARKER = /^Queue item (\S+)\.$/m;
export const isRunnerCommit = (c, legacyBefore = Infinity) =>
  /^Queue-Runner: /m.test(c.body) ||
  ITEM_MARKER.test(c.body) ||
  (c.time < legacyBefore && LEGACY_RUNNER_SUBJECT.test(c.subject));

// A pick merges the trunk whole, code included, and nothing verifies that merge until the next
// item lands on top of it: what verify can see that changed on `head` since its last landed
// item (or since it left the trunk, with none).
export function unverifiedSince(repo, trunk, head) {
  const lastLanded = commitsIn(repo, `${trunk}..${head}`, [], ['--first-parent']).find(
    (c) => ITEM_MARKER.test(c.body),
  );
  const since = lastLanded ? lastLanded.sha : git(repo, ['merge-base', trunk, head]);
  return {
    lastLanded,
    files: affectsVerify(lines(git(repo, ['diff', '--name-only', since, head]))),
  };
}

function legacyCutoff(repo) {
  const times = lines(
    git(repo, ['log', '--all', '--format=%ct', '--grep=^Queue-Runner: ']),
  );
  return times.length ? Number(times[times.length - 1]) : Infinity;
}

// A plan file that conflicts only because both sides added lines at one place (two decisions
// appended to the same list) merges by keeping both in full, the run's lines first: what the
// owner did by hand each time (2026-12-07). Each side's lines are kept whole, a blank line both
// began with included: `git merge-file --union` drops the second one, and a heading then
// follows text with no line between, which a project's format check refuses.
//
// It declines (no bytes) wherever keeping both could lose the owner's meaning, and the conflict
// then stops for them as it always did:
// - a conflict holds a line of the base, which one side changed or deleted: keeping both would
//   double an amended entry;
// - the trunk's lines don't start a block of their own (a heading, an unindented list item, a
//   table row, or a blank line with no indented line after it): put after the run's, a
//   continuation line ("  Answer: …") would sit under the run's entry, not the one it was
//   written under;
// - the two sides added a line that reads the same: an entry copied across and changed on one
//   side would come out twice;
// - a side's lines in the conflict hold a line the base holds too: git's diff took that line
//   away in a hunk of its own and gave it back here, so the other side's lines, written after
//   it, would come out before it.
// The texts are bytes read one character a byte, so a byte that is not UTF-8 goes back as it
// came. The diff is histogram, which `git merge` uses: with merge-file's own default the two
// could disagree on whether a file conflicts at all.
const OPENS_A_BLOCK = /^(?:#{1,6}\s|(?:[-*+]|\d+[.)])\s|\|)/;
const startsABlock = (lines) => {
  if (lines[0].trim()) return OPENS_A_BLOCK.test(lines[0]);
  const next = lines.find((l) => l.trim());
  return next === undefined || !/^\s/.test(next);
};
function keepBothAdded(base, ours, theirs) {
  const dir = mkdtempSync(join(tmpdir(), 'silkie-merge-'));
  try {
    const file = (name, bytes) => {
      writeFileSync(join(dir, name), bytes);
      return join(dir, name);
    };
    const paths = [file('run', ours), file('base', base), file('trunk', theirs)];
    // Markers longer than any run of marker characters that starts a line of the three texts,
    // so no line of the file itself can read as one (a Markdown heading's `=======`).
    const longest = Math.max(
      0,
      ...[base, ours, theirs].flatMap((bytes) =>
        bytes
          .toString('latin1')
          .split('\n')
          .map((l) => /^(?:<+|\|+|=+|>+)/.exec(l)?.[0].length ?? 0),
      ),
    );
    const size = Math.max(7, longest + 1);
    const r = spawnSync(
      'git',
      [
        'merge-file',
        '-p',
        '--diff3',
        '--diff-algorithm=histogram',
        `--marker-size=${size}`,
        ...paths,
      ],
      { encoding: 'latin1', maxBuffer: 64 * 1024 * 1024, ...gitEnv() },
    );
    if (r.error) throw r.error;
    // git's exit status is the number of conflicts; 128 and up is git failing (a binary file).
    if (r.status === null || r.status > 127) {
      throw new Error(`git merge-file failed: ${String(r.stderr || '').trim()}`);
    }
    const done = (text) => ({
      conflicts: r.status,
      bytes: text === null ? null : Buffer.from(text, 'latin1'),
    });
    if (r.status === 0) return done(r.stdout);
    const mark = (c) => c.repeat(size);
    const bare = (l) => l.replace(/\r$/, '');
    const inBase = new Set(
      base
        .toString('latin1')
        .split('\n')
        .map(bare)
        .filter((l) => l.trim()),
    );
    const kept = [];
    let run = [];
    let trunk = [];
    let part = 'both'; // outside a conflict; inside one: 'run', 'base', then 'trunk'
    for (const raw of r.stdout.split('\n')) {
      const line = raw.replace(/\r$/, '');
      if (part === 'both' && line.startsWith(`${mark('<')} `)) part = 'run';
      else if (part === 'run' && line.startsWith(mark('|'))) part = 'base';
      else if (part === 'base' && line === mark('=')) part = 'trunk';
      else if (part === 'trunk' && line.startsWith(`${mark('>')} `)) {
        const said = new Set(run.map(bare).filter((l) => l.trim()));
        if (!trunk.length || !startsABlock(trunk.map(bare))) return done(null);
        if (trunk.some((l) => said.has(bare(l)))) return done(null);
        if ([...run, ...trunk].some((l) => inBase.has(bare(l)))) return done(null);
        kept.push(...run, ...trunk);
        run = [];
        trunk = [];
        part = 'both';
      } else if (part === 'base') return done(null);
      else if (part === 'run') run.push(raw);
      else if (part === 'trunk') trunk.push(raw);
      else kept.push(raw);
    }
    // A conflict that never closed is one this did not read right.
    return done(part === 'both' ? kept.join('\n') : null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The same for three texts: the merged text, or `null` where it declines.
export function mergeBothAdded(base, ours, theirs) {
  const { bytes } = keepBothAdded(...[base, ours, theirs].map((t) => Buffer.from(t)));
  return bytes && bytes.toString('utf8');
}

// Which conflicted files that may be done to: prose under the plan folder that no test opens.
// A data file there (a `.json` verify reads, anything under a folder verify can see) is merged
// by nobody but the owner: two lines kept can be two values for one key.
const keepsBothAdded = (file) =>
  file.startsWith(PLAN_DIR_REL) && file.endsWith('.md') && !affectsVerify([file]).length;

// Every status write merges the trunk first, as a pick does, so the run's edit lands on top of a
// newer one of the owner's (an answer under "Waiting on", a rescope's last line). What git
// conflicts on is merged here where nothing is lost by it: QUEUE.md item by item, and another
// plan file where both sides only added lines (keepBothAdded). Anything else is the owner's to
// settle, and the merge is aborted so auto/integration stays as it was. The preflight and
// catch-up merge a trunk that moved after its run ended the same way (launch.mjs).
export function mergeTrunk(repo, trailers = []) {
  const merge = tryGit(repo, ['merge', '--no-edit', TRUNK]);
  if (merge.ok) return { ok: true, resolved: [] };
  const files = lines(tryGit(repo, ['diff', '--name-only', '--diff-filter=U']).out);
  let queue = [];
  let failed = '';
  // Anything that throws in here still aborts the merge below: a merge left in progress would
  // fail every later status write on a dirty tree.
  try {
    // Untrimmed, unlike git(): the merge keeps the file's own ending. As bytes for a file
    // whose text this does not parse, so none of them is rewritten.
    const stage = (n, file, encoding) => {
      try {
        return execFileSync('git', ['-C', repo, 'show', `:${n}:${file}`], {
          encoding,
          stdio: ['ignore', 'pipe', 'pipe'],
          maxBuffer: 64 * 1024 * 1024,
          ...gitEnv(),
        });
      } catch {
        return null;
      }
    };
    const stages = (file, encoding) => {
      const three = [1, 2, 3].map((n) => stage(n, file, encoding));
      return three.some((x) => x === null) ? null : three;
    };
    const merged = new Map();
    const body = [];
    const resolved = [];
    // A merge that failed with no file in conflict is not one to commit.
    let left = files.length ? 0 : 1;
    for (const file of files) {
      if (file === QUEUE_REL) {
        const three = stages(file, 'utf8');
        const m = three && mergeQueueText(...three);
        if (!m || m.conflicts.length) {
          if (m) queue = m.conflicts;
          left++;
          continue;
        }
        const how = m.resolved.length ? `; ${m.resolved.join('; ')}` : '';
        merged.set(file, m.text);
        body.push(`${QUEUE_REL} merged item by item, each side's changes taken${how}.`);
        resolved.push(`${QUEUE_REL} merged item by item${how}`);
      } else if (keepsBothAdded(file)) {
        const three = stages(file, 'buffer');
        const m = three && keepBothAdded(...three);
        // No conflict found where git found one is not this function's to call either.
        if (!m || !m.conflicts || !m.bytes) {
          left++;
          continue;
        }
        merged.set(file, m.bytes);
        body.push(
          `${file}: both sides added lines at the same place; both kept, the run's first.`,
        );
        resolved.push(`${file} merged keeping the lines both sides added`);
      } else {
        left++;
      }
    }
    if (!left) {
      for (const [file, content] of merged) {
        writeFileSync(`${repo}/${file}`, content);
        git(repo, ['add', '--', file]);
      }
      git(repo, [
        'commit',
        '-m',
        `Merge ${TRUNK} into ${INTEGRATION_BRANCH}`,
        '-m',
        body.join('\n'),
        '-m',
        [...trailers, RUNNER_TRAILER].join('\n'),
      ]);
      return { ok: true, resolved };
    }
  } catch (e) {
    // Not a conflict: the merge was resolved, or would have been, and something else stopped
    // it (a commit hook, git itself).
    failed = String(e.message || e).trim();
    queue = [
      {
        where: files.join(', ') || QUEUE_REL,
        why: `the engine could not complete the merge: ${failed}`,
      },
    ];
  }
  tryGit(repo, ['merge', '--abort']);
  return {
    ok: false,
    problem: `${TRUNK} does not merge into auto/integration: ${files.join(', ') || merge.err.split('\n')[0]}`,
    conflict: { files, queue },
    ...(failed ? { failed } : {}),
  };
}

const itemMarker = (id) =>
  new RegExp(`^Queue item ${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.$`, 'm');

// The item's "in progress" commit marks the queue and plans it was picked against. Anchoring on
// a commit rather than a sha held in memory makes a resumed item compare against its original
// pick, not this run's.
function inProgressAnchor(repo, id) {
  const prefix = `queue: ${id} in progress`;
  const out = git(repo, ['log', '--format=%H%x1f%s', '-F', `--grep=${prefix}`, 'HEAD']);
  const hit = lines(out)
    .map((l) => l.split('\x1f'))
    .find(([, subject]) => subject === prefix || subject.startsWith(`${prefix} (`));
  return hit ? hit[0] : null;
}

function landedCommit(repo, id, anchor) {
  const marker = itemMarker(id);
  return commitsIn(repo, `${anchor}..HEAD`).find((c) => marker.test(c.body)) || null;
}

// ============ COMMANDS ============

const list = (v) =>
  v
    ? String(v)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

function cmdRead(o) {
  const items = parseQueue(readQueueFile(o.repo));
  return { ok: true, items, counts: countStatuses(items) };
}

// An item's whole entry, or every item's, an archived one's from the file its stub names: what an
// agent reads in place of the whole queue.
function cmdEntry(o) {
  const text = readQueueFile(o.repo);
  const ids = o.id ? [o.id] : parseQueue(text).map((i) => i.id);
  const entries = ids.map((id) => {
    const block = itemBlock(text, id);
    if (block === null) throw new Error(`no item ${id} in ${QUEUE_REL}`);
    const stub = /^- Archived: (.+)$/m.exec(block);
    if (!stub) return { id, entry: block };
    const file = stub[1].trim();
    const path = join(o.repo, file);
    const entry = existsSync(path) ? itemBlock(readText(path), id) : null;
    if (entry === null) throw new Error(`${id}'s stub names ${file}, which has no ${id}`);
    return { id, entry, archived: file };
  });
  return { ok: true, entries };
}

// For an item added by hand (/review-plans, stage planning): the same rule as a follow-up, over
// this checkout's queue and plans and auto/integration's queue, which a run may have added to.
function cmdNextId(o) {
  if (!laneById(o.lane))
    throw new Error(`--lane ${LANES.map((l) => l.id).join('|')} is required`);
  const integration = tryGit(o.repo, ['show', `${INTEGRATION_BRANCH}:${QUEUE_REL}`]);
  const sources = [readQueueFile(o.repo), ...planIds(o.repo)];
  if (integration.ok) sources.push(integration.out);
  return { ok: true, id: nextId(sources, o.lane) };
}

// The plan slot reads a detached checkout of auto/integration, refreshed at each plan pick, so a
// file a planner leaves behind never dirties the worktree every status write needs clean.
function refreshPlanTree(repo, dir) {
  const head = git(repo, ['rev-parse', 'HEAD']);
  if (!existsSync(dir)) {
    git(repo, ['worktree', 'prune']);
    git(repo, ['worktree', 'add', '--detach', dir, head]);
    return;
  }
  if (!tryGit(dir, ['rev-parse', '--is-inside-work-tree']).ok) {
    throw new Error(`${dir} exists but is not a git worktree`);
  }
  git(dir, ['checkout', '-q', '--force', '--detach', head]);
  git(dir, ['clean', '-fdq']);
}

function cmdPick(o, trailers) {
  const repo = o.repo;
  assertClean(repo, 'auto/integration');
  // Nick edits plans and answers on the trunk while a run is going; a pick never reads a stale one.
  // One that can't merge starts nothing and hands Nick the conflict.
  const merged = mergeTrunk(repo, trailers);
  if (!merged.ok) {
    return { ok: false, problem: merged.problem, trunkConflict: merged.conflict };
  }
  // Before the reconcile, whose status edit would land on whichever of the two came first.
  const dupes = duplicateIds(parseQueue(readQueueFile(repo)));
  if (dupes.length) {
    return {
      ok: false,
      problem: `two items share an id in ${QUEUE_REL}: ${dupes.join(', ')}; renumber one on ${TRUNK}`,
    };
  }
  const uncommittedPlanFiles = o['project-checkout']
    ? lines(
        git(o['project-checkout'], ['status', '--porcelain', '--', PLAN_DIR_REL]),
      ).map((l) => l.slice(3))
    : [];

  // An item can land and lose its status edit (an agent dying between the two, a killed run).
  // Left in-progress, the next pick would "resume" work that is already on auto/integration.
  const reconciled = [];
  for (const item of parseQueue(readQueueFile(repo))) {
    if (item.status !== 'in-progress') continue;
    const anchor = inProgressAnchor(repo, item.id);
    const landed = anchor && landedCommit(repo, item.id, anchor);
    if (!landed) continue;
    let text = setField(readQueueFile(repo), item.id, 'Status', `done ${landed.short}`);
    text = setField(
      text,
      item.id,
      'Note',
      `landed as ${landed.short}, but the run stopped before recording its outcome: Decisions, Unmet and For ${OWNER} lines from that run are missing (see the commit and the item's PROGRESS.md)`,
    );
    writeQueueFile(repo, text);
    commitQueue(repo, `queue: ${item.id} done ${landed.short} (reconciled)`, trailers);
    reconciled.push({ id: item.id, sha: landed.short });
  }

  const stop = Boolean(o['stop-file'] && existsSync(o['stop-file']));
  const slots = list(o.slots);
  const busy = list(o.busy);
  const dirty = [];
  const dirtyWhy = {};
  for (const slot of slots) {
    if (busy.includes(slot)) continue;
    const dir = `${o.auto}/${slot}`;
    if (!existsSync(dir)) {
      dirty.push(slot);
      dirtyWhy[slot] = 'worktree missing';
      continue;
    }
    const changes = git(dir, ['status', '--porcelain']);
    const ahead = Number(
      git(dir, ['rev-list', '--count', `${INTEGRATION_BRANCH}..HEAD`]),
    );
    if (changes || ahead) {
      dirty.push(slot);
      dirtyWhy[slot] = changes
        ? `uncommitted changes: ${lines(changes).slice(0, 5).join(', ')}`
        : `${ahead} commit(s) auto/integration lacks`;
    }
  }
  const queueText = readQueueFile(repo);
  const items = parseQueue(queueText);
  const plan = assignSlots(items, {
    slots,
    planSlots: list(o['plan-slots']),
    planLanes: o['plan-lanes'] ? list(o['plan-lanes']) : undefined,
    busy,
    exclude: list(o.exclude),
    dirty,
    max: o.max === undefined ? Infinity : Number(o.max),
  });
  let assignments = stop ? [] : plan.assignments;
  // Each plan slot reads its own checkout, `<plan-root>/<slot>`, reset only when that slot is
  // handed an item: a planner still busy in another plan slot keeps its tree. A broken checkout
  // idles its own plan slot, never the builds or the other planners picked beside it.
  let planTreeProblem = '';
  if (o['plan-root']) {
    const broken = new Set();
    for (const a of assignments.filter((x) => x.plan)) {
      try {
        refreshPlanTree(repo, `${o['plan-root']}/${a.slot}`);
      } catch (e) {
        broken.add(a.slot);
        planTreeProblem ||= `${a.slot}: ${String(e.message || e).split('\n')[0]}`;
      }
    }
    assignments = assignments.filter((a) => !broken.has(a.slot));
  }
  for (const a of assignments.filter((x) => x.plan)) {
    a.blockHash = blockHash(queueText, a.id);
  }
  // A retry's slot gets the parked work back before its status says so. One that can't goes to
  // needs-review, so the next pick doesn't try the same restore again.
  const landRetryProblems = [];
  for (const a of assignments.filter((x) => (x.landRetry || x.fixRetry) && !x.resumed)) {
    try {
      restoreParked(`${o.auto}/${a.slot}`, a.id, a.partialWork);
    } catch (e) {
      const why = String(e.message || e).split('\n')[0];
      writeQueueFile(
        repo,
        setField(
          readQueueFile(repo),
          a.id,
          'Status',
          `needs-review: its retry could not restore its work (${why})`,
        ),
      );
      commitQueue(repo, `queue: ${a.id} needs-review`, trailers);
      landRetryProblems.push({ id: a.id, why });
      a.dropped = true;
    }
  }
  assignments = assignments.filter((a) => !a.dropped);
  for (const a of assignments) delete a.partialWork;
  // An item started afresh (set back to ready, a retry) is no longer where a fast stop left it:
  // its checkpoint goes, so neither a resume nor a release takes it for a stopped item.
  for (const a of assignments.filter((x) => !x.resumed && !x.plan)) {
    retireCheckpoint(o.auto, a.id, 'started again');
  }
  for (const a of assignments.filter((x) => !x.resumed && !x.plan)) {
    writeQueueFile(
      repo,
      setField(
        readQueueFile(repo),
        a.id,
        'Status',
        `in-progress (${a.slot})${a.landRetry ? ` ${LANDING_AGAIN}` : a.fixRetry ? ` ${FIXING_AGAIN}` : ''}`,
      ),
    );
    // A retry's own subject keeps the item's original "in progress" commit as the anchor
    // plan-changes reads from, so a rescope while it sat parked still parks it.
    a.commit = commitQueue(
      repo,
      a.landRetry || a.fixRetry
        ? `queue: ${a.id} ${a.landRetry ? LANDING_AGAIN : FIXING_AGAIN} (${a.slot})`
        : `queue: ${a.id} in progress (${a.slot})`,
      trailers,
    );
  }
  // Deploys follow the login: each pick that starts a build checks it, and the runner gives
  // those items the rules it says. An item keeps the rules it started with.
  const deployReady =
    o['deploy-check'] && assignments.some((a) => !a.plan)
      ? deployLoginReady()
      : undefined;
  return {
    ok: true,
    stop,
    // A fast stop (/silkie:stop), not a drain: items in flight stop at their next step too.
    ...(stop ? { stopNow: stopNow(o['stop-file']) } : {}),
    assignments,
    ...(deployReady === undefined ? {} : { deployReady }),
    // The agent relaying this answer runs on a small model: the script checks the list it
    // copied against this count, so a dropped assignment stops the run instead of idling a slot.
    assigned: assignments.length,
    reconciled,
    orphaned: plan.orphaned,
    dirtySlots: plan.skippedDirty.map((slot) => ({ slot, why: dirtyWhy[slot] })),
    waiting: plan.waiting,
    malformed: lintQueue(queueText),
    ...(landRetryProblems.length ? { landRetryProblems } : {}),
    uncommittedPlanFiles,
    mergedTrunk: merged.resolved,
    ...(planTreeProblem ? { planTreeProblem } : {}),
  };
}

const DEPLOY_CHECK_TIMEOUT_MS = 20_000;

// The config's deploy.check: ready when the command exits 0 within its timeout and, with
// `expect`, prints exactly that. Anything else (no login, an expired one, a hang) is not ready.
export function deployLoginReady(check = DEPLOY_CHECK) {
  if (!check) return false;
  const result = spawnSync('sh', ['-c', check.command], {
    stdio: ['ignore', 'pipe', 'ignore'],
    encoding: 'utf8',
    timeout: DEPLOY_CHECK_TIMEOUT_MS,
  });
  if (result.status !== 0) return false;
  return check.expect === undefined || result.stdout.trim() === check.expect.trim();
}

// A land retry's work comes back as it was parked: the item commit on its old base, which
// prepare-land rebases and verifies like any other. Work parked before it was committed (an
// agent that died preparing) comes back uncommitted, for prepare-land's commit step.
export function restoreParked(slotDir, id, partialWork) {
  const branch = (/^(wip\/\S+)/.exec(partialWork || '') || [])[1];
  if (!branch)
    throw new Error(`Partial work names no wip branch ("${partialWork || ''}")`);
  if (!tryGit(slotDir, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).ok) {
    throw new Error(`${branch} does not exist`);
  }
  assertClean(slotDir, 'the slot');
  git(slotDir, ['reset', '-q', '--hard', branch]);
  const marker = itemMarker(id);
  const commits = commitsIn(slotDir, `${INTEGRATION_BRANCH}..HEAD`);
  const itemCommit = commits.find((c) => marker.test(c.body));
  if (!itemCommit) {
    git(slotDir, [
      'reset',
      '-q',
      '--soft',
      git(slotDir, ['merge-base', 'HEAD', INTEGRATION_BRANCH]),
    ]);
    return { branch, committed: false };
  }
  // A park on top of the item commit saves leftovers as `wip: <id> (parked)`; folded in, the
  // slot holds one item commit, as a landing expects.
  if (commits[0].sha !== itemCommit.sha) {
    git(slotDir, ['reset', '-q', '--soft', itemCommit.sha]);
    git(slotDir, ['commit', '-q', '--amend', '--no-edit', '--no-verify']);
  }
  return { branch, committed: true };
}

// Only the commands that take a spec touch stdin: reading it when nothing is piped in would
// block on a shell that leaves stdin open.
// What the runner computed over the spec it sent (queue-run.js's specHash, the same sum).
export function specHash(text) {
  let h = 0x811c9dc5;
  for (let n = 0; n < text.length; n++) {
    h ^= text.charCodeAt(n);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function readSpec(readStdin, o = {}, { fromRunner = true, redacted = true } = {}) {
  const raw = readStdin();
  if (!raw.trim()) throw new Error('expected the spec as JSON on stdin');
  // An agent retyped the spec into the command. One that differs from what the runner sent is
  // refused before it is parsed or anything is written, so the runner can send it again.
  // Both flags always: a command retyped without them would otherwise write whatever arrived.
  const got = raw.trim();
  const hash = specHash(got);
  if (
    fromRunner &&
    (String(got.length) !== String(o['spec-len']) || hash !== o['spec-hash'])
  ) {
    const sent =
      o['spec-len'] === undefined || o['spec-hash'] === undefined
        ? 'the command came without --spec-len and --spec-hash, which say what the runner sent'
        : `the runner sent ${o['spec-len']} (hash ${o['spec-hash']})`;
    throw Object.assign(
      new Error(
        `spec-mismatch: the spec arrived as ${got.length} characters (hash ${hash}), and ${sent}: it was changed in copying. Nothing was written.`,
      ),
      { specMismatch: true },
    );
  }
  // Everything an agent writes into the queue comes through a spec: summaries, problems,
  // Unmet, For <owner>, Decisions, planner drafts, park reasons. A checkpoint is not the queue
  // (redacted={false}): the runner checks its sum against the record it sent, and what reaches
  // the queue from it later comes through a land or park spec, redacted there.
  const spec = JSON.parse(raw);
  return redacted ? redact(spec) : spec;
}

const parseVars = (pairs) =>
  Object.fromEntries(
    pairs.map((p) => {
      const at = p.indexOf('=');
      return [p.slice(0, at), p.slice(at + 1)];
    }),
  );

// A trunk that won't merge doesn't stop a status write: the item's outcome is recorded on
// auto/integration, and the next pick, which can't merge either, stops the run for Nick.
function cmdApply(o, trailers, readStdin) {
  const spec = readSpec(readStdin, o);
  assertClean(o.repo, 'auto/integration');
  return writeStatus(o.repo, spec, parseVars(o.var || []), trailers);
}

function writeStatus(repo, spec, vars, trailers) {
  const merged = mergeTrunk(repo, trailers);
  // A plan was drafted against the entry at the pick. Unless the trunk merged, a rescope there can't
  // be seen, so the plan isn't written; a status write goes ahead either way.
  if (spec.expectBlock && !merged.ok) {
    return {
      ok: false,
      stale: true,
      problem: `${TRUNK} did not merge, so ${spec.id}'s entry can't be checked against it`,
    };
  }
  let edit;
  try {
    edit = applySpec(readQueueFile(repo), spec, vars, planIds(repo));
  } catch (e) {
    if (e.stale) return { ok: false, stale: true, problem: e.message };
    throw e;
  }
  const { text, added } = edit;
  writeQueueFile(repo, text);
  const commit = commitQueue(
    repo,
    substitute(spec.subject || `queue: ${spec.id}`, vars),
    trailers,
  );
  return {
    ok: true,
    commit,
    added,
    ...(merged.ok ? {} : { trunkNotMerged: merged.problem }),
  };
}

// An attended build's status writes, in the spec `apply` takes, made to this checkout's queue
// file in place. One session writes it, from the owner's own checkout, so there is no lock to
// take and no trunk to merge.
function cmdWrite(o, trailers, readStdin) {
  if (!ATTENDED) {
    throw new Error("write is for run: 'attended'; a run records its status with apply");
  }
  // The session's own spec, not a copy of one the runner sent: there is no sum to hold it to.
  const spec = readSpec(readStdin, o, { fromRunner: false });
  const { text, added } = applySpec(
    readQueueFile(o.repo),
    spec,
    parseVars(o.var || []),
    planIds(o.repo),
  );
  const dupes = duplicateIds(parseQueue(text));
  if (dupes.length) throw new Error(`two items would share an id: ${dupes.join(', ')}`);
  writeQueueFile(o.repo, text);
  return { ok: true, added };
}

// The working tree as a tree object, the plan folder left out, so an attended item's diff is
// its own: `git diff <before> <after>`. It goes through a scratch copy of the index, which
// writes objects and nothing else: no commit, ref, index or file of the owner's changes.
function snapshotTree(repo) {
  const at = git(repo, ['rev-parse', '--git-path', 'index']);
  const index = isAbsolute(at) ? at : join(repo, at);
  const scratch = mkdtempSync(join(tmpdir(), 'silkie-index-'));
  const env = {
    env: { ...process.env, ...(GIT_ENV || {}), GIT_INDEX_FILE: join(scratch, 'index') },
  };
  const scratchGit = (args) =>
    execFileSync('git', ['-C', repo, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
      ...env,
    }).trimEnd();
  try {
    if (existsSync(index)) cpSync(index, join(scratch, 'index'));
    scratchGit(['add', '-A', '--', '.', `:(exclude)${PLAN_DIR_REL.replace(/\/$/, '')}`]);
    return scratchGit(['write-tree']);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
function cmdSnapshot(o) {
  return { ok: true, tree: snapshotTree(o.repo) };
}

// ============ AN ATTENDED ITEM'S COMMIT ============
//
// With config commits: 'items', /silk commits each item once it returns done, and the handoff
// squashes those commits into one before the pull request. `stage` puts exactly the item's own
// change in the index, its diff from the snapshot it started at to the working tree now, so the
// session's `git commit` holds that and nothing of the owner's: an edit they made by hand stays
// uncommitted beside it. `item-commits` says which commits at the top of the branch are items'
// own and not yet pushed: what the handoff's squash may take.
const BEFORE_FIELD = /^- Before: ([0-9a-f]{40})$/m;
function cmdStage(o) {
  if (!ITEMS_COMMIT) throw new Error("stage is for commits: 'items'");
  if (!o.id) throw new Error('--id is required');
  const block = itemBlock(readQueueFile(o.repo), o.id);
  if (!block) throw new Error(`no item ${o.id} in ${QUEUE_REL}`);
  const before = BEFORE_FIELD.exec(block);
  if (!before) {
    throw new Error(`${o.id} has no Before field: the snapshot its build started at`);
  }
  const staged = lines(git(o.repo, ['diff-index', '--cached', '--name-only', 'HEAD']));
  if (staged.length) {
    throw new Error(
      `the index holds staged changes (${staged.slice(0, 5).join(', ')}): an item's commit holds only its own work, so commit or unstage them first`,
    );
  }
  const after = snapshotTree(o.repo);
  // Plumbing throughout, which a diff tool or rename setting in the owner's git config can't change.
  const changed = (filter = []) =>
    lines(git(o.repo, ['diff-tree', '-r', '--name-only', ...filter, before[1], after]));
  const files = changed();
  if (!files.length) return { ok: true, staged: false, files: [], tree: after };
  const secret = changed(['--diff-filter=AM']).filter((f) => SECRET_FILE.test(f));
  if (secret.length) {
    throw new Error(
      `${secret.join(', ')} look like secrets: nothing was staged; move them out of the checkout, then stage again`,
    );
  }
  // Bytes, not text: a file in another encoding would come back changed from a round trip.
  const patch = execFileSync(
    'git',
    [
      '-C',
      o.repo,
      'diff-tree',
      '-p',
      '--binary',
      '--no-color',
      '--no-ext-diff',
      before[1],
      after,
    ],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 256 * 1024 * 1024,
      ...gitEnv(),
    },
  );
  try {
    execFileSync('git', ['-C', o.repo, 'apply', '--cached', '--whitespace=nowarn'], {
      input: patch,
      stdio: ['pipe', 'pipe', 'pipe'],
      ...gitEnv(),
    });
  } catch (e) {
    const errors = String(e.stderr || e.message)
      .split('\n')
      .filter((l) => l.startsWith('error: '))
      .map((l) => l.slice('error: '.length));
    throw new Error(
      `${o.id}'s change doesn't apply to the committed files by itself (${errors.join('; ') || 'git apply refused it'}): an edit of the owner's, or an untracked file, from before it started lies under it. Nothing was staged; commit it by hand`,
    );
  }
  return { ok: true, staged: true, files, tree: after };
}

function cmdItemCommits(o) {
  if (!ITEMS_COMMIT) throw new Error("item-commits is for commits: 'items'");
  const bound = o.base ? git(o.repo, ['merge-base', 'HEAD', o.base]) : '';
  const log = git(o.repo, [
    'log',
    '--first-parent',
    '--format=%H%x1f%h%x1f%P%x1f%s%x1f%B%x1e',
    bound ? `${bound}..HEAD` : 'HEAD',
  ]);
  const commits = [];
  let stoppedAt = null;
  for (const entry of log.split('\x1e').map((c) => c.replace(/^\n/, ''))) {
    if (!entry) continue;
    const [sha, short, parents, subject, body] = entry.split('\x1f');
    const marker = ITEM_MARKER.exec(body);
    const why =
      parents.split(' ').length > 1
        ? 'a merge'
        : !marker
          ? "not an item's commit"
          : lines(git(o.repo, ['branch', '-r', '--contains', sha])).length
            ? 'already pushed'
            : '';
    if (why) {
      stoppedAt = { short, subject, why };
      break;
    }
    commits.push({ short, subject, id: marker[1] });
  }
  return {
    ok: true,
    commits,
    // The squash's own words: HEAD~<n> can't be miscopied the way a sha can.
    reset: commits.length ? `HEAD~${commits.length}` : null,
    stoppedAt,
    indexClean: !git(o.repo, ['diff-index', '--cached', '--name-only', 'HEAD']),
  };
}

// Untracked files that must never reach a wip commit. .env and *.key are ignored already, so
// this catches what .gitignore doesn't name.
const SECRET_FILE =
  /(^|\/)(\.env(\.(?!example$|sample$|test$)[\w.-]+)?|credentials(\.json)?|[^/]+\.(pem|p8|p12|jks|keystore|key))$/i;

function moveOut(from, to) {
  mkdirSync(dirname(to), { recursive: true });
  try {
    renameSync(from, to);
  } catch {
    cpSync(from, to);
    rmSync(from);
  }
}

// Under the lock: save everything the slot holds that auto/integration lacks to a wip branch,
// reset the slot, and record the item's status, in one process. This was an agent following
// five git steps, and it stopped four runs: the permission classifier refused its
// `reset --hard` twice (2026-10-30, 2026-11-05) and the agent died twice, each leaving
// QUEUE.md saying in-progress over a slot nobody could trust.
// The work is committed on the slot branch and the wip branch is made to point at it, so the
// worktree never sits on a wip branch for a stopped run to be found on.
function cmdPark(o, trailers, readStdin) {
  const spec = readSpec(readStdin, o);
  const { repo, branch } = o;
  const slotDir = o['slot-dir'];
  if (!slotDir || !branch) throw new Error('--slot-dir and --branch are required');
  // Whatever would stop the status write stops the park before the slot changes: an item left
  // in-progress over its own work resumes on the next run, and a reset slot under it doesn't.
  assertClean(repo, 'auto/integration');
  applySpec(readQueueFile(repo), spec, { wip: 'wip/check' });

  const gitDir = git(slotDir, ['rev-parse', '--absolute-git-dir']);
  if (existsSync(`${gitDir}/rebase-merge`) || existsSync(`${gitDir}/rebase-apply`)) {
    git(slotDir, ['rebase', '--abort']);
  }
  if (existsSync(`${gitDir}/MERGE_HEAD`)) git(slotDir, ['merge', '--abort']);
  const checkedOut = tryGit(slotDir, ['symbolic-ref', '--short', 'HEAD']).out;
  if (checkedOut !== branch) {
    throw new Error(`${slotDir} is on ${checkedOut || 'a detached HEAD'}, not ${branch}`);
  }

  const secrets = lines(
    git(slotDir, ['ls-files', '--others', '--exclude-standard']),
  ).filter((f) => SECRET_FILE.test(f));
  if (secrets.length && !o.auto) {
    throw new Error(
      `untracked files that look secret (${secrets.join(', ')}) and no --auto to move them to`,
    );
  }
  const quarantined = secrets.map((f) => {
    const to = `${o.auto}/quarantine/${spec.id}/${f}`;
    moveOut(`${slotDir}/${f}`, to);
    return to;
  });

  let saved = 'nothing to save';
  const dirty = git(slotDir, ['status', '--porcelain']);
  const ahead = Number(
    git(slotDir, ['rev-list', '--count', `${INTEGRATION_BRANCH}..HEAD`]),
  );
  if (dirty || ahead) {
    if (dirty) {
      git(slotDir, ['add', '-A']);
      // Parked work is often red, which is why it is parked: no hook gets to refuse the save.
      git(slotDir, [
        'commit',
        '--no-verify',
        '-m',
        `wip: ${spec.id} (parked)`,
        ...(trailers.length ? ['-m', trailers.join('\n')] : []),
      ]);
    }
    const sha = git(slotDir, ['rev-parse', 'HEAD']);
    // Never onto a wip branch an earlier park left: that one holds work too.
    const taken = (name) =>
      tryGit(slotDir, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]).ok;
    let name = `wip/${spec.id}`;
    for (let n = 2; taken(name); n++) name = `wip/${spec.id}-${n}`;
    git(slotDir, ['branch', name, sha]);
    if (git(slotDir, ['rev-parse', name]) !== sha) {
      throw new Error(
        `${name} does not hold ${sha.slice(0, 7)}; ${branch} was not reset`,
      );
    }
    saved = name;
  }
  assertClean(slotDir, branch);
  git(slotDir, ['reset', '-q', '--hard', INTEGRATION_BRANCH]);
  const record = rebaseRecordPath(slotDir);
  if (existsSync(record)) rmSync(record);

  const where = { saved, ...(quarantined.length ? { quarantined } : {}) };
  try {
    const written = writeStatus(
      repo,
      spec,
      { wip: saved === 'nothing to save' ? 'none (nothing to save)' : saved },
      trailers,
    );
    return { ...written, ...where };
  } catch (e) {
    return {
      ok: false,
      ...where,
      problem: `${branch} is reset and its work is on ${saved}, but the status write failed: ${String(e.message || e).trim()}`,
    };
  }
}

// A commit that writes the item's Status as land-retry or fix-retry. Requiring the Status line
// itself to change keeps a rescope written while the item sat parked (Status untouched) counted.
function isSendBack(repo, sha, id) {
  const statusOf = (rev) => {
    const text = tryGit(repo, ['show', `${rev}:${QUEUE_REL}`]);
    const item = text.ok && parseQueue(text.out).find((i) => i.id === id);
    return item ? { status: item.status, text: item.statusText } : null;
  };
  const after = statusOf(sha);
  if (!after || !RETRIES.has(after.status)) return false;
  return statusOf(`${sha}^`)?.text !== after.text;
}

// The deterministic half of "did Nick change this item's plan since it was picked?": commits on
// the trunk since the pick, minus the runner's own, that touch the item's queue block or its plan
// files. Whether a plan-file commit touches this item's section needs reading, so those are
// listed for the agent to judge rather than counted as changes.
function planChanges(repo, id) {
  const anchor = inProgressAnchor(repo, id);
  if (!anchor)
    return { ok: false, problem: `no "queue: ${id} in progress" commit on HEAD` };
  const picked = git(repo, ['merge-base', anchor, TRUNK]);
  const item = parseQueue(git(repo, ['show', `${TRUNK}:${QUEUE_REL}`])).find(
    (i) => i.id === id,
  );
  if (!item) return { ok: false, problem: `${id} is not in ${QUEUE_REL} on ${TRUNK}` };
  const paths = [QUEUE_REL, ...item.planFiles];
  const cutoff = legacyCutoff(repo);
  const all = commitsIn(repo, `${picked}..${TRUNK}`, paths).filter(
    (c) => !isRunnerCommit(c, cutoff),
  );
  // A retry keeps the original pick as its anchor, so a send-back from /silkie:plan § 4b (the
  // owner's commit setting land-retry or fix-retry, with its Answer) falls in the range. That
  // send-back is the owner's review of the plan as it then stood, so only what follows it
  // counts (A258b2, 2026-11-22). Newest first: the latest send-back wins.
  const sentBackAt = all.findIndex((c) => isSendBack(repo, c.sha, id));
  const commits = sentBackAt === -1 ? all : all.slice(0, sentBackAt);
  const blockCommits = [];
  const planFileCommits = [];
  for (const c of commits) {
    const files = lines(
      git(repo, [
        'diff-tree',
        '--no-commit-id',
        '--name-only',
        '-r',
        c.sha,
        '--',
        ...paths,
      ]),
    );
    if (files.includes(QUEUE_REL)) {
      const before = tryGit(repo, ['show', `${c.sha}^:${QUEUE_REL}`]);
      const after = git(repo, ['show', `${c.sha}:${QUEUE_REL}`]);
      if (itemBlock(before.ok ? before.out : '', id) !== itemBlock(after, id)) {
        blockCommits.push({ sha: c.short, subject: c.subject });
      }
    }
    const planFiles = files.filter((f) => f !== QUEUE_REL);
    if (planFiles.length) {
      planFileCommits.push({ sha: c.short, subject: c.subject, files: planFiles });
    }
  }
  return {
    ok: true,
    picked: picked.slice(0, 7),
    ...(sentBackAt === -1 ? {} : { sentBack: all[sentBackAt].short }),
    planFiles: item.planFiles,
    blockChanged: blockCommits.length > 0,
    blockCommits,
    planFileCommits,
  };
}

const cmdPlanChanges = (o) => planChanges(o.repo, o.id);

function slotOnBranch(slotDir, branch) {
  const checkedOut = tryGit(slotDir, ['symbolic-ref', '--short', 'HEAD']).out;
  if (checkedOut !== branch) {
    throw new Error(`${slotDir} is on ${checkedOut || 'a detached HEAD'}, not ${branch}`);
  }
  assertClean(slotDir, branch);
}

const hasItemCommit = (cwd, range, id) =>
  commitsIn(cwd, range).some((c) => itemMarker(id).test(c.body));

// Outside the lock: rebase the slot's committed item onto auto/integration and say whether
// verify has to run again. The base is read here, before the rebase. A shell variable doesn't
// survive between an agent's Bash calls, and a base recomputed after the rebase is the new head,
// which would skip verify over another slot's code.
// rebase leaves the sha it rebased onto for verify and land to check.
const slotRecordPath = (slotDir, name) =>
  `${git(slotDir, ['rev-parse', '--absolute-git-dir'])}/silkie-${name}.json`;
const rebaseRecordPath = (slotDir) => slotRecordPath(slotDir, 'rebase');
function readSlotRecord(slotDir, name) {
  try {
    return JSON.parse(readFileSync(slotRecordPath(slotDir, name), 'utf8'));
  } catch {
    return null;
  }
}
const readRebaseRecord = (slotDir) => readSlotRecord(slotDir, 'rebase');

// The config's verify.full with its placeholders filled: the slot (its id is the branch's last
// part, auto/<id>) and the sha the item was rebased onto.
function fillVerify(template, vars) {
  return String(template).replace(/\{\{([\w.]+)\}\}/g, (_, name) => {
    const value = name.split('.').reduce((o, k) => (o == null ? undefined : o[k]), vars);
    if (value === undefined || value === null) {
      throw new Error(`verify.full names {{${name}}}, which queue-tool can't supply`);
    }
    return String(value);
  });
}

// Outside the lock: the item's one full verify, run by the tool rather than reported by an agent.
// A pass is recorded against the committed tree verify saw; land refuses any other tree. Until
// 2026-11-20 land took an agent's --verify-passed, and asked for even that only when the rebase
// moved code: another project's review found W01 landed on the agent's word alone. `--resume` is
// passed on to a verify that resumes past its own deadline.
function cmdVerify(o) {
  const { branch } = o;
  const slotDir = o['slot-dir'];
  slotOnBranch(slotDir, branch);
  const record = slotRecordPath(slotDir, 'verify');
  if (existsSync(record)) rmSync(record);
  const rebased = readRebaseRecord(slotDir);
  if (!rebased) {
    return { ok: false, problem: 'no `queue-tool rebase` record: rebase before verify' };
  }
  const command = `${fillVerify(VERIFY_FULL, {
    slot: { id: branch.replace(/^auto\//, ''), dir: slotDir, branch },
    since: ` --since ${rebased.onto}`,
  })}${o.resume ? ' --resume' : ''}`;
  const head = git(slotDir, ['rev-parse', 'HEAD']);
  const tree = git(slotDir, ['rev-parse', 'HEAD^{tree}']);
  const started = Date.now();
  // Verify's own output goes to stderr, so the agent reads it and stdout stays one JSON result.
  const result = spawnSync('sh', ['-c', command], {
    cwd: slotDir,
    stdio: ['ignore', 2, 2],
    ...gitEnv(),
  });
  const seconds = Math.round((Date.now() - started) / 1000);
  const exit = result.status ?? result.signal ?? String(result.error);
  const changed = git(slotDir, ['status', '--porcelain']);
  const moved = git(slotDir, ['rev-parse', 'HEAD']) !== head;
  if (result.status !== 0 || changed || moved) {
    return {
      ok: true,
      passed: false,
      exit,
      seconds,
      ...(changed || moved
        ? { problem: 'verify changed the worktree; it must only read it' }
        : {}),
    };
  }
  writeFileSync(record, JSON.stringify({ tree, head, onto: rebased.onto, seconds }));
  return { ok: true, passed: true, exit, seconds };
}

function cmdRebase(o) {
  const before = readRebaseRecord(o['slot-dir']);
  const result = rebaseSlot(o);
  // A conflict resolved by hand since the last call leaves the slot already on `onto`, which
  // reads as "nothing moved". What that call found still holds: verify has to see the result.
  if (result.ok && before && before.onto === result.onto && before.needsVerify) {
    result.needsVerify = true;
  }
  const path = rebaseRecordPath(o['slot-dir']);
  if (result.ok && (result.conflict !== 'files' || result.kept)) {
    writeFileSync(
      path,
      JSON.stringify({ onto: result.onto, needsVerify: result.needsVerify }),
    );
  } else if (existsSync(path)) {
    rmSync(path);
  }
  return result;
}

function rebaseSlot(o) {
  const { branch, id } = o;
  const slotDir = o['slot-dir'];
  slotOnBranch(slotDir, branch);
  if (!hasItemCommit(slotDir, `${INTEGRATION_BRANCH}..${branch}`, id)) {
    return {
      ok: false,
      problem: `no "Queue item ${id}." commit on ${branch} that auto/integration lacks: commit the item first`,
    };
  }
  const base = git(slotDir, ['merge-base', branch, INTEGRATION_BRANCH]);
  const onto = git(slotDir, ['rev-parse', INTEGRATION_BRANCH]);
  if (base === onto) {
    return { ok: true, rebased: false, base, onto, changedUnder: [], needsVerify: false };
  }
  const under = lines(git(slotDir, ['diff', '--name-only', base, onto]));
  const changedUnder = affectsVerify(under);
  // A clean rebase leaves the slot's node_modules as it was: verify would then pass or fail on
  // packages the tree no longer names.
  const lockfileMoved = under.some((f) => /(^|\/)package(-lock)?\.json$/.test(f));
  const rebase = tryGit(slotDir, ['rebase', onto]);
  if (!rebase.ok) {
    const conflicts = lines(
      tryGit(slotDir, ['diff', '--name-only', '--diff-filter=U']).out,
    );
    if (conflicts.length === 1 && conflicts[0] === 'package-lock.json') {
      // Left in progress for the agent, whose npm install re-resolves this item's package.json.
      return {
        ok: true,
        rebased: false,
        conflict: 'lockfile',
        base,
        onto,
        changedUnder,
        needsVerify: true,
      };
    }
    // --keep-conflict leaves it in progress for the agent that resolves it, as the lockfile's is.
    const kept = Boolean(o['keep-conflict']);
    if (!kept) tryGit(slotDir, ['rebase', '--abort']);
    return {
      ok: true,
      rebased: false,
      conflict: 'files',
      ...(kept ? { kept } : {}),
      files: conflicts,
      base,
      onto,
      changedUnder,
      needsVerify: true,
    };
  }
  return {
    ok: true,
    rebased: true,
    base,
    onto,
    changedUnder: changedUnder.slice(0, 20),
    needsVerify: changedUnder.length > 0,
    ...(lockfileMoved ? { lockfileMoved } : {}),
  };
}

// Under the lock: check the plan again, fast-forward auto/integration to the slot, and record the
// outcome, all in one process, so no dead agent can fall between landing and saying so.
// prepare-land's plan check ran outside the lock, minutes earlier; a rescope Nick committed
// since then must not land. The slot was verified on --verified-at: if auto/integration has
// moved since only by status edits, the slot is rebased here, and anything else sends the item
// back to prepare-land, which verifies again.
function cmdLand(o, trailers, readStdin) {
  const spec = readSpec(readStdin, o);
  const { repo, branch } = o;
  const slotDir = o['slot-dir'];
  if (!o['verified-at']) {
    throw new Error(
      '--verified-at is required: the auto/integration commit the slot was verified on',
    );
  }
  assertClean(repo, 'auto/integration');
  slotOnBranch(slotDir, branch);
  if (!hasItemCommit(repo, `HEAD..${branch}`, spec.id)) {
    return {
      ok: false,
      problem: `no "Queue item ${spec.id}." commit on ${branch} that auto/integration lacks`,
    };
  }
  // As in apply: a trunk that won't merge doesn't hold the landing up. planChanges reads the
  // trunk itself, so a rescope there still parks the item.
  mergeTrunk(repo, trailers);
  // A spec that can't apply has to fail before anything changes, not after the fast-forward.
  applySpec(readQueueFile(repo), spec, { sha: '0000000' });
  const notLanded = (why) => ({ ok: true, landed: false, moved: true, why });

  const plan = planChanges(repo, spec.id);
  if (!plan.ok) return { ok: false, problem: plan.problem };
  if (plan.blockChanged) {
    return {
      ok: true,
      landed: false,
      planChanged: true,
      why: `its queue entry changed on ${TRUNK}: ${plan.blockCommits.map((c) => `${c.sha} ${c.subject}`).join('; ')}`,
    };
  }
  const judged = list(o['plan-judged']);
  const unjudged = plan.planFileCommits.filter(
    (c) => !judged.some((j) => j.startsWith(c.sha) || c.sha.startsWith(j)),
  );
  if (unjudged.length) {
    return notLanded(
      `plan files changed on ${TRUNK} after the plan check: ${unjudged.map((c) => `${c.sha} ${c.subject}`).join('; ')}`,
    );
  }

  const head = git(repo, ['rev-parse', 'HEAD']);
  const verified = tryGit(repo, [
    'rev-parse',
    '--verify',
    `${o['verified-at']}^{commit}`,
  ]);
  if (!verified.ok) return notLanded(`--verified-at ${o['verified-at']} is not a commit`);
  const record = readRebaseRecord(slotDir);
  if (!record || record.onto !== verified.out) {
    return {
      ok: false,
      problem: `no \`queue-tool rebase\` record for ${verified.out.slice(0, 7)}: rebase before landing`,
    };
  }
  const passed = readSlotRecord(slotDir, 'verify');
  if (
    !passed ||
    passed.onto !== verified.out ||
    passed.tree !== git(slotDir, ['rev-parse', `${branch}^{tree}`])
  ) {
    return {
      ok: false,
      unverified: true,
      problem: `no passing \`queue-tool verify\` record for ${branch} as it stands: verify before landing`,
    };
  }
  const verifiedSpec = {
    ...spec,
    fields: {
      ...spec.fields,
      Verified: `full verify exited 0 in ${passed.seconds}s on the item's tree, run by queue-tool before landing`,
    },
  };
  if (git(repo, ['merge-base', branch, 'HEAD']) !== verified.out) {
    return notLanded(
      `${branch} is not based on ${verified.out.slice(0, 7)}, where it was verified`,
    );
  }
  if (verified.out !== head) {
    const changed = affectsVerify(
      lines(git(repo, ['diff', '--name-only', verified.out, head])),
    );
    if (changed.length) {
      return notLanded(
        `auto/integration gained changes verify hasn't seen: ${changed.slice(0, 10).join(', ')}`,
      );
    }
    const rebase = tryGit(slotDir, ['rebase', head]);
    if (!rebase.ok) {
      tryGit(slotDir, ['rebase', '--abort']);
      return notLanded(
        `rebasing over status edits conflicted: ${rebase.err.split('\n')[0]}`,
      );
    }
  }
  // A land hook records what a landing changed in one file (P2P: a production runtime move),
  // never a reason to stop: the change is the item's to make.
  const notes = LAND_HOOKS.map((h) =>
    h.onLand(showFile(repo, 'HEAD', h.file), showFile(repo, branch, h.file)),
  ).filter(Boolean);
  const ff = tryGit(repo, ['merge', '--ff-only', branch]);
  if (!ff.ok) return notLanded(ff.err.split('\n')[0]);
  const sha = git(repo, ['rev-parse', '--short', 'HEAD']);
  const recorded = notes.length
    ? {
        ...verifiedSpec,
        fields: Object.assign(
          {},
          verifiedSpec.fields,
          ...notes.map((n) => n.fields || {}),
        ),
        forOwner: [...(spec.forOwner || []), ...notes.flatMap((n) => n.ownerLines || [])],
      }
    : verifiedSpec;
  const runtime = notes.length
    ? { landNotes: notes.flatMap((n) => n.ownerLines || []) }
    : {};
  try {
    const { text, added } = applySpec(
      readQueueFile(repo),
      recorded,
      { sha },
      planIds(repo),
    );
    writeQueueFile(repo, text);
    const commit = commitQueue(repo, substitute(spec.subject, { sha }), trailers);
    return { ok: true, landed: true, sha, queueCommit: commit, added, ...runtime };
  } catch (e) {
    // Landed, with the outcome unrecorded. A clean tree lets the next pick reconcile it.
    tryGit(repo, ['reset', '-q', '--', QUEUE_REL]);
    tryGit(repo, ['checkout', '--', QUEUE_REL]);
    return {
      ok: true,
      landed: true,
      sha,
      queueProblem: String(e.message || e),
      ...runtime,
    };
  }
}

const showFile = (repo, rev, file) => {
  const shown = tryGit(repo, ['show', `${rev}:${file}`]);
  return shown.ok ? shown.out : null;
};

// What the owner runs after the trunk takes these files: each config step whose pattern a file
// matches, in config order. A step with no pattern always applies (P2P's last, `npm run verify`).
function postMergeSteps(files) {
  return POST_MERGE.filter(({ match }) => !match || files.some((f) => match.test(f))).map(
    ({ step }) => step,
  );
}

// What must hold before the trunk takes auto/integration, when the config asks (redactPaths,
// preMergeCheck): no local path added by what it would take, and the check passing in the
// integration worktree. The first problem, in a line for the owner, or '' when none.
const PRE_MERGE_TIMEOUT_MS = 600_000;
// `rev` is what the trunk would take: the branch at wrap-up, one commit of it mid-run (catch-up).
export function trunkGuards(repo, trunk, checkDir, rev = INTEGRATION_BRANCH) {
  if (REDACT) {
    const added = lines(git(repo, ['diff', `${trunk}...${rev}`]))
      .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
      .join('\n');
    const messages = git(repo, ['log', '--format=%B', `${trunk}..${rev}`]);
    // The project's checkout is under the home folder, which this already looks for.
    const leaks = REDACT.filter(([, to]) => to !== '<project>')
      .filter(([re]) => added.search(re) !== -1 || messages.search(re) !== -1)
      .map(([, to]) => (to === '~' ? 'the home folder' : 'the worktree root'));
    if (leaks.length) {
      return `redactPaths: what ${trunk} would take names ${[...new Set(leaks)].join(' and ')} (in its diff or commit messages): remove it, then merge`;
    }
  }
  if (PRE_MERGE_CHECK) {
    if (!checkDir || !existsSync(checkDir)) {
      return `preMergeCheck: no integration worktree to run "${PRE_MERGE_CHECK}" in`;
    }
    try {
      execFileSync('sh', ['-c', PRE_MERGE_CHECK], {
        cwd: checkDir,
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
        timeout: PRE_MERGE_TIMEOUT_MS,
        maxBuffer: 64 * 1024 * 1024,
        ...gitEnv(),
      });
    } catch (e) {
      const last = String(e.stderr || e.stdout || e.message || '')
        .trim()
        .split('\n')
        .slice(-1)[0];
      return `preMergeCheck "${PRE_MERGE_CHECK}" failed (${e.status ?? e.signal ?? 'error'})${last ? `: ${last}` : ''}: fix it on ${INTEGRATION_BRANCH}, then merge`;
    }
  }
  return '';
}

// The run's own marker, `RUN` under the worktree root (launch.mjs reads it: a run is live while
// it stands and the transcript folder it names is being written). `run-start` is the runner's
// first command and keeps what `launch.mjs mark` may already have recorded for this launch (the
// run id and transcript folder, which the script can't know); the preflight cleared any marker
// from an earlier run. Its `probe` is the runner's check that the agent relays the JSON.
export const RUN_PROBE = 'queue-tool-probe';
// Written whole or not at all: `mark` and run-start write it seconds apart, and a reader that
// caught half a file would take the run for one that recorded no folder.
export function writeRunMarker(file, marker) {
  mkdirSync(dirname(file), { recursive: true });
  const partial = `${file}.${process.pid}.tmp`;
  writeFileSync(partial, `${JSON.stringify(marker)}\n`);
  renameSync(partial, file);
}
// What `mark` recorded for this launch is at most minutes old when run-start reads it. Anything
// older is another run's (a launch that skipped the preflight, which clears it): its folder
// would make this run read dead.
const MARK_IS_THIS_LAUNCH_MS = 10 * 60_000;
const AGAIN_WITHIN_MS = 3 * 60_000;
export function readRunMarker(file) {
  if (!existsSync(file)) return null;
  try {
    const marker = JSON.parse(readFileSync(file, 'utf8'));
    return marker && typeof marker === 'object' && !Array.isArray(marker) ? marker : {};
  } catch {
    return {}; // unreadable: a marker, with nothing known about its run
  }
}
// A launch is the preflight's to prepare: it leaves a token in LAUNCH under the worktree root
// and in the script it writes, and the run that presents it takes it. A script launched again
// later (from memory, by a resume, or the engine's own file with hand-made arguments) presents
// none that is waiting, and is refused before it touches a marker that may be a live run's.
function cmdRunStart(o) {
  const file = o['run-file'];
  if (!file) throw new Error('--run-file is required');
  const launchFile = o['launch-file'];
  const token = o['launch-token'];
  const found = readRunMarker(file) || {};
  // The same run asking again (--again: the probe's second try, when the first answer was
  // lost) is answered as the first time, for a few minutes: that try follows the first by
  // seconds. Without the flag, or later, it is the same script launched a second time over
  // the run that took the token.
  const started = Date.parse(found.startedAt);
  if (
    o.again &&
    token &&
    found.launch === token &&
    found.run &&
    started &&
    Date.now() - started < AGAIN_WITHIN_MS
  ) {
    return { ok: true, probe: RUN_PROBE, file, run: found.run };
  }
  const waiting =
    launchFile && existsSync(launchFile) ? readFileSync(launchFile, 'utf8').trim() : '';
  const stale = () =>
    Object.assign(
      new Error(
        `stale-launch: ${token ? 'this launch was already used, or a later preflight replaced it' : 'the script was launched without a preflight'}; the preflight (/silkie:run) prepares each launch`,
      ),
      { staleLaunch: true },
    );
  if (!token || !launchFile || waiting !== token) throw stale();
  // Taken in one step, so of two starts at once one goes on and the other is told it is
  // stale; and kept, under another name, until the marker stands, so a catch-up finds a launch
  // prepared or a run going, never neither (launch.mjs).
  const taken = `${launchFile}${LAUNCH_TAKEN}`;
  try {
    renameSync(launchFile, taken);
  } catch {
    throw stale();
  }
  const marked = Date.parse(found.markedAt);
  const mine = marked && Date.now() - marked < MARK_IS_THIS_LAUNCH_MS;
  // The run's own name for itself, which only this answer gives out: two launches of one
  // script carry one token, so the token can't say whose marker it is.
  const runNonce = randomBytes(6).toString('hex');
  writeRunMarker(file, {
    ...(mine ? found : {}),
    startedAt: new Date().toISOString(),
    launch: token,
    run: runNonce,
    // Whether wrap-up may fast-forward the trunk, which plan's catch-up mid-run follows.
    merge: Boolean(o.merge),
  });
  // And past the marker, for the session that plans after the run: however a no-merge run
  // ends (wrap-up, a run-end with no wrap-up, a marker deleted by hand), catch-up leaves the
  // trunk where it is until the owner's next launch has moved it (launch.mjs).
  const held = join(dirname(file), NO_MERGE_FILE);
  if (o.merge) rmSync(held, { force: true });
  else writeFileSync(held, '');
  rmSync(taken, { force: true });
  return { ok: true, probe: RUN_PROBE, file, run: runNonce };
}

// Beside RUN while the last run launched there was told no-merge (cmdRunStart).
export const NO_MERGE_FILE = 'NO-MERGE';
// What run-start renames the launch token to while it writes the marker.
export const LAUNCH_TAKEN = '.taken';

// For a run that ends before wrap-up (Setup failed, plan edits uncommitted): `finish` never runs.
// A run removes only its own marker, known by the name run-start gave that run alone
// (--run-nonce). A marker with no launch's token is only a session's `mark`, made for a launch
// that never took one, and anyone may clear it. Asked with neither name nor match (a script
// refused as stale, whose token a live run may hold), a launched marker stays.
function removeOwnMarker(file, { nonce, token } = {}) {
  const marker = readRunMarker(file);
  if (!marker) return { removed: false };
  // No token, or a token and no name (a marker an engine before run names wrote): nothing
  // says whose it is, and it goes as it always did.
  const mine =
    !marker.launch || !marker.run
      ? true
      : nonce
        ? marker.run === nonce
        : // A run whose name was lost on the way back (the relay dropped it) still has its token.
          Boolean(token) && marker.launch === token;
  if (!mine) return { removed: false, kept: "another run's marker" };
  // Said again as it goes: a preflight over this run while it only read as dead (asleep with
  // the machine) took the trunk and, with it, what run-start left to say so.
  if (marker.merge === false) writeFileSync(join(dirname(file), NO_MERGE_FILE), '');
  rmSync(file);
  return { removed: true };
}

// ============ FAST STOP ============
//
// `/silkie:stop` writes STOP holding `now`; `/silkie:stop drain` writes it empty. A drain
// starts nothing new and lets items in flight finish. A fast stop also ends each item in flight
// at its next step boundary: the runner records how far the item got (the implementer's report,
// the confirmed findings, the fix round, a resolved conflict) in a checkpoint beside the slots,
// and leaves the item in progress over its slot's worktree. The next run's pick resumes the item
// in that slot, and the runner reads the checkpoint back to go on from that step.
export const STOP_NOW = 'now';
export const stopNow = (file) =>
  Boolean(file && existsSync(file) && readFileSync(file, 'utf8').trim() === STOP_NOW);

const CHECKPOINT_STEPS = new Set(['implement', 'review', 'fix', 'land']);
export const checkpointFile = (auto, id) => join(auto, 'checkpoints', `${id}.json`);
// Once read, a checkpoint is kept under this name: for a relay that has to be read again
// (--again), and, should that resume end before its next checkpoint (a run that dies), as the
// earlier report of the same start. It is never resumed from a second time: work after the step
// it names (a fixer's edits, a rebase) would be replayed over.
const usedCheckpointFile = (auto, id) => join(auto, 'checkpoints', `${id}.used.json`);

// JSON with every object's keys sorted, so the runner can sum the record it was relayed and
// compare it with the sum of the record on disk, whatever order the relay wrote the keys in.
// Moves a live checkpoint aside, naming who retired it: a run's nonce (resume-point, or the
// runner discarding one it could not confirm), or why (a pick starting the item afresh).
export function retireCheckpoint(auto, id, retiredBy) {
  const live = auto && checkpointFile(auto, id);
  if (!live || !existsSync(live)) return false;
  let body;
  try {
    body = JSON.parse(readFileSync(live, 'utf8'));
  } catch {
    body = { id, unreadable: true };
  }
  const used = usedCheckpointFile(auto, id);
  const partial = `${used}.partial`;
  writeFileSync(partial, `${JSON.stringify({ ...body, retiredBy }, null, 2)}\n`);
  renameSync(partial, used);
  rmSync(live);
  return true;
}

export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .filter((k) => value[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function cmdStopCheck(o) {
  const file = o['stop-file'];
  if (!file) throw new Error('--stop-file is required');
  return { ok: true, stop: existsSync(file), now: stopNow(file) };
}

// The item must be in progress in this slot on auto/integration: the record is only good for the
// work in that slot's worktree. And STOP must ask for a fast stop: the runner learnt of it
// through a relay, and a relay's slip must not stop an item (or, through it, the run).
function cmdCheckpoint(o, trailers, readStdin) {
  const spec = readSpec(readStdin, o, { redacted: false });
  if (!o.auto || !o.slot || !o['stop-file']) {
    throw new Error('--auto, --slot and --stop-file are required');
  }
  if (!stopNow(o['stop-file'])) {
    const drain = existsSync(o['stop-file']);
    return {
      ok: false,
      noFastStop: true,
      drain,
      problem: `${o['stop-file']} ${drain ? 'asks for a drain' : 'is not there'}, not a fast stop; no checkpoint written`,
    };
  }
  const { id, at, record } = spec;
  if (!id || !CHECKPOINT_STEPS.has(at) || !record || typeof record !== 'object') {
    throw new Error(
      `a checkpoint needs an id, a step (${[...CHECKPOINT_STEPS].join(', ')}) and a record`,
    );
  }
  const text = readQueueFile(o.repo);
  const item = parseQueue(text).find((i) => i.id === id);
  if (!item || item.status !== 'in-progress' || item.slot !== o.slot) {
    throw new Error(
      `${id} is not in progress in ${o.slot} on auto/integration (${item ? item.statusText : 'no such item'}); no checkpoint written`,
    );
  }
  const file = checkpointFile(o.auto, id);
  mkdirSync(dirname(file), { recursive: true });
  const body = {
    id,
    slot: o.slot,
    at,
    anchor: inProgressAnchor(o.repo, id),
    blockHash: blockHash(text, id),
    written: new Date().toISOString(),
    record,
  };
  const partial = `${file}.partial`;
  writeFileSync(partial, `${JSON.stringify(body, null, 2)}\n`);
  renameSync(partial, file);
  // The runner checks this against the record it sent: a relay's `ok` alone would let an item
  // stop with nothing on disk.
  return { ok: true, file, at, recordHash: specHash(canonicalJson(record)) };
}

// A resumed item's checkpoint, if a fast stop left one. `current` says whether it still
// describes the item: the same slot, the same start (its "in progress" commit) and the same
// entry. An entry the owner changed since (an Answer, a rescope) makes the step it names
// unsafe to resume at, so the runner continues the implementer instead, telling it what the
// earlier run reported. Reading it retires it (see usedCheckpointFile).
function cmdResumePoint(o) {
  if (!o.auto || !o.slot || !o.id)
    throw new Error('--auto, --slot and --id are required');
  const live = checkpointFile(o.auto, o.id);
  const used = usedCheckpointFile(o.auto, o.id);
  const file = existsSync(live) ? live : existsSync(used) ? used : null;
  if (!file) return { ok: true, found: false };
  let body;
  try {
    body = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    renameSync(file, used);
    return {
      ok: true,
      found: false,
      problem: `the checkpoint ${file} does not parse (${String(e.message || e).split('\n')[0]}); kept as ${used}`,
    };
  }
  // Retiring it records the run that did (--run-nonce), so that run can read it again when a
  // relay garbled the first answer. Any other run finds a resume from it that began and ended
  // before its next checkpoint: its report still holds for the same start, never its step.
  if (file === live) {
    retireCheckpoint(o.auto, o.id, o['run-nonce'] || null);
    body = { ...body, retiredBy: o['run-nonce'] || null };
  }
  const resumedOnce =
    file === used && (!o['run-nonce'] || body.retiredBy !== o['run-nonce']);
  const text = readQueueFile(o.repo);
  const stale = [];
  if (body.id !== o.id) stale.push(`it is ${body.id}'s`);
  if (body.slot !== o.slot) stale.push(`it was written in ${body.slot}`);
  const restarted = body.anchor !== inProgressAnchor(o.repo, o.id);
  if (restarted) stale.push('the item was started again since');
  if (body.blockHash !== blockHash(text, o.id)) {
    stale.push(`the item's entry in ${QUEUE_REL} changed since`);
  }
  // A retired report of an attempt since superseded is no one's to carry over.
  if (resumedOnce) {
    if (restarted) return { ok: true, found: false };
    stale.push('a run resumed from it already, and ended before it could record more');
  }
  const record = body.record || {};
  return {
    ok: true,
    found: true,
    at: body.at,
    current: !stale.length,
    ...(stale.length ? { why: stale.join('; ') } : {}),
    record,
    recordHash: specHash(canonicalJson(record)),
  };
}

// A checkpoint the runner could not confirm (its agent died, or its sum came back wrong) may be
// on disk all the same, for an item that went on: retired by this run, no later run resumes at
// its step, nor does a release or preflight take the item for a stopped one.
function cmdRetireCheckpoint(o) {
  if (!o.auto || !o.id || !o['run-nonce']) {
    throw new Error('--auto, --id and --run-nonce are required');
  }
  return { ok: true, retired: retireCheckpoint(o.auto, o.id, o['run-nonce']) };
}

function cmdRunEnd(o) {
  const file = o['run-file'];
  if (!file) throw new Error('--run-file is required');
  return {
    ok: true,
    ...removeOwnMarker(file, { nonce: o['run-nonce'], token: o['launch-token'] }),
  };
}

function cmdFinish(o, trailers) {
  const { repo } = o;
  const project = o['project-checkout'];
  const items = parseQueue(readQueueFile(repo));
  // A done item's wip branch goes once the landed commit its status names is on the
  // integration branch or the trunk: that landing ran the full verify, so the parked copy
  // holds nothing it needs. A status naming no such commit leaves the branch listed for a
  // person to check.
  const landedSha = new Map();
  for (const i of items) {
    if (!UNBLOCKS.has(i.status)) continue;
    const sha = /^done(?:-partial)?\s+([0-9a-f]{7,40})\b/.exec(i.statusText)?.[1] ?? null;
    landedSha.set(i.id, sha);
  }
  const staleWip = [];
  const deletedWip = [];
  for (const branch of lines(
    git(repo, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/wip/']),
  )) {
    const id = branch.replace(/^wip\//, '').replace(/-\d+$/, '');
    if (!landedSha.has(id)) continue;
    const sha = landedSha.get(id);
    const landed =
      sha &&
      tryGit(repo, ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`]).ok &&
      (isAncestor(repo, sha, 'HEAD') || isAncestor(repo, sha, TRUNK));
    if (landed && tryGit(repo, ['branch', '-D', branch]).ok) deletedWip.push(branch);
    else staleWip.push(branch);
  }

  // Nick's commits on the trunk since the last pick. Queue answers merge here so it can still
  // fast-forward; anything else is his to merge and verify.
  let ffPossible = true;
  let ffProblem = '';
  let mergedTrunk = false;
  let trunkConflict = null;
  if (!isAncestor(repo, TRUNK, 'HEAD')) {
    const base = git(repo, ['merge-base', TRUNK, 'HEAD']);
    const fromTrunk = affectsVerify(
      lines(git(repo, ['diff', '--name-only', base, TRUNK, '--'])),
    );
    if (fromTrunk.length) {
      ffPossible = false;
      ffProblem = `${TRUNK} has commits auto/integration lacks (${fromTrunk.slice(0, 5).join(', ')}): merge, then run verify`;
    } else {
      assertClean(repo, 'auto/integration');
      const merge = mergeTrunk(repo, trailers);
      if (merge.ok) {
        mergedTrunk = true;
      } else {
        ffPossible = false;
        // A conflict; or no conflict at all, and something else stopped the merge.
        ffProblem =
          merge.conflict.files.length && !merge.failed
            ? `${TRUNK}'s plan edits conflict with auto/integration: ${merge.conflict.files.join(', ')}`
            : `${merge.problem}${merge.failed ? ` (the engine could not complete the merge: ${merge.failed})` : ''}`;
        trunkConflict = merge.conflict;
      }
    }
  }
  // The trunk fast-forwards only to a tree that verify has seen.
  if (ffPossible) {
    const { lastLanded, files: unverified } = unverifiedSince(repo, TRUNK, 'HEAD');
    if (unverified.length) {
      ffPossible = false;
      ffProblem = `auto/integration has changes no verify has run on since ${lastLanded ? lastLanded.short : TRUNK}, merged from ${TRUNK} at a pick (${unverified.slice(0, 5).join(', ')}): merge, then run verify`;
    }
  }
  const from = git(repo, ['rev-parse', '--short', TRUNK]);
  const to = git(repo, ['rev-parse', '--short', 'HEAD']);
  const changed =
    from === to ? [] : lines(git(repo, ['diff', '--name-only', TRUNK, 'HEAD', '--']));
  const runnerChanged = changed.filter(
    (f) =>
      f.startsWith('.claude/queue/') ||
      f.startsWith('.claude/workflows/') ||
      f.startsWith('.claude/agents/'),
  );

  let merged = false;
  let mergeProblem = '';
  if (o.merge && from !== to) {
    if (!ffPossible) {
      mergeProblem = ffProblem;
    } else if (tryGit(project, ['symbolic-ref', '--short', 'HEAD']).out !== TRUNK) {
      mergeProblem = `${project} is not on ${TRUNK}`;
    } else if ((mergeProblem = trunkGuards(repo, TRUNK, repo))) {
      // the owner reads why in the run's merge steps
    } else {
      // git refuses on its own when the fast-forward would overwrite an uncommitted file.
      const ff = tryGit(project, ['merge', '--ff-only', INTEGRATION_BRANCH]);
      if (ff.ok) merged = true;
      else mergeProblem = ff.err.split('\n').slice(0, 6).join(' ');
    }
  }
  // Last: the run is over once its marker goes, and plan's watch then says so.
  const runFile = o['run-file'];
  const marker = runFile
    ? removeOwnMarker(runFile, { nonce: o['run-nonce'], token: o['launch-token'] })
    : { removed: false };
  const runRemoved = marker.removed;
  // The stop request goes with the run, after everything above that can throw: a finish that
  // fails leaves it for the next preflight to report as stale (the run itself then ends
  // abnormally, and is not followed).
  let stopRemoved = false;
  if (o['stop-file'] && existsSync(o['stop-file'])) {
    rmSync(o['stop-file']);
    stopRemoved = true;
  }
  return {
    ok: true,
    merged,
    mergeProblem,
    ffPossible,
    ffProblem,
    mergedTrunkPlanEdits: mergedTrunk,
    from,
    to,
    upToDate: from === to,
    postMerge: from === to ? [] : postMergeSteps(changed),
    runnerChanged,
    staleWip,
    deletedWip,
    counts: countStatuses(items),
    stopRemoved,
    runRemoved,
    // The marker is there and is not this run's to remove, by the name it gave.
    ...(marker.kept ? { runKept: marker.kept } : {}),
    ...(trunkConflict ? { trunkConflict } : {}),
  };
}

// prepare-land runs this after the rebase and before the full verify, when the project names a
// generated file that a landing must carry current (config `refresh`; P2P's production
// fingerprint, which nothing earlier regenerated: A201a2, A143b and A72d parked on a stale copy).
// The command runs from the file's `cwd`; a changed copy is folded into the item commit, and a
// land hook on that file reports what the change means, as at every landing.
const REFRESH_TIMEOUT_MS = 300_000;

function cmdRefresh(o) {
  const { branch, id } = o;
  const slotDir = o['slot-dir'];
  if (!slotDir || !branch || !id)
    throw new Error('--slot-dir, --branch and --id are required');
  if (!REFRESH)
    return { ok: true, refreshed: false, skipped: 'the project names no refresh' };
  slotOnBranch(slotDir, branch);
  const [head] = commitsIn(slotDir, 'HEAD^!');
  if (!head || !itemMarker(id).test(head.body)) {
    return {
      ok: false,
      problem: `HEAD is not the "Queue item ${id}." commit: commit and rebase the item first`,
    };
  }
  const cwd = join(slotDir, REFRESH.cwd || '.');
  if (!existsSync(cwd)) {
    return { ok: true, refreshed: false, skipped: `no ${REFRESH.cwd} in this checkout` };
  }
  const command = o.command || REFRESH.command;
  const restore = () => {
    for (const l of lines(git(slotDir, ['status', '--porcelain']))) {
      const file = l.slice(3);
      if (l.startsWith('??'))
        rmSync(`${slotDir}/${file}`, { recursive: true, force: true });
      else tryGit(slotDir, ['checkout', '--', file]);
    }
  };
  const before = showFile(slotDir, 'HEAD', REFRESH.file);
  try {
    execFileSync('sh', ['-c', command], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: REFRESH_TIMEOUT_MS,
    });
  } catch (e) {
    restore();
    const why = String(e.stderr || e.message || e)
      .trim()
      .split('\n')
      .slice(-1)[0];
    return { ok: false, problem: `the refresh command failed: ${why}` };
  }
  const changed = lines(git(slotDir, ['status', '--porcelain'])).map((l) => l.slice(3));
  const others = changed.filter((f) => f !== REFRESH.file);
  if (others.length) {
    restore();
    return {
      ok: false,
      problem: `the refresh command changed files besides ${REFRESH.file}: ${others.slice(0, 5).join(', ')}`,
    };
  }
  if (!changed.length) return { ok: true, refreshed: false };
  const after = readFileSync(`${slotDir}/${REFRESH.file}`, 'utf8');
  const notes = LAND_HOOKS.filter((h) => h.file === REFRESH.file)
    .map((h) => h.onLand(before, after))
    .filter(Boolean)
    .flatMap((n) => n.ownerLines || []);
  git(slotDir, ['add', '--', REFRESH.file]);
  git(slotDir, ['commit', '-q', '--amend', '--no-edit', '--no-verify']);
  return { ok: true, refreshed: true, ...(notes.length ? { landNotes: notes } : {}) };
}

// The time of each landing commit, found by the short sha a done status names.
function landingTimes(repo) {
  const byPrefix = new Map();
  for (const line of lines(git(repo, ['log', '--format=%H %ct', 'HEAD']))) {
    const [sha, time] = line.split(' ');
    const key = sha.slice(0, 4);
    byPrefix.set(key, [...(byPrefix.get(key) || []), { sha, time: Number(time) }]);
  }
  return (id, statusText) => {
    const m = LANDED_SHA.exec(statusText);
    if (!m) return null;
    const short = m[1].toLowerCase();
    const hit = (byPrefix.get(short.slice(0, 4)) || []).find((c) =>
      c.sha.startsWith(short),
    );
    return hit ? hit.time : null;
  };
}

const statusesOf = (text) =>
  parseQueue(text)
    .map((i) => `${i.id} ${i.lane} ${i.statusText}`)
    .join('\n');

// Moves landed entries out of the trunk's queue (archivePlan says which), between runs only: with
// nothing in progress and auto/integration already taken into the trunk, the run's next merge of
// the trunk changes the queue on one side alone. An attended queue has no run to merge with: its
// entries move on the branch it is on, uncommitted, each once its item's commit is in that
// branch's history (`stage --id` reads an uncommitted item's Before from its entry).
function cmdArchive(o, trailers) {
  const repo = o.repo;
  const afterDays =
    o['older-than'] !== undefined ? Number(o['older-than']) : ARCHIVE_AFTER_DAYS;
  if (afterDays === false) return { ok: true, off: true, moved: [] };
  if (!Number.isFinite(afterDays) || afterDays < 0) {
    throw new Error('--older-than is a number of days, 0 or more');
  }
  if (!ATTENDED) {
    const branch = tryGit(repo, ['symbolic-ref', '--short', 'HEAD']);
    if (!branch.ok || branch.out !== TRUNK) {
      throw new Error(
        `archive runs on ${TRUNK}, and the checkout is on ${branch.out || 'a detached HEAD'}`,
      );
    }
    const dirty = git(repo, ['status', '--porcelain', '--', QUEUE_REL, ARCHIVE_DIR]);
    if (dirty)
      throw new Error(
        `uncommitted changes to the queue or its archive: ${lines(dirty).join(', ')}`,
      );
  }
  const text = readQueueFile(repo);
  // Stubbing works by id: a ready item that reuses a landed one's id would lose its plan to the
  // archive (A54, 2026-10-29, was such a pair).
  const dupes = duplicateIds(parseQueue(text));
  if (dupes.length) {
    throw new Error(
      `two items share an id in ${QUEUE_REL}: ${dupes.join(', ')}; renumber one first`,
    );
  }
  if (!ATTENDED) {
    const integration = tryGit(repo, ['show', `${INTEGRATION_BRANCH}:${QUEUE_REL}`]);
    const busy = [
      ...parseQueue(text),
      ...(integration.ok ? parseQueue(integration.out) : []),
    ]
      .filter((i) => i.status === 'in-progress')
      .map((i) => i.id);
    if (busy.length) {
      throw new Error(
        `${[...new Set(busy)].join(', ')} in progress: archive between runs`,
      );
    }
    if (
      tryGit(repo, ['rev-parse', '-q', '--verify', INTEGRATION_BRANCH]).ok &&
      !isAncestor(repo, INTEGRATION_BRANCH, 'HEAD')
    ) {
      throw new Error(
        `${INTEGRATION_BRANCH} has commits ${TRUNK} hasn't taken; take them first (the launch preflight does)`,
      );
    }
  }
  const now = o.now !== undefined ? Number(o.now) : Math.floor(Date.now() / 1000);
  const plan = archivePlan(text, {
    now,
    afterDays,
    landedAt: landingTimes(repo),
    committedOnly: ATTENDED,
  });
  const file = archiveFileFor(now);
  const bytesBefore = Buffer.byteLength(text);
  const result = { ok: true, file, moved: plan.move, young: plan.young, bytesBefore };
  if (!plan.move.length) return { ...result, bytesAfter: bytesBefore };
  const { text: after, entries } = stubEntries(text, plan.move, file);
  // The stubs exist so that nothing reading statuses can tell the difference.
  if (statusesOf(after) !== statusesOf(text)) {
    throw new Error(
      'archiving would change a status the queue reports; nothing was moved',
    );
  }
  result.bytesAfter = Buffer.byteLength(after);
  if (o['dry-run']) return { ...result, dryRun: true };
  const path = join(repo, file);
  mkdirSync(dirname(path), { recursive: true });
  const month = file.match(/QUEUE-(\d{4}-\d{2})\.md$/)[1];
  const archivedBefore = existsSync(path) ? readText(path) : null;
  const archivedText = addToArchive(archivedBefore, entries, month);
  const lost = entries.filter((e) => !archivedText.includes(e.block.join('\n')));
  if (lost.length) {
    throw new Error(
      `${lost.map((e) => e.id).join(', ')} would not reach the archive file; nothing was moved`,
    );
  }
  if (ATTENDED) {
    writeFileSync(path, archivedText);
    writeQueueFile(repo, after);
    return result;
  }
  try {
    writeFileSync(path, archivedText);
    writeQueueFile(repo, after);
    git(repo, ['add', '--', QUEUE_REL, file]);
    git(repo, [
      'commit',
      '-m',
      `queue: archive ${plan.move.length} landed entries to ${file}`,
      '-m',
      [...trailers, RUNNER_TRAILER].join('\n'),
      // By pathspec: a file the owner staged elsewhere stays out of a commit marked the runner's.
      '--',
      QUEUE_REL,
      file,
    ]);
  } catch (e) {
    // A commit hook that refuses (fan-platform's leak scan has refused queue commits) must not
    // leave the trunk's queue rewritten and uncommitted: the next launch would stop on it.
    tryGit(repo, ['reset', '-q', '--', QUEUE_REL, file]);
    writeQueueFile(repo, text);
    if (archivedBefore === null) rmSync(path, { force: true });
    else writeFileSync(path, archivedBefore);
    throw new Error(
      `the archive commit failed, and the queue is as it was: ${String(e.stderr || e.message).trim()}`,
    );
  }
  return { ...result, commit: git(repo, ['rev-parse', '--short', 'HEAD']) };
}

const COMMANDS = {
  archive: cmdArchive,
  read: cmdRead,
  entry: cmdEntry,
  pick: cmdPick,
  apply: cmdApply,
  park: cmdPark,
  rebase: cmdRebase,
  verify: cmdVerify,
  land: cmdLand,
  'plan-changes': cmdPlanChanges,
  finish: cmdFinish,
  'run-start': cmdRunStart,
  'run-end': cmdRunEnd,
  'stop-check': cmdStopCheck,
  checkpoint: cmdCheckpoint,
  'resume-point': cmdResumePoint,
  'retire-checkpoint': cmdRetireCheckpoint,
  'next-id': cmdNextId,
  refresh: cmdRefresh,
  write: cmdWrite,
  snapshot: cmdSnapshot,
  stage: cmdStage,
  'item-commits': cmdItemCommits,
};
// What may run when the project's commits are its owner's: nothing that commits or moves a ref.
// An attended archive commits nothing, and commits other than silkie's need run: 'attended'.
const OWNER_SAFE = new Set(['read', 'entry', 'next-id', 'write', 'snapshot', 'archive']);
// And with commits: 'items', the two an item's commit and the handoff's squash need.
const ITEM_COMMIT_SAFE = new Set([...OWNER_SAFE, 'stage', 'item-commits']);
const REPEATED = new Set(['trailer', 'var']);
const BOOLEAN = new Set([
  'merge',
  'resume',
  'keep-conflict',
  'deploy-check',
  'dry-run',
  'again',
]);

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const o = { trailer: [], var: [] };
  for (let n = 0; n < rest.length; n++) {
    const flag = /^--([\w-]+)$/.exec(rest[n]);
    if (!flag) throw new Error(`unexpected argument: ${rest[n]}`);
    const name = flag[1];
    if (BOOLEAN.has(name)) {
      o[name] = true;
      continue;
    }
    const value = rest[++n];
    if (value === undefined) throw new Error(`--${name} needs a value`);
    if (REPEATED.has(name)) o[name].push(value);
    else o[name] = value;
  }
  return { command, o };
}

export function run(argv, readStdin = () => '') {
  try {
    const { command, o } = parseArgs(argv);
    const fn = COMMANDS[command];
    if (!fn)
      throw new Error(
        `unknown command "${command}"; one of ${Object.keys(COMMANDS).join(', ')}`,
      );
    if (!o.repo) throw new Error('--repo is required');
    if (OWNER_COMMITS && !OWNER_SAFE.has(command)) {
      throw new Error(
        `${command} writes to git, and this project's commits are its owner's (config commits: 'owner')`,
      );
    }
    if (ITEMS_COMMIT && !ITEM_COMMIT_SAFE.has(command)) {
      throw new Error(
        `${command} is the runner's, and this project's commits are its items' alone (config commits: 'items')`,
      );
    }
    const trailers = TRAILER_KEYS ? keepTrailers(o.trailer, TRAILER_KEYS) : o.trailer;
    return fn(o, trailers, readStdin);
  } catch (e) {
    return {
      ok: false,
      ...(e.specMismatch ? { specMismatch: true } : {}),
      ...(e.staleLaunch ? { staleLaunch: true } : {}),
      problem: String(e.message || e).trim(),
    };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  let result;
  try {
    const { command, o } = parseArgs(argv);
    if (!o.repo) throw new Error('--repo is required');
    // The config comes from the owner's checkout (--project), the one `config` read for the
    // runner, never from auto/integration or a slot: those hold the committed copy as of their
    // last merge, so the tool and the runner would read different lanes, and an item that lands
    // a config change would change the tool mid-run.
    const config = await loadConfig(o.project || o.repo);
    // Configured here for `config` too, so a bad pattern or land hook stops /run before Setup.
    configure(config, await loadHooks(config));
    result =
      command === 'config'
        ? { ok: true, config: { ...config, tool: fileURLToPath(import.meta.url) } }
        : run(argv, () => readFileSync(0, 'utf8'));
  } catch (e) {
    result = { ok: false, problem: String(e.message || e).trim() };
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.exitCode = result.ok && result.passed !== false ? 0 : 1;
}
