// The runner's test harness: the real queue-run.js with stub agents. Each stub answers from a
// fake world whose queue is edited by queue-tool.mjs's own functions, so scheduling, draining and
// the failure paths are exercised without spending a token. What the stubs can't show is whether
// a model follows the prompts; that is what a live maxItems: 1 run is for.
//
// createHarness({ project, queue }) gives a suite its makeWorld and runWith for one project
// config and one starting queue. queue-tool must already be configured for that project.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  applySpec,
  assignSlots,
  blockHash,
  canonicalJson,
  countStatuses,
  parseQueue,
  setField,
  specHash,
} from '../engine/queue-tool.mjs';

const SOURCE = fileURLToPath(new URL('../engine/queue-run.js', import.meta.url));
export const source = readFileSync(SOURCE, 'utf8').replace(
  'export const meta',
  'const meta',
);
const AsyncFunction = (async () => {}).constructor;
// The runner's text as the workflow runtime runs it. `text` may be a launch's own copy
// (launch.mjs launchScript), whose arguments are in it.
export const compile = (text) =>
  new AsyncFunction(
    'agent',
    'parallel',
    'pipeline',
    'phase',
    'log',
    'args',
    'budget',
    text.replace('export const meta', 'const meta'),
  );
const script = compile(source);

// The workflow runtime's semantics: parallel is a barrier whose failed thunks become null;
// pipeline runs each item through every stage with no barrier, and a throwing stage drops the
// item to null.
export const parallel = (thunks) =>
  Promise.all(
    thunks.map((t) =>
      Promise.resolve()
        .then(t)
        .catch(() => null),
    ),
  );
export const pipeline = (items, ...stages) =>
  Promise.all(
    items.map(async (item, n) => {
      let value = item;
      for (const stage of stages) {
        try {
          value = await stage(value, item, n);
        } catch {
          return null;
        }
      }
      return value;
    }),
  );

export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const flag = (prompt, name) => {
  const m = new RegExp(`--${name} '([^']*)'`).exec(prompt);
  return m ? m[1] : undefined;
};
export const list = (v) => (v ? v.split(',').filter(Boolean) : []);
export const specIn = (prompt) => {
  const m = /<<'QUEUE_SPEC'\n(.*)\nQUEUE_SPEC/s.exec(prompt);
  assert.ok(m, 'the prompt carries a spec heredoc');
  return JSON.parse(m[1]);
};
export const doneImpl = (id) => ({
  status: 'done',
  summary: `did ${id}`,
  questions: [],
  decisionsMade: [],
  forOwner: [],
  unmetCriteria: [],
  followUps: [],
  touchedUi: false,
  userFacing: false,
  verifyPassed: true,
  commitMessage: `Do ${id}`,
});

