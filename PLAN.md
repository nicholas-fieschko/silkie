# silkie: generalize brainstorm → plan → run beyond P2P

Drafted 2026-11-18 with the owner in P2P's checkout, moved here once the repo existed. The name is
`silkie` (owner, 2026-11-19: a household spirit that does the work overnight; it was
`queue-engine` until then).

## Goal

Pull the queue system (the runner, its tool, the planning and launch commands) out of P2P into
a plugin that any project installs, add a `/brainstorm` interview skill upstream of planning, and
cut the ceremony, without disrupting P2P runs, so that other projects can use it too.

## Decisions so far (owner, 2026-11-18)

1. **Its own repo, installed as a Claude Code plugin** in each project (a local marketplace),
   versioned, with its tests (`test:runner` today) moving with it. Not `~/.claude` (unversioned
   per project: a change made for one project changes another mid-run), not a copied template.
2. **`plan-session` and `review-plans` merge into one `/plan`**, which opens with a single
   picture of the queue and routes each item from there.
3. **`/brainstorm` turns an idea into queue items**: it sits upstream of `/plan`, and its output
   is decisions with attribution, a feature plan and `needs-plan` items, or a recorded "don't
   build". For a new project it bootstraps the constitution, spec, milestones and config.
4. **Plan approved; phase 0 (extract) done, phase 1 approved (owner, 2026-11-18).** The repo is `~/dev/silkie`.
5. Pain points to address along the way: mainly ceremony; also token and time cost, parks, and
   visibility of state ("a great system so far, but improvements are possible on all").

## What is generic today, and what is P2P

Generic, and moving close to as-is: `queue-tool.mjs` (parse, pick order, lock, `mergeQueueText`,
park, land, `next-id`, reconcile), the item pipeline (pick → implement → review → verify → fix →
gate → prepare-land → land), the plan slot and the `planned` gate, adversarial verification,
per-stage model pinning, the resume and stop semantics.

P2P coupling, by place:

| Where                                   | What                                                                                                    |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `queue-run.js:64-79`                    | `PROJECT`, `AUTO` (`p2p-auto`), `QUEUE_REL`, `PLAN_DIR_REL`, `TRUNK`, `DEV_ACCOUNT`, `DEV_PROFILE`      |
| `makeSlot`, `LANE_INDEX`, `SLOT_COUNTS` | lanes `app`/`platform` hard-coded; Metro and emulator ports; `p2p-auto-<slot>` device names             |
| `WORKTREE_RULES`                        | Xcode workspace and scheme, CocoaPods guard, `apps/mobile`, AVDs, Metro, `references/` for specs        |
| `verifyQuick`, `verifyFull`             | `scripts/verify.mjs --slot --quick --since`                                                             |
| `reviewersFor`, `GATE_TYPE`, visual QA  | `rn-*` agents, platform lenses naming DSQL, Cognito, "decisions doc topic 6"; `qa-capture.mjs`, Maestro |
| `deployRules`                           | the dev AWS account and profile                                                                         |
| `queue-tool.mjs` landing                | fingerprint `runtimeMove` (A137); the `references/` verify exemption                                    |
| vocabulary                              | the owner's and collaborators' names, "For <owner>", "Waiting on <owner>", decisions doc, release train |
| `.claude/commands/*`                    | all of the above, plus `aws sts` preflight, `origin/main` merge-back, `/review-plans`'s owner flag      |

Stays in P2P: `release.md`, `design-update`, the `rn-*`, `product-gate` and `visual-qa` agents,
`scripts/verify.mjs`, the QA capture scripts, and the P2P config and prompt fragments below.

## Target shape

```
~/dev/silkie/
  .claude-plugin/plugin.json
  skills/brainstorm/  skills/plan/  skills/run/  skills/stop/
  agents/finding-verifier.md        # generic; default reviewer lenses as prompt files
  engine/queue-run.js  engine/queue-tool.mjs  engine/devices/ios-android.mjs
  engine/*.test.mjs  test/fixtures/<sample project>/
  PLAN.md  PROGRESS.md
```

### The project config

`.claude/queue.config.mjs` in each project (JS, so a prompt fragment can be a file or a
function of the slot). A sketch, with P2P's values:

```js
export default {
  queue: 'plan/expense-tracker-epic/QUEUE.md',
  planDir: 'plan/expense-tracker-epic/',
  verifyReadsInPlan: ['plan/expense-tracker-epic/references/'],
  worktreeRoot: '~/dev/p2p-auto',
  trunk: 'dev',
  alsoMerge: ['origin/main'], // brought in by /run before launch
  owner: { name: '<owner>' }, // "For <owner>", "Waiting on <owner>"
  collaborators: [
    {
      name: 'Elisabeth',
      topics: 'program content, survey wording',
      ask: 'decisions doc § For Elisabeth',
    },
  ],
  settled: ['plan/expense-tracker-epic/references/platform-stack-decisions.md'],
  lanes: {
    app: {
      describe: 'the Expo app',
      slots: 2,
      environment: '.claude/queue/env-app.md',
      devices: {
        provider: 'ios-android',
        workspace: 'apps/mobile/ios/Plan2Prosper.xcworkspace',
        scheme: 'Plan2Prosper',
        metroBase: 8091,
      },
      reviewers: [
        { key: 'staff-eng', agent: 'rn-staff-engineer' },
        { key: 'tests', agent: 'rn-test-reviewer' },
        { key: 'product', agent: 'product-gate', when: 'userFacing' },
        { key: 'visual-qa', agent: 'visual-qa', when: 'touchedUi' },
      ],
      gate: { agent: 'rn-staff-engineer' },
    },
    platform: {
      describe: 'API, CDK, Portal',
      slots: 1,
      environment: '.claude/queue/env-platform.md',
      reviewers: [
        { key: 'staff-eng', lens: '.claude/queue/lens-backend.md' },
        { key: 'security', lens: '.claude/queue/lens-security.md' } /* … */,
      ],
    },
  },
  verify: {
    quick: 'node scripts/verify.mjs --slot {slot} --quick',
    full: 'node scripts/verify.mjs --slot {slot} --since {since}',
  },
  deploy: {
    rules: '.claude/queue/deploy-dev.md',
    preflight:
      'aws sts get-caller-identity --profile p2p-dev-app --query Account --output text',
    expect: '416392610810',
  },
  onLand: ['node scripts/runtime-move.mjs'], // prints owner lines; was runtimeMove (A137)
};
```

**A workflow script has no file access**, so the config can't be read from inside the run.
`/run` runs `queue-tool config --repo .`, which loads the config, inlines the fragment files,
validates it, and prints the resolved JSON; the session passes that as `args.project`. Not
through a Haiku relay: prompt text that large is what a relay mangles (the `echoed` probe of
2026-11-07). The run still refuses keys it doesn't read, for the config as for args.

### The skills

