# silkie

Brainstorm, plan and run a queue of agent-built work items in any repository: an unattended
Claude Code workflow that implements each `ready` item in its own worktree, reviews it,
adversarially verifies every finding, fixes what survives and lands it on `auto/integration`,
while a plan slot drafts `needs-plan` items for the owner to approve. Extracted from P2P, where it
built most of the app; `PLAN.md` has where it is going and `docs/queue-notes.md` is P2P's
operating notes, which still hold for the engine (the runner's properties worth preserving, its
verify policy, stopping and resuming).

## Install

silkie is a Claude Code plugin, loaded in place from this folder while it is developed:

```bash
# once: this folder as a local marketplace (in place, so an edit reaches the next session)
claude plugin marketplace add ~/dev/silkie
# in a project: enable it for that project only
cd ~/dev/<project> && claude plugin install silkie@silkie --scope project
# or, for one session: claude --plugin-dir ~/dev/silkie
```

A project that must not change under a run (P2P) installs a pinned version instead
(PLAN.md: P2P runs a pinned copy). Skills so far: `/silkie:brainstorm`. `run`, `stop` and `plan`
come with P2P's switch (PLAN.md phase 2).

## Layout

| Path                       | What                                                                    |
| -------------------------- | ----------------------------------------------------------------------- |
| `engine/queue-run.js`      | The Workflow script. It reads no file: everything comes in `args`       |
| `engine/queue-tool.mjs`    | The queue's parser, scheduler and git bookkeeping, one JSON per command |
| `engine/config.mjs`        | Loads, checks and fills in a project's config                           |
| `engine/prompts/`          | The engine's own wording, for any text a project doesn't give           |
| `test/runner-harness.mjs`  | The runner on stub agents: no tokens spent                              |
| `test/fixtures/p2p/`       | P2P's config, until P2P carries it itself                               |
| `test/fixtures/sample/`    | The smallest config: one lane, no devices, no deploys                   |
| `test/parity/`, `scripts/` | The parity check against the runner as extracted                        |

## A project's config

`.claude/silkie.config.mjs`, a default export. `node engine/queue-tool.mjs config --repo .`
prints it resolved, with `tool` set to that queue-tool's path; the launching skill passes that
JSON to the runner as `args.project`. The smallest that works:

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

| Key                 | Default                  | What                                                                                                                                                                                    |
| ------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `worktreeRoot`      | required                 | Where `integration/`, each slot's worktree, the plan checkouts and `STOP` live                                                                                                          |
| `queue`, `planDir`  | required                 | The queue file, and the folder plan files sit under (ends with `/`)                                                                                                                     |
| `trunk`             | required                 | The owner's branch; a run fast-forwards it only with `mergeToTrunk`                                                                                                                     |
| `protectedBranches` | `[]`                     | Branches a run may never write, named in the prompts that forbid them                                                                                                                   |
| `owner`             | required                 | Who decides, by name: section headings, prompts, the `For <owner>` field                                                                                                                |
| `lanes`             | required                 | `{ id, prefix, heading?, slots?, reviewers?, gate? }` in order. `prefix` makes ids (`W01`); `heading` is the queue section (`Web lane`)                                                 |
| `lanes[].reviewers` | engine lenses            | `{ key, prompt, agentType?, when?, batch? }`: `prompt` gets `{{context}}`; `when` is `userFacing` or `visual`; `batch` lets one verifier take four of its findings                      |
| `lanes[].gate`      | default agent            | `{ agentType }` for the fix round's gate                                                                                                                                                |
| `verify`            | `quick`, `full` required | Commands run from the slot's worktree; `full` may use `{{since}}`. `rules`, `finish`, `sinceNote` override the wording about them                                                       |
| `verifiedInPlan`    | the plan folder exempt   | `{ exempt, dirs, files }`: changes under `exempt` don't make an item verify again, except these                                                                                         |
| `devices`           | none                     | Per-slot simulators, AVDs and Metro ports, and visual QA; see P2P's fixture                                                                                                             |
| `deploy`            | none                     | `{ name, allowed, denied, setup }`: the rules an item gets with and without `allowDeploy`, and Setup's check                                                                            |
| `text`              | `engine/prompts/`        | `timeLimits`, `network`, `implementDecisions`, `ownerDecides`, `planSettled`, `planSources`, `planTiming`, `resolveGenerated`, `resolveCollide`, `noDeploys`, `touchedUi`, `userFacing` |
| `postMerge`         | `[]`                     | `{ match?, step }`: what the owner runs after the trunk takes matching files                                                                                                            |
| `landHooks`         | `[]`                     | `{ file, module }`: at landing, `onLand(before, after)` of that file may return `{ fields, ownerLines }`                                                                                |
| `verifier`          | `finding-verifier`       | The agent type that tries to refute each finding                                                                                                                                        |

Text may use `{{owner}}` and `{{ownerDecides}}`; a placeholder the prompt doesn't supply fails
the run before an agent sees it. The project also needs, in `.gitattributes`,
`<planDir>features/*/PROGRESS.md merge=union`, since slots append to the same progress notes.

Assumed for now (P2P and the next project are both npm workspaces): `npm` and
`package-lock.json` for installs and lockfile conflicts, context7 for docs, and a `CLAUDE.md`.

## Checks

```bash
npm run verify   # Prettier, every test, then the parity check
npm run parity   # the runner under P2P's config against the copy extracted from P2P
```

The parity check runs `engine/queue-run.test.mjs` on both copies and compares every agent call,
prompt and options. `test/parity/allowed.mjs` lists what may differ, each with its reason;
`--self` runs the extracted copy against itself to measure timing noise. It stays until P2P runs
on the engine (PLAN.md phase 3).