export function createHarness({ project, queue, run = script }) {
  function makeWorld(options = {}) {
    const world = {
      text: queue,
      stop: false,
      events: [],
      prompts: {},
      active: 0,
      maxActive: 0,
      landAttempts: {},
      durations: {},
      implement: {},
      review: {},
      land: {},
      park: {},
      pickResults: [],
      prep: {},
      labelDelay: {},
      plans: {}, // id → the planner's answers, round by round
      checks: {}, // id → the readiness check's answers, round by round
      planWrite: {}, // id → a scripted result for the plan write
      opts: {}, // label → the options the agent was started with
      dies: {}, // label → how many times that agent dies before it answers
      resolve: {}, // id → the conflict resolver's answer
      verdicts: {}, // verify label → a scripted verdict (or batch answer)
      gates: {}, // gate label → a scripted gate answer
      fixes: {}, // fix label → a scripted fixer report
      prepAttempts: {},
      // A fast stop: when stopNow, picks say so and every stop-check reads it. stopAfter
      // (label → true) turns it on once that agent has answered, mid-run.
      stopNow: false,
      stopAfter: {},
      checkpoints: {}, // id → the checkpoint the tool would hold (as queue-tool writes it)
      resumePoints: {}, // id → scripted resume-point answers, in turn
      ...options,
    };
    world.calls = [];
    const record = (label, prompt, opts) => {
      world.calls.push({ label, prompt, opts });
      world.prompts[label] = prompt;
      world.opts[label] = opts;
      world.events.push(label);
    };

    async function pick(prompt) {
      const scripted = world.pickResults.shift();
      if (scripted !== undefined) return scripted;
      if (world.stop || world.stopNow) {
        return {
          ok: true,
          stop: true,
          ...(world.stopNow ? { stopNow: true } : {}),
          assignments: [],
          assigned: 0,
        };
      }
      const max = flag(prompt, 'max');
      const planLanes = flag(prompt, 'plan-lanes');
      const plan = assignSlots(parseQueue(world.text), {
        slots: list(flag(prompt, 'slots')),
        planSlots: list(flag(prompt, 'plan-slots')),
        ...(planLanes ? { planLanes: list(planLanes) } : {}),
        busy: list(flag(prompt, 'busy')),
        exclude: list(flag(prompt, 'exclude')),
        max: max === undefined ? Infinity : Number(max),
      });
      for (const a of plan.assignments.filter((x) => x.plan)) {
        a.blockHash = blockHash(world.text, a.id);
      }
      for (const a of plan.assignments.filter((x) => !x.resumed && !x.plan)) {
        world.text = setField(
          world.text,
          a.id,
          'Status',
          `in-progress (${a.slot})${a.landRetry ? ' landing again' : a.fixRetry ? ' fixing again' : ''}`,
        );
      }
      world.events.push(
        `assigned:${plan.assignments.map((a) => `${a.slot}=${a.id}`).join(',')}`,
      );
      const assigned = plan.assignments.length;
      // The deploy login check, when the runner asks for it and a build is picked: scripted
      // answers in order (world.deployChecks), else the world's deployReady.
      const checked =
        / --deploy-check( |$)/m.test(prompt) && plan.assignments.some((a) => !a.plan);
      const deployReady = checked
        ? world.deployChecks && world.deployChecks.length
          ? world.deployChecks.shift()
          : (world.deployReady ?? false)
        : undefined;
      // What the relay agent copies back can differ from what the tool printed.
      if (world.relay) plan.assignments = plan.assignments.map(world.relay);
      if (world.relayList) plan.assignments = world.relayList(plan.assignments);
      return {
        ok: true,
        stop: false,
        ...plan,
        assigned,
        reconciled: [],
        dirtySlots: [],
        uncommittedPlanFiles: [],
        ...(deployReady === undefined ? {} : { deployReady }),
      };
    }

    world.agent = async (prompt, opts = {}) => {
      const label = opts.label || '';
      const answer = await answerFor(prompt, opts, label);
      if (world.stopAfter[label]) world.stopNow = true;
      return answer;
    };
    const answerFor = async (prompt, opts, label) => {
      const [kind, id] = label.split(':');
      record(label, prompt, opts);
      await delay(world.labelDelay[label] ?? 1);
      if (world.dies[label] > 0) {
        world.dies[label]--;
        return null;
      }
      // The tool refusing a spec the agent changed in copying it (world.miscopies: label → times).
      const sent = label.replace(/:retry$/, '');
      if (world.miscopies && world.miscopies[sent] > 0) {
        world.miscopies[sent]--;
        return {
          ok: false,
          specMismatch: true,
          problem: 'spec-mismatch: the spec arrived as 12812 characters',
        };
      }
      switch (kind) {
        case 'preflight':
          return { ok: true, uncommittedPlanFiles: world.planEdits || [] };
        case 'probe':
          if (id === 'relay') return { relayed: world.relayed ?? '' };
          if (id !== 'tool-runner') return 'ok';
          return 'toolProbe' in world
            ? world.toolProbe
            : { ok: true, probe: 'queue-tool-probe', run: 'run-n1' };
        case 'run-start':
          return 'runStart' in world
            ? world.runStart
            : { ok: true, probe: 'queue-tool-probe', run: 'run-n2' };
        case 'run-end':
          return world.runEnd || { ok: true, removed: true };
        case 'setup':
          return {
            ok: true,
            problems: [],
            repaired: world.repaired || [],
            simulators: world.simulators ?? [],
            avds: world.avds ?? [],
            deployReady: world.deployReady ?? false,
          };
        case 'pick':
          return pick(prompt);
        case 'stop-check':
          if (world.stopCheckSays) return world.stopCheckSays;
          return { ok: true, stop: world.stopNow || world.stop, now: world.stopNow };
        case 'checkpoint': {
          const spec = specIn(prompt);
          if (world.checkpointFails) return { ok: false, problem: world.checkpointFails };
          // The tool reads STOP itself, whatever the stop-check's relay said.
          if (!world.stopNow) {
            return {
              ok: false,
              noFastStop: true,
              drain: world.stop,
              problem: 'not a fast stop',
            };
          }
          world.checkpoints[spec.id] = { ...spec, slot: flag(prompt, 'slot') };
          world.events.push(`checkpoint:${spec.id}:${spec.at}`);
          return {
            ok: true,
            file: `/auto/checkpoints/${spec.id}.json`,
            at: spec.at,
            recordHash: specHash(canonicalJson(spec.record)),
            ...world.checkpointRelay,
          };
        }
        case 'retire-checkpoint':
          world.events.push(`retired:${id}`);
          delete world.checkpoints[id];
          return { ok: true, retired: true };
        case 'resume-point': {
          // The tool tells the run that retired a checkpoint from any later one by this.
          assert.match(
            prompt,
            /--run-nonce '[^']+'/,
            'resume-point is told which run reads',
          );
          const scripted = world.resumePoints[id];
          if (scripted && scripted.length) return scripted.shift();
          const cp = world.checkpoints[id];
          if (!cp) return { ok: true, found: false };
          delete world.checkpoints[id];
          return {
            ok: true,
            found: true,
            at: cp.at,
            current: cp.current ?? true,
            ...(cp.why ? { why: cp.why } : {}),
            record: cp.record,
            recordHash: specHash(canonicalJson(cp.record)),
          };
        }
        case 'implement': {
          world.active++;
          world.maxActive = Math.max(world.maxActive, world.active);
          world.events.push(`start:${id}`);
          if (world.onStart) world.onStart(id, world);
          await delay(world.durations[id] ?? 10);
          world.active--;
          return id in world.implement ? world.implement[id] : doneImpl(id);
        }
        case 'review':
          if (world.reviewBy && label.replace(/:retry$/, '') in world.reviewBy) {
            return world.reviewBy[label.replace(/:retry$/, '')];
          }
          return id in world.review
            ? world.review[id]
            : { issues: [], summary: '', confidence: 'ship-it' };
        case 'verify': {
          const key = label.replace(/:retry$/, '');
          if (key in world.verdicts) return world.verdicts[key];
          const real = { real: true, reasoning: 'shown', fixIsSound: true };
          if (!opts.schema.properties.verdicts) return real;
          return {
            verdicts: [...prompt.matchAll(/^CLAIM (\d+)$/gm)].map((m) => ({
              n: Number(m[1]),
              ...real,
            })),
          };
        }
        case 'resolve':
          world.events.push(`resolved:${id}`);
          return {
            resolved: true,
            originalCommit: 'c'.repeat(40),
            files: ['a.ts'],
            how: ['kept both routes'],
            verifyPassed: true,
            ...world.resolve[id],
          };
        case 'fix':
          if (world.fixes && label in world.fixes) return world.fixes[label];
          return (
            world.fix || {
              preFixTree: 'f'.repeat(40),
              fixed: ['it'],
              skipped: [],
              verifyPassed: true,
            }
          );
        case 'gate':
          if (label.includes(':conflict') && world.conflictGate)
            return world.conflictGate;
          if (world.gates && label.replace(/:retry$/, '') in world.gates)
            return world.gates[label.replace(/:retry$/, '')];
          return {
            issues: [],
            summary: '',
            confidence: 'ship-it',
            verifyPassed: world.gateVerify ?? true,
          };
        case 'prepare-land': {
          world.preparing = (world.preparing || 0) + 1;
          world.maxPreparing = Math.max(world.maxPreparing || 0, world.preparing);
          await delay(world.prepDelay ?? 0);
          world.preparing--;
          // An array scripts the attempts in turn; an object answers every attempt.
          const n = (world.prepAttempts[id] = (world.prepAttempts[id] || 0) + 1);
          const scripted = world.prep[id];
          return {
            ready: true,
            planChanged: false,
            verifiedAt: 'a'.repeat(40),
            planCommitsJudged: [],
            verifyRan: true,
            verifyPassed: true,
            ...(Array.isArray(scripted) ? scripted[n - 1] : scripted),
          };
        }
        case 'land': {
          const spec = specIn(prompt);
          const attempt = (world.landAttempts[id] = (world.landAttempts[id] || 0) + 1);
          assert.match(
            prompt,
            /--verified-at 'a{40}'/,
            'land is told where the slot was verified',
          );
          const scripted = (world.land[id] || [])[attempt - 1];
          if (scripted && scripted.queueProblem) {
            world.events.push(`landed:${id}`); // in git, with the status edit lost
            return { ok: true, landed: true, sha: `sha-${id}`, ...scripted };
          }
          if (scripted) return { ok: true, landed: false, ...scripted };
          world.text = applySpec(world.text, spec, { sha: `sha-${id}` }).text;
          world.events.push(`landed:${id}`);
          return {
            ok: true,
            landed: true,
            sha: `sha-${id}`,
            added: [],
            itemCommitMarked: true,
          };
        }
        case 'park': {
          const spec = specIn(prompt);
          assert.match(prompt, /queue-tool\.mjs' park /, 'parking is one tool command');
          if (world.park[id] === 'queue-fails') {
            return { ok: false, saved: `wip/${id}`, problem: 'git commit failed' };
          }
          world.text = applySpec(world.text, spec, { wip: `wip/${id}` }).text;
          world.events.push(`parked:${id}`);
          return { ok: true, saved: `wip/${id}`, commit: 'q1' };
        }
        case 'plan': {
          const round = label.endsWith(':r2') ? 1 : 0;
          return (world.plans[id] || [])[round] ?? null;
        }
        case 'plan-check': {
          const round = label.endsWith(':r2') ? 1 : 0;
          return (world.checks[id] || [])[round] ?? null;
        }
        case 'record-plan': {
          const spec = specIn(prompt);
          if (world.planWrite[id] === 'dies') return null;
          if (world.planWrite[id]) return world.planWrite[id];
          try {
            world.text = applySpec(world.text, spec).text;
          } catch (e) {
            if (e.stale) return { ok: false, stale: true, problem: e.message };
            throw e;
          }
          world.events.push(`recorded-plan:${id}`);
          return { ok: true, commit: 'p1', added: [] };
        }
        case 'wrap-up':
          return {
            removed: [],
            committed: '',
            finish: {
              ok: true,
              merged: false,
              mergeProblem: '',
              ffPossible: true,
              ffProblem: '',
              from: 'aaaaaaa',
              to: 'bbbbbbb',
              upToDate: false,
              postMerge: ['npm run verify'],
              runnerChanged: [],
              staleWip: [],
              deletedWip: [],
              counts: countStatuses(parseQueue(world.text)),
              stopRemoved: false,
              runRemoved: true,
              ...world.finishExtra,
            },
          };
        default:
          throw new Error(`no stub for agent "${label}"`);
      }
    };
    return world;
  }

  async function runWith(world, args = {}) {
    const logs = [];
    const result = await run(
      (prompt, opts) => world.agent(prompt, opts),
      parallel,
      pipeline,
      () => {},
      (m) => logs.push(m),
      // `null`: the launch's own copy of the runner holds its arguments, and takes none.
      args === null
        ? undefined
        : {
            commitTrailer: 'Co-Authored-By: Test <t@example.com>',
            project,
            ...args,
          },
      { total: null, spent: () => 0, remaining: () => Infinity },
    );
    return {
      result,
      logs,
      queue: Object.fromEntries(parseQueue(world.text).map((i) => [i.id, i])),
    };
  }

  return { makeWorld, runWith };
}

export const at = (world, event) => {
  const n = world.events.indexOf(event);
  assert.notEqual(n, -1, `${event} never happened: ${world.events.join(' ')}`);
  return n;
};
