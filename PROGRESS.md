# Progress

## 2026-11-18: phase 0, extraction

- Repo created at `~/dev/queue-engine` (working name) from P2P `dev` at d271861e with
  `git filter-repo`, following both homes the files have had (`.claude/workflows/` until
  2026-11-13, then `.claude/queue/`): 61 commits, the first "Add work queue and queue-run
  workflow". `git subtree split` kept only the 10 since the move. Layout: `engine/` holds the
  runner, the tool and their tests; `docs/queue-notes.md` is P2P's `.claude/queue/CLAUDE.md`
  as it stood, still in P2P's terms (phase 1 rewrites it as the engine's docs).
- `npm test`: 258 tests, 256 pass, 2 skipped, 0 fail (Node 24.22).
  - 64 tests copied P2P's `.gitattributes` (the `union` driver for `PROGRESS.md`): now
    `test/fixtures/gitattributes`, a copy of P2P's, until phase 1 derives it from the config.
  - Skipped as P2P-side guards, still run by P2P's own copy: the scan that P2P's
    `apps packages infra` read nothing under `plan/` but `references/`, and the pod-install
    guard that runs P2P's `check-cocoapods.ts`. Both move back into P2P in phase 3.
- P2P untouched: its `.claude/queue/` still runs every queue run until phase 3.
- Plugin capabilities read from the Claude Code docs: PLAN.md § What the plugin system
  allows. Open: whether a Workflow's `agentType` takes a scoped `<plugin>:<name>`, which the
  first live run's Setup probes settle; and the owner's call on P2P running a pinned copy.

Next: phase 1 (config, fixture project, prompt-parity test).

## 2026-11-18: phase 1, stage A (exact parity)

- `engine/config.mjs` loads and checks `.claude/queue.config.mjs`. queue-tool configures itself
  from `--repo` (`configure()` sets live bindings, so importers see the values); `config`
  prints the resolved config with `tool` set to its own path, for `/run` to pass as
  `args.project`. Land hooks replace the fingerprint code: P2P's runtime move is
  `test/fixtures/p2p/.claude/queue/runtime-move.mjs`, returning a field and owner lines
  (`landNotes` on the land result, where `runtimeMove` was).
- The runner takes everything P2P-specific from `args.project`: `render()` fills `{{name}}`
  templates and throws on one a prompt doesn't supply. P2P's fixture config
  (`test/fixtures/p2p/.claude/queue.config.mjs`) carries 26 fragments under
  `queue/prompts/`, cut from the frozen copy by a script (template-literal source to template
  text, every `${…}` mapped or it failed), not retyped.
- **Parity** (`npm run parity`, in `npm run verify`): runs `engine/queue-run.test.mjs` on
  `test/parity/queue-run.baseline.js` (the runner as extracted, 3cada81) and on the configured
  one, recording every agent call, keyed by test line. 101 runs, 2190 calls identical. Set
  aside, in `test/parity/allowed.mjs`: the land schema's `runtimeMove`→`landNotes`, and timing
  noise measured with `--self` (the copy against itself): a pick's `--busy`/`--exclude` and the
  number of picks. Shown to fail: one word changed in one fragment fails 351 calls. Every
  fragment is reached by some test (the AVD one needed a new test, `slot devices`).
- Pronouns stay as P2P had them ("He reads every plan") until stage B rewords them.

Next, stage B: engine defaults for every text key, a sample project (one lane, no devices,
no deploys) whose prompts carry nothing of P2P, deliberate renames (`awsDevReady`, `forNick`)
as listed differences, the trunk guard generalized to "the engine names no project branch",
config validation tests, and docs/queue-notes.md rewritten as the engine's docs.

## 2026-11-18: phase 1, stage B (the engine on its own)

- Engine wording for every text key (`engine/prompts/`) and default reviewer lenses; the config
  refuses text and top-level keys it doesn't read, a lane prefix used twice, and a `visual`
  reviewer without `devices.visualQa` (`engine/config.test.mjs`).
- Agent-facing names generalized: `forOwner`, `waitingOnOwner`, `deployReady`, `allowDeploy`;
  pronouns name the owner. Each is a listed rename in `test/parity/allowed.mjs`; the harness
  answers the extracted copy in its old names, so parity still covers every scenario (101 runs,
  2190 calls).
- `test/fixtures/sample` (one lane `web`, owner Sam, trunk `main`, nothing else) and
  `engine/sample-project.test.mjs`: every stage runs, and no prompt or schema holds a P2P word
  (the owner's name, Elisabeth, iOS, simulator, dev, staging, apps/mobile, …). It found two leaks, both
  fixed: "a dev server" in the default wording, and the setup schema's device fields.
- The trunk guard now holds the engine to naming no project branch in code.
- README.md: layout and the config reference.

## 2026-11-18: phase 1 review, and its fixes

A fresh reviewer read 3cada81..HEAD for what parity can't see. Eight findings, each checked
against the code before fixing:

1. **Fixed.** queue-tool loaded its config from `--repo` (auto/integration): P2P's existing
   integration worktree has none, so the first pick after the switch would fail, and the tool
   and the runner could read different lanes. Every tool command now passes `--project
<owner's checkout>`, where `config` read the runner's (a flag after the command, so P2P's
   `node …/queue-tool.mjs *` allow rule still matches). Test: `engine/config.test.mjs` § the
   queue-tool CLI.
2. **Fixed.** `config` now configures queue-tool and loads the land hooks, so a bad pattern or a
   missing hook stops `/run` before Setup.
3. **Fixed.** Config values are type-checked; `devices` and `deploy` shapes are checked; every
   text is rendered (`touchedUi`, `userFacing`, `resolveCollide` weren't).
4. **Fixed.** Every template's placeholders are checked against what its prompt supplies when
   the config loads; a reviewer prompt needs `{{context}}`.
5. **Fixed.** A lane with `reviewers: []` is refused.
6. **Fixed.** "For <owner>" lines in the reconcile note, the `p2p-queue-rebase.json` state file
   (now `queue-engine-rebase.json`), and the dead `AVD_CONFIG`.
7. **Fixed.** The owner's name is escaped in the legacy-subject pattern.
8. **Recorded** in PLAN.md phase 3: what P2P sees change at the switch.

`npm run verify`: 270 pass, 2 skipped, parity 101 runs, 2190 calls (the new `--project` flag
listed in `allowed.mjs`).

Phase 1 done. Next: phase 2 (the skills: `/run`, `/stop`, the merged `/plan`, `/brainstorm`).

## 2026-11-19: P2P's landing improvements folded in

P2P's queue moved on after the extraction (cdbec1b9, 3a2e05c2, cb34d307, to P2P `dev` at
cb34d307). All of it is in the engine:

- **Generic, as P2P wrote it:** at most two landing verifies at once (`LANDING_VERIFIES`), each
  logging its seconds (`verifySeconds`); the `land-retry` status: a landing that failed for a
  reason outside the change (a verify past its deadline, three lost races, a prepare-land that
  died) parks with its outcome on record, and the next pick restores `wip/<id>` and lands it
  without building or reviewing it again, once; `removeField`.
