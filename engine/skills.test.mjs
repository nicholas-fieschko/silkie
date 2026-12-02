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
    assert.match(
      skill('silk'),
      /run § 0 holds: run no preflight, launch nothing[^]*go on to § 2 here/,
    );
    const close = skill('plan').slice(skill('plan').indexOf('## 6. Close'));
    assert.match(close, /type `\/silk` to start a run/);
    assert.match(close, /This skill starts no run\s+itself and doesn't ask to/);
    assert.doesNotMatch(skill('plan'), /AskUserQuestion: \*\*Start the run\*\*/);
    assert.doesNotMatch(close, /follow run §§ 1/);
  });

  it('/silk starts the next run only at the end of a run it launched', () => {
    const silk = skill('silk');
    const from = silk.indexOf("## 3. When this session's run ends, the next one starts");
    assert.notEqual(from, -1);
    const next = silk.slice(from);
    const part = (start, end) => {
      const a = next.indexOf(start);
      const b = end ? next.indexOf(end) : next.length;
      assert.ok(a !== -1 && b > a, `§ 3 has "${start}" before "${end}"`);
      return next.slice(a, b);
    };
    // Wrapping is the formatter's: a rule reads the same wherever its lines break.
    const has = (text, re) => assert.match(text.replace(/\s+/g, ' '), re);
    has(next, /they are not asked "start a run\?" again/);
    has(
      next,
      /one case in which this session starts a run by itself, and no other: \*\*the completion\s+notice of a run this session launched\*\*/,
    );
    // No other moment survives from the wider drafts.
    assert.doesNotMatch(next, /moment [123]/);
    assert.doesNotMatch(next, /An answer that makes an item `ready`\*\*/);
    assert.doesNotMatch(next, /launch that was missed/);

    const file = part('**What the watch file holds.**', '**The switch is on**');
    has(file, /<scratchpad>\/silkie-watch\.md/);
    has(file, /`arguments: [^`]*`, `task: [^`]*`, and `auto-launch: on` or `off`/);
    has(
      file,
      /Every typed\s+`\/silk` writes `arguments:` and `auto-launch: off`, before anything else/,
    );
    has(file, /Read them from the file,\s+never from memory/);
    has(
      file,
      /No file, no such line, or\s+anything here you cannot tell for sure: \*\*off\*\*/,
    );

    const on = part('**The switch is on**', '**It goes off**');
    has(on, /only once this session has launched a run/);
    has(on, /holds neither `maxItems` nor `"mergeToTrunk": false`/);
    has(on, /A `\/silk` that launched\s+nothing, or found a run going: off/);

    const off = part('**It goes off**', '**At the completion notice**');
    for (const cause of [
      /stays off until the owner types `\/silk` again/,
      /the owner runs `\/silkie:stop`/,
      /starts a run themselves with `\/silkie:run`/,
      /says `run-died`/,
      /says anything about starting or stopping runs, what the next run should be given[^]*or holding the run or the trunk, whether typed in chat or written in an answer/,
      /What they say about an item[^]*is plan's to apply and does not count/,
      /When unsure which it is, it is about runs/,
    ]) {
      has(off, cause);
    }

    const notice = part('**At the completion notice**', '**The launch.**');
    has(
      notice,
      /launch the\s+next run only if all of this holds; otherwise write `auto-launch: off`/,
    );
    for (const needed of [
      /the switch is on, and this turn may launch \(run § 0\): the owner has typed nothing in it since the `\/silk`, the notice or the progress job that began it/,
      /no `error`/,
      /`stopRequested` is false/,
      /no `trunkConflict`/,
      /`stoppedBecause` is `no unblocked work left`/,
      /an item that ended `done`, `done-partial` or `planned`/,
    ]) {
      has(notice, needed);
    }
    has(
      notice,
      /`args-with-launch-copy`, `args-as-string` or `stale-launch`[^]*judged first[^]*follow run § 2's remedy once[^]*if not, launch nothing, write `auto-launch: off`, and say the line below/,
    );
    has(
      notice,
      /`markerLeft`[^]*delete it if no other run is going[^]*holds the next launch meanwhile/,
    );

    const how = part('**The launch.**', '**Every other time');
    has(how, /preflight with the file's arguments/);
    has(how, /\*\*`ok: true`\*\*: stop the watch of the run that ended/);
    has(how, /write\s+the new `task:` to the file, and arm one watch/);
    // One notice only: the one for the task the file names.
    has(notice, /whose task id is the file's `task:`/);
    has(
      notice,
      /The watch's `run-ended` line alone launches nothing[^]*say nothing about ready items until it has come/,
    );
    has(notice, /^\*\*At the completion notice\*\* whose task id/);
    has(next, /Everything else waits for the owner to type `\/silk`/);
    has(silk, /write § 3's `task:` and switch to the watch file/);
    has(notice, /A notice with another task id[^]*changes nothing here/);
    assert.doesNotMatch(next, /`run-ended`[^.]*, launch as/);
    has(
      how,
      /\*\*Any other stop\*\* \(`uncommitted-plans`, `run-in-progress`, the rest\): launch nothing, never\s+pass `--commit-plans` or `--force` here, write `auto-launch: off`/,
    );

    const rest = part('**Every other time');
    has(rest, /an approval after the run ended/);
    has(rest, /a found run's `run-ended`/);
    has(rest, /start nothing and say, in place of plan § 6's line/);
    has(rest, /a `run-died`/);
    has(
      rest,
      /when the first item becomes ready, and once more at the close[^]*not at every approval/,
    );
    has(rest, /type `\/silk <the file's\s+arguments>` to start a run/);

    assert.doesNotMatch(silk, /AskUserQuestion: \*\*Start/);
    has(
      silk,
      /the command to retype is always `\/silk`, wherever run or a run's own result\s+says `\/silkie:run`/,
    );
    has(silk, /run no preflight, launch nothing/);
    has(
      silk,
      /\(another window's\) is not followed: its result, and any stop its owner\s+asked for there, never reach this session/,
    );
    has(silk, /A second `\/silk` in a session[^]*keeps the watch that is going/);
    has(
      skill('plan'),
      /No run is started for\s+them after a run that died, in `\/silk` either/,
    );
    has(skill('plan'), /`--seen` with nothing after it when there are none yet/);
  });

  it('/silkie:plan approves plans with nothing left to ask in one multi-select', () => {
    const plan = skill('plan');
    const ask = plan.slice(plan.indexOf('## 4. Ask'), plan.indexOf('## 4a.'));
    const from = ask.indexOf('- **Plans with nothing left to ask, in one question.**');
    const to = ask.indexOf('- **An item to approve on its own**');
    assert.ok(from !== -1 && to > from);
    const batch = ask.slice(from, to);
    const has = (text, re) => assert.match(text, re);
    // Who gets in: every condition, joined by "all of this holds".
    has(batch, /A `planned` item goes in the batch\s+only when all of this holds:/);
    has(
      batch,
      /§ 3a ended \*\*ready\*\* or \*\*ready with fixes\*\* for it, in a recorded review;/,
    );
    has(
      batch,
      /none of its "not yet theirs" choices \(§ 3\) touches what the config's `text\.ownerDecides`\s+names, read as the config words it and no wider/,
    );
    has(batch, /its entry holds no `Question:`/);
    has(
      batch,
      /its `Timing` asks nothing of the owner, and it waits on no precondition of theirs/,
    );
    // The dialog stands alone.
    has(batch, /`multiSelect: true`/);
    has(batch, /it carries everything, and no brief is printed\s+first/);
    has(batch, /recommended: all/);
    has(batch, /One left unticked stays planned/);
    has(batch, /the planner's choices in a\s+clause/);
    has(batch, /each fix the review folded in/);
    has(batch, /\*\*Two to four options a question, never one\*\*/);
    has(batch, /has its own `header`, so no two questions read alike/);
    // What an answer means.
    has(batch, /a tick approves that item \(§ 5\) and no other/);
    has(batch, /No tick is a Hold: it stays\s+`planned`, with no second question/);
    has(
      batch,
      /followed as written when they name items, and reach no\s+further than the question they were typed under/,
    );
    has(
      batch,
      /A change they ask of an item, or a doubt they voice about it, takes it out\s+of the batch, tick or not/,
    );
    has(batch, /A single batchable item is asked on its own/);
    has(
      ask,
      /Whatever has a real question \(a choice that is the owner's to\s+make, a `Question:` on the entry/,
    );
    has(ask, /\(the batch below is the one exception\)/);
    assert.doesNotMatch(
      ask,
      /Never put more than one item's approval in a single question/,
    );
    assert.doesNotMatch(ask, /left unticked in it/);
    const apply = plan.slice(plan.indexOf('## 5. Apply'), plan.indexOf('## 6. Close'));
    has(apply, /ticked in one § 4 batch may share a commit/);
    has(apply, /Never commit an item still being talked through/);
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

  it('/silkie:plan moves the trunk mid-run only through catch-up, never by hand', () => {
    const plan = skill('plan');
    const mid = plan.slice(plan.indexOf('## 1b.'), plan.indexOf('## 3.'));
    assert.match(mid, /launch\.mjs" catch-up --repo \./);
    assert.doesNotMatch(plan, /git merge --ff-only/);
    assert.match(mid, /until a catch-up passes, leave alone every item/);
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
    assert.doesNotMatch(
      silk,
      /launch\.mjs" (?!item |ticket )/,
      "the preflight command is run's to give",
    );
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

  it('brainstorm and plan tag each decision Confirm or Debate, and record a debated one', () => {
    for (const name of ['brainstorm', 'plan']) {
      const text = skill(name);
      assert.match(text, /\*\*Confirm\*\*/, name);
      assert.match(text, /\*\*Debate\*\*/, name);
      assert.match(
        text,
        /A\s+Debate is (not a dialog option|talked through in conversation)/,
        name,
      );
      assert.match(text, /`\(<owner>, <(date|today)>, debated\)`/, name);
    }
  });

  it('/silk starts an attended ticket from where it stands: settled work is planned and built, not asked', () => {
    const attended = skill('silk').slice(skill('silk').indexOf('## A. Attended'));
    const has = (re) => assert.match(attended.replace(/\s+/g, ' '), re);
    has(/Don't ask what to do with it, and don't interview them about what the ticket/);
    const stands = attended.slice(
      attended.indexOf('### A1b.'),
      attended.indexOf('### A2.'),
    );
    assert.ok(stands, 'A1b comes before routing');
    const flat = stands.replace(/\s+/g, ' ');
    assert.match(flat, /launch\.mjs" ticket --repo \.`/);
    assert.match(
      flat,
      /Settle what the code can settle by reading it: never ask the owner that/,
    );
    for (const route of [
      /\*\*Work on it lies elsewhere\*\*[^]*Move, merge or cherry-pick nothing without that answer/,
      /\*\*The ticket `changed` since the queue was written\.\*\* Compare `previous` with `ticket\.md`/,
      /\*\*To-do parts\*\*[^]*With every choice settled[^]*with no interview\. With something of the owner's open[^]*for the open points alone/,
      /\*\*Nothing to do\*\*/,
    ]) {
      assert.match(flat, route);
    }
    const route = attended.slice(
      attended.indexOf('### A2.'),
      attended.indexOf('### A3.'),
    );
    const flatRoute = route.replace(/\s+/g, ' ');
    assert.doesNotMatch(flatRoute, /No items:\*\* brainstorm/);
    assert.match(flatRoute, /with those items' ids, so plan § 1 asks nothing/);
    assert.match(flatRoute, /Plan § 4's batch is not asked/);
    assert.match(
      flatRoute,
      /`Approved: <today> by \/silk, <the readiness round and verdict>`/,
    );
  });

  it("plan drafts an attended queue's needs-plan items itself, and brainstorm asks only what a ticket leaves open", () => {
    const plan = skill('plan').replace(/\s+/g, ' ');
    assert.match(plan, /With `run: 'attended'` there is no run to draft it: it is § 2's/);
    assert.match(plan, /Group 2, when picked, and group 5 in an attended project/);
    assert.match(
      plan,
      /the ticket is `<planDir>ticket\.md`: what it decides is the owner's decision/,
    );
    const ticket = skill('brainstorm').replace(/\s+/g, ' ');
    assert.match(
      ticket,
      /What it decides .* is decided: quote it, and never ask it again/,
    );
    assert.match(
      ticket,
      /With nothing left open, there is no interview: write the items/,
    );
    assert.match(skill('handoff'), /launch\.mjs" ticket --repo \.` saves it as/);
  });

  it("/silk's attended build launches each item's own copy of item-run, from a turn that may", () => {
    const attended = skill('silk').slice(skill('silk').indexOf('## A. Attended'));
    const has = (re) => assert.match(attended.replace(/\s+/g, ' '), re);
    has(/launch\.mjs" item --repo \.`, with `--away`/);
    has(/`--id <id> --resume` or `--id <id> --fix`/);
    has(/Call `Workflow` with the `scriptPath` it printed and nothing else: no `args`/);
    has(/\*\*Only in a turn that may launch\*\* \(run § 0\)/);
    has(/run `sleep 1` with Bash's `run_in_background`/);
    has(
      /\*\*`error` `relayed-request`\.\*\* Nothing was built\. Set the status back to `ready`/,
    );
    // What item-run takes as `fix` is the entry's list, so every path that leaves findings
    // records them there.
    has(/findings it returned in `left`, if any, go in `Left to fix`/);
    has(/record `left` as `Left to fix`/);
    assert.doesNotMatch(
      attended,
      /launch\.mjs" preflight|\/silkie:run/,
      'an attended project has no runner',
    );
  });

  it("commits an attended item only with commits: 'items': its own change, marked, attributed", () => {
    const attended = skill('silk').slice(skill('silk').indexOf('## A. Attended'));
    const done = attended.slice(
      attended.indexOf('- **`done`.**'),
      attended.indexOf('- **`blocked`.**'),
    );
    assert.match(done, /With `commits: 'items'`, commit it\. `stage --id <id>`/);
    assert.match(
      done,
      /git commit -F - <<'COMMIT_MESSAGE'\n\s*<its Commit field>\n\n\s*Queue item <id>\.\n\n\s*<this session's attribution lines>\n\s*COMMIT_MESSAGE/,
    );
    assert.match(done, /`write` the status `done <the commit's short sha>`/);
    for (const name of ['brainstorm', 'plan']) {
      assert.match(
        skill(name).replace(/\s+/g, ' '),
        /With `commits: 'owner'` or `'items'` in the config, commit nothing/,
        name,
      );
    }
  });

  it('/silkie:handoff drafts each artifact the config can name', async () => {
    const { HANDOFF_KEYS } = await import('./config.mjs');
    const handoff = skill('handoff');
    for (const key of HANDOFF_KEYS)
      assert.match(handoff, new RegExp(`^### ${key}$`, 'm'), key);
    assert.match(
      handoff.replace(/\s+/g, ' '),
      /commits only that squash, and never pushes, posts or writes to the tracker/,
    );
  });

  it("/silkie:handoff squashes the items' commits only on the owner's approval of the message", () => {
    const commit = skill('handoff').slice(
      skill('handoff').indexOf('### commit'),
      skill('handoff').indexOf('### pr'),
    );
    const flat = commit.replace(/\s+/g, ' ');
    assert.match(flat, /item-commits --repo \. --base <ticket\.base>/);
    assert.match(flat, /`indexClean` false .* show the message and stop there/);
    assert.match(flat, /\*\*Squash with this message\*\* \(Recommended\)/);
    assert.match(flat, /`git reset --soft <its reset>` \(`HEAD~<n>`\)/);
    assert.ok(
      flat.indexOf('**Squash with this message**') < flat.indexOf('git reset --soft'),
      'asked before anything moves',
    );
  });
});
