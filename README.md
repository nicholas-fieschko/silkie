# silkie

Brainstorm, plan and run a queue of agent-built work items in any repository: an unattended
Claude Code workflow that implements each `ready` item in its own worktree, reviews it,
adversarially verifies every finding, fixes what survives and lands it on `auto/integration`,
while a plan slot drafts `needs-plan` items for the owner to approve. Extracted from P2P, where it
built most of the app; `PLAN.md` has where it is going and `docs/queue-notes.md` is P2P's
operating notes, which still hold for the engine (the runner's properties worth preserving, its
verify policy, stopping and resuming).

## Install

silkie is a Claude Code plugin. Projects load `../silkie-live`, a worktree of this repo on the
`live` branch, in place through a local marketplace; development happens on `main` here, and
`npm run release` moves `live` to `main` (PLAN.md: projects load a live worktree).

```bash
# once per machine: the live worktree, registered as a local marketplace
git -C ~/dev/silkie worktree add ~/dev/silkie-live live
claude plugin marketplace add ~/dev/silkie-live --scope user
# once per project: enable it for that project (writes enabledPlugins to .claude/settings.json)
cd ~/dev/<project> && claude plugin install silkie@silkie --scope project
# to try main in a project before releasing it, for one session (it quietly takes precedence over
# the installed copy of the same name):
claude --plugin-dir ~/dev/silkie
```

`npm run release` refuses while main has uncommitted changes, while any project (a sibling
folder with `.claude/silkie.config.mjs`, or `--project <dir>`) has an item in progress, or while
`npm run verify` fails. Sessions pick a release up at their next start or `/reload-plugins`.
`~/.claude/plugins/cache/silkie/` is not what loads: a local-directory marketplace loads in place.

Each launch runs its own copy of the runner, written by the preflight to
`silkie/queue-run.js` in the checkout's git folder (`<project>/.git/`, unless the checkout is a
linked worktree) with the run's arguments inside it, so the session passes the Workflow tool
that path and nothing else. It is good for one launch: the run's first command takes the token
the preflight left in `LAUNCH` under the worktree root.

## Skills

Launch each from a Claude Code session whose project is the repository it works on.

