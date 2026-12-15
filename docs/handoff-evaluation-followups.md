# Handoff: the evaluation's other five problems

Written 2026-11-28 for a fresh session in `~/dev/silkie`, after the three fixes of that day
(PROGRESS.md, its last three sections: the run marker, launch robustness, less ceremony). An
evaluation of runs and owner sessions from 2026-11-21 to 11-28 named five more recurring
problems, left out then to keep the scope tight. This is what the transcripts say about each,
where the code is, and the smallest fix that the evidence supports. Nothing here is decided.

## How the owner works here

- Decisions one at a time, each with a recommendation.
- The smallest version that works; say which skill sections change.
- Every test case must be able to fail for its own reason; `npm run verify` green.
- Before a release: two independent adversarial reviews by fresh agents, given the diff and the
  requirements, not conclusions. Then ask before `npm run release`, which refuses while any
  project has an item in progress. Check no run is live too:
  `node engine/launch.mjs questions --repo <project>` prints `running`.
- `queue-run.js` has no file or shell access: all it does on disk goes through an agent running
  one `queue-tool` command (`runTool`, `toolCommand`).
- Projects load `~/dev/silkie-live`; edits on `main` reach them only through a release.

## First: defects in the 2026-11-28 work itself

That work is released (`live` at `6ce426a`, all of 2026-11-28) and has not yet run against a
real project (checked 2026-11-28 23:00: no `/silk` and no run in either project since). Two
adversarial reviews over the whole range found what follows: interactions no test sets up, and
skill text that reads two ways. "Confirmed" means reproduced by running the engine in a copy.

### Fixed (PROGRESS.md, "what the last review found" and the section after it)

Watch for these in the first real sessions; the descriptions are in git history
(`ffb1ea0^:docs/handoff-evaluation-followups.md`). Don't re-implement their old fix directions:
items 4 to 6 moved from matching the launch token to a run name (`run`) that `run-start` gives
each run.

- **1.** Auto-launch and a typed message: cut back to one launch moment (owner, 2026-11-28), the
  completion notice of a run this session launched. Item 13 went with it.
- **2.** `passed` is on every preflight stop past `arguments`.
- **3.** `--seen` with no ids is none seen.
- **4 to 6.** `mark` leaves a going run's marker alone; `run-start` answers twice only with
  `--again`; `finish` and `run-end` remove only their own run's marker.
- **7.** A stop made during wrap-up: `finish` removes `STOP` last, and a run whose finish didn't
  come back ok ends abnormally (`stoppedBecause` says the finish did not complete), so `/silk`
  doesn't follow it. That also closed "a run whose wrap-up did not finish can still be
  followed".
- **8.** Every preflight stop past `config` clears the previous launch, but none clears it
  over a run that reads as going (it may not have taken its token yet) unless `--force` says
  that run has ended. A config that doesn't load names no worktree root, so that stop can't.
- **12.** In `/silk` the command to retype is always `/silk`.
- **14.** Plan § 1b moves the trunk mid-run only through `launch.mjs catch-up`, which
  fast-forwards where wrap-up would (the marker records the run's `merge`; nothing unverified;
  `trunkGuards`) and otherwise says why; plan then leaves the items the run has changed alone.
  Its open part, mostly closed 2026-12-08: with no run going, catch-up now brings up a trunk
  that wrap-up left behind (plan-only commits merged first), so the run's parked questions can
  be answered. It still waits for the next launch after `no-merge`, over a run that died, or
  with code committed on the trunk.

### Still open

