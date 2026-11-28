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
the wrap-up), then § 3 here, and close with one table of what was asked and answered.

## 3. When the run ends: the next one starts by itself

The owner started `/silk` to keep the queue moving, so they are not asked "start a run?" again.
The run's completion notice begins a turn that may launch (run § 0: a notification began it,
and nothing is relayed), for as long as the owner types nothing in it. After the wrap-up update,
in that turn:

1. **Whether to go on.** Launch again only when the run that ended says all of this in its
   result: no `error`; `stoppedBecause` is `no unblocked work left` (so not a stop request, an
   item limit, a budget, or a pick that failed); no `trunkConflict`; and `outcomes` is not
   empty (a run that started nothing would start nothing again). Otherwise launch nothing and
   say why in one line, with what the owner does about it; "type `/silk`" when it is only that
   they asked for a stop or a limit.
2. **Launch.** Run run § 1's preflight with the same arguments this `/silk` was given.
   `ok: true`: follow run § 2 and § 3 as § 1 here does (the `Workflow` call with the
   `scriptPath` alone, `mark`, the start note, which says in a clause that this run follows the
   last one, the progress job) and arm the watch again. `nothing-ready`: nothing to launch;
   go on planning, or close. Any other stop: as § 1 here says. Never `--force` or
   `--commit-plans` without the owner's answer, as run says.
3. **Later in the same turn**, when the owner's answers (AskUserQuestion answers: they are not
   typed messages) make items `ready` with no run going, do step 2 again, without asking.

Once the owner has typed anything in the turn, run § 0 holds instead: launch nothing, and say
"N items are ready: type `/silk` to start a run" where plan § 6 would. `run-died` in place of a
completion notice is step 2 directly (its Monitor line began the turn): the preflight resumes
what the dead run left, unless its `<why>` is "it never started an agent", which plan § 1b
reports and does not relaunch.