- **Made config:** the 6.9" slot simulator (`devices.simulator`); verify's `--resume` and its
  timeout line (`verify.resumes`, `verify.landing`; the engine's default has no resume);
  `refresh-fingerprint` became `refresh`, a generated file a landing must carry current
  (`refresh: { file, command, cwd, title }`; P2P's is the production fingerprint), with any
  runtime move reported through the land hook.
- P2P's tests came across with them; the stub harness got the same two changes. The parity
  baseline is now P2P's runner at cb34d307, and its fragments were re-cut from it by the same
  script: they differ from the old ones in exactly the simulator text. Parity: 117 runs, 2581
  calls identical, with `refresh-fingerprint`→`refresh` and the timeout description listed.
  `npm run verify`: 297 pass, 2 skipped.

## 2026-11-19: named silkie

The owner named it `silkie`, after the household spirit that does the work overnight (from the
brownie direction; "silkie-smooth-system" was too long). The repo moved to `~/dev/silkie`, the
package and README took the name, a project's config is `.claude/silkie.config.mjs`, and the
rebase record in a slot's git dir is `silkie-rebase.json`. Commands will be `/silkie:run`,
`/silkie:plan` and so on. Entries above keep the name they were written under.

## 2026-11-19: packaged, with /silkie:brainstorm

- The repo is a Claude Code plugin (`.claude-plugin/plugin.json`) and its own local marketplace
  (`.claude-plugin/marketplace.json`); `claude plugin validate .` passes, and
  `claude --plugin-dir ~/dev/silkie plugin details silkie` lists the skill (about 110 tokens a
  session, 3.2k when invoked). A throwaway `claude plugin init demo` scaffolded into
  `~/.claude/skills/demo`, where it would auto-load; removed at once.
- `skills/brainstorm/SKILL.md`, ahead of phase 2's other skills because a second project needs
  it first: new-project and feature modes, a resumable session log, research by background
  agents, a scope cut and a devil's-advocate read before anything is written, then the
  constitution, spec, decisions, milestones, config, queue, `.gitattributes` and `CLAUDE.md`.
- `templates/` (queue, config, `.gitattributes`), and `engine/templates.test.mjs`: filled as
  the skill fills them, the config loads, the queue parses and `next-id` continues it.
- Not yet tried on a real project: the new project's first session is its test.

## 2026-11-19: phase 2, the skills

- **`/silkie:run`** (`skills/run/`), ported from P2P's `start-queue`. Its logic is
  `engine/launch.mjs preflight`, so a test reaches it: the arguments (a number for `maxItems`, a
  lane, `no-merge`, `allowDeploy`, `plan 0-3`, `updates 15|60|none`; any other word is refused,
  as the run refuses a key), the `ready` count per lane, and the trunk brought up to date in
  P2P's order: on the trunk; fetch its upstream's remote, if any (no remote: skipped and said);
  fast-forward to `auto/integration`; merge the upstream, then each `alsoMerge` ref (a new
  config key; P2P's fixture names `origin/main`); never a stash, reset or resolution, and an
  abort only of a merge in progress. It prints the Workflow's `scriptPath` and `args`, with
  `project` the resolved config; the session adds `commitTrailer`. The skill names the script as
  `${CLAUDE_PLUGIN_ROOT}/engine/…`, per phase 0's finding that the root is substituted in a
  skill's body but not set in Bash.
- **`/silkie:stop`**: `launch.mjs stop` writes `STOP` under the config's worktree root.
- **`/silkie:plan`**, `plan-session` and `review-plans` merged (decision 2): one table of the
  queue, then routing: `planned` to readiness review and approval, `Question` to its answer,
  `needs-plan` planned with the owner, the slot's give-ups redrafted with its own prompts. The
  owner flag is a mode, `--for-owner` (PLAN.md § Open, settled as a proposal).
- **`agents/finding-verifier.md`**, P2P's without its React Native specifics. The engine's
  default `verifier` is now `silkie:finding-verifier`; P2P's fixture pins its own
  `finding-verifier` until phase 3, so parity is unchanged by it.
- The run's "Waiting on" line for a question item names `/silkie:plan <id>` where it said
  `/review-plans <id>` (listed in `test/parity/allowed.mjs`), and a stop reports
  `/silkie:stop`.
- `engine/launch.test.mjs` (19 tests): the arguments, the planners' leftovers, and preflight
  against temporary repos made from `test/fixtures/sample` (no remote, an origin that moved, an
  `alsoMerge` ref, a conflicting merge aborted, a failed fetch, uncommitted plan edits, a dry
  run), and the args it hands over run through the stub harness to Setup, probing
  `silkie:finding-verifier`. The trunk guard covers `launch.mjs`.
- `claude plugin validate .` passes (one warning: no icon); `plugin details silkie` lists
  brainstorm, plan, run, stop and the finding-verifier agent. A dry preflight of the waiting
  project (read only, `--dry-run`) finds 2 ready items, no remote, and would launch.

Proposals (the smallest option taken; the owner's to confirm):

1. `--for-owner` is a mode of `/silkie:plan`, not its own skill.
2. `/silkie:run`'s defaults are the run's own, not P2P's: merge at wrap-up (as P2P), but one
   planner and the config's slot counts (P2P passed `plan 3` and three slots a lane), and
   deploys only with `allowDeploy` (P2P deployed unless `no-deploy`). P2P's switch sets its
   slots in its config and passes `allowDeploy`, or the config grows run defaults.
3. Uncommitted plan edits are committed only after asking (P2P's owner had a standing yes).
4. No session-side deploy check before launch (P2P's `aws sts` account check): Setup's
   `deploy.setup` check runs in the run, which then continues without deploys. P2P may want a
   `deploy.preflight` command back at its switch.

Still open: whether a Workflow's `agentType` takes the scoped `silkie:finding-verifier`. The
first `maxItems: 1` run answers it in Setup's probes, which stop before git is touched
(`agent-types-missing`). Next: that run in the waiting project, after refreshing the plugin.

## 2026-11-19: review fixes to the launch, and opt-in identity keys

- **Preflight order** (`engine/launch.mjs`): on the trunk, then no run in progress, then
  uncommitted plan edits (reported as `uncommitted-plans` before anything moves; git refused the
  fast-forward over a dirty `QUEUE.md`, which read as `trunk-diverged`), committed first with
  `--commit-plans`, then fetch, the run's work, the upstream and `alsoMerge`, and only then the
  `ready` count: work the trunk takes can make an item ready or done, and `nothing-ready` no
  longer stops before the upstream is merged.
- **A second launch**: the runner keeps no marker of a live run, so the preflight refuses on any
  `in-progress` item on `auto/integration`, in the integration worktree or on the trunk
  (`run-in-progress`). `--force` launches over them; `/silkie:run` passes it only after the
  owner says the last run ended.
- **Arguments**: a switch with a value (`no-merge=false`, `allowDeploy=false`, `deploy=no`) is
  refused rather than read as the switch; `updates` checks its own keys only (`updates
constructor` is refused); `notPlanned` names `needs-plan` items in lanes the run doesn't take;
  a lane id may not be one of the run's words (`plan`, `deploy`, `updates`, …).
- **`worktreeRoot`** is resolved once in the config (`~/` expanded, a relative path refused), so
  `/silkie:stop`, the preflight's `integration` and the runner's `STOP` agree.
- **`/silkie:run`** passes its arguments and attribution lines through a quoted heredoc
  (`--stdin`: `args: …`, `trailer: …`), repeats the same input on a second preflight
  (`--commit-plans`, `--force`), and every skill quotes `${CLAUDE_PLUGIN_ROOT}`. The preflight
  hands back `commitTrailer` in `args`.
- **Identity keys**, all unset by default (parity unchanged): `commitTrailers`, `gitEnv`,
  `redactPaths`, `preMergeCheck` (README's config table).

Proposals (the smallest option taken; the owner's to confirm):

1. After `--commit-plans`, the trunk can no longer fast-forward to `auto/integration`, so the
   preflight merges it (a merge commit on the trunk; a conflict is aborted and reported as
   `merge-failed`, the plan commit kept). The alternative, fast-forward first and commit after,
   only works when the edits don't touch a file the run changed, which `QUEUE.md` always is.
2. A live run is detected by `in-progress` statuses. A run that died leaves them too, hence
   `--force`. An exact signal would be a marker Setup writes under the worktree root and
   wrap-up removes; not added, since the runner's prompts would change for P2P.
3. `redactPaths` and `preMergeCheck` also gate the preflight's fast-forward to the last run's
   work (else a run the wrap-up refused would reach the trunk at the next launch). The
   preflight needs the integration worktree to run `preMergeCheck` in, and stops without it.
4. `redactPaths` covers what queue-tool writes (every spec: summaries, problems, Unmet,
   For <owner>, Decisions, planner drafts, park reasons). Files agents edit directly are left
   to the trunk guard, which looks at added lines and commit messages only, so removing a path
   is never blocked; the project path is caught as part of the home folder.
5. `gitEnv` is given to git (and to `preMergeCheck`), not to the verify or refresh commands.

## 2026-11-20: landed items' wip branches deleted at wrap-up

- Folded from P2P 23cbc658: `finish` deletes a done item's `wip/<id>` once the commit its
  status names is on the integration branch or the trunk, and reports them as `deletedWip`;
  a done item whose status names no such commit keeps its branch in `staleWip`, as before.
  The runner logs both, and the stub harness returns an empty `deletedWip`.
- The parity baseline is now P2P's runner at 23cbc658. Parity: 117 runs, 2581 calls
  identical. `npm test`: 355 tests, 353 pass, 2 skipped.

## 2026-11-21: the landing verify is the tool's, not an agent's word

- `queue-tool verify` runs the config's `verify.full` in the slot and, on exit 0 with the
  worktree untouched and HEAD unmoved, records the committed tree it saw (`silkie-verify.json`
  in the slot's git dir). `land` refuses any tree without that record (`unverified`, which the
  runner parks as `needs-review: landing verify did not pass`) and writes the item's `Verified`
  line from it. Until now `land` took prepare-land's `--verify-passed`, and only when the
  rebase had moved code, so an item whose base hadn't moved landed on the agent's word.
- `verify.full` may name only `{{slot.id}}`, `{{slot.dir}}`, `{{slot.branch}}` and `{{since}}`,
  which the tool can fill; the config refuses anything else.
- A verify that writes an untracked, unignored file into the worktree now counts as failed: a
  project's first run on this engine shows whether its verify does.
- Listed in `test/parity/allowed.mjs`: the verify step's wording, `--verify-passed` gone, the
  runner's `Verified` field gone, the land schema's `unverified`. Parity: 118 runs, 2581 calls
  identical. `npm test`: 366 tests, 364 pass, 2 skipped.
- A P2P audit the same day: P2P's runner is byte-identical to the parity baseline (23cbc658),
  and its only later tooling commit (075f4654, the start note) is 9140a67 here.

## 2026-11-21: P2P switched to the engine (phase 3)

- Stage A: P2P carries the config and its fragments (from `test/fixtures/p2p/`, three slots
  per lane, its own `finding-verifier`), the land hook, and its own test of the two guards the
  engine skips. Its verify needed no change: everything it writes is ignored, and it takes
  `--since` and `--resume` as `queue-tool verify` appends them.
- Projects load `~/dev/silkie-live` (PLAN.md: projects load a live worktree), and `npm run
release` moves it to `main`.
- The first run, `/silkie:run 1 allowDeploy plan 0`, landed A276 with a `Verified` line from
  `queue-tool verify` (240s) and fast-forwarded P2P's trunk. Two findings: the item's
  Unverified field held 17 reviewer notes, duplicates and "full verify not run" among them
  (fixed in 3df5b60), and visual QA started Metro with P2P's demo seed, which skips the
  onboarding its capture flow starts at (P2P's own fragment, fixed there).
- Stage B: P2P's runner, tool, their tests, its trunk guard and its four queue commands are
  deleted, and its docs point here. The parity check is retired (`test/parity/`,
  `scripts/parity.mjs`, the harness's baseline mode); `test/fixtures/p2p/` stays as the
  runner's full-featured fixture.

## 2026-11-21: `/silk`, deploys that follow the login

- **Deploys follow the login.** The config's optional `deploy.check: { command, expect? }` is
  run by `queue-tool pick --deploy-check` whenever a pick starts a build (20s; ready on exit 0
  and, with `expect`, that exact output). The runner passes the flag when the run may deploy and
  the config has a check, and gives those items `deploy.allowed` or `deploy.denied` from the
  answer, so a run launched signed out deploys from the first pick after a login made elsewhere,
  and an expired login turns deploys off from the next pick. An item keeps the rules it started
  with; the log records each change. Without a check, Setup's answer holds as before. Default
  on unless `no-deploy` (c1ed51d, the same day) settles 2026-11-19's proposals 2 and 4.
- **`/silk`** (`skills/silk/SKILL.md`): the preflight and background launch of `/silkie:run`,
  then `/silkie:plan` §§ 0 to 6 beside the run, both followed from their files. The bare
  `/silk` resolves for a plugin skill: probed headless with `--plugin-dir`, its first act was
  reading run's and plan's files (a made-up name is refused).
- **Plan's watch**: `launch.mjs questions` lists the items parked on the owner's answer, on
  `auto/integration` and the trunk; `--watch <s>` prints each new one once and `run-ended`
  when nothing is in progress, as a Monitor's events. Plan § 1b keeps it for the run, re-armed
  with `--seen` at each 30-minute expiry; § 4 gains **Hand off to a fresh session** (the line
  `/silkie:plan <id>`); § 6 offers to start the run instead of naming `/silkie:run`.
- **Remote Control** can't be turned on or named by a skill: `silk` tells a session not yet
  connected to paste `/rc silk q <MM/DD>`. The owner's `~/.zshrc` has
  `silk() { claude --remote-control "silk q $(date +%m/%d)" "/silk${*:+ $*}"; }` (owner,
  2026-11-21), so `silk` in a project starts the named session and the command together.
- Released to `~/dev/silkie-live` (99d6b28); P2P's config has the check (P2P 8f27a01a). P2P
  had no `ready` item at release, so its first `/silk` plans (A277's question) and launches
  nothing; a launch beside planning is still to be seen in a real project.
- To confirm at the first run: that a login made in another terminal reaches the run's agents
  (through the shared `~/.aws` cache).

## 2026-11-21: Unblocking Part 1, the runner retries mechanical parks once

- **Land retry for a red verify.** A full verify that comes back red at landing, or a landing
  `land` refuses as `unverified`, parks as `land-retry: verify failed after the rebase: …` (or
  `landing verify did not pass: …`) instead of `needs-review`. The retry's prepare-land is told
  why and gets one fix within the quick check's reach, amended into the item commit before the
  verify runs again; it lists each fix in `retryFixed`, which lands as a For the owner line, since
  no reviewer saw it.
- **`fix-retry`.** The fix-round gate tags each finding `ownerDecides`. Must-fix left after the
  two rounds, none tagged, parks as `fix-retry` with `Left to fix`, `Commit message` and
  `Land as`; the next pick restores `wip/<id>` (`in-progress (<slot>) fixing again`) and the
  runner runs one more fixer and gate round (`fix:<id>:r3`), then lands. One tagged, or untagged,
  asks the owner at once, with the finding as the question and its suggestion as the proposal.
- **One retry, then a question.** Any failure of a retried item but a plan changed mid-run
  (red again, a fixer or gate that stops, must-fix left, a conflict it can't resolve) becomes
  `blocked: <owner> (see Question)`, proposing a hand-off with `/silkie:plan <id>`, so plan's
  watch asks it. Unchanged: plan changed, implementer died, review incomplete.
- Not converted: the conflict resolver's own red verify (`verify failed after the rebase conflict
… was resolved`) stays `needs-review`, since a retry would land a resolution no gate reviewed.
- Field names take no hyphen (the parser's `[\w ]`), hence `Left to fix`. The queue parser now
  keeps a field's sub-bullets line by line, which carries the commit message across runs.
- `npm run verify`: 400 tests, 398 pass, 2 skipped. Projects see it at the next release.

## 2026-11-21: Unblocking Part 2's last piece, fixing parked work in a hand-off

- Plan § 4b: for an item with a `Partial work` branch, "Talk it through" checks that branch out
  in a scratchpad worktree, reproduces the failure with the config's `verify.quick` (slot id
  `handoff`), fixes it within the item's plan, shows the owner the diff, and on their OK
  commits on the branch and sets `land-retry: fixed by hand (<sha>)` or `fix-retry`, with an
  `Answer`. The pick's restore folds that commit into the item commit (tested), so nothing in
  the engine changed.
- Only reviewed work (`Land as` on the entry) goes back this way: a land retry skips review,
  and the owner's OK on the diff stands in for it. Unreviewed work is read to answer the
  question, then goes back as `ready`.
- Commits on the wip branch are allowed mid-run (§ 5's one exception to "only under planDir"):
  no run reads the branch until the item's status lets a pick take it.

## 2026-11-28: the run's marker; a dead run recovers itself; the watch's end signal

PLAN.md § "Plan's watch ends while the run still goes; a dead run recovers itself", both parts.

- **`RUN` under the worktree root.** The runner's first command writes it (`queue-tool
run-start`, which is also the tool-runner probe, so no agent was added), wrap-up's `finish
--run-file` removes it last, and `run-end` removes it where a run ends before wrap-up (Setup
  failed, plan edits uncommitted, an agent type missing, wrap-up died). A run whose marker
  can't be written starts nothing (`run-marker-failed`).
- **`launch.mjs mark --run <id> --dir <transcript dir>`**, run by the session right after the
  Workflow call (run § 2), adds what the script can't know. Either write may come first.
- **Liveness** (`runLiveness`): no marker, no run; a marker with no folder, unknown (the ask
  and `--force`, as before); a folder written in the last 30 minutes, live; quieter, dead; no
  agent transcript 20 seconds after `mark`, dead (a launch the runner refused).
- **Preflight:** refuses a live run, in-progress items or not. Items left by a run that ended
  (no marker) or died resume with a `resumed-dead-run` note and `resumedDeadRun` in the JSON.
  The marker of the run being replaced is removed only when the preflight hands over a launch.
- **The watch** ends on `run-ended` (no marker on two polls running) or `run-died <id> (<why>)`.
  `questions` reports `running` from the marker; plan § 1 reads that in place of guessing from
  statuses and commit times.
- **`/silkie:stop`** writes nothing without a live run, and the preflight removes a `STOP` no
  live run owns (a stale one had to be removed by hand once).
- Measured, not guessed: see PLAN.md for the 30 minutes.
- From the two reviews before release: a run quiet through a sleep stays live for five minutes
  after the machine wakes; resumed items count as work when nothing else is ready; `mark`
  refuses a folder that isn't the run's and writes nothing for a run already ended; Setup no
  longer removes `STOP`; the silk and plan skills name `mark` where they summarise run § 2.
- Also from the reviews: `run-start` drops a marker `mark` made more than ten minutes ago
  (another run's); the marker is written by rename; the watch wants a minute without a marker,
  however fast it polls; one unreadable file in the transcript folder no longer hides the rest;
  a run that can't write its marker removes any the session's `mark` made. A test in the archive
  suite that failed whenever a commit's short sha had no letter (about 1 run in 27) is fixed.
- Left open: a marker with no folder (a session that skipped `mark`) whose run dies keeps a
  watch going until the owner says so; `--seen` with no ids is refused, so the first watch of a
  session with nothing seen must leave the flag out.

## 2026-11-28: launch robustness

- **The relayed message.** The Workflow harness hands every agent of a run the newest message
  the owner typed in the launching turn as "the user's request", which "wins" over the agent's
  task; no supported switch turns it off (asked of a claude-code-guide agent; read from 60 real
  runs: the relay is fixed for the run, an AskUserQuestion answer doesn't count, and a turn a
  task notification started relays nothing). Owner, 2026-11-28: launch only from a turn whose
  message is `/silk` or `/silkie:run`, or that a notification started (run § 2); otherwise ask
  the owner to type the command. The run checks it: `probe:relay`, one small agent after the
  marker is written, reports what it was relayed, and anything but a run command ends the run
  with `relayed-request`, nothing started. Plan § 6 no longer offers to start a run from its
  own turn; it says to type `/silk`.
- **No hand-copied args** (owner, 2026-11-28). The failure "array length … exceeds the maximum
  … across the workflow VM boundary" is the harness refusing `args` that arrived as a string
  (a model's copy with a stray brace), before the script starts, so the runner could not have
  refused it. The preflight now writes `<git dir>/silkie/queue-run.js`, the runner with
  `const LAUNCH_ARGS = …` filled in, and the session passes that `scriptPath` alone (tried
  first with a one-agent workflow: 30 KB embedded, read intact). The CLI prints `passed` (the
  arguments without the config) in place of `args`. A string still reaching the runner is
  refused as `args-as-string`.
- **Specs.** `toolCommand` adds `--spec-len` and `--spec-hash` (32-bit FNV-1a; the script has
  no crypto) to every command with a spec; `apply`, `park` and `land` refuse one that differs
  before parsing it (`specMismatch`, "spec-mismatch: …"), and `runTool` sends it once more, on
  the steps model.
- From the two reviews before release:
  - **A launch is good once.** The preflight leaves a token in `LAUNCH` under the worktree root
    and in the script; `run-start` takes it, and a script launched again (from memory, by a
    resume, or the engine's own file with hand-made arguments) ends as `stale-launch` without
    touching a marker that may be a live run's. Each preflight removes the script and token
    of the one before, and a dry run prints no `scriptPath`.
  - `args` given beside a launch copy ends the run (`args-with-launch-copy`); ignored, a
    `maxItems` passed that way would have been a run with no limit.
  - The guard takes only a request that is the command from its first character (`don't
/silkie:run yet` used to pass), reads "none" and the like as nothing relayed, and says so
    when its agent died or the marker couldn't be removed.
  - Run § 0 puts the turn check before the preflight, which already moves the trunk; after a
    `relayed-request` the session only asks, in that turn too. Plan § 6 starts no run and
    asks nothing: it says to type `/silk`.
  - Spec commands refuse a spec that comes without both flags; a retry needs `ok: false`; a
    land whose spec is refused twice parks as `land-retry` without preparing (and verifying)
    again.

## 2026-11-28: less ceremony in `/silk` and `/silkie:plan`

Skill text, and one field in the run's result.

- **Batch approvals** (plan § 4, § 5). 57 plans had been approved one question at a time. A
  `planned` item is batched when its review ended ready or ready with fixes, none of its
  planner's or reviewer's choices touches `text.ownerDecides` (owner, 2026-11-28: internal
  choices don't keep a plan out; 277 of one project's 487 entries carry plan decisions), its
  entry holds no `Question:`, and its `Timing` and preconditions ask nothing of the owner. Two or
  more go in one multi-select whose dialog stands alone: each option's description holds what
  the item builds, its Done when, its choices and the fixes folded in; two to four options a
  question. A tick approves its own item; no tick holds it, with no second question; typed
  words naming items are followed. A batch may share a commit.
- **The next run starts by itself** (silk § 3). The owner had been asked "Start a run now?"
  about 30 times in a week. `/silk` keeps its arguments and one switch, auto-launch, in
  `<scratchpad>/silkie-watch.md`. On, it launches at a run's completion notice or when an
  answer makes an item ready, in a turn that may launch (run § 0), with the same arguments.
  It starts off when the arguments hold an item count or `no-merge`, and goes off (until the
  owner types `/silk`) on an error, a stop request, a trunk conflict, any ending but "no
  unblocked work left", a run that landed and planned nothing, `run-died`, or the owner typing
  when a launch was due. A relaunch never asks to commit plan edits and never forces. The run's
  result gained `stopRequested`, true also for a stop made after the last pick, which only
  wrap-up finds. Plan alone never starts a run (plan § 6). The preflight now passes
  `ignoreUncommittedPlans`, having made that check itself: the run's own, seconds later, would
  end a run for the edits of a session planning beside it.

## 2026-11-28: what the last review found in the day's work

Two more reviews, over the whole range after release, found interactions no test set up and
skill text that read two ways (`docs/handoff-evaluation-followups.md` has all of it, and what
is still open). Fixed here:

- **The relaunch is cut back to the one case the owner named** (owner, 2026-11-28; silk
  § 3): the completion notice of a run this session launched, in a turn nobody typed in, when
  the run ended normally and moved something and no item count or `no-merge` was given. Two
  wider moments (an answer that makes an item ready; catching up after a typed turn) were
  written, reviewed three times, and removed: each review found a new way for them to start
  a run the owner didn't want. Every other time items are ready with no run going, the
  session says once to type `/silk` with the arguments. The switch goes off when the owner
  says anything about runs, deploys, the trunk, the arguments or waiting, in chat or in an
  answer. Every typed `/silk` writes its arguments and `auto-launch: off` to the watch file;
  only a launch the session makes turns it on, and records the Workflow call's task id, by
  which the completion notice is matched. The watch's `run-ended` alone launches nothing.
- **`passed` on every preflight answer past `arguments`**, so `/silk 3` or `/silk no-merge`
  with nothing ready yet still starts with auto-launch off.
- **`--seen` with no ids** is none seen, for a session's first watch.
- **A launch is good once, and a run has a name.** Two launches of one script carry one
  token, so the token can't say whose marker it is: `run-start` now names each run (a random
  id only its answer gives out, kept in the marker as `run`), and `run-end` and `finish`
  remove the marker only for that name. `run-start` answers a second time only with
  `--again`, which the runner passes on the probe's second try alone, and only within three
  minutes of the first. The same script launched again over its own live run is
  `stale-launch`, and a script refused that way cleans up with no name and no token, which
  clears a session's lone `mark` and nothing a run holds.
- **`mark` leaves a going run's marker alone** when asked to record another run id over it.
- Left as they are: a second launch whose `mark` lands between the first run's `run-start`
  and its own session's `mark` renames that marker; an agent that runs `run-start` twice gets
  its own launch refused (a fresh preflight fixes it); two launches seconds apart can clear
  each other's lone `mark`.
- In `/silk` the command to retype is always `/silk`. A run the session only found (another
  window's) is not followed: its result, and a stop asked for there, never reach this session.
- A run says so (`markerLeft`, and a log line) when its marker is still there at any exit,
  without telling the owner to delete what may be another run's; the
  `run-marker-failed` exit cleans up as a refused script does; `stale-launch:` in the tool's
  words counts when a relay drops the flag.
- Last wording from the pre-release check: a turn "may launch" when nothing was typed since
  the `/silk`, the notice or the progress job that began it; what turns the switch off is
  talk about runs (starting, stopping, what the next is given, holding the run or the trunk),
  not about an item; the session's own launch slips are judged before the switch is written.
- Release note: don't release between a preflight and its launch. A launch copy written by
  the engine before run names, run against this one, leaves its marker (it reads as a live
  run until its folder has been quiet half an hour).

## 2026-11-28: a stop at wrap-up, and every preflight stop clears the last launch

Items 7 and 8 of `docs/handoff-evaluation-followups.md`. No skill text changes.

- **A stop made during wrap-up is kept** (`queue-tool.mjs` `cmdFinish`): `finish` removes
  `STOP` last, beside the marker, after everything that can throw. And a run whose finish
  didn't come back ok (wrap-up died, or `finish` answered not ok) now ends with
  `stoppedBecause` "the wrap-up's finish did not complete; …" instead of the normal end, so
  silk § 3 (which follows only `no unblocked work left`) starts nothing after it. That run may
  have left a stop request, a merge or its marker half done; this also closes "a run whose
  wrap-up did not finish can still be followed".
- **Every preflight stop past `config` clears the previous launch** (`launch.mjs`
  `preflight`): `arguments`, `no-queue`, `not-a-repo` and `not-on-trunk` now remove the waiting
  token and the launch copy, as the later stops did, unless a run reads as going (live or
  unknown): its first command may not have taken its token yet, as at `run-in-progress`.
  Past the liveness check, a `--force` preflight clears it whatever stop it comes to. A config
  that doesn't load names no worktree root, so that stop has nothing to clear.
- The `STOP` that a failed finish leaves is removed by the next preflight as stale, with its
  note; it's the abnormal `stoppedBecause` that keeps `/silk` from following the run.

## 2026-11-29: the trunk moves mid-run only where wrap-up would

Item 14 of `docs/handoff-evaluation-followups.md` (owner, 2026-11-29: a guarded catch-up).
Plan § 1b fast-forwarded the trunk to `auto/integration` by hand before each edit, so an answer
lands on the run's copy of the item (an answer sets `Status`, which the run changed too). That
skipped `redactPaths`, `preMergeCheck` and the unverified check, and ignored `no-merge`.

- `launch.mjs catch-up --repo .` fast-forwards only where wrap-up's `finish` would: the run's
  marker says `merge: true` (run-start now records the run's `mergeToTrunk`; a marker without
  it is refused), nothing verify-relevant is unverified, and `trunkGuards` pass. Otherwise a
  `stop` (`no-merge`, `unverified`, `pre-merge-check`, `trunk-diverged`, `not-on-trunk`) with
  the `problem`. With no run going (or one that reads dead) it moves nothing, and answers
  `no-run` while the trunk is behind, so the same rule covers the questions of a run that ended
  unmerged.
- Plan § 1b (and § 2's pointer to it) runs it before the first edit and before each commit, and
  while it refuses leaves alone every item whose block differs between the trunk and
  `auto/integration`; the run's questions wait for its end.
- Catch-up checks one commit and moves the trunk to that commit (review: the run goes on
  committing while a `preMergeCheck` runs, and a fast-forward by branch name took that unchecked).
  The guards check that commit too (third review): `trunkGuards` takes the rev, and catch-up runs
  `preMergeCheck` in a worktree of its own at the commit, removed after, not in the run's. A check
  worktree a killed catch-up left (a Bash call timing out mid-check) is removed at the next one.

## 2026-11-24: work mode, phases 0 and 1 (PLAN.md § Work mode)

- **Phase 0, Windows.** The first `npm test` on Windows (Node 22.14, Git for Windows 2.55,
  global `core.autocrlf=true`) had 6 failures, and `launch.test.mjs` crashed before running.
  All were the tests' own assumptions; the engine needed no change.
  - A POSIX absolute path: `/tmp/auto` resolves to `F:\tmp\auto`.
  - A bare path given to `import()`: it now goes through `pathToFileURL`.
  - Separators compared as strings.
  - An IANA `TZ`, which Git for Windows ignores: now `UTC-14`, the POSIX form.
  - `HOME`, where `homedir()` on Windows reads `USERPROFILE`.
  - A Windows path inside a `RegExp`.
  - Checkouts converted to CRLF by autocrlf. The tests' repos now set `core.autocrlf false`.
  - Now: 403 tests, 401 pass, 2 skipped.
- **CRLF in the engine, deferred to phase 2.** A CRLF queue file makes `read` drop every heading.
  Phase 2 picks this up, since at work an editor can save one.
- **Template paths.** The template test filled `worktreeRoot` with backslashes, which the config's
  JS string reads as escapes. Brainstorm § 4 now says to write it with forward slashes.
- **Line endings.** A root `.gitattributes` (`* text=auto eol=lf`) keeps a Windows checkout
  passing Prettier's `endOfLine: lf`.
- **Not done: `format:check`.** `npm ci` got a 401 from the machine's npm registry, so Prettier
  hasn't run here. The new tables in PLAN.md are unaligned until `npm run format`.
- **Phase 1, Debate/Confirm.**
  - Brainstorm § 2 tags each decision before asking. Confirm goes to the rounds; Debate is
    talked through one at a time and settled before anything is written from it. § 4 records a
    debated decision as `(<owner>, <date>, debated)`.
  - Plan § 3 tags the "not yet theirs" pile the same way. § 4's shared decisions and question
    items confirm a Debate's outcome in the dialog only after it is talked through.
  - Brainstorm also never asks what its own steps decide.
  - `skills.test.mjs` checks both skills carry the split.
  - Not yet run: a brainstorm of a sample idea, which needs the owner.

## 2026-11-25: work mode, phases 2–5 (PLAN.md § Work mode, Revised as built)

- **Phase 2, the keys.**
  - `engine/config.mjs` reads `run` (`workflow` or `attended`) and `commits` (`silkie` or
    `owner`; `owner` needs `attended`). It also reads `ticket` (`key`, `read`, `base`) and
    `handoff` (`key`, `out`, `exemplars`, each exemplar checked to exist), plus the text keys
    `environment`, `commitMessage` and `handoffRules`.
  - An attended project may leave `verify` out.
  - A project that sets none of these resolves as before, and every earlier test passes untouched.
- **queue-tool.**
  - `write` applies an `apply` spec to the queue file in place, attended projects only.
  - `snapshot` prints the working tree as a tree object through a scratch copy of the index,
    with the plan folder left out.
  - Under `commits: 'owner'`, only `read`, `next-id`, `write` and `snapshot` run; every other
    command is refused.
  - Queue and plan reads normalize CRLF.
- **launch.mjs.** The preflight stops with `attended` before anything moves, so `/silkie:run`
  can't start the runner in an attended project.
- **Phases 3 and 4, the attended build.**
  - `engine/item-run.js` builds one item with no git writes. `item-run.test.mjs` drives it on
    stub agents: done, blocked, refuted, fixed and gated, the owner's must-fix as a question, a
    fix retry, red checks, the away rule, the prompts' git rules, and the copied paragraph.
  - The `silk` skill's § A routes brainstorm, then plan, then build, and records each outcome
    with `write`.
  - Brainstorm has a ticket mode.
  - Brainstorm and plan commit nothing, and don't ask to, under `commits: 'owner'`.
  - Plan skips its run checks in an attended project.
- **Phase 5, `/silkie:handoff`.**
  - Six artifacts: review, walkthrough, commit, pr, qa and localTest. Each is drafted by a fresh
    agent from the ticket, the plans, the queue, the ticket's whole diff and the exemplars.
  - A fresh reader checks each draft. The QA plan has two readers: one with the document only,
    one with the code.
  - An existing `out` file is diffed and asked about before it is replaced.
  - `skills.test.mjs` checks the handoff covers every `HANDOFF_KEYS` entry, and that `/silk`'s
    § A names each of item-run's arguments.
- **README.** The new keys, the skill and the script.
- **Not yet run live.** No model has followed these prompts yet. That is phase 6: one real ticket
  on the work machine.

## 2026-11-30: work mode moved onto upstream `b9e1040`

The work-mode commit and phases 2–5, rebased onto upstream `main` at `b9e1040` (2026-11-24 to
11-29: the run's marker, the archive, launch copies, catch-up, batched approvals, `/silk`'s next
run). Nothing in the work mode changed but this:

- **Windows.** One new upstream test compared the runner's `/`-joined `STOP` and `RUN` paths with
  `join`'s: phase 0's separator case.
- **`write` takes no spec sum.** `apply`, `park` and `land` now refuse a spec that comes without
  the `--spec-len` and `--spec-hash` the runner computes over what it sends. `write`'s spec is the
  session's own, so it skips that check, and the attended tests call `write` as `/silk` does, with
  neither flag.
- **The `attended` stop clears the last launch**, as every preflight stop past `config` now does,
  so a launch copy left from before a project went attended can't start the runner.
- **CRLF.** The archive file that `archive` reads and adds to goes through `readText` too.
- `npm run verify` on Windows: 656 tests, 654 pass, 2 skipped.
- **Left open**, from what upstream learned (not built here):
  - `/silk` § A hands item-run the resolved config in `args`. The runner stopped taking that hand
    copy after it arrived as a string four times; its launch copy (`launchScript`) would fit
    item-run too.
  - The harness gives every agent of a Workflow the message the owner typed in the launching turn
    (run § 0). § A launches an item in the turn it was approved, so words typed there reach every
    agent building it.

## 2026-12-01: silkie commits attended items; item-run's launch copy and relay check

PLAN.md § Work mode, "Revised again". Both items left open on 11-30 are built.

- **`commits: 'items'`** (`config.mjs`; needs `run: 'attended'`).
  - `queue-tool stage --id <id>` applies the item's own change to the index with
    `git apply --cached`: the diff from its `Before` snapshot to the working tree now, taken by
    plumbing and passed as bytes. It stages nothing over staged changes, a file that looks
    secret, or a change that applies only with an edit of the owner's under it.
  - `queue-tool item-commits [--base <ref>]` lists the item commits (`Queue item <id>.`) at the
    top of the branch, down to the first that isn't one, is a merge or was pushed, and gives the
    squash's reset as `HEAD~<n>`.
  - Under `items`, queue-tool runs the queue's own commands and these two, and refuses the
    runner's.
  - `/silk` § A4 commits each done item, brainstorm and plan commit nothing, and the handoff's
    commit step squashes on the owner's approval.
- **`launch.mjs item [--id] [--resume | --fix] [--away]`.** A fresh build takes the next `ready`
  item whose dependencies are done, refusing while one builds. It snapshots, writes
  `in-progress (attended)` and `Before`, and writes the launch copy. `--resume` and `--fix` take
  the item being built, its `Before`, and for `--fix` its `Left to fix` list, which § A4 now
  records wherever a build returns findings.
- **item-run** takes `LAUNCH_ARGS`, refusing `args` beside them or as one string. Its first agent
  is `probe:relay`, on haiku and then on the default model if that one returns nothing, in the
  runner's words (a test holds the two together).
- **Tests.** Each new guard, broken in turn, failed its test (11 of 11).
- `npm run verify` on Windows: 674 tests, 672 pass, 2 skipped.

## 2026-12-02: `/silk` assesses the ticket first; the launcher's command survives Git Bash

PLAN.md § Work mode, "`/silk` starts from where the ticket stands".

- **`launch.mjs ticket`** (`ticketState`) runs `ticket.read` and saves `<planDir>ticket.md`.
  - When the ticket changed, it keeps the earlier text as `ticket.previous.md`.
  - It reports the plan folder and queue, and the branch against `ticket.base` (ahead with items
    marked, behind).
  - It lists uncommitted work outside the plan folder.
  - It lists refs not merged into HEAD whose names hold the key or an alias, and commits HEAD
    lacks that name either one as a word. On a 31,165-commit work repo it takes 2.4 s.
- **Config** `ticket.aliases` (optional). The work profile passes the ticket's key from before a tracker migration.
- **item-run** points its implementer and reviewers at the saved ticket.
- **Skills.**
  - `/silk` § A1b decides done / queued / to do before anything is asked. § A2 approves plan's
    batch itself, and an empty queue no longer means a brainstorm.
  - Plan drafts attended `needs-plan` items (group 5) in § 2, with the ticket as a planner input.
  - Brainstorm ticket mode quotes what the ticket decides and asks only what it leaves open.
  - The handoff reads the ticket through the same command.
- **Work glue** (outside silkie):
  - `silk()` passes `/silkie:silk`.
  - `ticket-read.py` adds the ticket's links and comments, each rendered from ADF.
- **Tests.** Each new guard, broken in turn, failed its test (12 of 12).
- `npm run verify` on Windows: 683 tests, 681 pass, 2 skipped.

## 2026-12-08: less asking, and merges the engine makes itself

PLAN.md's section of this date has the measurements and the owner's eight decisions.

- **`queue-tool.mjs`.** `mergeTrunk` (exported) resolves every conflicted file it can and
  commits once: the queue item by item as before, and prose under the plan folder that verify
  does not read through `keepBothAdded` (`mergeBothAdded` for three texts). That keeps both
  sides' lines, whole, when every conflict in the file has an empty base (read from
  `git merge-file --diff3` with the histogram diff `git merge` uses, and markers longer than
  any marker-like line of the file), and declines otherwise. Not through `--union`, which
  drops a blank line both began with and leaves a heading against the text before it.
  `parsePlanFiles` leaves out `PROGRESS.md`. `run-start` leaves `NO-MERGE` beside the marker of
  a run told not to merge, and writes the marker before it takes the launch token.
- **`launch.mjs`.** `mergeIntoIntegration` merges the trunk into `auto/integration` in the
  integration worktree (made again if it is gone; refused if dirty or on another branch; one
  session at a time, by a `MERGING` lock) and the preflight fast-forwards after it; its old
  merge of `auto/integration` into the trunk is gone. A conflict the engine can't resolve is
  `merge-failed` with `conflict` (the files, and each queue entry's two versions), neither
  branch having taken the other. `--commit-plans` lints the uncommitted queue against its
  committed copy first and stops with `queue-problems` on a problem that is new. `catch-up`
  with no run going moves a trunk that is behind where wrap-up would have: plan-only commits
  merged first, nothing unverified, the guards, and not after `no-merge`, over a dead run or
  while a launch is prepared. `NO-MERGE` goes once a preflight has moved the trunk.
- **`queue-run.js`.** The result's order, and `outcomeCounts`; the merge steps say the next
  launch does them unasked.
- **Skills.** plan: the intro, § 1 (what is taken without asking; a catch-up with no run
  going), § 1b (catch-up's command and its refusals, the leave-alone rule by the run's side
  only), § 2's order, § 3a (commit when folded; the slot's own check never counts), § 4
  (approved without asking, in place of the multi-select; what the owner is told and where;
  a hold), § 5 (a hold always leaves a `Question:`; a commit of the queue takes the whole
  file), § 6. run: § 1 (`--commit-plans` at the owner's own command, what the preflight
  merges, `queue-problems`, `uncommitted-plans` only at a notice, settling a `merge-failed`
  with the owner) and § 3. silk: § 1 (`queue-problems`, `merge-failed`, what `moved` says),
  § 3 (`outcomeCounts`, no `--commit-plans` at the relaunch).
- **Checked against the real commits**, read-only: `mergeQueueText` on the four hand merges'
  parents (two identical to the hand merge, one differing only in the order of appended lines,
  one keeping a line the hand merge dropped), and `mergeBothAdded` on the 12-07 `decisions.md`
  (identical to the hand merge).
- **Closes** item 14's open part in `docs/handoff-evaluation-followups.md` (a run's parked
  questions after it ended with the trunk behind) except after `no-merge`, a dead run, or code
  on the trunk; and item 16 (a shared commit carrying held fixes), since fixes are no longer
  held.

**What the two reviews found** (fresh agents, given the diff and the requirements), all fixed:

- _A hold that did not hold._ "hold W32" with no reason left nothing on the entry, so the next
  session would have approved it again without asking. A hold now always writes a `Question:`.
- _`NO-MERGE` could be got round._ Written only by `finish` and removed at the start of the
  preflight's trunk step, it was missing after a run-end with no wrap-up and after a preflight
  that then stopped. It is written at `run-start` and removed after the fast-forward.
- _Keep-both was too wide._ It took any file under the plan folder (a `.json` verify reads),
  moved a trunk line that continued an entry to under the run's next entry, doubled a line
  both sides added, rewrote a byte that was not UTF-8, and judged a re-merge by another diff
  than the one git had conflicted on. Each now declines or is exact.
- _The lint guard was skipped_ when git listed the plan folder rather than the queue.
- _Stops that said the wrong thing_: a hook refusing a merge read as "both sides changed the
  same lines"; a conflict had no next step in any skill, and plan § 1b said the next preflight
  would clear it. Each failure now says its own, and run § 1 settles a conflict with the owner.
- _Text left behind_: `/silk` still said the preflight would ask; plan § 1b's leave-alone rule
  counted the session's own commits; a session starting with no run going never caught up; the
  owner could miss the "approved without asking" block behind a dialog.
- _Tests that could not fail for their own reason_: about thirty mutations survived (marker
  length, CRLF, attribution on the merge commit, the worktree's branch, the result's order with
  a marker left). Each has a test now, checked by mutation in a copy of the tree.
- _A regression avoided_: with the integration worktree gone, the preflight would have stopped
  where it used to merge. It makes the worktree again, as a run's Setup does.

**A second look at those fixes** (one fresh agent, given the first round's findings and the fix
diff) closed most and found these, fixed too:

- _Keep-both could still put the run's lines on the wrong side of a line of the base_, when
  git's diff takes that line away in a hunk of its own and gives it back inside the conflict.
  It declines when a conflict's lines hold a line the base holds; and a blank line no longer
  makes an indented line after it a block of its own. The real 12-07 case passes every rule.
- _The settle steps could lose the owner's choice or loop_: "when it has passed" is not what a
  second preflight that stops `nothing-ready` does, and a planning turn may not run a
  preflight at all. Run § 1 numbers the steps by what `moved` says; plan § 1b gives the order
  with a catch-up, as the one exception to its leave-alone rule; an entry with no two versions
  (two items sharing an id) is the owner's merge.
- _`run-start`'s new order_ let a second start at the same moment overwrite the marker. The
  token is now taken by a rename and kept as `LAUNCH.taken` until the marker stands; catch-up
  reads it as a launch prepared, and a preflight clears one left behind.
- _`NO-MERGE` after a run that only read as dead_: a marker that says `merge: false` writes it
  again as it goes.
- Wrap-up words a merge that failed for another reason as that, and the run's "or leave it"
  step is left out where the next preflight would stop too (a conflict, a guard).
- Not tested, and why: the guard in `mergeTrunk` for a file git conflicted on and the re-merge
  did not (no input found that reaches it now that both diff by histogram); a git older than
  2.44, whose `merge-file` takes no `--diff-algorithm`, fails every both-added merge safely,
  as "the engine could not complete the merge".

## 2026-12-11: a fast stop that loses nothing

PLAN.md § "A fast stop that loses nothing" has the decisions.

- launch: `stop` writes `now` into `STOP`, or nothing with `--drain`, and says which as `mode`.
  The preflight's `resumed-dead-run` note names the step a fast stop left an item at
  (`stoppedAt`), read from its checkpoint.
- queue-tool: `stop-check`, `checkpoint`, `resume-point`; a pick that meets a stop says whether
  it is a fast one (`stopNow`).
- run: the boundaries, the resume at review, at a fix round or at landing (a resolved conflict
  carried over), the earlier report for a continuation, and `stopped` outcomes. A retry only
  resumes from a landing checkpoint.
- Every new test was checked by mutation: 22 mutations of the new code, each caught.
- Cost: about three to five small tool agents more per item, stopped or not.

**Two reviews** (fresh agents, given the commit and the requirements) found no data loss in the
normal path but these, all fixed:

- _A checkpoint whose implementer left out `followUps`_ (not required by its schema, so most
  items) read as incomplete, and the next run threw the stop's work away. Lists left out are
  none, on writing and on reading.
- _A stop-check relay that wrongly said `now`_ would have stopped every item and the run, in
  runs nobody stopped. The checkpoint tool now reads STOP itself and refuses unless it asks for
  a fast stop; an item stops only once its checkpoint is written.
- _The report could still be lost_: a record never relayed intact (the implementer is now told
  the retired file's path to read), a resumed run that died before its next checkpoint (a
  retired record still comes back as the earlier report of the same start), and rounds after
  the first (every round now gets it). A stop between implement rounds records that round's
  report too.
- _A drain after a fast stop_ did nothing once the runner had seen the fast one; it now lets the
  items not yet stopped finish, as the skill says.
- `checkpoint` and `resume-point` run under the lock, since both hash the item's entry.
- `usableRecord` and `unverified` had no test that could fail; most guards got one then (a
  fourth review found four more without, since covered).
- Not changed: the three to five small agents per item (the owner chose this cost with the
  plan); no check before an item's first implement round (a pick never starts one after a stop
  it has seen); retired checkpoints stay under `checkpoints/` (small, and they serve the case
  above); the preflight names a checkpoint's step even when it has gone out of date.

**A third review, of those fixes** (one fresh agent, given the first findings and the fix diff),
found these, fixed too:

- _A second read of a retired checkpoint_ (`--again`, sent when a relay garbles the first) took
  it for one just retired, so a run that met a resume begun and ended by another could resume
  at its step twice. A checkpoint now records the run that retired it (`retiredBy`, the run's
  nonce), and only that run reads it as current.
- _A pick's relay slip, or a STOP removed after the run saw it_, still ended the run as "stop
  requested" with items carrying on. A refused checkpoint with no STOP now clears the stop, and
  picks start items again.
- An out-of-date implement-round report now tells the continuation why, and to check the work
  against the entry. When neither read reached the tool, no checkpoint file is named to read.
- Not tested: the lock around `checkpoint` and `resume-point` (the harness runs no agent between
  a pick's queue write and its commit); neither is ever called with the lock held.

**A fourth review, of the whole change** (one fresh agent, given the requirements), found:

- _Four `usableRecord` guards had no test_ (a fix round past the last would have landed an item
  with a confirmed must-fix unfixed). Each has one now.
- _The checkpoint's relayed `ok` was trusted_: a relay that said ok for a refused write would
  have stopped an item with nothing on disk. The tool returns the record's sum, and the item
  stops only when it matches the record sent.
- _A cleanly stopped run read as one that "ended without finishing"_ at the next launch; the
  note now says the items were stopped by `/silkie:stop`.
- _`npm run release` refused after every fast stop_, until another run had finished the stopped
  items. The owner chose to let it through (PLAN.md decision 5): it refuses while a run is going
  or may be, or an item is in progress with no fast stop's record, and names the stopped items
  that resume under the new version.

**A review of those two commits** (one fresh agent) found:

- _The sum check failed every fast stop in a project with `redactPaths`_ (fan-platform,
  financial-assistant) whenever a record named a local path: the tool hashed the record it had
  redacted, the runner the one it sent, so the stop became a drain. A checkpoint is no longer
  redacted (it is a local file; what reaches the queue from it is redacted at its land or park).
- _A checkpoint the runner could not confirm stayed on disk_ for an item that went on, so a
  later run could resume at a step it had passed, and a release or preflight could take a dead
  run's item for a stopped one. The runner retires it (`retire-checkpoint`); a pick that starts
  an item afresh retires its old one; the preflight and release read a checkpoint only for the
  slot the item is in progress in.
- The note's wording for a run some of whose items no fast stop left is tested, and the release
  refusal has its header back.
