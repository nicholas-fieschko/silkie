---
name: run
description: Start an unattended silkie queue run on the ready items, after bringing the trunk up to date; the owner's trunk is fast-forwarded at wrap-up unless told not to. Use when the owner asks to start, launch or kick off the queue.
argument-hint: '[max items] [lane] [no-merge] [no-deploy] [plan 0-3] [updates 15|60|none]'
disable-model-invocation: true
---

Launch the queue run. This message is the whole request, and § 2 says why that matters.

Arguments: $ARGUMENTS

Everything here happens in this checkout, the session's working directory. Nothing here
pushes, and nothing writes to a branch other than the trunk the config names.

## 0. Whether this turn may launch

Check this before the preflight, which already moves the trunk. The harness hands every agent
of a run the newest message the owner typed in the launching turn, as "the user's request", and
tells the agent it wins over its own task. A "yes", a remark or `/silkie:plan W11c` relayed that
way has made a park agent run a brainstorm and an implementer stop to ask what the run was for.
So a run is launched only when one of these holds:

- this turn began with the owner's `/silk` or `/silkie:run` (with or without arguments), and
  they have typed nothing since; or
- this turn began with a task notification or a Monitor event (a run's completion notice, a
  watch line), and the owner has typed nothing since: nothing is relayed then.

An AskUserQuestion answer is not a typed message and changes neither. In any other turn (one
that began with an answer typed in chat, with another command, or in which the owner typed
something while you worked) do not run the preflight and do not launch: say in one line that a
run can only start from its own command, ask the owner to type `/silkie:run` with the
arguments (theirs, plus anything they have just asked for, such as `no-deploy`), and stop. If
they type while the preflight or its questions are under way, the same holds from then on.

The run checks this itself. A notice that it ended with `relayed-request` means it started
nothing: tell the owner so, quoting `relayed`, say the start note no longer holds, `CronDelete`
the updates job, and ask them to type `/silkie:run` with the arguments. Do not launch again in
that turn, although a notice began it: what they typed may have been meant for the run.

## 1. Preflight

Run this, as one Bash call, with the arguments above on the `args:` line exactly as given (empty
if none), and one `trailer:` line for each attribution line in this session's system reminder.
The quoted heredoc passes them as they are, so no quote or `$` in them reaches the shell:

```bash
node "${CLAUDE_PLUGIN_ROOT}/engine/launch.mjs" preflight --repo . --commit-plans --stdin <<'SILKIE_INPUT'
args: <the arguments>
trailer: <an attribution line>
SILKIE_INPUT
```