Gaps left in the fixes, each needing a misbehaving relay or two launches seconds apart (the
last bullet's three are in PROGRESS.md too):

- A run name mistyped by a relay leaves the marker (reported as `markerLeft`, not repaired).
- `finish`'s `runKept` and `stopRemoved` and `run-end`'s `kept` are optional fields a relay
  can drop; a dropped `stopRemoved` lets `/silk` follow a run the owner stopped.
- A stop made in another window after a run's marker has gone, but before `/silk`'s next
  preflight, is removed as stale.
- A second launch whose `mark` lands between the first run's `run-start` and its own `mark`
  renames that marker; an agent that runs `run-start` twice gets its own launch refused; two
  launches seconds apart can clear each other's lone `mark`.

From the review:

- **9. `markerLeft` outside `/silk`.** A run now reports it at every exit, and silk § 3 says to
  tell the owner; a plain `/silkie:run` (run § 2's wrap-up) says nothing about it.
- **10. Relay guard, both directions** (`RUN_COMMAND`, `NOTHING_RELAYED`). Refused though
  harmless: "nothing relayed" answers the pattern doesn't know (`null`, `-`, "There is no
  such block."), which matters in every notification-started launch; a framed copy ("The
  request relayed was: /silkie:run 2"); markdown or curly quotes around the command.
  Accepted though not a bare command: text after it (`/silkie:run? no — do the plan
first`), since only the start is anchored. Only one real `probe:relay` answer exists so
  far: read the first dozen from real runs before tuning. A sturdier shape is to have the
  probe return a boolean ("was a request relayed") beside the text.
- **11. `/silk` over a marker that reads live but is dead has no path.** Silk § 1 says don't
  ask about `--force`; the owner can only say "it died" by typing, which run § 0 then
  treats as a turn that may not launch.
- **15. After compaction** the watch file holds ids, arguments and the switch, but not the run
  id, whether the run is this session's, or the Monitor and cron ids; and the scratchpad
  path is per session, so a fresh session cannot read it, whatever plan § 1b says.
- ~~**16. A batch's shared commit is by path**, so it carries readiness fixes folded into other
  items the owner hasn't answered yet (plan § 5 forbids committing those).~~ Gone 2026-12-08:
  fixes are committed when folded in, and there is no batch.

### Debt

- The runner's own plan-edits check (`preflight:plans`, `preflight-failed`,
  `uncommitted-plan-changes`) can no longer run in production, since the preflight always
  passes `ignoreUncommittedPlans`; the harness still runs it and ten tests depend on it.
  Remove it, or pass the flag in the harness.
- `readSpec` accepts a right `--spec-hash` with no `--spec-len`; no test has one flag absent.
- `docs/queue-notes.md` still says Setup removes a stale `STOP` and describes
  `uncommitted-plan-changes`; PROGRESS cites "run § 2" for the turn rule, now § 0; a
  `skills.test.mjs` title still says plan "offers to start" a run.
- `skills.test.mjs` pins sentences, not rules, and nothing ties a literal in a skill
  (`no unblocked work left`, `stopRequested`, the stop names) to the engine. A test that
  reads those literals out of `queue-run.js` and `launch.mjs` would catch a rename.
- Unhandled by any skill: `mark` answering `written: false`; errors other than the four
  named in run § 2; a preflight failure with `problem` and no `stop`.

### Known when it was released

- A session that skips `launch.mjs mark` leaves a marker with no transcript folder. If that
  run dies, the preflight asks as before and the watch never ends.
- `scripts/release.mjs` checks for items in progress, not for a live `RUN` marker, so it can
  release under a run that is between picks.
- When the trunk checkout is a linked worktree, the launch's copy of the runner is written
  under the main checkout's git folder, outside the project, and the Workflow tool may
  refuse the path.
- The five-minute grace after the machine wakes is a guess; nothing recorded says how soon a
  woken run writes again.
- Nothing has run against a real project since the release. The first `/silk` in each
  project is the test of the relaunch and batch-approval text: read its transcript.

## The evidence, and where it is

Run folders: `~/.claude/projects/-Users-nick-dev-{p2p-expense-tracker,fan-platform}/<session>/subagents/workflows/wf_<id>/`.
54 have journals from the week (31 P2P, 23 fan-platform), 2,181 agents. A scan of them is kept
in the session scratchpad of 2026-11-28 and will not outlive it, so rerun rather than rely on
it: one row per agent (label, result, tokens, model, times), every park with its reason, and
716 verify invocations classified. Five P2P runs of session `069c9006` have journals but no
agent transcripts, so token figures leave them out. "Busy" below is an estimate from
overlapping agents in one run.

## 1. Bundle-budget parks (P2P's own check; probably already settled)

**What it is.** `apps/mobile bundle:check` runs only in the full verify, so the first anyone
sees of the bundle's size is at landing. The budget sat within 3 KB of the real size and was
raised 50 KB at a time, so three ordinary UI items each tipped it.

- A258b2 (`wf_a1605ba3`, 11-23): "iOS bundle 5,801,460 bytes, budget 5,800,000, headroom
  -1,460". It parked again in the next run because the hand fix edited its queue block
  mid-run (`needs-review: plan changed`).
- A259b (`wf_02c9b6d1`, 11-25) over by 2,684 bytes; A291 (`wf_204688d0`, 11-26) over by 2,308.
- Three items, four parks, none in fan-platform. On 11-26 the budget went to 6.5 MB (P2P
  `72c774b1`), about 548 KB of headroom.

**Where.** P2P `apps/mobile/scripts/bundle-budget.ts:4-14`, `scripts/verify-plan.mjs`,
`.claude/queue/prompts/verify-finish.md`. Engine park path: `queue-run.js`, the
`land.unverified` and "verify failed" branches of `landItem`. `docs/queue-notes.md` already
says: "If landing parks too many items on coverage or the bundle, move a full run back to the
fixer".

**Smallest fix.** Likely none in the engine. Confirm with the owner that the 6.5 MB budget
closed it; if they want a guard, it is P2P's: have the quick verify report bundle headroom
when an item touches `apps/mobile`, so the implementer sees it before landing. Not
established: the bundle's size today.

## 2. Verify timeouts under load

**What it is.** Two things under one name.

- **A whole-run deadline, P2P only.** `scripts/verify.mjs --slot` stops itself at 300 s
  (quick) or 540 s (full) with `VERIFY FAIL timeout`. All eight hits are one evening, 11-24
  22:22 to 23:13 UTC, session `3517e518`: four on `implement:A155` and four on
  `prepare-land:P113` (`verifySeconds` 1099 and 1625, then `blocked: Nick`). The agent
  reported a load average of 40 to 58. P113 then landed alone in 416 s.
- **Single tests timing out at 5 s, both projects.** Jest and Vitest defaults, on a busy
  machine. Parked A153 and A283 (`wf_95976ced`) and P113's first try. In fan-platform nothing
  parked, but a flaky first run doubled five landings (564 to 1093 s); the repeat offender is
  the keys project's "main exports only the default handler" test.

Landing verify, seconds, median / max (n):

| Project      | alone          | 2 items busy   | 3 busy        |
| ------------ | -------------- | -------------- | ------------- |
| P2P          | 218 / 419 (29) | 291 / 547 (15) | 314 / 391 (4) |
| fan-platform | 304 / 406 (36) | 341 / 414 (27) |               |

P2P's quick verify: median 87 s alone and 94 s with two busy, but its 90th percentile goes
from 105 s to 286 s, against a 300 s deadline.

**Cost.** Six parks over four items, about twelve extra agent runs.

**Where.** The engine sets no timeout on verify: `cmdVerify` in `queue-tool.mjs` runs it with
none, and the only bound is the prompt's "Bash tool's timeout at its maximum" (10 minutes; nine
runs that week show a quiet gap of exactly 10.0 minutes). `queue-run.js`: `LANDING_VERIFIES`,
`VERIFY_RESUMES`, `landingVerify`. Config `verify.resumes` (default 0). P2P commit `56f58615`
(11-24) gave the landing verify `--concurrency 4 --workers 6` after P113, and no deadline has
been hit since.

