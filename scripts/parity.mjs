#!/usr/bin/env node
// Holds the configured runner to the copy extracted from P2P: runs queue-run.test.mjs on each,
// recording every agent call (label, prompt, options), and fails on any call that differs, or
// that one run made and the other didn't. Under P2P's config the two must send the same words,
// so P2P's switch to the engine (PLAN.md phase 3) changes nothing an agent sees, except what
// test/parity/allowed.mjs lists as deliberate.
//
//   node scripts/parity.mjs [--keep]   (--keep leaves the recordings in the scratch directory)
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { normalize } from '../test/parity/allowed.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const baseline = join(root, 'test/parity/queue-run.baseline.js');
const dir = mkdtempSync(join(tmpdir(), 'queue-parity-'));

function record(name, env) {
  const file = join(dir, `${name}.json`);
  const run = spawnSync(
    process.execPath,
    ['--test', '--test-concurrency=1', 'engine/queue-run.test.mjs'],
    {
      cwd: root,
      env: { ...process.env, ...env, QUEUE_RUN_RECORD: file },
      encoding: 'utf8',
    },
  );
  // The baseline's run is for its recording; this copy's must also pass.
  const failed = /^ℹ fail (\d+)/m.exec(run.stdout);
  return {
    runs: JSON.parse(readFileSync(file, 'utf8')),
    fail: failed ? Number(failed[1]) : -1,
  };
}

const old = record('baseline', { QUEUE_RUN_SOURCE: baseline });
const now = record(
  'configured',
  process.argv.includes('--self') ? { QUEUE_RUN_SOURCE: baseline } : {},
);

// The label leads the key, so the options are compared without their own copy of it.
const optsOf = (c) => {
  const { label, ...rest } = normalize(c).opts || {};
  return rest;
};
const key = (c) =>
  `${c.label}\u0000${JSON.stringify(optsOf(c))}\u0000${normalize(c).prompt}`;
const firstDiff = (a, b) => {
  const x = a.split('\n');
  const y = b.split('\n');
  const n = x.findIndex((line, i) => line !== y[i]);
  const at = n === -1 ? x.length : n;
  return `line ${at + 1}:\n  baseline:   ${x[at] ?? '(end)'}\n  configured: ${y[at] ?? '(end)'}`;
};

// Runs pair up by the test line that started them, then by order within that line.
const byLine = (runs) => {
  const seen = {};
  return Object.fromEntries(
    runs.map((run) => {
      seen[run.at] = (seen[run.at] || 0) + 1;
      return [`${run.at}#${seen[run.at]}`, run];
    }),
  );
};
const oldRuns = byLine(old.runs);
const nowRuns = byLine(now.runs);
const problems = [];
let calls = 0;
// A run that passes its own project config tests the config itself, which the extracted copy
// can't take; every other run must exist on both sides.
const comparable = (run) => !run.ownProject;
for (const r of new Set([...Object.keys(oldRuns), ...Object.keys(nowRuns)])) {
  // A run only the configured suite reaches is a test the extracted copy fails before it (one
  // that passes a config). One only the baseline reaches is coverage the change lost.
  if (!nowRuns[r]) {
    if (comparable(oldRuns[r])) problems.push(`run at line ${r}: only in baseline`);
    continue;
  }
  if (!oldRuns[r] || !comparable(nowRuns[r])) continue;
  // Slots run concurrently, so calls are compared as a multiset, not in order; picks as a set,
  // since how many a run makes depends on the stubs' timing too (allowed.mjs).
  const keys = (run) => {
    const all = run.calls.map(key);
    const picks = new Set(
      all.filter((k) => k.startsWith('pick:')).map((k) => k.replace(/^pick:\d+/, 'pick')),
    );
    return [...all.filter((k) => !k.startsWith('pick:')), ...picks].sort();
  };
  const a = keys(oldRuns[r]);
  const b = keys(nowRuns[r]);
  calls += a.length;
  const onlyA = a.filter((k) => !b.includes(k));
  const onlyB = b.filter((k) => !a.includes(k));
  if (!onlyA.length && !onlyB.length) continue;
  const labels = [...new Set([...onlyA, ...onlyB].map((k) => k.split('\u0000')[0]))];
  for (const label of labels.slice(0, 3)) {
    const find = (run) =>
      run.calls.find(
        (c) => c.label === label || (label === 'pick' && c.label.startsWith('pick:')),
      );
    const ca = find(oldRuns[r]);
    const cb = find(nowRuns[r]);
    if (!ca || !cb) {
      problems.push(
        `run at line ${r} ${label}: only in ${ca ? 'baseline' : 'configured'}`,
      );
      continue;
    }
    const pa = normalize(ca);
    const pb = normalize(cb);
    problems.push(
      pa.prompt !== pb.prompt
        ? `run at line ${r} ${label}: prompt differs at ${firstDiff(pa.prompt, pb.prompt)}`
        : `run at line ${r} ${label}: options differ at ${firstDiff(JSON.stringify(optsOf(ca), null, 1), JSON.stringify(optsOf(cb), null, 1))}`,
    );
  }
  if (labels.length > 3)
    problems.push(`run at line ${r}: and ${labels.length - 3} more labels`);
}
if (now.fail !== 0 && !process.argv.includes('--self'))
  problems.unshift(`the configured runner's suite failed ${now.fail} test(s)`);

if (!process.argv.includes('--keep')) rmSync(dir, { recursive: true, force: true });
if (problems.length) {
  console.log(`PARITY FAIL (${problems.length})\n${problems.slice(0, 40).join('\n')}`);
  process.exitCode = 1;
} else {
  console.log(`PARITY PASS: ${now.runs.length} runs, ${calls} agent calls identical`);
}