`--commit-plans` is for a turn the owner's own `/silk` or `/silkie:run` began: their command
is the say-so to commit what is uncommitted under the plan folder. In a turn a notice began
(§ 0's second case), leave it out.

It reads `.claude/silkie.config.mjs` (trunk, lanes, owner, `alsoMerge`, the deploy section),
then, in this order: refuses unless the checkout is on the trunk; refuses while a run is live
(its `RUN` marker under the worktree root stands and its transcript folder is being written);
removes a `STOP` no live run owns; commits uncommitted edits under the plan folder, by path
(below); fetches the trunk's upstream remote, if there is one; fast-forwards the trunk to
`auto/integration` (the last run's work), first merging the trunk into `auto/integration`,
in the integration worktree, when the trunk has commits of its own (that plan commit, or a
session's after its run ended); merges in what the upstream holds that the trunk lacks; then
each ref the config's `alsoMerge` names; and only then counts the `ready` items per lane. It
never stashes or resets anything. It resolves only what every pick resolves (the queue item by
item, each side's changes taken; in a plan file of prose that no test reads, lines both sides
added at one place, both kept, the run's first), and aborts a merge it can't complete.

It prints one JSON object. On `"ok": false`, `stop` says why, and nothing more is done:

- **`arguments`**: tell the owner the `problems` in one line each, and do not launch.
- **`attended`**: the project builds in the session (config `run: 'attended'`), never through
  the runner. Tell the owner to use `/silk`, and do not launch.
- **`nothing-ready`**: say so in one line (the `counts` say what the queue holds instead),
  add the `notPlanned` line from § 3 if any, and what `moved` lists, and do not launch.
- **`run-in-progress`**: another run is live in this project (`run` is what its marker says,
  `items` what it has in progress); a second would share its worktrees and slots. Do not
  launch. Tell the owner in its `problem`'s words and ask (AskUserQuestion) whether that run
  has ended, recommending to wait for it (or `/silkie:stop` it). Only if the owner says it died
  or was cancelled, run the same preflight again, with the same heredoc, plus `--force`; the
  new run resumes what it left. Never pass `--force` on your own judgment. This stop is now
  rare: a run that ended, or died, is recovered without it (`resumed-dead-run`, § 3), so it
  means a run whose transcript folder was written in the last 30 minutes (or one launched in
  the last seconds, or quiet only while the machine slept, as `problem` says), or one whose marker
  names no folder (its session never ran § 2's `mark`).
- **`not-on-trunk`**, **`trunk-diverged`**, **`fetch-failed`**, **`merge-failed`**,
  **`pre-merge-check`**, **`plan-commit-failed`**, **`config`**, **`no-queue`**,
  **`not-a-repo`**: report the `problem` in git's words and the files it names, and what
  `moved` lists, which is then ahead of its upstream and unpushed. Do not launch. A merge that didn't complete is the owner's to make;
  don't try it another way. `trunk-diverged` now means the trunk and `auto/integration` have
  each moved and the preflight could not merge them itself; its `problem` says why (an
  integration worktree holding uncommitted work or on another branch, another session
  merging at that moment, a fast-forward git refused).
- **`merge-failed`** whose `conflict` names `files`: the trunk and the run each changed the
  same lines, and every preflight and catch-up stops on it until the two agree. Neither
  branch has taken the other; the trunk holds at most the plan commit `moved` names. (The
  bullet above is a `merge-failed` with no `conflict`: the trunk's upstream, an `alsoMerge`
  ref.) Show each entry of its `queue` (`where`, then what `run` and `trunk` each say) and its
  `files`, and ask the owner which stands (AskUserQuestion, an entry a question). For a file
  under the plan folder other than the queue, read the two sides first
  (`git diff <trunk>...auto/integration -- <file>`, and the same with the two swapped) and
  ask what the merged text should be. Then:
  1. write the run's text over the trunk's at that place and commit it under the plan folder
     (the same on both sides, it merges);
  2. run the preflight again;
  3. once its `moved` names the merge or the fast-forward, whatever it then answers
     (`nothing-ready` too), write what the owner chose, if that was not the run's text, as a
     commit of its own;
  4. if that preflight answered `ok: true`, launch it as § 2 says: the owner's answers here
     were not typed messages (§ 0).

  An entry with no `run` and `trunk` text (two items sharing an id), a conflict in any other
  file, or an owner who would rather merge by hand, ends it here: that merge is theirs. With
  no `files`, git refused the merge for the reason `problem` gives; and a `problem` saying
  the engine could not complete the merge is no conflict either (a commit hook, git itself):
  report it as it reads.

- **`queue-problems`**: the uncommitted edits leave the queue with `problems` it didn't have
  (two items sharing an id, a status not understood), so nothing was committed and nothing
  moved: an edit half made, here or by another session in this checkout. Say each in a line
  and do not launch; the owner types the command again once the queue reads clean.
- **`uncommitted-plans`**: only without `--commit-plans`, so in a turn a notice began. The run
  refuses to start over uncommitted edits under the plan folder, since only commits on the
  trunk reach it, and git would not move the trunk over them. Do not launch, and don't run the
  preflight again with the flag: say that `files` are uncommitted and that the owner's own
  `/silkie:run` commits them (by pathspec, so a file staged elsewhere stays out) and launches.

`notes` hold what it skipped and why (no remote, so nothing fetched; a ref that doesn't exist)
and what the trunk took that no verify has run on; pass them on in the closing lines.

## 2. Launch

On `"ok": true`, in a turn that may launch (§ 0), call `Workflow` with `scriptPath` set to the
JSON's `scriptPath` and **nothing else: no `args`**, and never `resumeFromRunId`. That file is
this launch's own copy of the runner, written by the preflight under the checkout's git folder
with the run's arguments inside it (the resolved config, what the arguments above asked for,
the attribution lines), so nothing is copied by hand. The JSON's `passed` says what went in,
for § 3.

The script is good for that one launch, at once. Each preflight removes the one before and
prepares its own, so launch only the path the latest `"ok": true` printed, in the same turn;
never a path remembered from earlier, and never after a preflight that stopped. A run that died
is not resumed by the Workflow tool's own resume advice: a new `/silkie:run` resumes its items.

A run that ends at once, having started nothing, says why in `error`:

- `args-with-launch-copy`, `args-as-string`, or a failure naming the "workflow VM boundary":
  the call was given `args`. Call again with the `scriptPath` alone.
- `stale-launch`: the script was not the launch the last preflight prepared. Run the preflight
  again, in a turn that may launch.
- `relayed-request`: § 0.

If the Workflow tool refuses the script's path, don't change any setting: report the refusal
and the path, and stop.

Right after the call returns, record the run in its marker, with the `Run ID` (`wf_…`) and
`Transcript dir` from the call's result, as real values:

```bash
node "${CLAUDE_PLUGIN_ROOT}/engine/launch.mjs" mark --repo . --run <run id> --dir "<transcript dir>"
```

The run's script can't know either, and the folder is how a later preflight or watch tells a
run that died from one still going: without `mark`, a dead run takes the owner's `--force`
again, and a watch on it never ends. `mark` comes before the start note and anything else. It
refuses a folder that isn't that run's (the dir ends in the run id): copy both again from the
call's result. If the call launched nothing (an error in place of a run id), skip it.

Do not poll the run; its completion notice arrives on its own.

## 3. Tell the owner

After the call returns, two or three lines: how many items were ready per lane (`ready`), what
was passed (`passed`: item limit, lanes, planners, merge at wrap-up, deploys), what the preflight did to
the trunk (`moved`: the plan files it committed, a merge of the trunk into `auto/integration` and how
it went, the fast-forward; the owner pushes it, if it has a remote), and that `/silkie:stop` stops the
run cleanly, each item in flight at its next step (`/silkie:stop drain` lets them land first).
With `resumedDeadRun` in the JSON, one more line: this run resumes its `items`, left in progress
by run `runId` (or "an earlier run"), and `why` (the `resumed-dead-run` note has the sentence);
an item with `stoppedAt` was stopped by `/silkie:stop` and resumes at that step. Then one line naming the `notPlanned` items, the `needs-plan` items this run's
planners won't take and what holds each, ending "`/silkie:plan` takes them". None, no line.

## Updates for the owner

The owner wants a plain-language account of a run: what it sets out to do, how it is going,
and how it ended. The arguments choose the cadence (the JSON's `updates`): 15 or 60 minutes, or
`null` for no start note, progress or wrap-up from this section. Keep it cheap: every update is
written by an `Explore` agent with `model: "sonnet"`, fresh each time, and this session relays
its text as it comes back, adding nothing. It reads only what the brief names and stays high
level; it never opens diffs, transcripts or plan sections beyond an item's title and status.

Every brief asks for plain sentences for the owner, no jargon they would have to decode, an
item's id in parentheses on its first mention only ("the sign-in page (W01)"), and at most about
six lines. It reads the run's state from the integration checkout (the JSON's `integration`):
`node "${CLAUDE_PLUGIN_ROOT}/engine/queue-tool.mjs" read --repo "<integration>" --project .` for
statuses and titles (with this checkout's absolute path for `--project`), and
`git -C "<integration>" log --format='%cr %s' --since=<when>` for what moved.

1. **Start**, right after the Workflow call returns: the agent says what the run sets out to
   accomplish, from the `ready` items in each lane it was given (in file order, up to
   `maxItems`), grouped by what they are for rather than listed one by one, and whether it may
   deploy. This brief alone reads the queue with `--repo .` (the trunk, after the preflight),
   not the integration checkout: the run merges the trunk into `auto/integration` only at its
   first pick, so at launch that copy can lag the trunk and show ready items as `needs-plan`
   or `blocked`.
2. **Progress**: `CronCreate` a recurring job, at an off-minute (`7,22,37,52 * * * *` for 15,
   `7 * * * *` for 60), whose prompt tells this session to launch the progress agent and relay
   its text, nothing else. The agent's brief: since the last update, what landed, what is in
   progress, what was parked and why in a clause, and anything that needs the owner now. When
   nothing moved, one line saying so. Note the job id. If the run has already finished when a
   job fires, delete the job and send nothing.
   A watch on the run (plan § 1b) ends by itself: `run-ended` once the run's marker is gone,
   `run-died <run id> (<why>)` once its transcript folder has been quiet for 30 minutes (or it
   never started an agent). Neither needs a loop around it. On `run-died` no completion notice
   will come: `CronDelete` the job then, and tell the owner the run died and why.
3. **Wrap-up**, when the run's completion notice arrives: `CronDelete` the job first, then the
   agent's brief is the run's summary from the notice (pass it in) plus the queue's statuses:
   what was done, what was parked and what it waits on, whether the trunk moved (the owner
   pushes it), and the "For <owner>" lines this run added, by what they take from the owner.