- **`/brainstorm [new | <idea>]`** (§ below).
- **`/plan [ids | folder | --for-<owner>]`**: one entry point for what `plan-session` and
  `review-plans` do. It opens with the state of the queue in one table: waiting on approval
  (`planned`), blocked on a question, `needs-plan` by what holds it (the five groups of
  `plan-session` § 1), running, parked (`needs-review`), and the size of For `<owner>`. The owner
  picks; each item then ends approved (`ready`), split, decided, deferred, dropped or still
  waiting, with the readiness review, the in-session redraft and mid-run commits as today. The
  shared rules (each plan stands alone, attribution, what is the owner's to decide) are written
  once instead of cross-referenced between two files.
- **`/run [args]`**: today's `start-queue` steps, with branch names, merges and the deploy
  preflight from the config; progress updates as now.
- **`/stop`**: the stop file, under the config's worktree root.

A status-only view is `/plan`'s opening table; no separate command until that proves too slow.

### `/brainstorm`

Two modes, one technique.

- **`new`**: vision, who it is for, what the first useful release is, non-goals, constraints
  (money, law, platforms), stack, risks. Writes `constitution.md`, a spec, `milestones.md`,
  the config skeleton and a first batch of `needs-plan` items.
- **feature**: an idea in an existing project. Ends in a feature `PLAN.md` with attributed
  decisions and `needs-plan` items, or a recorded "don't build" with the reason.

The technique:

- Rounds of up to four questions, each with a recommendation; free-text dumps welcome.
- What a source can settle (a vendor's terms, a library's maturity, a price) goes to research
  agents, and comes back cited, rather than being asked.
- A scope-cut pass before anything is written: the smallest version that is useful, and what
  waits (the owner asks for this; they tend to over-engineer).
- A devil's-advocate read of the result by a fresh agent before it becomes items.
- **Resumable**: a top-level `inbox.md` where the owner drops ideas in plain language between
  sessions, read at the start of each, and a session log so a long brainstorm survives across days.

### What the plugin system allows (Claude Code docs, read 2026-11-18)

- **Agent types.** A plugin's agent is `<plugin>:<name>` (`silkie:finding-verifier`); a
  project's `.claude/agents/` keep their plain names, since a name can't hold `:`. So the
  config names every agent type in full, and the engine's own default reviewers are
  `<plugin>:<name>`. Not documented: whether a Workflow's `agent({ agentType })` takes the
  scoped name. Setup's probes already check every type the run will use, so the first
  `maxItems: 1` run answers it, and fails before touching git if not.
- **Skills, not commands** (`skills/<name>/SKILL.md`; commands are the older format).
  `disable-model-invocation`, `argument-hint` and `$ARGUMENTS` all work there.
- **The plugin root** is `${CLAUDE_PLUGIN_ROOT}`, substituted anywhere in a skill's body, but
  not set in the Bash tool's environment. So `/run` writes
  `${CLAUDE_PLUGIN_ROOT}/engine/queue-run.js` as the `scriptPath` and
  `node ${CLAUDE_PLUGIN_ROOT}/engine/queue-tool.mjs …` in its commands. A script outside the
  working directory needs a Read allow rule (or `/add-dir`) before a Workflow may run it.
- **The runner stays out of `workflows/`.** A plugin's `workflows/` become `/<plugin>:<name>`
  commands, which is the bare-`/queue-run` launch that `.claude/` already avoids (2026-11-13).
- **Install.** `--plugin-dir` and a local-path marketplace load the folder in place, so an edit
  reaches the next session (or `/reload-plugins`) with no version bump; a plugin from a git
  or other source is copied to `~/.claude/plugins/cache/` and changes only on a version bump
  and an update. `enabledPlugins` in a project's `.claude/settings.json` scopes it to that
  project.
- **So P2P runs a pinned copy, and only the engine's own work runs in place** (the owner,
  2026-11-18): P2P installs a version from the engine repo through a git marketplace, so
  an edit made for the new project reaches P2P only when P2P takes a new version, after its
  own `maxItems: 1` run (decision 1's point). Developing the engine and the new project use
  `--plugin-dir ~/dev/silkie`.

## Phases

Each phase leaves P2P working. Runs in progress always use P2P's own copy until phase 3.

0. **Repo and probes.** Create the repo; move `.claude/queue/` across with its history (`git
subtree split`). Check what the plugin system allows, before designing around it: how a
   plugin's agent types are named (the runner and Setup's probes name `finding-verifier`), how
   a skill finds its plugin's root for `scriptPath`, and whether a project's own agents stay
   addressable beside a plugin's. Done when the moved tests pass in the new repo.
1. **Config.** Replace every row of the coupling table with config. Add a sample project under
   `test/fixtures/` (one lane, no devices, a trivial verify) and run the tests against it.
   **Parity test**: render every prompt the runner builds (each stage, lane and reviewer, with
   and without devices and deploy) with P2P's config through the old script and the new, and
   require identical text, deliberate changes listed. Done when parity holds and the fixture
   project's tests pass.
2. **Skills.** `/run` and `/stop` as straight ports; `/plan` as the merge; `/brainstorm` new.
   Done 2026-11-19 (PROGRESS.md): `/silkie:run`'s preflight is `engine/launch.mjs`, tested.
