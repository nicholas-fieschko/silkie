# Handoff: `/silk`, deploys that follow the login, and a named remote session

Written 2026-11-21 for a fresh session in `~/dev/silkie`, after `docs/handoff-phase3.md` is
done (the parity check retired, P2P on the engine). Projects load `~/dev/silkie-live`, so edits
here reach them only through `npm run release` (PLAN.md: projects load a live worktree). The owner asked for all three parts on 2026-11-21.

## What the owner wants

One command, `/silk`, in any silkie project:

1. If any item is `ready` and no run is going, launch the run in the background.
2. Deploys are on when the deploy login is live and off otherwise, and a run started without
   it starts deploying once the owner logs in from another session.
3. Then everything `/silkie:plan` does, including asking the run's questions while it goes.
4. The session is reachable by Remote Control, named `silk q MM/DD`.

## Part 1: deploys follow the login (engine)

Today `allowDeploy` is opt-in and Setup checks `deploy.setup` once, so a run never switches.

- **Config:** `deploy.check: { command, expect }` (P2P:
  `aws sts get-caller-identity --profile p2p-dev-app --query Account --output text` and
  `416392610810`). Optional; without it the behaviour is today's.
- **`queue-tool pick`** runs the check (short timeout; any failure is "not ready") and returns
  `deployReady`. The runner gives that item `deploy.allowed` or `deploy.denied` from it, in
  place of Setup's single answer. An item in flight keeps the rules it started with; a login
  that expires mid-run turns deploys off from the next pick. The run logs each change of state.
- **Default:** with a `deploy` section, deploys are allowed unless `/silkie:run no-deploy`
  (P2P's default since 2026-11-15; settles PROGRESS.md 2026-11-19 proposals 2 and 4).
  `allowDeploy` stays accepted.
- **To confirm in the first run:** that a login made in another terminal reaches the run's
  agents (it should, through the shared `~/.aws` cache).
- Tests: the stub harness drives a run whose check flips between picks, both ways.

## Part 2: the `silk` skill, and plan's watch

- **`skills/silk/SKILL.md`**, owner-invoked. It runs `engine/launch.mjs preflight` as
  `/silkie:run` § 1 does. On `nothing-ready` or `run-in-progress` it launches nothing and says
  so in a line; on the other stops it reports as `/silkie:run` does and carries on to
  planning where that is safe. On ok it calls `Workflow` (already a background task) and gives
  the start note. Then it follows `skills/plan/SKILL.md` §§ 0 to 6. `/silkie:run` and
  `/silkie:plan` cannot be invoked from a skill (`disable-model-invocation`), so `silk` reads
  their files under `${CLAUDE_PLUGIN_ROOT}` and follows them; do not copy their text.
- **The watch** is PLAN.md § Unblocking, Part 2: while the run goes, pick up each new
  `blocked: <owner> (see Question)` from the trunk's queue commits and ask it, with the
  hand-off option. Also change plan § 6's last line: when `ready` items wait and no run is
  going, offer to start one (the preflight and launch above), rather than naming `/silkie:run`.
- **The bare name.** A plugin skill is `/silkie:silk`. The docs say a skill with a `name:`
  override also answers to its bare name "unless another command already uses that name", but
  don't confirm it for plugins. Probe it (`name: silk`, `/reload-plugins`, type `/silk`). If it
  doesn't resolve, propose a personal skill at `~/.claude/skills/silk/SKILL.md` to the owner;
  `${CLAUDE_PLUGIN_ROOT}` is not substituted there, so it would name silkie's folder outright.

## Part 3: Remote Control named `silk q MM/DD`

A skill, hook or the model cannot turn Remote Control on or name it (Claude Code docs, read
2026-11-21): only `/remote-control <name>`, `claude --remote-control "<name>"`, or the
user-level `remoteControlAtStartup` setting, which covers every session and sets no name.

- **Recommended, and the owner's to approve:** a shell function in the owner's terminal
  config, so `silk` typed in a project starts the named session and the command together:
  `silk() { claude --remote-control "silk q $(date +%m/%d)" "/silk"; }` (or `/silkie:silk`,
  per the probe). Ask before editing the owner's dotfiles.
- **In a session already open**, `silk` ends its start note with the line to paste,
  `/rc silk q <MM/DD>`, when the owner hasn't connected one.

## Then

PLAN.md § Unblocking, Part 1 (the runner retries a mechanical park once) is specified and
independent; it is the next session after this one.

## Done when

`npm run verify` passes with tests for the check at pick, the default and `no-deploy`;
`claude plugin validate .` passes and lists `silk`; README's skills table and config table,
PLAN.md and PROGRESS.md are current; a `/silk` in a real project launched a run and planned
beside it; nothing was pushed.
