---
name: silk
description: The one front door to a silkie project — launch a background queue run when items are ready and none is going, then plan beside it, asking the run's questions as they come. Use when the owner types /silk.
argument-hint: '[the /silkie:run arguments: max items, lane, no-merge, no-deploy, plan 0-3, updates 15|60|none]'
disable-model-invocation: true
---

One command for a session in a silkie project: start the run if there is work for it, then
plan with the owner while it goes. `/silkie:run` and `/silkie:plan` are owner-invoked only, so
this skill follows their files rather than calling them. Read both now, in full:

- `${CLAUDE_PLUGIN_ROOT}/skills/run/SKILL.md` (below, "run")
- `${CLAUDE_PLUGIN_ROOT}/skills/plan/SKILL.md` (below, "plan")

Wherever either says `${CLAUDE_PLUGIN_ROOT}`, it means this same folder:
`${CLAUDE_PLUGIN_ROOT}`. Where either says to run `/silkie:run` or `/silkie:plan`, this session
does that step itself.

Arguments: $ARGUMENTS

These are run's arguments, passed to its preflight as given. None is plan's: plan takes the
whole queue.

## 1. Launch, if there is work

A typed `/silk` is a turn that may launch (run § 0). If the owner types anything else before
the launch, run § 0 holds: launch nothing, tell them to type `/silk` again with the arguments
(theirs, plus anything they have just asked for), and go on to § 2 here. In this skill the
command to retype is always `/silk`, wherever run says `/silkie:run`: a run the owner starts
with `/silkie:run` is theirs, with its own arguments, and § 3 starts none after it.

A second `/silk` in a session that already follows one keeps the watch that is going (one
watch to a run) and the ids in the watch file, and replaces only the file's arguments and
switch (§ 3).

Run run § 1's preflight with the arguments above, then:

- **`ok: true`**: follow run § 2 (the `Workflow` call, already a background task, with the
  `scriptPath` alone; then `mark` with its run id and transcript dir) and run § 3
  and its "Updates for the owner" for the start note and the progress cadence. If this session
  isn't connected to Remote Control (`ListAgents` says "Remote Control is off" when it isn't),
  end the start note with the line to paste, `/rc silk q <MM/DD>` with today's date.
- **`nothing-ready`** or **`run-in-progress`**: launch nothing, say so in one line (the
  `counts`, or the live run and its items in progress), and go on to § 2. Don't ask about
  `--force` here: a run that is going is what plan watches; if the owner says it died, run's
  `run-in-progress` handling applies. A run that ended or died needs none of this: the preflight
  resumes its items by itself (`resumedDeadRun`).
- **`uncommitted-plans`**: as run says (ask, and on yes run the preflight again with
  `--commit-plans`). On no, go on to § 2 without launching.
- **`arguments`**, **`fetch-failed`**, **`pre-merge-check`**: report as run says, launch nothing,
  and go on to § 2; the trunk is where it was.
- **Any other stop** (`not-on-trunk`, `trunk-diverged`, `merge-failed`, `plan-commit-failed`,
  `config`, `no-queue`, `not-a-repo`): report as run says and stop here. Planning commits on the
  trunk, which is not in a state to take them.

## 2. Plan beside it

