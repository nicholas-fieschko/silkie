// What the skills tell a session to run: the commands are copied into a shell by a model, so a
// plugin root with a space, or an argument with a quote, must not break them.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const SKILLS = new URL('../skills/', import.meta.url);
const skill = (name) => readFileSync(new URL(`${name}/SKILL.md`, SKILLS), 'utf8');
const NAMES = readdirSync(SKILLS);

describe('the skills', () => {
  it('quote the plugin root wherever a command runs from it', () => {
    for (const name of NAMES) {
      for (const line of skill(name).split('\n')) {
        if (
          !/\bnode \$\{CLAUDE_PLUGIN_ROOT\}|add-dir \$\{CLAUDE_PLUGIN_ROOT\}/.test(line)
        )
          continue;
        assert.fail(`${name}: unquoted plugin root in: ${line.trim()}`);
      }
    }
  });

  it('/silkie:run passes its arguments and attribution on stdin, through a quoted heredoc', () => {
    const run = skill('run');
    assert.doesNotMatch(run, /--args '/, 'no single-quoted arguments');
    assert.doesNotMatch(run, /--trailer '/, 'no single-quoted trailers');
    assert.match(
      run,
      /launch\.mjs" preflight --repo \. --stdin <<'SILKIE_INPUT'\nargs: <the arguments>\ntrailer: <an attribution line>\nSILKIE_INPUT/,
    );
  });

  it('/silkie:run repeats the same input when it runs the preflight again', () => {
    const run = skill('run');
    const plans = run.slice(run.indexOf('**`uncommitted-plans`**'));
    assert.match(plans, /same preflight again, with the same heredoc \(the same `args:`/);
    assert.match(plans, /--commit-plans/);
    const live = run.slice(run.indexOf('**`run-in-progress`**'));
    assert.match(live, /Only if the owner says it died[^]*--force/);
    assert.match(live, /Never pass\s+`--force` on your own judgment/);
  });

  it('/silkie:run launches only from a turn whose message is the run command, or a notice', () => {
    const run = skill('run');
    const at = (heading) => {
      const n = run.indexOf(heading);
      assert.notEqual(n, -1, `run has "${heading}"`);
      return n;
    };
    assert.ok(
      at('## 0. Whether') < at('## 1. Preflight'),
      'checked before the trunk moves',
    );
    const rule = run.slice(at('## 0. Whether'), at('## 1. Preflight'));
    assert.match(
      rule,
      /began with the owner's `\/silk` or `\/silkie:run`[^]*typed nothing since; or/,
    );
    assert.match(
      rule,
      /began with a task notification or a Monitor event[^]*typed nothing since/,
    );
    assert.match(rule, /An AskUserQuestion answer is not a typed message/);
    assert.match(
      rule,
      /typed\s+something while you worked\) do not run the preflight and do not launch/,
    );
    assert.match(rule, /ask the owner to type `\/silkie:run`/);
    assert.match(rule, /`relayed-request`[^]*Do not launch again in\s+that turn/);
    // /silk says what becomes of its planning half; plan starts no run at all.
    assert.match(skill('silk'), /run § 0 holds: launch nothing[^]*go on to § 2 here/);
    const close = skill('plan').slice(skill('plan').indexOf('## 6. Close'));
    assert.match(close, /type `\/silk` to start a run/);
    assert.match(close, /This skill starts no run\s+itself and doesn't ask to/);
    assert.doesNotMatch(skill('plan'), /AskUserQuestion: \*\*Start the run\*\*/);
    assert.doesNotMatch(close, /follow run §§ 1/);
  });

  it('/silk starts the next run itself when one ends, and only then', () => {
    const silk = skill('silk');
    const next = silk.slice(silk.indexOf('## 3. When the run ends'));
    assert.match(next, /they are not asked "start a run\?" again/);
    assert.match(next, /begins a turn that may launch \(run § 0/);
    // Each condition that holds a relaunch back.
    for (const held of [
      /no `error`/,
      /`stoppedBecause` is `no unblocked work left`/,
      /no `trunkConflict`/,
      /`outcomes` is not\s+empty/,
    ]) {
      assert.match(next, held);
    }
    assert.match(next, /with the same arguments this `\/silk` was given/);
    assert.match(
      next,
      /Never `--force` or\s+`--commit-plans` without the owner's answer/,
    );
    assert.match(
      next,
      /Once the owner has typed anything in the turn, run § 0 holds instead/,
    );
    assert.match(next, /"it never started an agent"[^]*does not relaunch/);
    assert.doesNotMatch(silk, /AskUserQuestion: \*\*Start/);
  });

  it('/silkie:plan approves plans with nothing left to ask in one multi-select', () => {
    const plan = skill('plan');
    const ask = plan.slice(plan.indexOf('## 4. Ask'), plan.indexOf('## 4a.'));
    assert.match(ask, /\*\*Plans with nothing left to ask, in one question\.\*\*/);
    assert.match(ask, /`multiSelect: true`/);
    // What keeps an item out of the batch.
    assert.match(ask, /"Not yet yours" list is empty/);
    assert.match(ask, /§ 3a ended ready for it/);
    assert.match(ask, /`Timing` asks nothing of the owner/);
    assert.match(ask, /waits on no precondition/);
    assert.match(ask, /first print each one's brief/);
    assert.match(ask, /A tick approves that item\s+\(§ 5\) and no other/);
    assert.match(ask, /left unticked is then asked on its own/);
    assert.match(ask, /Whatever has a real question[^]*is never\s+batched/);
    assert.doesNotMatch(
      ask,
      /Never put more than one item's approval in a single question/,
    );
    const apply = plan.slice(plan.indexOf('## 5. Apply'), plan.indexOf('## 6. Close'));
    assert.match(apply, /ticked in one § 4 batch may share a commit/);
  });

  it('/silkie:run passes the Workflow call a script path and no args, once', () => {
    const run = skill('run');
    const from = run.indexOf('## 2. Launch');
    const to = run.indexOf('Right after the call returns');
    assert.ok(from !== -1 && to > from);
    const launch = run.slice(from, to);
    assert.match(
      launch,
      /`scriptPath` and \*\*nothing else: no `args`\*\*, and never `resumeFromRunId`/,
    );
    assert.match(
      launch,
      /launch only the path the latest `"ok": true` printed, in the same turn/,
    );
    assert.match(launch, /never after a preflight that stopped/);
    for (const error of [
      'args-with-launch-copy',
      'args-as-string',
      'stale-launch',
      'relayed-request',
    ]) {
      assert.match(launch, new RegExp(`\`${error}\``));
    }
    assert.match(launch, /"workflow VM boundary"/);
    assert.doesNotMatch(run, /copied exactly/);
    assert.doesNotMatch(run, /add-dir/);
    assert.match(run, /what\s+was passed \(`passed`:/);
    assert.match(skill('silk'), /with the\s+`scriptPath` alone/);
  });

  it('/silkie:run records the launched run in its marker, and names a resumed dead run', () => {
    const run = skill('run');
    const stops = run.slice(run.indexOf('## 1. Preflight'), run.indexOf('## 2. Launch'));
    assert.match(stops, /`resumed-dead-run`/);
    const launch = run.slice(run.indexOf('## 2. Launch'), run.indexOf('## 3. Tell'));
    assert.match(
      launch,
      /launch\.mjs" mark --repo \. --run <run id> --dir "<transcript dir>"/,
    );
    assert.match(launch, /`mark` comes before the start note/);
    // The skills that follow run § 2 by summary name it too.
    assert.match(skill('silk'), /run § 2 \(the `Workflow` call[^)]*then `mark`/);

    const tell = run.slice(run.indexOf('## 3. Tell'), run.indexOf('## Updates'));
    assert.match(tell, /`resumedDeadRun`[^]*`resumed-dead-run`/);
    const updates = run.slice(run.indexOf('## Updates for the owner'));
    assert.match(updates, /`run-ended` once the run's marker is gone/);
    assert.match(updates, /`run-died <run id> \(<why>\)`/);
    assert.match(updates, /On `run-died` no completion notice\s+will come: `CronDelete`/);
  });

  it('/silkie:plan says what ends the watch, and reads a run from its marker', () => {
    const plan = skill('plan');
    const watch = plan.slice(plan.indexOf('## 1b.'), plan.indexOf('## 2.'));
    assert.match(watch, /`run-ended`, once the run's marker is gone/);
    assert.match(watch, /`run-died <run id> \(<why>\)`/);
    const first = plan.slice(plan.indexOf('## 1. One picture'), plan.indexOf('## 1b.'));
    assert.match(first, /launch\.mjs" questions --repo \.`\s+says so as `running`/);
  });

  it('/silkie:stop says nothing was written when no run is live', () => {
    const stop = skill('stop');
    assert.match(stop, /On `"written": false`, nothing was written/);
    assert.doesNotMatch(stop, /worktreeRootExisted/);
  });

  it('/silk follows run and plan from their files rather than a copy of them', () => {
    const silk = skill('silk');
    assert.match(silk, /disable-model-invocation: true/);
    for (const other of ['run', 'plan']) {
      assert.match(
        silk,
        new RegExp(`\\$\\{CLAUDE_PLUGIN_ROOT\\}/skills/${other}/SKILL\\.md`),
      );
    }
    assert.doesNotMatch(silk, /launch\.mjs/, "the preflight command is run's to give");
    assert.match(silk, /\/rc silk q <MM\/DD>/);
  });

  it('/silkie:plan watches a run for questions and offers to start one', () => {
    const plan = skill('plan');
    assert.match(plan, /launch\.mjs" questions --repo \. --watch 60 --seen/);
    assert.match(plan, /\*\*Hand off to a fresh session\*\*/);
    const close = plan.slice(plan.indexOf('## 6. Close'), plan.indexOf('## 7.'));
    assert.match(close, /\*\*Start the run\*\*/);
    assert.doesNotMatch(close, /next step: `\/silkie:run`/);
  });

  it('/silkie:plan fixes a hand-off on the branch the next pick restores', () => {
    const plan = skill('plan');
    const fix = plan.slice(plan.indexOf('## 4b.'), plan.indexOf('## 5.'));
    assert.match(
      fix,
      /git worktree add <scratchpad>\/wip-<id> <branch>`, the branch itself/,
    );
    assert.match(fix, /never with the line `Queue item <id>\.`/);
    assert.match(fix, /Without `Land as` the work was never\s+reviewed/);
    assert.match(fix, /their OK on this\s+diff is its review/);
  });
});
