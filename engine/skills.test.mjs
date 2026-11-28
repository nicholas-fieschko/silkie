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
    const launch = run.slice(
      run.indexOf('## 2. Launch'),
      run.indexOf('Right after the call'),
    );
    assert.match(launch, /began with the owner's `\/silk` or `\/silkie:run`/);
    assert.match(launch, /began with a task notification or a Monitor event/);
    assert.match(launch, /An AskUserQuestion answer is not a typed message/);
    assert.match(launch, /do not launch:[^]*ask the owner to type `\/silkie:run`/);
    assert.match(launch, /`relayed-request`/);
    // The other skills that launch defer to that rule instead of restating it.
    assert.match(skill('silk'), /run § 2 \(its rule for which turn may launch/);
    const close = skill('plan').slice(skill('plan').indexOf('## 6. Close'));
    assert.match(close, /type `\/silk` to start a run/);
    assert.match(close, /skills\/run\/SKILL\.md` § 2/);
    assert.doesNotMatch(close, /AskUserQuestion: \*\*Start the run\*\*/);
  });

  it('/silkie:run passes the Workflow call a script path and no args', () => {
    const run = skill('run');
    const launch = run.slice(
      run.indexOf('## 2. Launch'),
      run.indexOf('Right after the call'),
    );
    assert.match(launch, /`scriptPath` and \*\*nothing else: no `args`\*\*/);
    assert.match(launch, /`args-as-string` or a "workflow VM boundary" error/);
    assert.doesNotMatch(run, /copied exactly/);
    assert.doesNotMatch(run, /add-dir/);
    assert.match(run, /what\s+was passed \(`passed`:/);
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
    assert.match(skill('silk'), /run § 2 \([^)]*the `Workflow` call[^)]*then `mark`/);
    const close = skill('plan').slice(skill('plan').indexOf('## 6. Close'));
    assert.match(close, /background `Workflow` launch, `mark` right after it/);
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