| Skill                    | Arguments                                                                                  | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/silkie:brainstorm`     | `new`, or the idea in a few words                                                          | Interviews the owner, researches what can be looked up, cuts scope, and writes the decisions, plans, config and `needs-plan` items                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `/silkie:plan`           | `--for-owner`, item ids or a feature folder; none for the whole queue                      | One table of the queue, then each picked item with the owner: `needs-plan` planned or split, `planned` reviewed and approved (`ready`), questions answered or handed off to a fresh session, the plan slot's give-ups redrafted. While a run goes it asks the run's new questions as they come; with `ready` items and no run, it says to type `/silk`. `--for-owner` also prunes the "For <owner>" section                                                                                                                                                                                                                                                                                                                                                                                    |
| `/silkie:run`            | a number (`maxItems`), a lane, `no-merge`, `no-deploy`, `plan 0-3`, `updates 15\|60\|none` | Preflight (`engine/launch.mjs`): refuses while a run is live (its `RUN` marker stands and its transcript folder was written in the last 30 minutes), resumes without asking the items a run that ended or died left in progress (`resumed-dead-run`), removes a `STOP` no live run owns, commits plan edits if the owner says so, brings the trunk up to date (fast-forward to `auto/integration`, merge its upstream and `alsoMerge`, if there is a remote), counts `ready` items, archives landed entries (config `archive`), then launches the run as a Workflow and records its id and transcript folder in the marker (`launch.mjs mark`). Merges to the trunk at wrap-up unless `no-merge`, and deploys (when the config has a deploy section and its login is ready) unless `no-deploy` |
| `/silk` (`/silkie:silk`) | `/silkie:run`'s                                                                            | The front door: runs `/silkie:run`'s preflight and launches the run in the background when items are `ready` and none is going, then follows `/silkie:plan` beside it, asking each question the run parks as it comes (`launch.mjs questions --watch` under a Monitor, which ends on `run-ended` when the run's marker goes, or `run-died` when its transcript folder goes quiet). Reachable by Remote Control as `silk q MM/DD` when started as `claude --remote-control "silk q $(date +%m/%d)" "/silk"`                                                                                                                                                                                                                                                                                     |
| `/silkie:stop`           | none                                                                                       | With a run live, writes `STOP` under the worktree root (with none, nothing): no new items start; those in flight land or park, then wrap-up                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

The plugin also ships the `silkie:finding-verifier` agent, the default `verifier`. The first
run in a project is best `/silkie:run 1`, one item.

## Layout

| Path                      | What                                                                     |
| ------------------------- | ------------------------------------------------------------------------ |
| `engine/queue-run.js`     | The Workflow script. It reads no file: a launch's copy holds its args    |
| `engine/queue-tool.mjs`   | The queue's parser, scheduler and git bookkeeping, one JSON per command  |
| `engine/config.mjs`       | Loads, checks and fills in a project's config                            |
| `engine/launch.mjs`       | `/silkie:run`'s preflight, the run marker's liveness, plan's watch, stop |
| `skills/`, `agents/`      | The plugin's skills and the finding verifier                             |
| `engine/prompts/`         | The engine's own wording, for any text a project doesn't give            |
| `test/runner-harness.mjs` | The runner on stub agents: no tokens spent                               |
| `test/fixtures/p2p/`      | The full-featured config the runner's tests run under (P2P's, as it was) |
| `test/fixtures/sample/`   | The smallest config: one lane, no devices, no deploys                    |
| `scripts/release.mjs`     | `npm run release`: moves `../silkie-live` to `main`                      |

## A project's config

`.claude/silkie.config.mjs`, a default export. `node engine/queue-tool.mjs config --repo .`
prints it resolved, with `tool` set to that queue-tool's path; the preflight writes that
JSON into the launch's copy of the runner as its `project` argument. The smallest that works:

```js
export default {
  worktreeRoot: '/Users/me/dev/site-auto', // worktrees live outside the repo
  queue: 'plan/QUEUE.md',
  planDir: 'plan/',
  trunk: 'main',
  owner: 'Sam', // "Waiting on Sam", "For Sam (non-blocking)"
  lanes: [{ id: 'web', prefix: 'W' }],
  verify: { quick: 'npm run check', full: 'npm test' },
};
```

| Key                 | Default                                         | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `worktreeRoot`      | required                                        | Where `integration/`, each slot's worktree, the plan checkouts, `STOP` and the run's `RUN` marker live; absolute, or `~/…`                                                                                                                                                                                                                                                                                                                                                                                          |
| `queue`, `planDir`  | required                                        | The queue file, and the folder plan files sit under (ends with `/`)                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `trunk`             | required                                        | The owner's branch; a run fast-forwards it only with `mergeToTrunk`                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `protectedBranches` | `[]`                                            | Branches a run may never write, named in the prompts that forbid them                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `owner`             | required                                        | Who decides, by name: section headings, prompts, the `For <owner>` field                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `lanes`             | required                                        | `{ id, prefix, heading?, slots?, reviewers?, gate? }` in order. `prefix` makes ids (`W01`); `heading` is the queue section (`Web lane`); an id is not a `/silkie:run` word (`plan`, `deploy`, …)                                                                                                                                                                                                                                                                                                                    |
| `lanes[].reviewers` | engine lenses                                   | `{ key, prompt, agentType?, when?, batch? }`: `prompt` gets `{{context}}`; `when` is `userFacing` or `visual`; `batch` lets one verifier take four of its findings                                                                                                                                                                                                                                                                                                                                                  |
| `lanes[].gate`      | default agent                                   | `{ agentType }` for the fix round's gate                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `verify`            | `quick`, `full` required                        | Commands run from the slot's worktree; `full` may use `{{since}}`. At landing `queue-tool verify` runs `full` itself and must leave the worktree untouched: `land` takes only a tree with its pass on record. `rules`, `finish`, `sinceNote` override the wording about them                                                                                                                                                                                                                                        |
| `verifiedInPlan`    | the plan folder exempt                          | `{ exempt, dirs, files }`: changes under `exempt` don't make an item verify again, except these                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `devices`           | none                                            | Per-slot simulators, AVDs and Metro ports, and visual QA; see P2P's fixture                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `deploy`            | none                                            | `{ name, allowed, denied, setup, check? }`: the rules an item gets when the run deploys and when it doesn't, and Setup's check of the login. A run deploys unless told `no-deploy`, and only while the login is ready. `check: { command, expect? }` makes deploys follow the login: each pick that starts a build runs it (20s; ready when it exits 0 and prints `expect`), so a login made mid-run turns deploys on and an expired one turns them off, item by item. Without it, Setup's answer holds for the run |
| `text`              | `engine/prompts/`                               | `timeLimits`, `network`, `implementDecisions`, `ownerDecides`, `planSettled`, `planSources`, `planTiming`, `resolveGenerated`, `resolveCollide`, `noDeploys`, `touchedUi`, `userFacing`                                                                                                                                                                                                                                                                                                                             |
| `postMerge`         | `[]`                                            | `{ match?, step }`: what the owner runs after the trunk takes matching files                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `alsoMerge`         | `[]`                                            | Refs `/silkie:run` merges into the trunk before launch, after the trunk's upstream (P2P: a release branch merged back)                                                                                                                                                                                                                                                                                                                                                                                              |
| `landHooks`         | `[]`                                            | `{ file, module }`: at landing, `onLand(before, after)` of that file may return `{ fields, ownerLines }`                                                                                                                                                                                                                                                                                                                                                                                                            |
| `verifier`          | `silkie:finding-verifier`                       | The agent type that tries to refute each finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `commitTrailers`    | every line                                      | Trailer keys (`['Co-Authored-By']`) a commit keeps from the session's attribution: the preflight and the engine drop other lines from `commitTrailer`                                                                                                                                                                                                                                                                                                                                                               |
| `gitEnv`            | none                                            | Environment (`{ TZ: 'UTC' }`) for every git command the preflight and queue-tool run, and named, in one sentence, in the prompts of agents that commit                                                                                                                                                                                                                                                                                                                                                              |
| `redactPaths`       | `false`                                         | `true`: the home folder, `worktreeRoot` and the project's path become `~`, `<worktree-root>` and `<project>` in agent text written to the queue, and the trunk takes no run whose diff or commit messages name the home folder or `worktreeRoot`                                                                                                                                                                                                                                                                    |
| `preMergeCheck`     | none                                            | A command run in the integration worktree before the trunk takes the run (wrap-up's merge, the preflight's fast-forward); a non-zero exit keeps the trunk and tells the owner why                                                                                                                                                                                                                                                                                                                                   |
| `archive`           | `{ afterDays: 3, dir: '<queue dir>/archive/' }` | Each launch, with nothing in progress, moves entries that landed `afterDays` or more ago (by their landing commit) whole into `<dir>QUEUE-<yyyy-mm>.md`, leaving a stub of heading, `Status`, `Lane` and `Archived:` so every status and id still reads. `dir` must be under `planDir` (where `next-id` reads ids), and the month is UTC's. `afterDays: false` never archives; `queue-tool archive --repo . [--older-than <days>] [--dry-run]` runs it by hand                                                      |

Text may use `{{owner}}` and `{{ownerDecides}}`; a placeholder the prompt doesn't supply fails
the run before an agent sees it. The project also needs, in `.gitattributes`,
`<planDir>features/*/PROGRESS.md merge=union`, since slots append to the same progress notes.

Assumed for now (P2P and the next project are both npm workspaces): `npm` and
`package-lock.json` for installs and lockfile conflicts, context7 for docs, and a `CLAUDE.md`.

## Checks

```bash
npm run verify    # Prettier, then every test
npm run release   # verify, then move ../silkie-live to main (README § Install)
```

The parity check that held the runner to the copy extracted from P2P word for word was retired
when P2P switched to the engine (PLAN.md phase 3, 2026-11-21).