**Not established.** What made the load 40 to 58 with two agents working. Orphaned test
workers from the earlier deadline kills are a candidate. Check this first: if a killed verify
leaves workers behind, every later verify that evening inherits them, and the fix is in
P2P's `verify.mjs` (kill the process group), not in limits.

**Smallest fixes to weigh, one decision each.**

1. `landingVerify` already limits how many landing verifies run at once (`LANDING_VERIFIES =
2`). The quick verifies of implementers, fixers and gates are not limited. A per-project
   cap on concurrent verifies of any kind, or simply fewer slots when the config says so,
   attacks the load itself.
2. Per-test timeouts are the projects' to raise (Jest `testTimeout`, Vitest `testTimeout`)
   for the slot runs. A line in `templates/` and the README would carry that to new projects.
3. A red landing verify that reads as a timeout could be run once more alone before it parks.
   `queue-tool verify` would need to say "timeout" apart from "red", which it cannot today.

## 3. `decisions.md` conflicts (fan-platform only)

**Settled 2026-11-29** (owner): a run's decisions are numbered by their item, `D-<item id>-<n>`,
in fan-platform's `CLAUDE.md` and `plan/decisions.md` (fan-platform `4803344`, D165). No engine
change. Not done: `merge=union` on the file, since a run also amends entries in place (D130 by
W51), and union keeps both versions of an amended line. Watch the next fan-platform runs for an
agent that still takes a `D<n>`.

