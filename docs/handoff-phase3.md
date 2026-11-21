# Handoff: phase 3, switch P2P to silkie

Written 2026-11-21 for a fresh session started in P2P's checkout
(`~/dev/p2p-expense-tracker`, on `dev`), with `~/dev/silkie` added (`/add-dir ~/dev/silkie`).
`PLAN.md` § Phases item 3 is the source. P2P's `CLAUDE.md` rules apply to every commit there.

## Where things stand (checked 2026-11-21)

- silkie holds every P2P queue change: P2P's `.claude/queue/queue-run.js` is byte-identical to
  `test/parity/queue-run.baseline.js` (P2P 23cbc658), and P2P's one later tooling commit
  (075f4654) is silkie 9140a67. `npm run verify` is green at 422cfd9: 364 tests pass, 2 skipped,
  parity 118 runs and 2581 calls identical.
- silkie is ahead of P2P by one behaviour: `queue-tool verify` runs the landing verify and
  `land` refuses a tree without its pass on record (3e0efaa, PROGRESS.md 2026-11-21).
- P2P: no run in progress, one `ready` item (A276), working tree clean, `dev` ahead of
  `origin/dev` and unpushed. The plugin is installed for P2P but disabled.
- **Decided (owner, 2026-11-21): P2P loads silkie in place** from `~/dev/silkie`, not a pinned
  copy, until silkie has a remote. The rule that goes with it: nothing under `engine/` is
  edited while a P2P run is live, because agents call `queue-tool.mjs` by path all run long.

## Stage A: prepare, then one item

1. **Config.** Copy `~/dev/silkie/test/fixtures/p2p/.claude/` into P2P's `.claude/`:
   `silkie.config.mjs`, `queue/prompts/` (26 fragments), `queue/runtime-move.mjs`,
   `queue/visual-checks.schema.mjs`. The relative imports already fit. Then, in P2P's copy:
   - `slots: 3` on both lanes (what `/start-queue` passed; the owner, 2026-11-15);
   - keep `verifier: 'finding-verifier'`: P2P's own agent stays, since
     `.claude/workflows/design-update.js` uses it too;
   - drop the header comment about living in the engine's tests.
     Check it: `node ~/dev/silkie/engine/queue-tool.mjs config --repo .` prints the resolved config.
2. **Verify must leave the worktree clean.** `queue-tool verify` fails a verify that leaves an
   untracked, unignored file or moves HEAD. Read `scripts/verify.mjs` for anything it writes
   inside the worktree (logs, coverage, the fingerprint) and check each is gitignored, and that
   it takes ` --since <sha>` and ` --resume` as the tool appends them. Fix P2P's side if not.
3. **Settings** (`.claude/settings.json`; show the owner the diff before committing): enable
   `silkie@silkie`; add `Bash(node '/Users/nick/dev/silkie-live/engine/queue-tool.mjs' *)` beside
   the two rules for the old path (those go in stage B); the Workflow tool needs to read
   `~/dev/silkie-live`, which `additionalDirectories` or a one-time `/add-dir` gives. (Done
   2026-11-21, after the switch to a live worktree: PLAN.md, projects load a live worktree.)
4. **The two guards silkie skips** stay P2P's, as a small test file of P2P's own run by
   `test:runner`: the scan that `apps packages infra` read nothing under `plan/` but what
   `verifiedInPlan` names (P2P `queue-tool.test.mjs`, "code reads nothing under plan/ but
   references/"), and the pod-install guard that runs `check-cocoapods.ts`.
5. Commit on `dev`. Then the owner restarts the session and types
   **`/silkie:run 1 allowDeploy plan 0`** (both skills are owner-invoked only). It should take
   A276. Watch for: Setup's agent-type probes, the first `queue-tool verify`, the `Verified`
   line `land` writes, wrap-up's fast-forward of `dev`. What changes for P2P is listed in
   PLAN.md phase 3; `/silkie:run` asks before committing plan edits and runs one planner unless
   told `plan 3`.

Do not go on to stage B until that run has landed an item and the owner has seen the result.

## Stage B: remove P2P's copy

1. Delete `.claude/queue/queue-run.js`, `queue-tool.mjs`, their tests and
   `trunk.guard.test.mjs` (keeping step 4's guards), and the commands `start-queue`,
   `stop-queue`, `review-plans`, `plan-session`. Remove the old-path allow rules.
2. Point the docs at silkie: P2P `CLAUDE.md` (line 218 and the queue section from about line
   1081), `infra/README.md` (lines 9 and 367), `package.json`'s `test:runner`,
   `scripts/verify-plan.test.mjs:162`, and `.claude/queue/CLAUDE.md`, which becomes a short
   note of what is P2P's (the config, the fragments, the land hook) pointing at
   `~/dev/silkie/docs/queue-notes.md` for the rest. The `p2p-time-ledger` skill reads
   `QUEUE.md` only and needs nothing.
3. In silkie: retire the parity check (`test/parity/`, `scripts/parity.mjs`, the `parity`
   script and its place in `verify`, README § Checks). Keep `test/fixtures/p2p/` as the
   engine's full-featured test config, since `engine/queue-run.test.mjs` runs under it; its
   header says it is a fixture that P2P's live config may drift from. Record the switch in
   PROGRESS.md and mark phase 3 done in PLAN.md.

## Done when

A `/silkie:run` in P2P has landed an item and merged `dev`; P2P holds no runner, tool or queue
command of its own; `npm run verify` passes in both repositories; nothing was pushed.
`docs/handoff-silk.md` is next.
