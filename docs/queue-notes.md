# queue-run workflow notes

The script lives here, not in `.claude/workflows/`, because Claude Code offers every script in
that folder as a slash command, and a bare `/queue-run` skips what `/start-queue` does first:
the fetch, the merges into `dev`, the plan commit and `mergeToTrunk` (owner, 2026-11-13, after
launching one by mistake). `/start-queue` runs it by `scriptPath`.

`queue-run.js` works through `plan/expense-tracker-epic/QUEUE.md` without the owner. Work runs in
**slots**: workers in the `app` lane (the Expo app) and the `platform` lane (API, CDK, Portal),
by default `app`, `app-2` and `platform`. Each item goes:

pick → implement → review → verify → fix → gate → prepare-land → land.

Whenever a slot frees up, one pick hands every free slot its next item at once: the first
`ready` item in its lane, in pick order, whose dependencies are `done` or `done-partial`. Pick
order is file order, except that items marked `Priority: high`, and every unlanded item they
depend on, go first (`pickOrder` in `queue-tool.mjs`). A priority never displaces an
`in-progress` item: its slot's worktree holds that work, so starting something else there would
mix the two. Nor does it cross lanes, because the reviewers and devices follow the slot's lane. A
landing can unblock work for any slot (A03, the monorepo move, unblocked the whole platform
lane), so the run keeps picking until nothing is running and nothing new can start, or until
`maxItems` or a stop.

Two lanes with one worker each used to be the ceiling. In practice it was one: the platform lane
had a single ready item, so the 2026-10-28 run built A45, A46, A11, A12a and A12b one after
another, while A11, A12a and A42 had been ready together from the start.

## The plan slot

One more worker, `plan`, drafts `needs-plan` items beside the build slots. A planner reads the
entry, the code and the plan documents and fills the entry in. A reviewer that hasn't seen the
drafting checks it against the repo: could an agent with only the repo build this without
asking anything? That is the stage-planning session's last step. One revision answers what it
finds. Both read `~/dev/p2p-auto/plan`, a detached checkout of `auto/integration` that
each plan pick for that slot resets, so a file a planner leaves behind can't dirty the integration worktree
every status write needs clean. The outcome follows what the draft holds, not what it calls
itself, and is written under the lock with `apply`:

- `planned`, with a line under "Waiting on the owner". Nothing builds from it until the owner reads it and
  sets `ready` (owner, 2026-10-29): otherwise a plan one unattended agent wrote and another built
  would reach code with no person having read it.