3. **Switch P2P.** Install the plugin, write `queue.config.mjs` and the fragments, point the
   docs (`CLAUDE.md`, `.claude/queue/CLAUDE.md` moved into the plugin's docs) at it. A
   `maxItems: 1` run, then a normal one; then delete P2P's copy of the runner and commands.
   Done 2026-11-21 (PROGRESS.md): the one-item run landed A276, and P2P keeps no runner, tool
   or queue command of its own.
   What P2P sees change, all deliberate (phase 1's review, 2026-11-18):
   - its config moves from `test/fixtures/p2p/` into P2P, with the land hook and the two guards
     the engine skips (the `plan/` read scan, the pod-install guard);
   - `/run` passes `allowDeploy` (`allowDevDeploy` is refused as an unknown argument) and
     `project` (the `config` output);
   - the run's result says `forOwnerRemoved` and `landNotes` where it said `forNickRemoved` and
     `runtimeMove`; the landing log prints the Runtime line in full;
   - agents return `forOwner`/`waitingOnOwner`, and Setup `deployReady`;
   - the setup check probes agent types by their names in the config: `finding-verifier`
     becomes the plugin's `silkie:finding-verifier` once the plugin ships it.
4. **A second project.** `/brainstorm new` on it, which is also the skill's first real test.

## Open

- ~~Whether `/review-plans`'s owner flag becomes `/plan --for-<owner>` or its own skill.~~
  Settled 2026-11-19 (phase 2, the smallest version, a proposal until the owner confirms): a
  mode, `/silkie:plan --for-owner` (or `--for-<owner's name>`), § 7 of the skill.
- Whether the device provider is worth building generically before a second mobile project
  needs it, or stays a P2P-side module the config points at (smallest version: the latter).

## Unblocking: fewer parks, one front door (2026-11-21)

The owner asked for both parts and confirmed the shape below (owner, 2026-11-21): one more fix
round only when no must-fix is theirs to decide; a verify that fails after a resolved conflict
becomes a `land-retry` that may fix what the rebase broke; plan offers to start the run at its
close and keeps asking while it goes, with a hand-off on every question. The aim: the owner never has to work out how to unblock an item. A park the runner
can clear, it clears once by itself; everything else reaches the owner as a question, in
`/silkie:plan`, which can also start the run and keep asking while it goes.

### Part 1: the runner retries mechanical parks once

`land-retry` already covers a landing lost to a deadline, a race or a dead agent (queue-notes
§ statuses). Two causes that are usually mechanical still go straight to `needs-review`:

| Park today (`engine/queue-run.js`)                                                             | Proposed                                                                                                                                                                                                          |
| ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `landing failed (verify failed after the rebase)` (prepare-land red after a resolved conflict) | `land-retry`. The retry restores `wip/<id>`, and prepare-land gets the red output and may fix what the rebase broke, within the quick check's reach                                                               |
| `landing verify did not pass` (no pass on record)                                              | Same as above                                                                                                                                                                                                     |
| `<n> must-fix left after <rounds> fix rounds`                                                  | A new `fix-retry`: the next run restores `wip/<id>` and runs one more fixer and gate round, then lands. Only when no must-fix touches `text.ownerDecides`: the gate tags each must-fix `ownerDecides: true/false` |
| A must-fix that touches `ownerDecides`, or any retry that fails                                | `blocked: <owner> (see Question)`, with the question, a proposal and the evidence (the finding, `Partial work`)                                                                                                   |
| Plan changed mid-run, implementer died, review incomplete                                      | Unchanged (`needs-review`)                                                                                                                                                                                        |

Each item gets one retry, whatever the cause: a second failure goes to the owner. A retry costs
one prepare-land, or one fixer and gate round, which is less than a rebuild.

Done 2026-11-21 (PROGRESS.md). The findings field is `Left to fix` (a field name takes no
hyphen), and the conflict resolver's own red verify stays `needs-review`: its retry would land a
resolution no gate reviewed.

### Part 2: `/silkie:plan` starts the run and keeps asking

- After § 5, if `ready` items wait and no run is going, plan offers **Start the run**. That runs
  `/silkie:run`'s preflight and launches the run in the background, so the session holds only the
  run's final notification, not its agents' output.
- While the run goes, a watch on the trunk's queue commits (Monitor or wakeups) picks up each new
  `blocked: <owner> (see Question)` and asks it, as § 4 does. Answers reach the run by commits
  under `planDir` only (§ 1b), so no agent is ever messaged.
- Every question gains a **Hand off to a fresh session** option, and it is recommended when the
  item needs code reading or debugging. It writes nothing new: the queue entry already holds
  the question, the evidence and `Partial work`. The hand-off is the line
  `/silkie:plan <id>`, which § 3 extends: for a parked or question item, "Talk it through" may
  read and fix code on `wip/<id>` in a worktree, then set the item back to `ready` or
  `land-retry`.
- The watch ends with the run, and plan closes with § 6's table. Plan saves its progress (asked,
  answered, handed off) to the scratchpad, so a fresh session can resume the watch.

Done 2026-11-21 (PROGRESS.md): the watch, the hand-off and the offer with `/silk`; "Talk it
through" on parked code as plan § 4b. A fix goes back as `land-retry` or `fix-retry` only when
the entry holds `Land as` (the work was reviewed); unreviewed work is read, not fixed.

### Order and constraints

- Part 1 waits for the uncommitted verify-record work in `engine/` (2026-11-21) to land, since
  it touches the same land path.
- Both parts change runner prompts and statuses; projects see the change at the first run
  after a release.
- Tests: the stub harness drives each row of the table, including a retry that fails a second
  time, and checks the item reaches a question, never a loop.

## P2P loads silkie in place; `/silk` (2026-11-21)

- **In place, not pinned** (owner, 2026-11-21), until silkie has a remote. This replaces "P2P
  runs a pinned copy" above. With it: nothing under `engine/` is edited while a run is live in
  any project, since agents call `queue-tool.mjs` by path throughout a run.
- **The directory marketplace does load in place** (checked 2026-11-21, Claude Code 2.1.330):
  `claude plugin list` shows `silkie@silkie` "Read from" the marketplace's folder.
  `~/.claude/plugins/cache/silkie/silkie/0.1.0` is a stale copy from an earlier install that
  nothing loads; don't read it as what runs.
- **Projects load a live worktree** (owner, 2026-11-21, during phase 3's stage A): the
  marketplace is `~/dev/silkie-live`, a worktree on the `live` branch, and `npm run release`
  (`scripts/release.mjs`) fast-forwards it to `main` after `verify`, refusing while any
  project has an item in progress. This retires the rule above that nothing under `engine/` is
  edited while a run is live: edits on `main` reach no project until a release. Main is tried in
  a project with `claude --plugin-dir ~/dev/silkie`, which takes precedence over the installed
  copy of the same name.
- **Order** (owner, 2026-11-21): switch P2P first, while parity still guards it
  (`docs/handoff-phase3.md`); then one `/silk` command that launches a background run when
  items are ready, lets deploys follow the deploy login pick by pick, plans beside the run, and
  is reachable as a Remote Control session named `silk q MM/DD` (`docs/handoff-silk.md`); then
  Part 1 of § Unblocking.
- **`/silk` done** (2026-11-21, PROGRESS.md): the config's `deploy.check` runs at each pick; the
  `silk` skill (the bare `/silk` resolves for a plugin skill); plan's watch
  (`launch.mjs questions --watch` under a Monitor), its hand-off option and its offer to start
  the run. Not built from § Unblocking Part 2: "Talk it through" reading and fixing code on
  `wip/<id>` in a worktree. The Remote Control name needs the session started with it (a shell
  function in the owner's `~/.zshrc`, added 2026-11-21); a session already open is told to
  paste `/rc silk q <MM/DD>`.
  Next: § Unblocking Part 1.

## Plan's watch ends while the run still goes; a dead run recovers itself (2026-11-24)

**Done** (2026-11-28, PROGRESS.md), with four differences from the proposal below:

- **The threshold is 30 minutes, not 15**, measured over 133 runs' transcripts: the longest
  quiet gap in a run that went on working was 18.1 minutes, and seven runs had one of 15 to 18
  (a stalled model request with no other agent working). Runs that slept with the machine (2
  to 5 hours, three of them) can't be told from dead ones.
- **Items in progress with no marker are resumed without asking** (owner, 2026-11-28). Three
  of the four `--force` launches in one project followed a run that had finished wrap-up and
  left an item in progress; only one followed a run that died. Those items count as work for
  the launch even with nothing else ready. Today's ask is kept for a live run, and for a
  marker that names no transcript folder (the session never ran `mark`). So the run refuses to
  go past Setup unless its marker was written, and the first release needs no run going: a run
  launched before it has no marker.
- **The marker, not the queue, says a run is live**, for the preflight (which now refuses a run
  between picks too), the watch and `/silkie:stop`. The watch ends on `run-ended` after two
  polls with no marker, in-progress items or not.
- **A launch that never started an agent** (arguments the runner refused) reads dead 20
  seconds after `mark`, so its marker doesn't hold the next launch for half an hour.
- **Sleep.** A run quiet for 30 minutes is still live for the first five minutes after the
  machine wakes (macOS `kern.waketime`), since three real runs slept for hours and went on.
  The five minutes are a guess.
- **Setup no longer removes `STOP`.** The preflight removes one no live run owns, and `stop`
  writes only for a live run, so a `STOP` present at Setup was made for this run.
- **`mark` checks its arguments against each other** (the folder ends in the run id) and
  writes nothing for a run whose journal already shows its wrap-up or `run-end`.

**Seen:** `/silk` launched a run, and plan § 1b's watch (`launch.mjs questions --watch 60` under
a Monitor) printed `run-ended` twice in the first five minutes while the run kept working. One
item had already landed and a planner had drafted another. The watch takes "no item
`in-progress` on auto/integration or the trunk" to mean the run is over (`questions()` in
`engine/launch.mjs`). That is also true:

- before the first pick, while auto/integration still holds the last run's queue;
- between picks, when one item has landed and the next hasn't started;
- while only plan slots work, since drafting doesn't set `in-progress`.

So a question the run parks after any such gap reaches the owner only at wrap-up, which is what
the watch exists to prevent. Wrap-up's own commit can't serve as the end signal either: it is
made only when the For-owner tidy changed something.

**Proposal (smallest version):** the run marks itself live. It writes `RUN` under the worktree
root (`${AUTO}/RUN`, beside `STOP`), holding its run id and start time, at setup, and removes it
as wrap-up's last step. `questions --watch` ends on `run-ended` only when `RUN` is absent and
no item is in progress. A run that dies leaves `RUN` behind, so the watch lasts until its
Monitor expires. The owner says the run died (run's `run-in-progress` handling), and the
`--force` preflight clears the marker. `inProgressItems` and preflight's `run-in-progress`
check may read the same marker, but that is the implementer's call; say which.

**Part 2: a dead run is recovered without `--force`** (owner, 2026-11-24: smoother recovery
from killed or crashed runs). Today a run that dies (its session exits, the machine sleeps)
leaves items `in-progress`, and the next preflight refuses until the owner says it died and
passes `--force`. The marker can carry a liveness signal instead.

- **The signal:** the run's transcript folder. A workflow run writes its agents' transcripts
  and `journal.jsonl` under its transcript dir, and a live run touches some file there every
  few seconds (checked 2026-11-24 mid-run: newest file 1 s old, journal 45 s). The runner
  script can't name that folder, but the launching session gets it from the Workflow call's
  result (run id and transcript dir). So run § 2 records them in `RUN` right after the call,
  with `launch.mjs mark --run <id> --dir <path>`, a new subcommand.
- **Dead** means `RUN` names a folder whose newest file is older than a threshold. The
  implementer measures the threshold from journals: the longest quiet gap in a healthy run,
  with a margin. A guess to start from is 15 minutes.
- **Preflight:** a `run-in-progress` whose `RUN` reads dead becomes `resumed-dead-run`. The
  preflight then does what `--force` does today (the new run resumes those items) and reports
  the dead run's id and how long it has been quiet, in place of asking. A `RUN` with no folder
  (a run launched before this change) keeps today's ask. `--force` stays as the manual override.
- **Plan's watch:** a dead `RUN` also ends the watch, with `run-died <id>` in place of
  `run-ended`, so the session offers to start the run again (plan § 6's offer).
- **Not in scope:** resuming a dead run's Workflow from its cache (`resumeFromRunId`). The
  owner's session is gone by then, and a fresh run resuming the items is the recovery that
  already works.

**Done when:**

- `launch.test.mjs` covers liveness over a temp folder with set mtimes (fresh, keeps the
  refusal and the watch; stale, gives `resumed-dead-run` and `run-died`; no folder recorded,
  today's ask), plus `mark`'s argument handling. Each case can fail for its own reason.
- run § 1's stop list and § 2 name `mark` and `resumed-dead-run`.
- `launch.test.mjs` covers the watch over four states (no `RUN`, nothing in progress, ends;
  `RUN` present with nothing in progress, keeps watching; `RUN` present with an item in
  progress, keeps watching; a question appearing while `RUN` is present, printed once). Each
  case can fail for its own reason.
- The runner's setup and wrap-up write and remove the marker, and the parity or runner test
  that reads `queue-run.js` pins both.
- plan § 1b and run's "Updates for the owner" say what ends the watch.
- `npm run verify` is green, followed by a release, since projects load the live worktree.

## A plan's prose in `Depends on` becomes dependencies (2026-11-24)

**Seen:** three times in one day, the plan slot wrote a `dependsOn` paragraph such as "A132c
(done …). No order with A151, A153 or A155: every 'before' figure comes from a fresh run…".
`parseDepends` (`engine/queue-tool.mjs`) drops only parenthetical text, so every id in the
prose became a dependency. Items that said they had _no_ order ended up waiting on each other,
and A153 and A155 each waited on the other, so neither would ever be picked. A preflight
reports these as `notPlanned` ("depends on … (needs-plan)") but never as a cycle, and the owner
found them by reading the parsed ids.

**Proposal (smallest version):**

- **The plan schema's `dependsOn` becomes a list of ids** (`{ type: 'array', items: id }`), and
  any reason goes in a separate `dependsWhy` string. `planSpec` writes
  `- Depends on: <ids> (<why>)`, the form `parseDepends` already reads correctly.
- **Lint for cycles.** `lintQueue` (or `read`) reports a dependency cycle and a self-dependency
  as a problem naming the ids, and preflight shows it beside `notPlanned`.
- **The parser itself is unchanged.** Hand-written entries keep working, and a prose
  dependency written by hand still shows up through the cycle lint rather than silently.

**Done when:**

- A runner test pins the schema (an id array) and `planSpec`'s output line, so a draft with
  prose can't be written as dependencies.
- `queue-tool.test.mjs` has cases for a two-item cycle, a self-dependency and a clean chain:
  the first two are reported, the chain is not.
- `npm run verify` is green, followed by a release.

## `launch.mjs` loses the run's queue past 1 MB (2026-11-24)

**Done** (2026-11-24): `git()` takes a 64 MB buffer and throws when the spawn itself fails;
`launch.test.mjs` reads a run queue padded past 1 MB. The other `engine/` git calls already
set 64 MB (`queue-tool.mjs`).

**Seen:** a run parked P113 on a question, and plan's watch never showed it. `questionItems` and
`inProgressItems` read `auto/integration`'s queue with `spawnSync('git', ['show', …])` through
`git()` in `engine/launch.mjs`, which sets no `maxBuffer`. Node's default is 1 MB, and the
project's queue file had grown to 5.2 MB. So the call failed (ENOBUFS), `ok` was false, and
both functions fell back to the trunk's copy, which holds a run's parked questions only after
wrap-up. This also explains some of the watch's early `run-ended` lines (§ above): the
`in-progress` statuses were on the branch it couldn't read.

**Proposal:** give `git()` a `maxBuffer` well above any queue (64 MB), and treat a failed
`git show` of the integration queue as an error to report, not an empty queue. Check the other
`spawnSync` and `execSync` calls across `engine/` for the same default.

**Done when:** a `launch.test.mjs` case runs `questions` over a repo whose
`auto/integration` queue is larger than 1 MB and finds the parked question. A failed read is
reported, and the test fails on the old `git()`. Then `npm run verify` and a release.

## Archive landed items out of the queue file (owner, 2026-11-24)

**Done** (2026-11-28), simpler than proposed below: `queue-tool archive` leaves a **stub** in the
queue for each entry it moves (heading, the `Status` line as it was, `Lane`, `Archived: <file>`),
so the parser, dependencies, `next-id`, the lints and For-owner lines read exactly as before and
the engine needed no archive-reading code. No keep rule: on fan-platform keeping entries an open
item's Plan or Scope names held back 47 of 61, and the stub already says where the entry went. The
launch preflight archives at each launch (config `archive: { afterDays: 3, dir }`, `afterDays: false` never),
after the trunk has taken the run's work and only with nothing in progress, so the run's first
merge of the trunk is one-sided; the command refuses otherwise. Measured by dry run on 2026-11-28:
P2P 5.59 MB to 0.66 MB (430 of 443 landed entries), fan-platform 1.26 MB to 0.64 MB (39 of 61).
Trimming fields at landing was dropped: with three-day archiving it would save little.

**Why:** one project's queue reached 5.2 MB and 469 items, of which 4.79 MB is `done` and
`done-partial` entries, against 0.32 MB for the 51 open ones. Every planning session and agent
that reads the queue pays for the history, merges touch a huge file, and `git show` of it ran
past a 1 MB buffer (§ above). Order: the buffer fix first, after the current run ends (a
release refuses while an item is in progress), then this.

**Why it needs the engine, not a hand edit:** the engine reads landed status only from the
queue file.

- `parseDepends` resolves against the statuses in that file, so a moved `done` dependency
  reads as unknown and its dependents never build.
- `next-id` scans only that file, so it could reuse an archived id.
- Open plans point into done entries (a split parent "keeps the plan both parts follow"), and
  For-owner lines name done ids.

**Proposal:**

- **Archive files** beside the queue (config `archive`, default `<queue dir>/archive/`), one
  per month (`QUEUE-2026-11.md`), holding whole entries in the queue's own format.
- **queue-tool reads the archive's ids** as landed (`done`, or `done-partial`) for dependency
  resolution, `next-id`, `read`'s counts and preflight. `lintQueue` refuses an id in both files.
- **`queue-tool archive --older-than <days> [--dry-run]`** moves `done` and `done-partial`
  entries. It keeps any entry whose id an open item's `Plan`, `Depends on` or `Scope` names,
  and any parent that is `blocked: split into …` with an open child. It prints what it moved
  and why it kept the rest. Run by the owner, or offered at plan § 6. Never during a run: it
  refuses while an item is in progress, as release does.
- **Prompts** (implementer, planner, reviewer) say that an id not found in the queue is in the
  archive folder.
- **For-owner lines** stay in the queue's section whatever their id's status: wrap-up's tidy
  and plan § 7 already govern them.

**Done when:**

- `queue-tool.test.mjs` covers the archive. With half a sample's done items archived:
  dependents of archived items still read their dependencies as landed; `next-id` skips
  archived ids; an id in both files is refused; and an entry an open item names stays put.
- A dry run on a real project's queue lists what would move. A `read` before and after shows
  every open item's resolved dependencies and statuses unchanged.
- The run, plan and silk skills mention the archive where they read the queue.
- `npm run verify` is green, followed by a release.

## Work mode: one tracker ticket's queue, attended (2026-11-23)

Drafted 2026-11-23 with the owner on their work machine, in a copy of this repo baselined there.
The owner wants silkie's interviewing for big decisions while queue items get built, at a job
where silkie's defaults don't hold. Every difference is an opt-in config key or skill argument.
A project that sets none of them runs exactly as today, so this is one silkie for both places
(owner, 2026-11-23: no fork). This section names no employer, repo, person or host, because the
repo travels between the two machines. Those specifics live only in the work project's untracked
config.

### What work needs that home doesn't

- **Commits are the owner's** (owner, 2026-11-23). The owner authors every commit, with no
  co-credit, and writes or approves the message. The employer's agent plugin also refuses any
  commit Claude runs without its own trailer. So nothing silkie runs at work commits. The
  Workflow runner can't be used there: its queue state, `wip/` branches and landings are all
  commits.
- **The unit of work is a tracker ticket.** Each ticket has one branch, one worktree and one PR,
  which the owner opens. The ticket's parts are queue items. Plans stay untracked, in the
  per-ticket docs folder the owner already keeps in each worktree. The tracker is read-only.
- **Finishing a ticket produces a handoff** that the owner ships by hand.

### Decisions (owner, 2026-11-23)

1. **Attended, with an away mode.** Not a commit-free runner, which would be a second landing
   path through the runner and queue-tool, a fork in all but name. Not plan-only, which would
   lose execution and live questions.
2. **The handoff drafts four things by default:** the QA test plan, the commit line and PR text,
   the ticket review with a walkthrough, and the local test guide.
3. **Debate/Confirm becomes the default everywhere,** home included (§ Debate/Confirm below).

What these rest on, from the owner's work history (2,109 prompts and 107 sessions, read
2026-11-23):

- **Questions.** About half of the questions Claude asked were noise: proceed offers, "what
  next", permission to push. The owner ignores those.
- **Big forks.** In one 17-question interview, the owner took the recommendation on 13. Five of
  the decisions were reopened within three days, and the real overrides came later in prose.
- **The owner's own questions.** The largest simplifications came from the owner's own "why X?"
  questions about the diff: a lock removed, a setting dropped, an ownership bug fixed.
- **What ships.** The QA test plan shipped on every ticket, posted by hand as a tracker comment
  after the merge. PR bodies were 0–2 lines on 5 of 7 PRs; the long form was used only for
  evidence-heavy work. Commits were squashed to one line.
- **Away rule.** The owner's rule for unattended work: "pick what best fits ticket > plan >
  precedent, keep it easy to change, and log it".

### Home and work, stage by stage

| Stage      | Home (unchanged)                       | Work (opt-in)                                                                                                           |
| ---------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Brainstorm | An idea, or a new project              | A ticket: read through the config's command, as data; its acceptance criteria are the spec                              |
| Plan       | Committed on the trunk, item by item   | Untracked; an edit takes effect when saved                                                                              |
| Build      | Workflow run in slots; lands on commit | `/silk` in the session, one item at a time in the ticket's worktree, asking each decision as it comes                   |
| Unattended | The run itself                         | `/silk away`: decide easy-to-reverse calls by ticket > plan > precedent, park the rest, leave a "Needs your input" list |
| Finish     | Wrap-up merges to the trunk            | `/silkie:handoff` drafts; nothing is committed, pushed or posted                                                        |

A decision that contradicts the ticket becomes a `For <owner>` line ("ticket update: …") for the
owner to carry to the tracker. It is never pushed.

### The keys

| Key                  | Default      | Work                                         | What it changes                                                                                                                                                                                                                 |
| -------------------- | ------------ | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `commits`            | `'silkie'`   | `'owner'`                                    | No skill or engine step commits. Where silkie would commit, it drafts the message and stops. The preflight refuses `--commit-plans`. Plan § 5 skips its per-item commit                                                         |
| `plansTracked`       | `true`       | `false`                                      | `planDir` may be untracked. The `uncommitted-plans` stop and every "commit the plans?" ask go away. Requires `run: 'attended'`, since the runner sees plans only through commits                                                |
| `run`                | `'workflow'` | `'attended'`                                 | `/silk` builds in the session instead of launching the runner. `worktreeRoot` and `verify.full` become optional                                                                                                                 |
| `ticket`             | none         | `{ key, read }`                              | `read` is a command that prints the ticket (`{{key}}` filled in). Brainstorm and plan read it as data. Items cite the acceptance criteria they prove. The config may derive `key` from the branch name, since it is a JS module |
| `handoff`            | none         | `[{ key, exemplar?, out }]`                  | The artifacts `/silkie:handoff` drafts by default, each shaped on its exemplar's structure and register, not its content. `key` is one of `review`, `walkthrough`, `commit`, `pr`, `qa`, `localTest`                            |
| `text.environment`   | `''`         | Machine rules                                | Given to every attended agent (e.g. build output off a full drive)                                                                                                                                                              |
| `text.handoffRules`  | engine text  | Plus paste rules for the tracker and PR host | Final state only (no "used to be", no rejected options); concise; things named in full; no people's names; each sample complete and pasteable; safe to paste where it goes                                                      |
| `text.commitMessage` | engine text  | `'One line: <key> - <lowercase summary>'`    | The form of every drafted commit message                                                                                                                                                                                        |

`away` is an argument to `/silk`, not a key. The config checks refuse `plansTracked: false`
without `run: 'attended'`, and a `handoff` entry whose `key` is unknown or whose `exemplar` is
missing.

### The attended run

1. **Preflight.** It checks that the checkout is on the config's trunk, here the ticket's branch.
   It moves no ref and makes no commit.
2. **Order.** It takes `ready` items in `read`'s pick order. The session marks each one
   `in-progress (attended)` in the queue file and checks that `read` still parses.
3. **Implement.** A fresh background implementer (Opus) builds the item in this checkout. It
   follows the runner's own prompt by name (`implementPrompt`, phase 3), with substitutions:
   - the worktree is this checkout, so it skips step 0;
   - `text.environment` applies;
   - it returns `blocked` with a question and a proposal when a decision is the owner's, as the
     runner's implementer does;
   - it never commits.
     This is the pattern plan § 2's redraft already uses for `planPrompt`.
4. **A question.** The session asks it then and there: Confirm or Debate, as below. It writes
   `- Answer: (<owner>, <date>) …` on the entry, then launches a continuation round, which
   resumes from the item's PROGRESS.md just as the runner's continuation does.
5. **Review.** Once the item is done, its lane's reviewers run, read-only. Each finding goes to
   the verifier, and the fixer and gate act on what survives, all following the runner's
   prompts by name. A must-fix that is the owner's to decide becomes a question, as in step 4.
6. **Done.** The status becomes `done (uncommitted)`, which `read` parses as `done`, so
   dependents unblock. A `Commit:` field holds the drafted line. The owner commits whenever
   they like, or squashes everything at the end. Between items the session shows
   `git diff --stat`. It re-reads any file before writing it, because the owner edits by hand
   between turns.
7. **The end.** When every item is done, the session offers `/silkie:handoff`.

**Away** (`/silk away`) answers its own question at step 4 when the choice is easy to reverse:
the pick that best fits ticket > plan > precedent, logged in the entry's `Decisions` field with
what to change to undo it. A choice that is hard to reverse parks the item as
`blocked: <owner> (see Question)`, and the run moves on to items that don't depend on it.
Examples: a stored schema, a contract with another service, a data change, a deploy order. The
session ends with "Needs your input", ranked by how many items each answer unblocks, then
"Calls made while you were away".

### `/silkie:handoff [keys]`

A new skill. With no keys, it drafts the config's `handoff` list. It is re-runnable after PR
feedback, for a single artifact. Each artifact is drafted by a fresh agent from:

- the ticket;
- the plans and their decisions;
- the diff against the branch's base, plus the working tree;
- PROGRESS.md;
- the review record, where one exists.

A fresh reader then checks the draft, before the owner sees it. Nothing is posted anywhere.

| Key           | What                                                                                                                                                          | The reader's check                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `review`      | Two fresh adversarial reviewers over the whole ticket diff; each finding through the verifier; survivors fixed on the owner's OK; the record written to `out` | The verifier's, per finding                                                                             |
| `walkthrough` | Each non-obvious mechanism (a lock, an ordering, a setting, a retry, a guard) with `file:line`, what breaks without it, and the simpler alternative it beat   | Does each entry give a reason the code alone doesn't?                                                   |
| `commit`      | One message in `text.commitMessage`'s form                                                                                                                    | None                                                                                                    |
| `pr`          | A title and a 0–2 line body. The long form (summary, changes, review notes, testing) only when the diff is large or the change rests on evidence              | Does the title say what and why on one line?                                                            |
| `qa`          | A runbook for the tester: what changed, before you start, requests and queries, test cases tagged by acceptance criterion, out of scope                       | Could a tester run every case with only this document and the tools it names, without reading the code? |
| `localTest`   | Setup, steps, checks, cleanup and troubleshooting, for the owner                                                                                              | Does every step say how to tell it worked?                                                              |

### Debate/Confirm (all projects)

In brainstorm § 2 and plan §§ 3–4, each decision is tagged before it is asked:

- **Confirm.** A recommendation with a clear basis: the code, a precedent, or a decision already
  recorded. These go to AskUserQuestion batches, as today.
- **Debate.** A fork that sets scope or is hard to reverse. Examples: what ships, a stored
  schema or a contract, a deploy or rollback plan, anything that reverses an earlier decision,
  or a case where the evidence is thin. These are taken one at a time, in conversation, before
  any plan is drafted from them. Each ends in a decision recorded with its tag, so a later
  session knows it was argued rather than picked.

A skill never asks what its own flow already decides, such as whether to proceed or what to do
next.

### Phases

0. **Windows.**
   - `npm ci` and `npm run verify` on the work machine. The suite commits in throwaway temp repos
     as fixtures, which needs the owner's OK each time on that machine.
   - Add a root `.gitattributes` with `* text=auto eol=lf`, so a Windows checkout (`autocrlf`)
     still passes Prettier's `endOfLine: lf`.

   Done when verify is green on both machines.

1. **Debate/Confirm** in the brainstorm and plan skills.
   - Skill text only; `engine/skills.test.mjs` covers what it checks.
   - Done when both skills carry the split, and a brainstorm of a sample idea tags every
     decision.
2. **The keys.**
   - `engine/config.mjs` checks and defaults, and `launch.mjs` honors `commits`,
     `plansTracked` and `run`.
   - Tests: `config.test.mjs` for each key and each refusal.
   - Tests: every existing launch test passes untouched, which shows the default path is
     unchanged.
   - Tests: with `commits: 'owner'`, a preflight spawns no `git commit`, checked by a spy on
     the git calls.
   - Queue and plan reads accept CRLF, which an editor on Windows saves. Today `read` drops
     every heading of a CRLF queue file (found in phase 0). A test reads one.
3. **Named prompt builders.**
   - Lift `implement`'s prompt, the reviewers' context, `verifyOne`, the fixer's and the gate's
     prompts out of their functions as `implementPrompt`, `reviewContext`, `verifyPrompt`,
     `fixPrompt` and `gatePrompt`.
   - The text stays unchanged: `queue-run.test.mjs` passes untouched.
4. **Attended `/silk`, and away.**
   - The `silk` skill branches on `run`.
   - A skills test checks that every builder name the attended text cites exists in
     `queue-run.js`, so a rename can't break it silently.
   - A generic fixture, `test/fixtures/ticket/`, is a one-lane project whose ticket `read` is
     `cat` of a sample.
   - Done when an attended run of the fixture takes an item from a question to
     `done (uncommitted)`.
5. **`/silkie:handoff`.**
   - The skill, plus the `handoff` checks in `config.mjs`.
   - Done when the fixture's handoff writes all six kinds and each passes its reader's check.
6. **On the work machine.**
   - Install through a local marketplace, enabled at local scope so no tracked file changes.
   - The project config is untracked in each ticket's worktree, kept out of `git status` with
     one line in `.git/info/exclude`, which every worktree shares.
   - Then one real ticket end to end.

### Revised as built (owner, 2026-11-24)

Remote Control is off on the work machine, so nothing here relies on it. What changed from the
sections above, with each change the owner's call:

- **One front door.** On the work machine, `silk <ticket>` is the owner's shell function, outside
  this repo. It opens the ticket's worktree, making it from the PR's base when it is missing,
  writes the untracked config stub, and starts `/silk`. In an attended project, `/silk` takes the
  queue from brainstorm (the ticket, when the queue is empty) to plan, then builds each item the
  moment it is approved.
- **Each item builds as a Workflow** (`engine/item-run.js`), one at a time in the background:
  implement, the lane's reviewers, a verifier per finding, fix and gate rounds, and no git writes.
  This replaces phase 3's named prompt builders. A Workflow script imports nothing, and the
  runner's prompts assume slots, `auto/integration` and landing, so item-run has prompts of its
  own built on the same text keys and lenses. The runner's test-proving paragraph is copied word
  for word, and `item-run.test.mjs` fails if the two drift apart.
- **Items stack uncommitted**, and the owner commits whenever they like. An item's diff runs
  between two tree snapshots (`queue-tool snapshot`), which go through a scratch copy of the
  index: objects only, with no commit, ref, index or file of the owner's changed.
- **Away mode is kept**, opt-in, for a session left building overnight. Item-run's away rule makes
  the owner's easy-to-reverse calls and logs them; a hard-to-reverse call parks its item.
- **Two keys instead of three.** `run: 'attended'` and `commits: 'owner'` cover what
  `plansTracked` would have. An attended queue is read from the working tree, so whether git
  tracks it doesn't matter, and `commits: 'owner'` needs `run: 'attended'`. `worktreeRoot` stays
  required, unused by an attended build.
- **The QA test plan has both Requests and Queries**, plus anything else that helps the tester.
  It takes its shape and voice from the owner's earlier plans, which the config names as
  exemplars.

Phases 0–5 are done (PROGRESS.md, 2026-11-24 and 2026-11-25). Phase 6, on the work machine, is
the next step.

### Revised again: silkie commits the items (owner, 2026-12-01)

- **Commits.** The owner chose to have silkie commit, carrying the attribution trailer that the
  employer's agent plugin requires on every commit Claude runs (its policy: every commit holding
  AI-generated code carries one), over committing by hand. That plugin's hook stays as it is: a
  prompt that let a Claude commit through without the trailer would route around the policy, not
  meet it. A third value, `commits: 'items'`:
  - The session commits each item once it returns done. `queue-tool stage` puts the item's own
    change in the index, its diff from the `Before` snapshot applied to the index alone, so an
    edit of the owner's stays uncommitted beside it. The message is the item's `Commit` field,
    `Queue item <id>.` and the session's attribution lines.
  - Plans and the queue are never committed.
  - The handoff's commit step squashes the item commits at the top of the branch (down to the
    first that isn't one, or was pushed: `queue-tool item-commits`) into one commit, with the
    message the owner approves.
- **Launch copies for item-run**, after upstream's for the runner. `launch.mjs item` picks the
  item, takes its snapshot, marks it in progress, and writes `<git dir>/silkie/item-run.js` with
  the arguments inside; the session passes the Workflow tool that path alone. A linked worktree's
  git folder is the main checkout's, outside the project, so the Workflow tool needs it readable
  there (a Read allow rule).
- **The relay check**, upstream's `probe:relay`. Item-run's first agent reports what the launching
  turn relayed, and anything but `/silk` ends the build with `relayed-request` before an agent
  works. § A3 launches only from a turn that began with `/silk` or a notice; in any other it starts
  `sleep 1` in the background and launches at its notice.

### `/silk` starts from where the ticket stands (owner, 2026-12-02)

The first live start, on a clear ticket, would have gone straight into a full brainstorm
interview. Owner: launching `/silk` on a ticket means building it. That doesn't mean jumping to
code: find out where the ticket stands (the ticket itself, work planned, work done), build it if
everything is clear, and interview only if not.

- **§ A1b**, every start. `launch.mjs ticket` saves the ticket as `<planDir>ticket.md` (the copy
  every later step and agent reads, item-run's included) and reports where things stand:
  - whether the ticket changed since the last read;
  - the plan folder and its queue;
  - the branch's commits against `ticket.base`, items' marked;
  - uncommitted work;
  - branches and commits elsewhere that name the ticket, by its key or an alias (the key it went
    by before a tracker migration).

  The session then reads the code and settles each part as done, queued or to do. Parts to do
  become `needs-plan` items with no interview when the ticket settles every choice. Brainstorm
  ticket mode runs only for points the ticket leaves open, and asks nothing the ticket decides.

- **Planning stays the same machinery.** Plan § 2's planners draft attended `needs-plan` items,
  which had no plan slot to draft them. § 3a reviews the drafts. Plan § 4's batch (plans that
  passed review with nothing of the owner's open) is approved without a question; anything else
  plan asks as it does.
- **The launcher's `/silk` never reached Claude.** Git Bash rewrites an argument that starts
  with `/` into a Windows path, so the session got `C:/Program Files/Git/silk`. The work
  machine's `silk` function now passes `/silkie:silk`, which it leaves alone.

## Less asking, and merges the engine makes itself (owner, 2026-12-08)

**Done** (2026-12-08, PROGRESS.md). The owner asked where `/silk` still costs them effort that
changes nothing, naming two: approving plans with no question left, and asking a session to
merge by hand. Measured over a month of both projects' sessions (2026-11-07 to 12-07: 848
question dialogs, 38 run results since the switch to the engine), then decided one at a time.

**What the sessions showed.**

| Asked                                               | Answers                                                               |
| --------------------------------------------------- | --------------------------------------------------------------------- |
| Plans in a "nothing left to ask" multi-select       | 40 of 40 ticked                                                       |
| Plans asked singly, no open choice listed           | 75 of 77 approved; the two held a cost and a flagged behaviour choice |
| Plans asked singly, open choices listed or no brief | 160 of 165 approved                                                   |
| "Commit the plan edits and launch?"                 | yes 15 of 15                                                          |
| "Which groups to work on?" (37 times)               | never fewer than the recommended groups; every option 20 times        |

- **Hand merges: four in five days of use** (12-03, 12-05, 12-06, 12-07). Each time a plan
  commit had landed on the trunk while it was behind `auto/integration` (after a run ended, or
  after wrap-up's fast-forward was refused over uncommitted queue edits), and the preflight,
  which only fast-forwarded or ran a plain `git merge`, stopped with `trunk-diverged` or
  `merge-failed`. One had no conflict at all. Replayed read-only on the real commits, the
  item-by-item queue merge a pick uses resolves every queue conflict among them, twice to the
  hand merge's exact text; the one other file (`decisions.md`) conflicted only because both
  sides added lines at one place.
- **Wrap-up could not move the trunk three times in a week** (12-01, 12-05, 12-06), each over
  readiness fixes a planning session held uncommitted for the owner's answer.
- **A run's notice is cut at about 8 KB**, and in 17 of 38 the outcomes, listed second, pushed
  `merged`, `mergeSteps` and `trunkConflict` out of it.
- **One park (S18, 11-24)** came from another item's readiness record added to a PROGRESS.md
  that the parked item's `Plan` field named.

**Decided (owner, 2026-12-08), each the recommended option unless said:**

1. **Plans with nothing left to ask are approved without asking.** The multi-select's four
   conditions stand; an item that meets them is set `ready` at once, single items too, and the
   owner is told in a line or two an item, with "hold <id>" to pull one back. Not chosen: the
   run's plan slot approving its own drafts, since the session's review rewrote one plan and
   folded fixes into most drafts the slot's own check had passed.
2. **The preflight merges a trunk and an `auto/integration` that have each moved**, for any
   divergence git or the engine's own merge completes, code on the trunk included (the owner
   chose this over plan-only; the unverified note is printed as before). The trunk is merged
   into `auto/integration` in the integration worktree, as at a pick, so the trunk still only
   fast-forwards. Catch-up does the same once a run has ended, but only where wrap-up would
   have (plan-only commits, nothing unverified, not after `no-merge`). A conflict both sides
   made still stops, and is then asked of the owner an entry at a time (run § 1).
3. **Lines both sides added at one place in a plan file are both kept**, the run's first,
   wherever the engine merges the trunk. A conflict holding a line of the base (an entry one
   side amended) still stops, which is why `merge=union` was declined for `decisions.md`.
   Narrowed in review, each case stopping for the owner as before: only prose (`.md`) that
   verify does not read; not where the trunk's lines continue the entry above them; not where
   both sides added a line that reads the same.
4. **A typed launch commits uncommitted plan edits without asking**, unless they leave the
   queue with a lint problem its committed copy lacks. The relaunch a session makes by itself
   commits nothing, as before.
5. **Plan starts on the approval, question and redraft groups without asking**, and asks only
   which optional `needs-plan` items to add, while the first agents run.
6. **Readiness fixes are committed when folded in**, not held for the owner's answer: the item
   is not `ready`, and its question names each fix.
7. **A run's result leads with what a session acts on**, the outcomes counted by result
   (`outcomeCounts`) and listed last.
8. **A PROGRESS.md is not one of an item's plan files** for the landing's plan check.

**Not done, and why.** The save-patch, catch-up, re-apply steps of plan § 1b stay for edits a
session does hold (an item being talked through). Whether the run should approve its own
drafts waits on a second independent review inside the run. A no-merge run that ended under
the engine before this change left nothing to say so, so the first catch-up after such a run
would move the trunk.

## A fast stop that loses nothing (owner, 2026-12-11)

**Built** (2026-12-11, PROGRESS.md). `/silkie:stop` took hours to take effect: it only kept new
items from starting, and each item in flight ran implement, review, up to two fix rounds and
its landing to the end. The owner asked for a stop that ends as soon as it can without losing
work, recording what the next run needs to go on where this one stopped.

**What a kill loses today.** Code is never lost: it is in the slot's worktree and PROGRESS.md,
and a resumed item continues there. What lives only in the runner is: the implementer's report
(decisions, unmet criteria, follow-ups, questions, commit message) between implement and
landing, the confirmed findings and the fix round, and a conflict a resolver settled before the
next landing attempt. A workflow script can't cut an agent short (`agent()` takes no signal or
timeout) nor read a file itself, so the earliest lossless stop is each item's next step boundary.

**Decided (owner, 2026-12-11), each the recommended option:**

1. **The fast stop is the default.** `/silkie:stop` writes `STOP` holding `now`;
   `/silkie:stop drain` writes it empty, today's behaviour. Either rewrites the other.
2. **Plan slots finish** what they are drafting: they write nothing until the end.
3. **A landing verify that passes after the stop still lands.**
4. **No hard kill** for now; add one only if a long implement round proves to be the wait.

**How.** A small tool agent reads `STOP` at each boundary (`stop-check`): between implement
rounds, before review, before each fix round and before each landing attempt; once a fast stop
is seen, no more do. An item that stops there writes a checkpoint (`checkpoint`) to
`<worktreeRoot>/checkpoints/<id>.json`, with the step, the record, the item's "in progress"
commit and its entry's hash, and stays `in-progress` over its slot's work: no park, no wip
branch, and its retry and fix rounds untouched. The next pick gives it back to that slot as a
resumed item; the runner reads the checkpoint (`resume-point`, which retires it as
`<id>.used.json`), checks the relayed record's sum against the tool's, and goes on from that
step. A checkpoint whose entry changed since (an Answer, a rescope), whose item was started
again, or that was written in another slot is not resumed from: the implementer continues from
the worktree, given the earlier report to carry over. A checkpoint that can't be written ends
nothing: the item goes on, and the tool writes one only while STOP asks for a fast stop, so a
relay's slip stops nothing. A stop between implement rounds records that round's report, which
the continuation is given. A drain written after a fast stop lets the items not yet stopped
finish.

5. **A release goes through over fast-stopped items** (decided after a review found `npm run
release` refused after every fast stop): `scripts/release.mjs` now refuses while a run is
   going or may be (its marker), or while an item is in progress with no fast stop's record
   (`launch.mjs releaseBlockers`). Items a fast stop left resume under the new version, so the
   checkpoint's format is one a release must keep reading. Not chosen: keeping the refusal with
   a clearer message.
