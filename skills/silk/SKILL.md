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
the launch, run § 0 holds: launch nothing, tell them to type `/silkie:run` with the arguments
for the run, and go on to § 2 here, whose watch picks that run up.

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
the wrap-up), then § 3 here, and close with one table of what was asked and answered. Where
plan § 6 would say to type `/silk` while auto-launch is on and this turn may launch, § 3 launches
instead.

## 3. The next run starts by itself

The owner started `/silk` to keep the queue moving, so they are not asked "start a run?" again.
This section says when the session launches the next run without asking, and it is strict,
because nobody is asked.

**Keep the arguments and one switch** in `<scratchpad>/silkie-watch.md` (plan § 1b's file),
written at § 1: the arguments this `/silk` was given, word for word, and `auto-launch: on` or
`off`. Read them from the file, never from memory. Auto-launch starts **on**, unless the
arguments hold an item count or `no-merge`: a count is a limit on the session, which a second
run would pass, and the preflight of a second run brings the trunk up to the last run's work,
which `no-merge` asked not to happen. It goes **off**, and stays off until the owner types
`/silk` again, when any of these happens:

- a run's result has an `error` (run § 2 gives the remedy for the three that are this
  session's own call), `stopRequested: true`, a `trunkConflict`, or a `stoppedBecause` other
  than `no unblocked work left`;
- a run's `outcomes` hold no item that ended `done`, `done-partial` or `planned`: a run that
  moved nothing would move nothing again;
- the owner runs `/silkie:stop`, or the watch says `run-died` (plan § 1b: a run is never
  started over one that only looks dead);
- the owner types anything that isn't an AskUserQuestion answer in a turn where a launch was
  due. Then say "N items are ready: type `/silk` to start a run", once.

Whenever it goes off, say so in one line, with why.

**When a launch is due.** With auto-launch on, no run going, and a turn that may launch (run
§ 0: this `/silk` turn or one a notification began, nothing typed in it since), launch at
either of these moments, and no other:

1. **A run's completion notice**, after its wrap-up update. The notice, not the watch's
   `run-ended` line: only the notice holds the result the switch is read from. On `run-ended`
   alone, wait for the notice.
2. **An answer that makes an item `ready`** (plan § 5's commit of it), with no run going.

**The launch.** Stop the watch of the run that ended (its Monitor task), so one watch follows
one run. Run run § 1's preflight with the arguments from the file, then:

- **`ok: true`**: run § 2 and § 3 as § 1 here does (the `Workflow` call with the `scriptPath`
  alone, `mark`, the start note, which says in a clause that this run follows the last one,
  the progress job), then arm one watch.
- **`nothing-ready`**: nothing to launch; go on planning, or close.
- **`uncommitted-plans`**: do not ask, and never pass `--commit-plans` here. The files are
  this session's own plan edits, which plan § 5 commits item by item once the owner has
  answered. Go on planning; the next § 5 commit is moment 2.
- **`run-in-progress`**: another run is going. Say so in one line and go on; never `--force`
  here.
- **Any other stop**: report it as run says, turn auto-launch off, and go on planning.
