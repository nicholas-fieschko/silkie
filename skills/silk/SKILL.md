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
the launch, run § 0 holds: run no preflight, launch nothing, tell them to type `/silk` again
with the arguments (theirs, plus anything they have just asked for), and go on to § 2 here.
In this skill the command to retype is always `/silk`, wherever run or a run's own result
says `/silkie:run`: a run the owner starts with `/silkie:run` is theirs, with its own
arguments, and § 3 starts none after it.

A second `/silk` in a session that already follows one keeps the watch that is going (one
watch to a run), the ids in the watch file and the table already shown (plan § 1 is not
repeated; go to what is still open), and replaces only the file's § 3 lines.

Run run § 1's preflight with the arguments above, then:

- **`ok: true`**: follow run § 2 (the `Workflow` call, already a background task, with the `scriptPath` alone; then `mark` with its run id and transcript dir), write § 3's `task:` and switch to the watch file, and follow run § 3
  and its "Updates for the owner" for the start note and the progress cadence. If this session
  isn't connected to Remote Control (`ListAgents` says "Remote Control is off" when it isn't),
  end the start note with the line to paste, `/rc silk q <MM/DD>` with today's date.
- **`nothing-ready`** or **`run-in-progress`**: launch nothing, say so in one line (the
  `counts`, or the live run and its items in progress), with what `moved` lists (a plan
  commit, a merge), and go on to § 2. Don't ask about
  `--force` here: a run that is going is what plan watches; if the owner says it died, run's
  `run-in-progress` handling applies. A run that ended or died needs none of this: the preflight
  resumes its items by itself (`resumedDeadRun`).
- **`queue-problems`**: as run says (nothing was committed; say each problem), launch nothing,
  and go on to § 2, where the edit can be finished.
- **`arguments`**, **`fetch-failed`**, **`pre-merge-check`**: report as run says, launch nothing,
  and go on to § 2; `moved` says what the preflight had done by then (the plan commit, a merge
  into `auto/integration`).
- **`merge-failed`**: settle it with the owner as run says, then run the preflight again. If
  the merge is theirs to make by hand, stop here.
- **Any other stop** (`not-on-trunk`, `trunk-diverged`, `plan-commit-failed`, `config`,
  `no-queue`, `not-a-repo`): report as run says and stop here. Planning commits on the trunk,
  which is not in a state to take them.

## 2. Plan beside it

Follow plan §§ 0 to 6, with no ids. A run is going if § 1 launched one or found one, so plan
§ 1b holds for the whole session, its watch included: the run's questions are asked as they
come, between the owner's other answers. At plan § 6, with a run going, keep the watch until
`run-ended`, `run-died` or the run's completion notice (run's "Updates for the owner" § 3 gives
the wrap-up), then § 3 here, and close with one table of what was asked and answered. § 3
alone says when this session starts a run; plan § 6's line stands where § 3 starts none. A run
this session only found (another window's) is not followed: its result, and any stop its owner
asked for there, never reach this session. When its watch says `run-ended`, say § 3's "N
items are ready" line, if any are.

## 3. When this session's run ends, the next one starts

The owner started `/silk` to keep the queue moving, so they are not asked "start a run?" again.
There is one case in which this session starts a run by itself, and no other: **the completion
notice of a run this session launched**. Everything else waits for the owner to type `/silk`.

**What the watch file holds.** Three lines of their own in `<scratchpad>/silkie-watch.md`,
beside plan § 1b's ids: `arguments: <what /silk was given, word for word>`, `task: <the Task
ID of the Workflow call this session made>`, and `auto-launch: on` or `off`. Every typed
`/silk` writes `arguments:` and `auto-launch: off`, before anything else; a launch this
session makes then writes `task:` and sets the switch as below. Read them from the file,
never from memory, and write the switch there each time it changes. No file, no such line, or
anything here you cannot tell for sure: **off**.

**The switch is on** only once this session has launched a run, in the turn of its own typed
`/silk` or here, and that launch's preflight `passed` holds neither `maxItems` nor
`"mergeToTrunk": false` (an item count is a limit a second run would pass; the preflight of a
second run moves the trunk, which `no-merge` asked not to happen). A `/silk` that launched
nothing, or found a run going: off.

**It goes off**, and stays off until the owner types `/silk` again, when:

- the owner runs `/silkie:stop`, or starts a run themselves with `/silkie:run`;
- the watch says `run-died` (plan § 1b: no run is started over one that only looks dead);
- the owner says anything about starting or stopping runs, what the next run should be given
  (deploys, lanes, a count, merging), or holding the run or the trunk, whether typed in chat
  or written in an answer (an AskUserQuestion's "Other" or note). What they say about an
  item (hold W12, deploy this one after W09) is plan's to apply and does not count. When
  unsure which it is, it is about runs: off costs them one typed `/silk`, and a run they
  didn't want costs more.

**At the completion notice** whose task id is the file's `task:`, after its wrap-up update,
launch the next run only if all of this holds; otherwise write `auto-launch: off` (but see the three errors below, which are judged before this):

- the switch is on, and this turn may launch (run § 0): the owner has typed nothing in it
  since the `/silk`, the notice or the progress job that began it;
- the result has no `error`, `stopRequested` is false, there is no `trunkConflict`, and
  `stoppedBecause` is `no unblocked work left`;
- its `outcomeCounts` name an item that ended `done`, `done-partial` or `planned` (a run that
  moved nothing would move nothing again). The notice shows only the start of a long result:
  everything named here comes before `outcomes`, which is last and may be cut short.

Only that notice. The watch's `run-ended` line alone launches nothing, for this session's run as for any other: wait for the notice, and say nothing about ready items until it has come. A notice with another task id (an older run of
this session ending late) is relayed as run's wrap-up says and changes nothing here: not the
file, not the newer run's watch or progress job.

A notice with `error` `args-with-launch-copy`, `args-as-string` or `stale-launch` is this session's own slip at a launch, and is judged first, with the switch as it stood before the notice. If the launch that slipped was the typed `/silk`'s own, or the switch was on, and nothing has been typed since, follow run § 2's remedy once, as a launch like any other (`mark`, the new `task:`); if not, launch nothing, write `auto-launch: off`, and say the line below. A result with `markerLeft` names a marker file that is still there: tell the owner in the run's own words (delete it if no other run is going), and that it holds the next launch meanwhile.

**The launch.** Run run § 1's preflight with the file's arguments and without
`--commit-plans` (a notice began this turn), then:

- **`ok: true`**: stop the watch of the run that ended (its Monitor task), then run § 2 and
  § 3 as § 1 here does (the `Workflow` call with the `scriptPath` alone, `mark`, the start
  note, which says in a clause that this run follows the last one, the progress job), write
  the new `task:` to the file, and arm one watch.
- **`nothing-ready`**: nothing to launch; go on planning, or close.
- **Any other stop** (`uncommitted-plans`, `run-in-progress`, the rest): launch nothing, never
  pass `--commit-plans` or `--force` here, write `auto-launch: off`, and say why in one line.
  For a trunk that can't take commits, do also what § 1 says for that stop.

**Every other time there is work for a run and none is going** (an approval after the run
ended, a notice the switch was off for, a found run's `run-ended`, a `run-died`, plan § 6's
close), start nothing and say, in place of plan § 6's line: "N items are ready: type `/silk
<the file's arguments>` to start a run" (after `run-died`: "…to resume what that run left").
Say it when the first item becomes ready, and once more at the close with the count as it
then stands, not at every approval. With plan edits still uncommitted, add that their `/silk`
commits them.
