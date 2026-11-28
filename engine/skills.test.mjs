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

  it('/silk starts the next run itself, behind one switch that anything doubtful turns off', () => {
    const silk = skill('silk');
    const from = silk.indexOf('## 3. The next run starts by itself');
    assert.notEqual(from, -1);
    const next = silk.slice(from);
    assert.match(next, /they are not asked "start a run\?" again/);
    // The arguments and the switch live in a file, not in what the session remembers.
    assert.match(next, /<scratchpad>\/silkie-watch\.md/);
    assert.match(next, /Read them from the file, never from memory/);
    // What keeps it off from the start, and each thing that turns it off.
    assert.match(
      next,
      /starts \*\*on\*\*, unless the\s+arguments hold an item count or `no-merge`/,
    );
    const off = next.slice(
      next.indexOf('It goes **off**'),
      next.indexOf('**When a launch is due.**'),
    );
    for (const cause of [
      /stays off until the owner types\s+`\/silk` again/,
      /has an `error`/,
      /`stopRequested: true`/,
      /a `trunkConflict`/,
      /a `stoppedBecause` other\s+than `no unblocked work left`/,
      /no item that ended `done`, `done-partial` or `planned`/,
      /the owner runs `\/silkie:stop`/,
      /the watch says `run-died`/,
      /types anything that isn't an AskUserQuestion answer/,
    ]) {
      assert.match(off, cause);
    }
    // When it launches: two moments, in a turn that may, and no other.
    const due = next.slice(
      next.indexOf('**When a launch is due.**'),
      next.indexOf('**The launch.**'),
    );
    assert.match(
      due,
      /With auto-launch on, no run going, and a turn that may launch \(run\s+§ 0/,
    );
    assert.match(due, /at\s+either of these moments, and no other/);
    assert.match(due, /\*\*A run's completion notice\*\*/);
    assert.match(due, /On `run-ended`\s+alone, wait for the notice/);
    assert.match(due, /\*\*An answer that makes an item `ready`\*\*/);
    // How: one watch per run, the same arguments, and no question the owner didn't ask for.
    const how = next.slice(next.indexOf('**The launch.**'));
    assert.match(how, /Stop the watch of the run that ended/);
    assert.match(how, /with the arguments from the file/);
    assert.match(
      how,
      /\*\*`uncommitted-plans`\*\*: do not ask, and never pass `--commit-plans` here/,
    );
    assert.match(how, /\*\*`run-in-progress`\*\*:[^]*never `--force`\s+here/);
    assert.match(
      how,
      /\*\*Any other stop\*\*: report it as run says, turn auto-launch off/,
    );
    assert.doesNotMatch(silk, /AskUserQuestion: \*\*Start/);
    // Plan agrees about a run that died.
    assert.match(
      skill('plan'),
      /No run is started for\s+them after a run that died, in `\/silk` either/,
    );
  });

  it('/silkie:plan approves plans with nothing left to ask in one multi-select', () => {
    const plan = skill('plan');
    const ask = plan.slice(plan.indexOf('## 4. Ask'), plan.indexOf('## 4a.'));
    const from = ask.indexOf('- **Plans with nothing left to ask, in one question.**');
    const to = ask.indexOf('- **An item to approve on its own**');
    assert.ok(from !== -1 && to > from);
    const batch = ask.slice(from, to);
    // Who gets in: every condition, joined by "all of this holds".
    assert.match(
      batch,
      /A `planned` item goes in the batch\s+only when all of this holds:/,
    );
    assert.match(
      batch,
      /§ 3a ended \*\*ready\*\* or \*\*ready with fixes\*\* for it, in a recorded review;/,
    );
    assert.match(
      batch,
      /none of its "not yet theirs" choices \(§ 3\) touches what the config's `text\.ownerDecides`\s+names/,
    );
    assert.match(batch, /its entry holds no `Question:`/);
    assert.match(
      batch,
      /its `Timing` asks nothing of the owner, and it waits on no precondition of theirs/,
    );
    // The dialog stands alone.
    assert.match(batch, /`multiSelect: true`/);
    assert.match(batch, /it carries everything, and no brief is printed\s+first/);
    assert.match(batch, /recommended: all/);
    assert.match(batch, /One left unticked stays planned/);
    assert.match(batch, /the planner's choices in a\s+clause/);
    assert.match(batch, /each fix the review folded in/);
    assert.match(batch, /\*\*Two to four options a question, never one\*\*/);
    assert.match(batch, /has its own `header`, so no two questions read alike/);
    // What an answer means.
    assert.match(batch, /a tick approves that item \(§ 5\) and no other/);
    assert.match(
      batch,
      /No tick is a Hold: it stays\s+`planned`, with no second question/,
    );
    assert.match(batch, /followed as written when they name items/);
    assert.match(
      batch,
      /A change they ask of an item takes it out of the batch, tick or not/,
    );
    assert.match(batch, /A single batchable item is asked on its own/);
    assert.match(
      ask,
      /Whatever has a real question \(a choice that is the owner's to\s+make, a `Question:` on the entry/,
    );
    assert.match(ask, /\(the batch below is the one exception\)/);
    assert.doesNotMatch(
      ask,
      /Never put more than one item's approval in a single question/,
    );
    const apply = plan.slice(plan.indexOf('## 5. Apply'), plan.indexOf('## 6. Close'));
    assert.match(apply, /ticked in one § 4 batch may share a commit/);
    assert.match(apply, /Never commit an item still being talked through/);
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