Follow plan §§ 0 to 6, with no ids. A run is going if § 1 launched one or found one, so plan
§ 1b holds for the whole session, its watch included: the run's questions are asked as they
come, between the owner's other answers. At plan § 6, with a run going, keep the watch until
`run-ended`, `run-died` or the run's completion notice (run's "Updates for the owner" § 3 gives
the wrap-up), then § 3 here, and close with one table of what was asked and answered. § 3
alone says when this session starts a run; plan § 6's line stands where § 3 starts none. A run
this session only found (another window's) is not followed: its result, and any stop its owner
asked for there, never reach this session. When its watch says `run-ended`, say § 3's "N
items are ready: type `/silk <arguments>`" line, if any are.

## 3. The next run starts by itself

The owner started `/silk` to keep the queue moving, so they are not asked "start a run?" again.
This section says when the session launches the next run without asking, and it is strict,
because nobody is asked.

**Keep the arguments and one switch** in `<scratchpad>/silkie-watch.md` (plan § 1b's file),
as two lines of their own beside the ids it holds, written at § 1: `arguments: <what this
/silk was given, word for word>` and `auto-launch: on` or `off`. Read them from the file, never
from memory, and write the switch there each time it changes. No file, or no such line, is
**off**. Each typed `/silk` sets it afresh from its own § 1 preflight: **on**, unless that
preflight's `passed` holds `maxItems` or `"mergeToTrunk": false` (an item count, or `no-merge`,
however it was spelled; the preflight prints `passed` when it stops too), or prints no
`passed` at all (it stopped on `config` or `arguments`, so nothing says what was asked). A count is a
limit on the session, which a second run would pass, and the preflight of a second run brings
the trunk up to the last run's work, which `no-merge` asked not to happen. It goes **off**,
and stays off until the owner types `/silk` again, when any of these happens:

- a run's result has `stopRequested: true`, a `trunkConflict`, a `stoppedBecause` other than
  `no unblocked work left`, or an `error`. Not for `args-with-launch-copy`, `args-as-string` or
  `stale-launch`, this session's own slips: run § 2's remedy is followed, once, and the switch
  stays as it was;
- the owner runs `/silkie:stop`, or starts a run themselves with `/silkie:run`, or the watch
  says `run-died` (plan § 1b: a run is never started over one that only looks dead);
- the owner says, in words, not to start a run, or to wait before starting one.

Typing anything else does not turn it off. It only means this turn may not launch (run § 0):
when one of the moments below arrives in such a turn, make no launch, and say once in that
turn "N items are ready: type `/silk <the file's arguments>` to start them now". The switch
stays on, and the launch that was missed is made at moment 3.

Whenever it goes off, write `auto-launch: off`, and say so in one line, with why and, when
items are `ready`, the command that starts the next run with the same arguments: "N items are
ready: type `/silk <the file's arguments>`". That line, arguments included, also stands in
for plan § 6's wherever this session would say it.

**When a launch is due.** With auto-launch on, no run going, and a turn that may launch (run
§ 0: this `/silk` turn or one a notification began, nothing typed in it since), launch at
one of these moments, and no other:

1. **A run's completion notice**, after its wrap-up update. The notice, not the watch's
   `run-ended` line: only the notice holds the result the switch is read from. On `run-ended`
   alone, wait for the notice. Not after a run whose `outcomes` hold no item that ended
   `done`, `done-partial` or `planned`, unless an answer has made an item `ready` since that
   run started: a run that moved nothing would move nothing again, but one that only parked a
   question goes on once the owner has answered it. The switch stays on either way.
2. **An answer that makes an item `ready`** (plan § 5's commit of it), with no run going; and
   when a run of this session has ended, only once its completion notice has been read and
   the switch settled from it (the notice is then moment 1, with that answer counted).
3. **The first turn that may launch after a launch was missed** in a typed turn, with items
   still `ready` and no run going: whatever notification begins it (a review agent
   finishing, a watch line).

**The launch.** Run run § 1's preflight with the arguments from the file, then:

- **`ok: true`**: stop the watch of the run that ended (its Monitor task), so one watch
  follows one run; then run § 2 and § 3 as § 1 here does (the `Workflow` call with the
  `scriptPath` alone, `mark`, the start note, which says in a clause that this run follows
  the last one, the progress job), then arm one watch.
- **`nothing-ready`**: nothing to launch; go on planning, or close.
- **`uncommitted-plans`**: do not ask, and never pass `--commit-plans` here. The files are
  plan edits in flight, which plan § 5 commits item by item once the owner has answered. Go
  on planning; the next § 5 commit is moment 2. If the session reaches plan § 6's close with
  this still in the way, say so there in one line, naming the files, and ask run § 1's
  question about committing them: the one place a relaunch asks anything.
- **`run-in-progress`**: another run is going. Say so in one line, keep or arm the watch on
  it (plan § 1b), and go on; never `--force` here.
- **Any other stop**: turn auto-launch off and do what § 1 here says for that stop, which for
  a trunk that can't take commits ends the planning too.