**What it is.** `plan/decisions.md` holds numbered entries, `D<n>`. Planning sessions on the
trunk add numbers while a run goes; slot agents take "the next number" from an
`auto/integration` that hasn't seen them. Reviewers flag the clash as must-fix, the fixer
renumbers, the trunk moves again, and the rebase then conflicts on the text.

- W11c (`wf_bf2a73f4`, 11-28): D157, renumbered to D159, then D160; `prepare-land` conflicted
  in `plan/decisions.md`, `resolve:W11c` ran, round three conflicted again, and it parked
  `needs-review`. About 21 agents and 18.7M tokens for one item. It landed in the next run.
- W02 (`wf_4885c1b4`, 11-22): renumbered after the trunk renumbered W06's decision.

**Where.** The instruction to write there is the project's (`fan-platform/CLAUDE.md:73`) and
the brainstorm skill's, which creates the file (`skills/brainstorm/SKILL.md`). The engine's
`prompts/implement-decisions.md` names only `decisionsMade` and PROGRESS.md.
`templates/gitattributes` and both projects cover only
`plan/features/*/PROGRESS.md merge=union`; a root `PROGRESS.md` conflicted once too (A290).

**The root cause is the numbering, not the merge.** `merge=union` would have merged W11c's
text and left two D157s.