- `blocked: the owner (see Question)` when the draft asks a product, copy, privacy, cost or security
  question (the implementer's line). The rest of the plan is drafted assuming its proposals and
  checked like any other.
- `needs-plan` with a `Planning note` when the item is too big for one session, the draft left
  a field empty, or it failed the check twice; open questions go into the note with their
  proposals. Picks skip a noted item until the note is deleted, so the slot doesn't retry it
  every run. `/review-plans` picks it up instead: it asks the open questions, then redrafts the
  item in the session with the planner's own prompt (`planPrompt`, read by a fresh agent), so
  The owner answers, sees the new draft and approves it in one sitting (owner, 2026-11-10). A
  `/plan-session` is still where an item that needs splitting goes.

It takes items in pick order from the run's lanes once their dependencies are `done` or
`done-partial`: before that, the files a plan would name aren't on `auto/integration`. The pick
hands it the entry's hash, and the write is refused as `stale` if the entry changed on `dev`
meanwhile, or if `dev` didn't merge and so couldn't be checked; the next run plans it again.
Plan or build is decided by the slot, never by a flag an agent relays. `planSlot: false` turns
it off, and a number (at most 3) runs that many planners side by side, `plan`, `plan-2` and
`plan-3`, each in its own checkout under `p2p-auto/` (owner, 2026-11-14, with a `needs-plan`
backlog wider than one planner). Each pick resets only the checkout of a plan slot it hands an
item, so a planner still reading keeps its tree. More planners cost no CPU to speak of, being
read-only, but each holds an Opus agent, which counts toward the 10 a workflow runs at once and
toward the same usage limit as the implementers.

It keeps going until no plannable item is left, so a run with a long `needs-plan` backlog can
outlast its builds; each item costs two to five agents (planner, checks and a revision,
write). It doesn't count toward `maxItems`, but reaching `maxItems` stops every pick, so a
`maxItems: 1` run plans only what its first pick handed out.

## Before the first run

1. **Plans.** Only `ready` items run. `/plan-session` (`.claude/commands/plan-session.md`) turns `needs-plan` items into
   `ready` ones, and the plan slot drafts the small ones as `planned` for the owner to approve.
   Slots can only run in parallel what is ready in parallel, so the ready set's
   width is the throughput limit as much as the slot count is. An item whose plan needs an
   outside source (an instrument's published wording) should carry it in `references/`: what an
   agent fetches mid-run is a page nobody reviewed.
2. **Permissions.** A permission prompt holds up the agent waiting on it, and nothing else
   tells you: one of A12b's `WebFetch` calls waited three hours, and with one lane busy that was
   the whole run. With slots, a prompt holds up only its own slot, provided it isn't inside the
   lock, so everything that runs under the lock (picks, parks, landings) has to be allowlisted:
   the `queue-tool.mjs` rule in `.claude/settings.json`, plus git. Use auto mode, or widen the
   allowlist first (`/fewer-permission-prompts`). The agents need git, npm, npx, node, Xcode and
   simulator tools, and the MCP servers in `.mcp.json`. Research is allowed: context7 first,
   then WebSearch and WebFetch, which the allowlist lets through for the documentation sites it
   names and which waits for you anywhere else. The migrations hook denies rather than asks,
   and only `migrations.js` and `meta/` under `src/db/migrations/`: schema changes go through
   `npm run db:generate` (with `-- --custom` for a data migration, whose `.sql` is then written
   by hand), which the hook never sees, so a denial only ever redirects an agent that tried to
   hand-edit a generated file (`scripts/migrations-hook.test.mjs`).
   `mergeToTrunk` has its own allow rule, `queue-tool.mjs finish *` (owner, 2026-11-08), beside the
   general `queue-tool.mjs *` one: on 2026-10-29 auto mode's classifier denied wrap-up's
   `queue-tool.mjs finish --merge` as "Modify Shared Resources", so the trunk stayed put and the
   summary had no merge steps. If it is denied again, merge by hand after the run.
   `AWS_PROFILE=p2p-dev-app npx cdk diff|deploy *` are allowed too (owner, 2026-11-13): the
   classifier refused P67's dev Stateful deploy in an `allowDevDeploy` run. A rule can't see
   that flag, so the prompt is still the gate (agents deploy only when it is true); the
   profile keeps the rule to the dev account.
3. **Workflow size.** A ready item costs about 10–20 agents: implement, 2–4 reviewers, their
   verifiers (one per product, security or visual finding; one per four from the tests and
   staff-eng reviewers), fix, gate, prepare-land, land, and its share of picks. Raise "Dynamic
   workflow size" in `/config` to match the number of items you start.
4. **Keep the Mac awake** for long runs: `caffeinate -i` in a spare terminal. Run locally, not as
   a cloud session. The run needs the simulators, the repo on this machine and, for a deploying
   run, the `p2p-dev-app` AWS profile signed in (`aws login` with the owner's personal profile; the
   `-app` profile assumes a role through it).
5. **Slot devices.** Each slot gets its own iOS simulator and Android AVD, both named
   `p2p-auto-<slot>`, and its own Metro port and emulator console (`app` 8091/5580, `platform`
   8092/5582, `app-2` 8093/5584; `makeSlot` in the script has the rule). Setup creates them on
   the first run and reuses them after that. Each slot simulator is an iPhone 17 Pro Max (6.9",
   screenshots 1320×2868; `SLOT_SIMULATOR` in the script), the size the App Store requires
   (A250, A264): Setup reuses a `p2p-auto-<slot>` simulator only when its
   `deviceTypeIdentifier` matches, and otherwise shuts it down, deletes it by UDID (the owner,
   2026-11-18) and creates a new one, listing each replacement under `Setup repaired` in the
   run's log. It deletes nothing not named for a slot. Agents never touch your `iPhone 17 Pro`,
   `Small_Phone_API_34` or Metro on 8081. Before this rule, A01's implementer uninstalled the app
   from your simulator and wiped its database. The Mac has no Android cmdline-tools, so Setup
   writes the AVD's `config.ini` by hand (small phone, newest `google_apis` arm64 image). Builds
   go through shell `xcodebuild` and `simctl` by the UDID Setup resolves, not the xcodebuild MCP.
   A destination by name resolves only against the newest iOS runtime, so under Xcode 27.1
   `name=p2p-auto-app` (on iOS 26.3) failed with "Unable to find a device". A slot whose name
   doesn't match exactly one available simulator gets none for the run, and its simulator checks
   go to For the owner. The xcodebuild MCP's committed defaults point at your simulator and at a
   relative `ios/` that resolves to the owner's checkout, and its defaults profile is shared by
   every slot. Builds use the slot's own derived data under its worktree,
   `-derivedDataPath <worktree>/apps/mobile/ios/build`, since the shared DerivedData root's
   module caches broke parallel builds with `_Builtin_stdarg`, after a guard that runs
   `pod install` when `node_modules` is newer than the last one (P17), having first checked
   that CocoaPods is 1.16 or later (P27).
6. **How many slots.** Each busy slot runs `verify` (`scripts/verify.mjs --slot`: Jest capped at
   4 workers, 3 steps at once, a 9-minute deadline that stays under the Bash tool's 10), reviewers and
   sometimes a native build. At most two slots run their landing verify at once
   (`LANDING_VERIFIES`; the owner, 2026-11-19): four landing together on 2026-11-16 all ran past the
   deadline. Each prepare-land logs its verify's seconds (`landing verify 312s`), and each
   outcome carries `verifySeconds`, so the limit can be judged on a run's numbers. This 12-core Mac caps a workflow at 10 concurrent agents, which
   three items in review together reach, so the default is two app slots and the script allows
   three per lane. `/start-queue` passes three per lane and three planners (owner, 2026-11-15);
   a run launched by hand gets the script's default unless it passes `slots`.
7. **After changing the runner: one item.** `maxItems: 1` tests the runner itself (worktrees,
   picking, landing, queue updates) on a small, well-planned item before you trust it with a
   long run. `npm run test:runner` covers the scheduling and the queue edits without a run.
8. **Chromium for Playwright.** The root `verify` runs the Portal's Playwright smoke test in
   every slot, so run `npx playwright install chromium` once on the Mac; without it every
   slot's verify fails with that hint.

## Launching

**Launch from a Claude Code session whose project is this repo** (`cd
~/dev/p2p-expense-tracker && claude`). Adding the repo with `/add-dir` to a session
started elsewhere is not enough, because `.claude/agents/` loads only from the session's own
project. The first trial run was launched from the Dropbox folder: both reviewers failed with
"agent type not found", and A01 landed unreviewed. Setup now spawns one probe per agent type the
run will use (rn-staff-engineer, rn-test-reviewer, product-gate, visual-qa, finding-verifier). If
any probe fails, the run stops before it touches git or the queue, and returns
`error: 'agent-types-missing'`.

In that session, say "use a workflow" and (P2P's launch as it was; silkie's `/silkie:run` now
writes the launch's own copy of the runner with these arguments inside and passes the Workflow
tool that path alone, never `args`):

```js
Workflow({
  scriptPath: '~/dev/p2p-expense-tracker/.claude/queue/queue-run.js',
  args: {
    maxItems: 1, // omit for "until no unblocked work remains"
    // slots: { app: 2, platform: 1 },  // the default; at most 3 per lane
    // lanes: ['app'],                  // one lane only
    // mergeToTrunk: true,              // fast-forward dev at wrap-up
    // allowDevDeploy: true,            // `/start-queue` passes it unless `no-deploy`
    // ignoreUncommittedPlans: true,    // start despite uncommitted edits under plan/
    // planSlot: false,                 // no plan slot drafting needs-plan items; 2 or 3: that many
    commitTrailer: '<the session attribution lines from the system reminder>',
  },
});
```

**A key the script does not read stops the launch**, with `error: 'unknown-args'` and the keys
it does take, before any agent starts. Ignored, a typo changes the run without saying so:
`maxItem: 1` is a run with no limit, and `mergeToMain`, the name before the trunk moved, is a
run that never merges.

**Launch from a message that asks for the run, and nothing else.** The harness passes the
launching user message to every agent in the run as the user's voice. On 2026-10-27 a run was
launched in the same turn as "stop the run, switch A24 to the money rule": every implementer
read the stop as addressed to it and parked its item as blocked. A message that also gives
instructions about other work, or about the queue, reaches each agent the same way.

**Uncommitted plan edits are committed at the owner's launch.** Only commits on the trunk
reach a run. A launch the owner typed (`/silk`, `/silkie:run`) commits what is uncommitted
under the plan folder first, by pathspec, so a file staged elsewhere stays out (the preflight's
`--commit-plans`; the owner was asked 15 times and said yes 15 times, 2026-12-08). It commits
nothing when the edits leave the queue with a lint problem its committed copy lacks
(`queue-problems`), and the relaunch a session makes by itself when its run ends passes no
such flag: it stops at `uncommitted-plans` and says so.
A workflow can't stop to ask in the middle of a run, so edits made while a run is going don't
block it. The summary lists them under `uncommittedPlanFiles` as not picked up.

Pass `commitTrailer` from the launching session, so each commit carries that session's
`Co-Authored-By` and `Claude-Session` lines.

**`/start-queue` reconciles `dev` before it launches** (features/31 decisions 3 and 15). It
fetches, and refuses when the checkout is not on `dev`. It fast-forwards `dev` to
`auto/integration`, then merges in what `origin/dev` holds that local `dev` lacks, then
`origin/main` if that is still missing, and the first pick carries those merges into the run.
`origin/dev` gets ahead of the local trunk when `merge-back.yml` merges `main` into it after
a release, which it does with a push of its own (owner, 2026-11-12: bring it in rather than
refuse). In that order: a merge commit on `dev` first would leave `auto/integration` unable
to fast-forward onto it. A fetch that fails, or a merge that does not complete (git refuses
one before it starts over a staged file or an edit the merge would overwrite), stops the
launch with git's message and nothing further changed: no stash, reset or resolution, and an
abort only of a merge actually in progress. It never pushes; the owner pushes `dev`, and a push
that origin refuses because the workflow's merge got there first wants a `git pull --no-rebase`
before it.

## Stopping and restarting

- **`/stop-queue`** writes `~/dev/p2p-auto/STOP`. The next pick sees it and starts
  nothing new; items in flight finish, land or park as usual, then wrap-up runs and removes the
  file. That is the clean stop. Don't stop a run by telling it to in a message (see Launching).
- **A hard stop** (TaskStop, a dead session, a closed laptop) is safe too, just less tidy. The
  queue file is the state, so running again resumes (silkie's preflight judges the dead run by
  its `RUN` marker and resumes its items without `--force`): Setup removes a stale STOP, aborts a
  rebase or merge left in progress, switches a worktree a dying park left on `wip/<id>` back to
  its slot branch (the resumed implementer is told where that work is), turns a slot's unlanded
  item commit back into uncommitted work (`reset --soft` to the merge base, sha in the setup log), and shuts down the slot devices
  and Metro a killed agent left running. Each `in-progress (<slot>)` item goes back to that slot,
  where the implementer continues from its PROGRESS.md and the worktree. An item held by a slot
  the new run doesn't have is reported as orphaned rather than started elsewhere.
- **What a dead agent can't break.** Picks, status edits and the fast-forward are one
  `queue-tool.mjs` command each, so no step half-happens. If an item landed but its status edit
  never ran, the next pick finds its `Queue item <id>.` commit after its `in progress` commit
  and marks it done ("reconciled"), instead of resuming work that's already on
  `auto/integration`. A failed status write stops the run starting new work, since the queue no
  longer matches git. `resumeFromRunId` is not the way to resume a queue run: picks depend on
  timing, so the replay diverges early.

## Where things go

- **Worktrees** live outside the repo, so Jest and Metro in the owner's checkout never see them:
  `~/dev/p2p-auto/integration` (`auto/integration`), and one per slot:
  `…/app` (`auto/app`), `…/app-2` (`auto/app-2`), `…/platform` (`auto/platform`). Setup creates
  them on the first run. `…/plan` (and `…/plan-2`, `…/plan-3` with more planners) is each plan
  slot's detached, read-only checkout, which its first plan pick creates. If one breaks (a lock
  a killed planner left, a plain directory in its place), that plan slot idles and the summary's `planSlotProblems` says why; builds carry on.
- **Commits.** One commit per item lands on `auto/integration` by fast-forward, plus
  `queue: <id> in progress (<slot>)` when it is picked and `queue: <id> done` (or the park
  status) when it finishes. Parked work goes to `wip/<id>` (`wip/<id>-2` if an earlier park left
  that branch). `dev`, the trunk (`TRUNK` in `queue-tool.mjs` and `queue-run.js`), moves by
  fast-forward at wrap-up, and only with `mergeToTrunk`; the next launch's preflight also
  brings it up to `auto/integration`, whatever `no-merge` said, and notes any change it took
  that no verify has run on. A run writes to neither `staging` nor
  `main`: those change only by pull request, and `promote` (`scripts/promote.mjs`) commits only
  on `release/*` and `hotfix/*` and is run only by a person. Nothing is pushed. This is the one
  exception to the CLAUDE.md git rule. `trunk.guard.test.mjs` fails on a `main` in either runner
  file outside the rule that forbids writing to it.
- **Decisions.** The implementer makes reversible, internal choices alone (naming, layout, a
  library within the decided stack) and records them in the item's `Decisions` field and its
  PROGRESS.md. Product, copy, privacy, cost, security, anything for Elisabeth, or anything hard
  to reverse makes the item `blocked` with a question and a proposal.
- **Deploys.** `/silkie:run` deploys unless its arguments say `no-deploy` (owner, 2026-11-15,
  and again 2026-11-21 for the plugin), and only while the deploy login is ready. With the
  config's `deploy.check`, each pick that starts a build runs the check and gives those items
  the rules it says: a run launched signed out starts deploying once the owner logs in from
  another session (through the shared `~/.aws` cache), an expired login turns deploys off from
  the next pick, an item keeps the rules it started with, and the log records each change.
  Without a check, Setup's answer holds for the run. The script's own
  default is off, so a run launched by hand deploys only when its args say so. Without it, platform items stop at `cdk synth`, assertion tests and
  cdk-nag. With it, agents may deploy to dev only, after
  checking the account id: `DEV_ACCOUNT` in the script is 416392610810, reached through the
  `p2p-dev-app` profile. The owner's personal profile is the Organization's management account
  and is never a deploy target (the owner approved these deploys without a further rehearsal,
  2026-11-08, when dev was named the sandbox).
- **Outcomes.**
  - `done <sha>`: every "Done when" criterion met.
  - `done-partial <sha>: unmet …`: landed, but one or more criteria couldn't be met for a reason
    outside the item. That is either environmental (A01: Xcode 26.4 isn't installed) or
    pre-existing (A01: the Maestro flows were never green). Each criterion is listed with its
    evidence in an `Unmet:` field. Reviewers are told to challenge each one, and one the item
    could have met is a must-fix. `done-partial` unblocks dependents, because holding A02 back
    would not get A01's gaps met. A dependent that inherits the criterion records the same gap
    the same way. "Root `npm run verify` green" is never one: the landing runs it and parks
    the item if it's red, so the runner drops it from what an implementer reports unmet.
    Implementers listed it because they hadn't run it themselves, and A18d1–A18d4 landed
    `done-partial` with every criterion met (2026-11-06).
  - `land-retry: <why>`: built and reviewed, but its landing failed for a reason outside the
    change: the full verify still past its deadline after two `--resume` runs, three landing
    attempts lost to other slots, a prepare-land agent that died, or a full verify that came
    back red (or with no pass on record, which `land` refuses). The entry records what it
    would have landed as (`Land as`), with its `Decisions`, `Unmet` and `Unverified` fields and
    For the owner lines written at the park. The next pick hands it to a free slot of its lane before
    anything new: `queue-tool pick` puts `wip/<id>` back in the slot (status
    `in-progress (<slot>) landing again`, subject `queue: <id> landing again (<slot>)`, so
    plan-changes still reads from the original pick), and the runner goes straight to
    prepare-land and land, with no implementer or reviewer. Prepare-land is told why the last
    landing failed, and a red full verify gets one fix within the quick check's reach (what the
    rebase broke), amended into the item commit before the verify runs again; each fix is listed
    in a For the owner line, since no reviewer saw it. 11 of 20 parks before this (2026-11-10 to
    11-19) were of this kind, each landed by hand with no change to the code (owner,
    2026-11-19).
  - `fix-retry: <n> must-fix left after 2 fix rounds`: reviewed, but the fix rounds ran out with
    verified must-fix findings left, none of which the gate tagged `ownerDecides` (each gate
    finding carries the tag). The park records `Left to fix` (the findings), `Commit message`
    (the implementer's, one line per bullet) and what it lands as, as `land-retry` does. The next
    pick restores `wip/<id>` uncommitted (status `in-progress (<slot>) fixing again`), and the
    runner runs one more fixer and gate round from those findings and any `Answer`, then lands
    it. A must-fix tagged `ownerDecides` (or untagged) skips the retry and asks instead.
  - **One retry per item, whatever the cause** (PLAN.md § Unblocking, 2026-11-21). A retry that
    fails, in any way but a plan changed mid-run, becomes `blocked: <owner> (see Question)`: the
    question names what failed, proposes handing it off (`/silkie:plan <id>`), and the evidence
    is on its `Partial work` branch. So the item reaches a question, never a loop. Work that
    can't be restored still becomes `needs-review`.
  - `needs-review`: a stage that **failed to run** parks the item, with the reason. A reviewer,
    verifier, gate or plan check only reads, so one that dies is run once more first
    (`readOnlyAgent`); four items had been parked as "did not run" before that. An implementer,
    fixer, prepare-land or tool command is never retried, because its first attempt may have
    got halfway. A reviewer that ran and found nothing is still a pass, with no extra rounds.
- **For the owner** lines go in one place, the "For the owner (non-blocking)" section, prefixed with the
  item id. The item carries only a pointer to that section.
- **Follow-ups** an implementer proposes become `needs-plan` items in their lane, placed directly
  after the item that proposed them, so stage planning sees them.
  Their id is past every id the queue or any plan file names (`nextId`), not just past the
  entries: features/28 reserved P58 and P59 for deferred items, and two follow-ups took both
  (2026-11-10). `queue-tool.mjs next-id` gives the same id to a session adding an item by hand.

## When dev and the run both edit QUEUE.md

Every pick and status write merges `dev` into `auto/integration`; Setup doesn't, so a run
launched after an edit on `dev` reaches the same merge. git compares lines, so the run's status
edit beside the owner's edit of the next item, or a line each side appends to For the owner, conflicts
though nothing contradicts. When `QUEUE.md` is the only conflicted file, `queue-tool` redoes the
merge item by item and field by field (`mergeQueueText`): what one side changed is taken, list
lines either side added are kept and those either side deleted are dropped, and the merge is
committed with the `Queue-Runner` trailer. Items keep `dev`'s order: file order is pick order
(after `Priority: high`), the owner reorders or marks items to reprioritize, and the run never moves an
item. Each chunk keeps the spacing it
had beside the same neighbour, so every one of the 148 versions of `QUEUE.md` in history renders
back byte for byte. Anything that throws while resolving aborts the merge like a conflict.

What only the owner can settle stops new work: a field both sides changed differently, an item
changed on one side and deleted on the other, one id given to two items, or a conflict in any
other file (but not lines both sides added at one place in another plan file: both are kept,
the run's first). The merge is aborted, leaving `auto/integration` as it was. Items in flight still land or park, their status
written without the merge (`trunkNotMerged`), and the summary's `trunkConflict` lists each
conflict with its base, run and trunk versions. The next preflight meets the same conflict
(`merge-failed`, with the same entries) and the launching session asks the owner which version
stands, an entry a question. For a queue entry or a plan file it writes the run's text over the
trunk's and commits that, so the engine's own merge passes, then writes the owner's choice on top
if it was not the run's; a conflict in any other file is the owner's merge to make
(`/silkie:run` § 1).

Two items under one id that git merged without a conflict (the A54 collision of 2026-10-29) are
caught after the merge instead: the pick fails with "two items share an id … renumber one on
dev" before any status edit, and status writes refuse an id two items share. That is a plain
pick failure, not a `trunkConflict`: renumber one on `dev` and relaunch.

## After a run

Wrap up tidies "For the owner", removing only lines a later item or landing settled, or that describe
runner state no longer true, and commits that as `queue: tidy For the owner after run`. Then
`queue-tool.mjs finish` removes the stop file, merges your queue answers and plan edits from
`dev` (anything under `plan/` that verify doesn't read, so `dev` can still fast-forward), and
reports what the diff calls for afterwards (`npm install`, a prebuild for a native module). With `mergeToTrunk: true` it also fast-forwards
`dev`. It never makes a merge commit on `dev`, and it leaves `dev` alone if
`auto/integration` holds anything verify can see that no verify has run on (your code commits
on `dev`, merged at a pick after the last landing), or if the fast-forward would overwrite an
uncommitted file in your checkout (git refuses on its own). The summary says which, and gives `mergeSteps` either way. It deletes each `wip/*`
branch whose item is `done` or `done-partial` with the landed commit its status names on the
integration branch or the trunk (that landing ran the full verify), lists any other done
item's branch to check, and says when the runner itself changed on
`auto/integration`: a run always executes the copy in your checkout, so a runner fix lands for
the next launch after the merge, not the current run.

1. Read the run summary, including `mergeSteps`, then `QUEUE.md` on `auto/integration`:
   "Waiting on the owner" and "For the owner". When "For the owner" has grown past reading, run
   `/review-plans`'s owner flag: it checks each line against the repo, asks before removing the
   settled, obsolete and duplicated ones, and lists the rest by what each takes from you. It
   keeps the section flat, one `- <id>: <text>` line each, because the runner appends there.
2. Review the commits: `git log --oneline dev..auto/integration`, and diff them by item.
3. Merge into `dev` when satisfied, following `mergeSteps` (already done with `mergeToTrunk`).
   To reject an item, revert its commit on `auto/integration`, set its status back to `ready`
   with an `Answer:` saying what to change, and commit.
4. Answer questions on `dev`. On the item, write `Answer:` and set `Status: ready`, then delete
   its line under "Waiting on the owner". Every pick merges `dev` into `auto/integration`, so a
   commit on `dev` reaches a run that is already going. Uncommitted edits don't.
   **Merge `auto/integration` into `dev` before editing `QUEUE.md` there**, or the two copies
   diverge and the next pick stops the run on the conflict. `mergeToTrunk` keeps them level.
5. Parked work (`needs-review`) is on `wip/<id>`, or the branch the item's `Partial work` field
   names. Either continue it in an interactive session, or discard the branch and set the item
   back to `ready`. A `land-retry` or `fix-retry` item needs nothing: the next run takes it.
   A retry that failed asks a question: answer it, then set `land-retry` or `fix-retry` (the
   fix round reads the `Answer`) to give it another.

## Properties worth preserving if you edit the script

- **The script decides; `queue-tool.mjs` does the bookkeeping.** A workflow script has no file
  or shell access, so every queue read and status edit used to be a model reading or
  hand-editing the whole file: about eight cold-started agents per item, each 35–58K tokens of
  context before doing anything, under the lock, with results nobody checked. Now an agent runs
  one tool command and returns its JSON. Keep parsing, scheduling and edits in the tool, where
  `npm run test:runner` covers them, and keep the agents to judgment.
- **One lock serializes every write to `auto/integration` and `QUEUE.md`:** picks, parks and
  the fast-forward. Everything slow runs outside it: implement, review, and prepare-land's plan
  check, commit, rebase and verify. Landing used to hold the lock through a rebase and a verify
  that the runner's own status commits always triggered.
- **Only what verify can see makes an item verify again.** That is everything outside `plan/`,
  plus `plan/expense-tracker-epic/references/`, which `outcome-instruments.parity.test.ts`
  reads. The rest of `plan/` is prose no test opens; exempting it keeps a stage-planning commit
  on `dev` from re-verifying every item in flight. A test in `queue-tool.test.mjs` scans the
  source for reads of the plan directory and fails if one reaches past `references/`.
  `queue-tool rebase` reads the slot's base before rebasing (a shell variable doesn't survive an
  agent's Bash calls, and a base recomputed after the rebase is the new head), says whether
  verify is needed, and records the sha it rebased onto in the slot's git dir. Prepare-land
  runs the full verify on every item through `queue-tool verify`, which runs the config's
  `verify.full` itself and, on exit 0 with the worktree untouched, records the committed tree it
  saw. `land` takes `--verified-at` (the commit the rebase went onto), refuses unless that
  record matches the slot branch's tree and the rebase's onto, rebases over exempt moves itself,
  and sends anything else back. It writes the item's `Verified` line from the record. A refusal
  for want of a pass comes back `unverified`, and the runner parks the item for review rather
  than preparing again, since a second verify of the same red tree would fail the same way. Until
  2026-11-20 `land` took an agent's `--verify-passed`, and only when the rebase moved code, so
  an item whose base hadn't moved landed on the agent's word alone. `finish` applies
  the same rule to `dev`: it fast-forwards only to a tree some verify has seen.
- **A runtime move is recorded at landing, never stopped on** (A137). `land` compares
  `apps/mobile/fingerprint.production.json` at auto/integration's head with the slot's
  (`runtimeMove`) and, when they differ, writes a `Runtime` field and For the owner lines naming
  each moved platform with both short hashes and its changed sources, and binary-only inputs
  apart.
- **Every status write merges `dev` first:** picks, parks and landings, so the runner's edit
  lands on top of a newer one of yours (your answer under "Waiting on the owner", a rescope's last
  line) rather than beside it. A merge that leaves a real conflict stops picks but never a
  status write: an item that finished is recorded either way.
- **The plan slot never makes anything `ready`.** It writes `planned` at most, and its write is
  refused if the entry changed on `dev` after the pick.
- **A red verify never lands, and neither does an unrun one.** The fixer's and the gate's quick
  checks and prepare-land's full verify are each checked, and a red one parks the item, as does
  a prepare-land that returns ready without having run the full verify. Before slots, landing re-ran verify after almost
  every rebase, which hid that the fix round's result went unread.
- **`dev` owns the plans; a run never acts on a stale one.** `QUEUE.md` and the plan files have
  two writable copies: you edit on `dev`, and the runner writes statuses on `auto/integration`.
  `dev` is merged in at every pick, under the lock. A conflict stops new picks. Before landing,
  `plan-changes` lists your commits on `dev` since the item's `queue: <id> in progress` commit
  (a fixed subject, so a resumed item is checked against its original pick), minus the runner's
  own. A change to the item's block parks it as `needs-review: plan changed on dev mid-run`;
  a plan-file commit is read by the prepare-land agent, which parks it only if the commit
  touches that item's section. prepare-land runs outside the lock, minutes before the
  fast-forward, so `land` repeats the check under the lock: a block change parks the item, and
  a plan-file commit prepare-land didn't judge (`--plan-judged`) sends it back to be read.
- **The runner's commits are marked, not guessed.** Its status commits carry a
  `Queue-Runner:` trailer and its item commits a `Queue item <id>.` line, and those are what
  `plan-changes` and the reconcile skip. A `queue: ` subject is not enough: you use it too
  (`edf1cc5` rewrote item plans under one). Runs from before the trailer are recognized by their
  exact subjects, but only for commits older than the first trailered one.
- **Every pick accounts for slots that finished while it waited for the lock.** An item's last
  locked step can release the lock just before its slot leaves `busy`; without the recheck a
  run could end with that slot's next item still ready.
- **A slot holding work nobody owns gets nothing new.** A pick won't start an item on top of
  changes or commits that no `in-progress (<slot>)` item claims; it reports the slot instead.
- **A finished item is never picked again in the same run**, whatever the queue says, so a
  status edit that failed can't turn into a second attempt.
- **Landing conflicts.** A conflict confined to the root `package-lock.json`, which slots
  rewrite whenever an item installs a package, takes `auto/integration`'s copy
  (`checkout --ours`: during a rebase "ours" is the branch being rebased onto) and re-runs
  `npm install` on top of it. Any other conflict is resolved in the run, once per item:
  prepare-land returns the files, a `resolve:<id>` agent rebases with
  `queue-tool rebase --keep-conflict`, combines both sides and runs the quick check
  `--since auto/integration`, and a `gate:<id>:conflict` reviews only what the resolution
  changed (`git range-diff` against the commit that was reviewed), its must-fix findings
  verified like any other. Then prepare-land runs again, full verify included, and the item's
  Decisions say a conflict was resolved. A resolver that can't keep both sides (two migration
  baselines, two answers to one question), a red check, a confirmed gate finding or a second
  conflict parks the item as before. Parking used to be the only answer: 6 of 19 parks, each a
  round trip through the owner and a second full review of a change that had passed one (A18d1,
  2026-11-06). The resolved tree is new, so `land` wants a fresh `queue-tool verify` pass
  for it, although the slot by then sits on `auto/integration`.
  Feature `PROGRESS.md` files merge with git's `union` driver (`.gitattributes`): slots in
  parallel append to the same one, and on the first slots run A41 and A52 both wrote
  `features/22-follow-ups/PROGRESS.md`, which parked A52 on a conflict in prose.
- **Parking is one `queue-tool park` command, and it empties the slot branch.** It aborts a
  rebase left in progress, commits uncommitted work on the slot branch, points `wip/<id>` (or
  the next free suffix) at everything `auto/integration` lacks, resets the slot, and writes the
  status, checking first that the status write can succeed so a refused park leaves the item
  resumable in its slot. A landing that fails after its commit leaves a clean tree, so a park
  that saved only uncommitted work found nothing and left the commit under the slot's next
  item. This was an agent following five git steps: the permission classifier refused its
  `reset --hard` twice and the agent died twice, and each stopped the run with the queue
  wrong. Untracked files that look secret go to `p2p-auto/quarantine/<id>/`, never a commit.
- **Agents that only relay a tool command run on Haiku** (`TOOL_MODEL`): picks, landings,
  parks, plan writes and the preflight. Each cost about 55K tokens on the session's model, 15%
  of a run, to run one Bash call. Setup's `probe:tool-runner` checks the model can run a
  command and relay its JSON, and the run falls back to the session's model if not. The first
  live probe (2026-11-07) fell back: its field was named `echoed`, Haiku read that as "what the
  command echoed" and put the whole output in it, so the field is now `probe` and the prompt
  says to copy each field by name. Check the next run's record: `pick`, `park` and
  `preflight:plans` should show `claude-haiku`, or `claude-sonnet` after a failed probe. `pick`
  prints `assigned`, the length of its list, and the script stops the run if the relayed list
  is shorter: a dropped assignment would leave an item in-progress with no slot on it.
- **The gate reviews the fix delta.** The fixer snapshots the tree (`git write-tree`) before
  editing, and the gate diffs against it rather than re-reviewing the whole change. Without a
  tree sha it falls back to the whole change.
- **Every agent's model is named, never inherited.** Left unset, an agent runs on the model
  of the session that launched the run, which was Opus for 17 runs and Sonnet for 15
  (2026-10-28 to 11-06). On Sonnet, implementers drew twice the must-fix findings per item
  (1.4 against 0.7) and the platform lane's security reviewer ran there 12 times in 13: both
  confounded by which items ran when, but neither was a choice. The script sets `opus` for
  everything that judges: the implementer, fixer, conflict resolver, planner, plan check and the
  platform lane's reviewers and gate; `sonnet` for setup, prepare-land and wrap-up, which follow
  fixed steps; and `haiku` for the one-command agents. Judging ran on `fable` from 2026-11-07
  and went back to `opus` on 2026-11-10 (owner), after a run hit the Fable usage limit and two
  implementers died mid-item. A reviewer with an agent type takes the model in its definition
  under `.claude/agents/`, which the script must not override: `opus` for the staff-eng and
  tests reviewers, product-gate and the verifier (its refute rate was 17% against Opus
  reviewers), and `sonnet`, on trial since 2026-11-06, for visual-qa (89% of its findings were
  confirmed on Opus; compare after a few UI items).
  Setup probes each pinned model and falls back to the session's for one that doesn't resolve;
  a failed tool-runner probe falls back to the steps model, not the session's, since a pick is
  one Bash call whichever model relays it. A test fails if any agent is left with neither a
  model nor an agent type.
- **Nothing reaches a fix unverified,** gate findings included. This is the same rule as
  design-update. Over 748 verdicts the verifier refuted 17% and flagged 28 unsound fixes, so
  it stays; what changed is its cost. Findings from the tests and staff-eng reviewers (84% and
  86% confirmed) share a verifier, four at most, told to judge each on its own evidence.
  Product and security findings (about 40% refuted) and visual-qa's keep one each. A finding
  a shared verifier returns no verdict for gets its own, so batching never parks an item. If
  the refuted share of batched findings drops well below 15%, the batch is rubber-stamping:
  set `VERIFY_BATCH` back to 1.
- **Visual QA captures first and judges second.** Its median run was 13 minutes and about 220
  model turns, 43% of it the model between tool calls: 38 shell commands to find what changed,
  about 70 taps and screenshots to reach it, 15 scripts poking app state through Metro's
  debugger and 11 ad hoc Pillow measurements. Now the implementer's `visualChecks` say which
  screens changed and how to reach them, `scripts/qa-capture.mjs` runs
  `apps/mobile/.maestro/capture/tabs.yaml` plus the item's own capture flows with no turns
  (about 20 seconds a screenshot, hierarchy included), and `scripts/qa-measure.mjs` lists small
  tap targets, estimated contrast and dominant colours for the agent to judge. Spanish and the
  colour-blind-safe palette are checked beyond the tabs only where the brief says copy is tight
  or category colours render. A state no flow reaches still costs a hand capture through the
  mobile MCP, so an implementer that skips the capture flow moves its cost to the reviewer.
- **The implementer proves its tests before review.** Of the tests reviewer's findings, about
  42% were a branch or failure path with no test and 27% a test that passes without the code
  it covers (a keyword tally over 408 findings, 2026-11-06), so the implement prompt asks for
  both checks before "done". The reviewer still looks; the aim is fewer fix rounds.
- **A stage that didn't run is not a pass.** `agent()` returns null for a dead or unresolvable
  agent, and `.filter(Boolean)` turns that into "no findings". Count the nulls before
  filtering. A pick that didn't run stops the run; it is not an empty queue.
- **An item still unfinished after 3 implement rounds is parked, not forced.** That means the
  plan sized it too big, and the fix is to split it in `QUEUE.md`.
- **No watchdog is possible:** the workflow runtime has no timers. Hangs are prevented instead,
  by the TIME LIMITS and NETWORK rules every slot agent gets, and a stalled slot no longer stalls
  the run. A08 lost an hour to four hung emulator calls, and A12b three hours to one fetch.

## Verify policy

**A deadline is not a failure.** Each step that passes is noted against the files' git tree
(`node_modules/.cache/verify/steps-<slot>.json`), and `verify --resume` on the same files runs
only what has not passed, still vouching for every step and still recording the tree for
`promote` and `deploy`. Prepare-land resumes a full verify that ended `VERIFY FAIL timeout` up
to twice before calling it a `land-retry`. Before the verify it runs `queue-tool
refresh-fingerprint`, which regenerates `apps/mobile/fingerprint.production.json` and folds a
changed copy into the item commit: three items had parked on a stale one (A201a2, A143b, A72d),
since nothing earlier regenerates it. `land` records any runtime move that makes, as always.

The implementer, the fixer and the gate run `scripts/verify.mjs --quick` (Prettier, typecheck,
ESLint and related tests for what differs from HEAD; the conflict resolver runs it
`--since auto/integration`, since its work is already committed). The full verify runs once per item, in
prepare-land after the rebase, with `--since <onto>` so the Metro export and the Portal's
Playwright smoke run only when something they read differs. A red full verify at landing parks the
item as `land-retry`, whose one retry may fix what the rebase broke, so the implementer runs the full one itself when it touches a coverage threshold or
jest.config.js. Before this, every stage ran the whole chain (the implementer's baseline, then
the implementer, each fix round and each gate), serial and with Jest at every core, and a slow
run past the Bash tool's 10 minutes left orphaned workers behind. The load average reached 50-64
with three slots busy (2026-11-05). If landing parks too many items on coverage or the bundle,
move a full run back to the fixer.
