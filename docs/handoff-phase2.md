# Handoff: phase 2 (skills)

Written 2026-11-19 for the session that builds phase 2. `PLAN.md` § Phases item 2 is the
source; this note says where things stand and what "done" means.

## Where things stand

- **Done:** phases 0 and 1, and the packaging plus `/silkie:brainstorm` from phase 2.
  `npm run verify` passes: Prettier, 300 tests (298 pass, 2 skipped), and parity, which shows
  117 runs and 2581 agent calls identical.
- **History restarted.** On 2026-11-19 the repo's history was replaced by one commit. The repo's
  git identity is `silkie maintainers <maintainers@silkie.invalid>`. Keep it, and keep silkie's
  own files free of personal names and of any mention of the projects that use it.
- **A real project is waiting.** A second project, set up by `/silkie:brainstorm`, has two `ready`
  items and 33 `needs-plan` ones. It can't run until `/silkie:run` exists. It is this phase's
  first real user; don't name it in silkie.
- **P2P still runs its own copy** (`<p2p>/.claude/queue/` and `.claude/commands/`). Phase 3
  switches it. Nothing in this phase may change P2P.

## What to build

The skills live under `skills/<name>/SKILL.md` (see `skills/brainstorm/` for the shape). Port
from P2P's commands in `~/dev/p2p-main/.claude/commands/`, reading P2P's wording as the
reference, never retyping it from memory.

1. **`/silkie:run`.** Port `start-queue.md` (113 lines).
   - **Generalise:**
     - the trunk, protected branches, lanes, owner and the deploy flag come from
       `node <plugin>/engine/queue-tool.mjs config --repo .`;
     - P2P's `dev`/`origin` merge-back steps apply only when the config or remote calls for them.
       A project with no remote skips the fetch and says so.
   - **Arguments:** `maxItems`, a lane, `no-merge`, `allowDeploy`, the plan-slot count, and the
     update cadence.
   - Launches `engine/queue-run.js` as a Workflow with `args.project` set to the `config` output.
   - Find how a skill locates its plugin root for `scriptPath`. That was phase 0's probe question;
     check what it concluded in PROGRESS.md before guessing.
2. **`/silkie:stop`.** Port `stop-queue.md` (13 lines): write `STOP` under the worktree root.
3. **`/silkie:plan`.** Merge `plan-session.md` (127 lines) and `review-plans.md` (450 lines)
   (PLAN.md decision 2).
   - It opens with one picture of the queue and routes each item from there:
     - `needs-plan`: plan with the owner;
     - `planned`: review and approve, setting `ready`;
     - `Question`: answer.
   - Settle the open question in PLAN.md § Open: whether `--for-<owner>` becomes a mode of
     `/silkie:plan` or its own skill. The smallest version is a mode.
   - Plans go to `<planDir>features/<nn>-<slug>/PLAN.md` and are named in the item's `Plan` field.
     The queue tool reads `features/` and `references/` paths from that field.
4. **Agents.** Ship `finding-verifier` as `agents/finding-verifier.md`, so the runner's default
   `silkie:finding-verifier` exists (PLAN.md phase 3 notes). Copy it from
   `~/dev/p2p-main/.claude/agents/finding-verifier.md`, dropping anything specific to P2P. The
   other P2P agents (`rn-*`, `product-gate`, `visual-qa`) stay P2P's and are named in its config.
5. **README.** Update the Install and Skills sections.

## Constraints

- `npm run verify` stays green, parity included. Prompts that P2P sees must not change unless the
  change is listed in `test/parity/allowed.mjs` with its reason.
- Never push. Commit finished, self-contained steps under the repo's identity.
- A skill's text uses `{{owner}}`, the config's owner name and neutral wording, never a person's
  name.
- After the skills land, the plugin cache that projects load from
  (`~/.claude/plugins/cache/silkie/`) holds an old copy. Refresh it with `/plugin` (update silkie)
  or reinstall, and say so in the hand-back.

## Done when

1. `claude plugin validate .` passes, and `claude --plugin-dir ~/dev/silkie plugin details silkie`
   lists `brainstorm`, `run`, `stop`, `plan` and the `finding-verifier` agent.
2. `npm run verify` passes, with new tests for anything the skills compute: argument parsing,
   and launch preflight against `test/fixtures/sample/`.
3. A dry run against `test/fixtures/sample/` (a temporary git repo made from it) gets
   `/silkie:run` through preflight to the Workflow launch with the right `args`, without
   spending agent tokens: stop before the launch, or use the stub harness.
4. PROGRESS.md has a dated phase 2 entry, PLAN.md's open question is settled, and the owner gets a
   short note: what to run in the waiting project (`/silkie:run 1` first, a `maxItems: 1` run),
   and the plugin refresh.
