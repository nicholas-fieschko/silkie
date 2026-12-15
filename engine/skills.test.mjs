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
      /launch\.mjs" preflight --repo \. --commit-plans --stdin <<'SILKIE_INPUT'\nargs: <the arguments>\ntrailer: <an attribution line>\nSILKIE_INPUT/,
    );
  });

  // Asked 15 times whether to commit the plan edits and launch, the owner said yes 15 times.
  it("/silkie:run commits plan edits at the owner's own command, and never at a notice", () => {
    const run = skill('run');
    const flat = (text) => text.replace(/\s+/g, ' ');
    const pre = flat(
      run.slice(run.indexOf('## 1. Preflight'), run.indexOf('## 2. Launch')),
    );
    assert.match(
      pre,
      /`--commit-plans` is for a turn the owner's own `\/silk` or `\/silkie:run` began/,
    );
    assert.match(pre, /In a turn a notice began \(§ 0's second case\), leave it out/);
    assert.match(pre, /commits uncommitted edits under the plan folder, by path/);
    const plans = flat(run.slice(run.indexOf('**`uncommitted-plans`**')));
    assert.match(plans, /only without `--commit-plans`, so in a turn a notice began/);
    assert.match(plans, /don't run the preflight again with the flag/);
    assert.doesNotMatch(run, /whether to commit `files` on the trunk now/);
    const broken = flat(run.slice(run.indexOf('**`queue-problems`**')));
    assert.match(broken, /nothing was committed and nothing moved/);
    assert.match(broken, /do not launch/);
    // /silk's own relaunch is the notice-begun turn: it says so where it runs the preflight.
    const silk = flat(skill('silk'));
    assert.match(
      silk,
      /preflight with the file's arguments and without `--commit-plans`/,
    );
    assert.match(
      silk,
      /\*\*`queue-problems`\*\*: as run says[^.]*launch nothing, and go on to § 2/,
    );
    assert.doesNotMatch(silk, /on yes run the preflight again/);
  });

  it('/silkie:run asks before overriding a live run, and repeats the same input', () => {
    const run = skill('run');
    const live = run.slice(run.indexOf('**`run-in-progress`**'));
    assert.match(live, /same preflight again, with the same heredoc, plus `--force`/);
    assert.match(live, /Only if the owner says it died[^]*--force/);
    assert.match(live, /Never pass\s+`--force` on your own judgment/);
  });

  // Four hand merges in five days were merges a pick makes by itself.
  it('/silkie:run says what the preflight merges itself, and what stays with the owner', () => {
    const run = skill('run');
    const pre = run
      .slice(run.indexOf('## 1. Preflight'), run.indexOf('## 2. Launch'))
      .replace(/\s+/g, ' ');
    assert.match(
      pre,
      /first merging the trunk into `auto\/integration`, in the integration worktree, when the trunk has commits of its own/,
    );
    assert.match(pre, /It never stashes or resets anything/);
    assert.match(pre, /resolves only what every pick resolves \(the queue item by item/);
    assert.match(
      pre,
      /in a plan file of prose that no test reads, lines both sides added at one place, both kept, the run's first\)/,
    );
    assert.match(
      pre,
      /A merge that didn't complete is the owner's to make; don't try it another way/,
    );
    assert.match(
      pre,
      /`trunk-diverged` now means[^.]*could not merge them itself; its `problem` says why/,
    );
    // The note that no verify ran on a merge it made reaches the owner through `notes`.
    assert.match(
      pre,
      /`notes` hold what it skipped and why \([^)]*\) and what the trunk took that no verify has run on; pass them on in the closing lines/,
    );
  });

  // A conflict both sides made is asked of the owner, an entry a question, and settled so
  // the engine's own merge then passes: no hand merge for a queue entry or a plan file.
  it('/silkie:run settles a conflict both sides made with the owner, entry by entry', () => {
    const run = skill('run');
    const from = run.indexOf('- **`merge-failed`** whose `conflict` names `files`');
    assert.notEqual(from, -1);
    const rule = run
      .slice(from, run.indexOf('- **`queue-problems`**'))
      .replace(/\s+/g, ' ');
    assert.match(rule, /every preflight and catch-up stops on it until the two agree/);
    assert.match(
      rule,
      /Neither branch has taken the other; the trunk holds at most the plan commit `moved` names/,
    );
    assert.match(
      rule,
      /a `problem` saying the engine could not complete the merge is no conflict either/,
    );
    assert.match(
      rule,
      /Show each entry of its `queue` \(`where`, then what `run` and `trunk` each say\) and its `files`, and ask the owner which stands \(AskUserQuestion, an entry a question\)/,
    );
    assert.match(
      rule,
      /1\. write the run's text over the trunk's at that place and commit it under the plan folder \(the same on both sides, it merges\); 2\. run the preflight again; 3\. once its `moved` names the merge or the fast-forward, whatever it then answers \(`nothing-ready` too\), write what the owner chose/,
    );
    assert.match(
      rule,
      /4\. if that preflight answered `ok: true`, launch it as § 2 says/,
    );
    assert.match(
      rule,
      /An entry with no `run` and `trunk` text \(two items sharing an id\), a conflict in any other file, or an owner who would rather merge by hand, ends it here/,
    );
    assert.match(
      rule,
      /For a file under the plan folder other than the queue, read the two sides first/,
    );
    assert.match(rule, /The bullet above is a `merge-failed` with no `conflict`/);
    assert.match(
      rule,
      /With no `files`, git refused the merge for the reason `problem` gives/,
    );
    const silk = skill('silk').replace(/\s+/g, ' ');
    assert.match(
      silk,
      /\*\*`merge-failed`\*\*: settle it with the owner as run says, then run the preflight again\. If the merge is theirs to make by hand, stop here/,
    );
    assert.doesNotMatch(
      silk,
      /\*\*Any other stop\*\* \(`not-on-trunk`, `trunk-diverged`, `merge-failed`/,
    );
    const plan = skill('plan').replace(/\s+/g, ' ');
    assert.match(
      plan,
      /`merge-failed`: the trunk and the run each changed the same lines, and every catch-up and preflight stops on it until they agree\. Settle it with the owner as `\$\{CLAUDE_PLUGIN_ROOT\}\/skills\/run\/SKILL\.md` § 1 says for that stop, with a catch-up where that says to run the preflight again \(a planning turn starts no run\): commit the run's text on the trunk, catch up, and only then write the owner's choice\. That one edit is the exception to the rule above/,
    );
  });

  // What a typed launch did without asking is said, whatever the preflight came to.
  it('/silk says what the preflight committed or merged, and no longer that it will ask', () => {
    const silk = skill('silk').replace(/\s+/g, ' ');
    assert.match(
      silk,
      /with what `moved` lists \(a plan commit, a merge\), and go on to § 2/,
    );
    assert.match(silk, /`moved` says what the preflight had done by then/);
    assert.match(
      silk,
      /With plan edits still uncommitted, add that their `\/silk` commits them/,
    );
    assert.doesNotMatch(silk, /preflight will ask about committing/);
    assert.doesNotMatch(silk, /the trunk is where it was/);
  });

  // A name a skill reads out of the engine's answer is one the engine gives, at the call
  // that gives it: a word that only appears elsewhere in the file (the `no-merge` argument)
  // would not show a renamed stop.
  it('names stops and result fields as the engine spells them', () => {
    const engine = (file) => readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');
    const launch = engine('launch.mjs');
    const preflight = launch.slice(
      launch.indexOf('export async function preflight('),
      launch.indexOf('export async function stopRun('),
    );
    const catchUp = launch.slice(
      launch.indexOf('export async function catchUp('),
      launch.indexOf('export function parseStdinInput('),
    );
    assert.ok(preflight.length > 1000 && catchUp.length > 1000);
    for (const stop of ['queue-problems', 'uncommitted-plans']) {
      assert.match(preflight, new RegExp(`stop\\('${stop}'`), stop);
      assert.match(
        skill('run'),
        new RegExp(`\\*\\*\`${stop}\`\\*\\*`),
        `run names ${stop}`,
      );
    }
    assert.match(
      preflight,
      /stop\(merged\.conflict \? 'merge-failed' : 'trunk-diverged'/,
    );
    for (const stop of ['no-merge', 'no-run', 'unverified', 'pre-merge-check']) {
      assert.match(catchUp, new RegExp(`refuse\\(\\s*'${stop}'`), stop);
      assert.match(
        skill('plan'),
        new RegExp(`\\(\`${stop}\`\\)`),
        `plan § 1b names ${stop}`,
      );
    }
    assert.match(catchUp, /merged\.conflict \? 'merge-failed' : 'trunk-diverged'/);
    for (const stop of ['merge-failed', 'trunk-diverged']) {
      assert.match(skill('plan'), new RegExp(`- \`${stop}\``), `plan § 1b names ${stop}`);
      assert.match(skill('run'), new RegExp(`\`${stop}\``), `run names ${stop}`);
    }
    const runner = engine('queue-run.js');
    const result = runner.slice(runner.lastIndexOf('\nreturn {'));
    for (const field of [
      'outcomeCounts',
      'stopRequested',
      'trunkConflict',
      'stoppedBecause',
      'markerLeft',
    ]) {
      assert.match(
        result,
        new RegExp(`^  (?:\\.\\.\\.\\(markerLeft \\? \\{ )?${field}\\b`, 'm'),
        field,
      );
      assert.match(skill('silk'), new RegExp(`\`${field}\``), `silk names ${field}`);
    }
    assert.match(runner, /'no unblocked work left'/);
    assert.match(skill('silk'), /`stoppedBecause` is `no unblocked work left`/);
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

  // The owner approved 40 of 40 such plans in a multi-select and 75 of 77 asked singly; the two
  // held carried a cost and a behaviour choice, which the second condition keeps out.
  it('/silkie:plan approves plans with nothing left to ask without asking, and says which', () => {
    const plan = skill('plan');
    const flat = (text) => text.replace(/\s+/g, ' ');
    const ask = plan.slice(plan.indexOf('## 4. Ask'), plan.indexOf('## 4a.'));
    const from = ask.indexOf(
      '- **Plans with nothing left to ask are approved without asking.**',
    );
    const to = ask.indexOf('- **An item to approve on its own**');
    assert.ok(from !== -1 && to > from);
    const rule = flat(ask.slice(from, to));
    const has = (text, re) => assert.match(text, re);
    // Who gets in: every condition, joined by "all of this holds".
    has(rule, /is set `ready` at once, with no dialog, only when all of this holds:/);
    has(
      rule,
      /§ 3a ended \*\*ready\*\* or \*\*ready with fixes\*\* for it, in a recorded review;/,
    );
    has(
      rule,
      /none of its "not yet theirs" choices \(§ 3\) touches what the config's `text\.ownerDecides` names, read as the config words it and no wider/,
    );
    has(rule, /A scope cut is product behaviour/);
    has(rule, /its entry holds no `Question:`/);
    has(
      rule,
      /its `Timing` asks nothing of the owner, and it waits on no precondition of theirs, nor on a decision a "Waiting on <owner>" line asks of them about it/,
    );
    has(rule, /The line a draft comes with[^.]*is not one/);
    has(
      rule,
      /When unsure whether a condition holds, it doesn't: ask that item on its own/,
    );
    // The owner is told what a dialog would have told them, where they will see it.
    has(
      rule,
      /tell the owner in one block, two lines an item, which carry what a dialog would have: what it builds, its Done when, what it depends on, the planner's choices in a clause, each fix the review folded in, by name, and the `Readiness` round/,
    );
    has(rule, /Approved without asking \(say "hold W32" to pull one back\):/);
    has(rule, /W32 · builds the links table.*fixed: the id helper's path/);
    has(
      rule,
      /when a question follows in the same turn, its first question opens with the ids too/,
    );
    has(rule, /in a commit whose subject says `approved without asking`/);
    // And can take one back, whatever has become of it.
    has(
      rule,
      /\*\*A hold\*\* the owner asks for afterwards sets the item back to `planned` with a `Question:` recording it \(§ 5 Hold\), committed at once, so a run that is going doesn't pick it/,
    );
    has(rule, /picked it already \(`in-progress`\), say so before touching it/);
    has(
      rule,
      /To park it: once a catch-up has passed \(§ 1b\), add the hold's `Question:` to its entry and leave its `Status` as the run wrote it/,
    );
    has(
      rule,
      /Where catch-up refuses \(a `no-merge` run\), it can't be parked from here: say so/,
    );
    has(rule, /An item already `done` is built: say so/);
    has(rule, /or a doubt they voice about it, is a hold first/);
    // No dialog is left that approves several items.
    assert.doesNotMatch(ask, /multiSelect/);
    assert.doesNotMatch(ask, /[Tt]ick/);
    assert.doesNotMatch(plan, /the batch (?:below|above)/);
    has(flat(ask), /No question holds more than one item's approval/);
    has(
      flat(ask),
      /Whatever has a real question \(a choice that is the owner's to make, a `Question:` on the entry, a question item, a review that ended not ready or was skipped, a `Timing` or a precondition for the owner\) is always asked, and an approval for one item doesn't extend to the next/,
    );
    // The single item's brief shows the fixes, which are committed before the owner answers.
    has(flat(ask), /`Fixed in review` names each finding folded in/);
    const apply = flat(
      plan.slice(plan.indexOf('## 5. Apply'), plan.indexOf('## 6. Close')),
    );
    has(apply, /or it is approved without asking \(§ 4\)/);
    has(apply, /approved without asking together \(§ 4\) may share a commit/);
    has(apply, /Never commit an item still being talked through/);
    // A hold always leaves the line that the third condition reads, reason or none.
    has(
      apply,
      /\*\*Hold:\*\* leave it `planned`, and add a `Question:` to the entry, `held by <owner> \(<today>\)`, with their reason in their words if they gave one\. A hold always leaves that line/,
    );
    has(apply, /set `Status: ready`, and delete a `Question:` that only records a hold/);
    const close = flat(plan.slice(plan.indexOf('## 6. Close'), plan.indexOf('## 7.')));
    has(close, /ready, approved without asking;/);
    has(
      close,
      /Name each item approved without asking once more, with what it builds, from this session's commits whose subject says so/,
    );
    has(
      flat(plan),
      /or without asking when its review left nothing of theirs to decide \(§ 4\)/,
    );
    // Only a review this skill ran and recorded opens the way: never the plan slot's own check.
    const review = flat(plan.slice(plan.indexOf('## 3a.'), plan.indexOf('## 4. Ask')));
    has(
      review,
      /An item needs one when its feature's PROGRESS\.md records no readiness review naming it, or when its queue entry or plan section changed after the last one recorded/,
    );
    has(review, /The plan slot's own check never counts/);
    has(
      flat(plan),
      /handed off and approved without asking in `<scratchpad>\/silkie-watch\.md`/,
    );
  });

  it('/silkie:plan starts on what review unblocks without asking, and asks only what to add', () => {
    const plan = skill('plan');
    const first = plan.slice(plan.indexOf('## 1. One picture'), plan.indexOf('## 1b.'));
    assert.match(
      first,
      /\*\*Taken without asking:\*\* the approval group, the question group and the group-2 redrafts/,
    );
    assert.match(first, /\*\*Ask only which others to add\*\*/);
    assert.match(first, /the `needs-plan` items of groups 1, 3 and 4 one option each/);
    assert.match(
      first,
      /Ask it once the first reviews and\s+planners are running, never before them/,
    );
    assert.match(first, /No such item, no\s+question/);
    assert.match(first, /with nothing taken, right after the table/);
    assert.match(
      first,
      /One\s+such item alone is asked beside a second option, \*\*None for now\*\*/,
    );
    assert.doesNotMatch(first, /\*\*Ask which to work on\*\*/);
    const order = plan.slice(
      plan.indexOf('**Order.**'),
      plan.indexOf('**The planner.**'),
    );
    assert.match(
      order,
      /§ 1's question about which other items to add goes in this\s+round too/,
    );
  });

  // Held QUEUE.md edits made a run's wrap-up fail to move the trunk three times in a week.
  it('/silkie:plan commits readiness fixes when they are folded in, not at the answer', () => {
    const plan = skill('plan');
    const review = plan.slice(plan.indexOf('## 3a.'), plan.indexOf('## 4. Ask'));
    assert.match(review, /\*\*Commit it\*\* once folded in and recorded/);
    assert.match(
      review,
      /The item stays\s+`planned` or blocked, so nothing builds from it/,
    );
    assert.match(review, /Nothing is held uncommitted for an answer/);
    const apply = plan.slice(plan.indexOf('## 5. Apply'), plan.indexOf('## 6. Close'));
    assert.match(
      apply.replace(/\s+/g, ' '),
      /Readiness fixes are committed when they are folded in \(§ 3a\), before the owner answers/,
    );
    assert.doesNotMatch(plan, /those are\s+theirs to see first/);
    assert.match(review.replace(/\s+/g, ' '), /where § 5 commits at all/);
    // One file holds every item: a commit of it must not carry an item still being discussed.
    assert.match(
      apply.replace(/\s+/g, ' '),
      /A commit of the queue takes the whole file, whatever path it is staged by: so such an item's edits are written when it settles, not before, and any already in the tree when another commit is due are set aside first as § 1b does/,
    );
    assert.doesNotMatch(plan, /roughly what the owner hasn't seen/);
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
    // After the run has ended it brings the trunk up, where wrap-up would have.
    const after = mid.replace(/\s+/g, ' ');
    assert.match(
      after,
      /With no run going, catch-up brings up a trunk that wrap-up left behind: it merges this session's plan commits into `auto\/integration` as a pick does/,
    );
    assert.match(
      after,
      /the rule above holds until the next launch's preflight brings the trunk up/,
    );
    assert.doesNotMatch(plan, /it answers\s+`no-run`, and the same rule holds/);
    // A session's own commit is not the run's change: only the run's side keeps an item shut.
    assert.match(
      after,
      /leave alone every item whose block the run has changed since the two last met \(`git diff <trunk>\.\.\.auto\/integration -- <queue>`, three dots/,
    );
    assert.match(after, /with a run going, `trunk-diverged` is expected/);
    assert.match(
      after,
      /`trunk-diverged` with no run going: no pick is coming to merge anything/,
    );
    // The merge it may make is a commit, so it takes the session's attribution, as the
    // preflight does.
    assert.match(
      plan,
      /launch\.mjs" catch-up --repo \. --stdin <<'SILKIE_INPUT'\ntrailer: <an attribution line>\nSILKIE_INPUT/,
    );
    // A session that starts with no run going catches up too.
    const first = plan
      .slice(plan.indexOf('## 1. One picture'), plan.indexOf('## 1b.'))
      .replace(/\s+/g, ' ');
    assert.match(
      first,
      /When it is false, run § 1b's catch-up once before the first edit all the same/,
    );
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
    assert.match(
      flatRoute,
      /Plan § 4 approves without asking the plans it says, with no commit/,
    );
    assert.match(
      flatRoute,
      /`Approved: <today> by \/silk, <the readiness round and verdict>`/,
    );
  });

  it("plan drafts an attended queue's needs-plan items itself, and brainstorm asks only what a ticket leaves open", () => {
    const plan = skill('plan').replace(/\s+/g, ' ');
    assert.match(plan, /With `run: 'attended'` there is no run to draft it: it is § 2's/);
    assert.match(plan, /Group 2, and group 5 in an attended project/);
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