**Smallest fix to propose.** Agents in a run never number a decision. They return it in
`decisionsMade` (they already do), and `land` appends it to the decisions file with the next
free number at the moment of landing, under the lock, where the trunk has just been merged.
That needs a config key naming the file and its heading pattern, a few lines in `cmdLand`
beside the land hooks, and a sentence in the implementer prompt ("don't edit
`<decisions file>`; return decisions"). Then add the file to the union attribute for
planning sessions' own edits. Ask the owner first whether decisions made by a run should
get numbers at all, or stay in the item's PROGRESS.md until a planning session adopts them.

## 4. The cost of the routine bookkeeping agents

**What it is.** Each one-command agent loads the whole project context (a cache write, then a
cache read) to relay one Bash call. They are many and cheap.

|                             | All runs with transcripts                 |
| --------------------------- | ----------------------------------------- |
| Share of agents             | 44% (P2P 51%, fan-platform 37%)           |
| Share of tokens             | 6.3% of 1,989M                            |
| Share of output tokens      | 8%                                        |
| Wall-clock                  | 202 of 4,960 agent-minutes                |
| Fixed cost of a trivial one | about 75K tokens in P2P, 41K fan-platform |

By kind (n, tokens each): pick 271 at 107K; probe 309 at 55K; land 115 at 107K; record-plan
99 at 114K; setup 47 at 397K; wrap-up 47 at 625K; preflight 47 at 116K; park 27 at 120K. For
scale, one implementer averages 7.6M.

Three things stand out:

- **160 of 309 probes ran on Opus**, each a 26 to 75K cache write to answer "ok". The
  agent-type probes (`agentTypesFor`) pass no model, so they take the session's.
- **97 of 271 picks (36%) assigned nothing.** Each is a whole agent. `schedule()` picks again
  whenever a slot frees.
- **2026-11-28 added one agent per run** (`probe:relay`) and removed one (`preflight:plans`,
  now that the preflight passes `ignoreUncommittedPlans`).

**Where.** `queue-run.js`: `runTool`, `pickRound`, `schedule`, the probes before Setup,
`TOOL_MODEL`, `PINNED`. `docs/queue-notes.md` has the earlier measure (about 55K tokens a
tool agent, "15% of a run", before Haiku).

**What to tell the owner first.** At 6% of tokens this is a small prize; no prices were
applied, and Haiku's are low. If they still want it, in order of return for effort:

1. Give the agent-type probes `model: toolModel` where the type allows it, or drop the probe
   for types the previous run of the same launch config already resolved. Saves the Opus
   cache writes.
2. Fold `probe:relay` into `probe:tool-runner`'s agent (one agent, two fields). The marker
   write must still come first; see the comment on the order in `queue-run.js`.
3. Skip a pick that cannot assign: `queue-tool pick` could return the ids that would become
   startable after each in-flight item, so the runner knows a finishing item unblocks
   nothing. Needs care: a pick also merges the trunk, which is how the owner's answers
   arrive mid-run.

Not worth it on this evidence: merging land, park and record-plan into fewer agents. They
write, and the one-command shape is what makes them safe to reason about.

## 5. P2P's stale queue header and its For-Nick backlog

**Header** (`plan/expense-tracker-epic/QUEUE.md:1-58`). Written by hand, never by the engine;
`templates/QUEUE.md` is copied once at brainstorm. It still names `.claude/queue/queue-run.js`,
`/review-plans`, `/plan-session` and `node .claude/queue/queue-tool.mjs next-id`, all retired
on 11-21 (P2P `41f2a95a`), speaks of one worktree per lane where the config has three slots,
and leaves out `land-retry` and `fix-retry`. It matters because the planner prompt tells
agents to read "How this file works".

**Smallest fix.** A one-time edit in P2P, from the current `templates/QUEUE.md`. If it should
not recur: `lintQueue` could compare the header's "How this file works" block with the
template's and say so in the preflight's notes. Ask before building that; one stale header
in one project may not earn a lint.

**Also in P2P.** The queue is 5.59 MB and has not been archived: archiving shipped on 11-28
(`98b0333`) and runs at each launch, and P2P has not launched since. The first `/silk` there
will move about 430 landed entries (measured by dry run: 5.59 MB to 0.66 MB).

**For Nick** (`QUEUE.md:67-507`). 435 one-line bullets, 104K characters; 151 on 11-01, 301 on
11-14, 371 on 11-21. Lines are written at landing (`queue-tool.mjs`, `applySpec`'s For-owner
lines and `cmdLand`), so nearly all name a done item by design.

Why it only grows:

- Wrap-up's tidy (`queue-run.js`, the wrap-up prompt) removes a line only with evidence and
  is told "When unsure, keep the line". Over 31 P2P wrap-ups it removed 16 lines while
  implementers returned 65 new ones.
- The pruner built for this, `/silkie:plan --for-owner` (plan § 7), has never been run in
  P2P. fan-platform ran it once and settled 67 lines.

**Smallest fix.** No engine change: run `/silkie:plan --for-owner` in P2P, in a session with
no run going. It will be long (435 lines to check against the repo, § 7.2), so expect to do
it in passes by feature. Two things to raise with the owner once that has been tried:

1. Whether `/silk` should offer the For-owner pass when the section passes some size, since
   nothing prompts for it today.
2. Whether implementers return too many `forOwner` lines. A sample of the 65 would show if
   many are notes rather than things the owner must do; the wording is in the implementer
   prompt's `forOwner` field and `text.ownerDecides`.

## Order suggested

1. The defects still open above (9 to 11, 15 and 16), after reading the transcripts of the
   first real `/silk` sessions: what the relay probe really answers decides item 10.
2. § 5: no engine work, and the first `/silk` in P2P archives the queue anyway.
3. ~~§ 3~~ (settled 2026-11-29), the decisions file: one clear cause, one item cost 18.7M tokens, and it recurs in
   fan-platform whenever a planning session and a run overlap.
4. § 2: establish the load's cause before changing any limit.
5. § 4 item 1 (the Opus probes) if the owner wants it; the rest only on their say.
6. § 1 only if the owner says the budget still bites.
