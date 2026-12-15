# Work queue

The ordered list of work for {{project}}, and the state file silkie's runs read and write.
Created {{date}} by `/silkie:brainstorm`.

## How this file works

- **Lanes.** Each `## <Lane> lane` section holds one lane's items; a run gives each lane its
  own worktrees. A free slot takes the first item in its lane, in file order, whose status is
  `ready` and whose dependencies are all `done` or `done-partial`. `- Priority: high` puts an
  item (and everything it waits on) first.
- **Statuses.** The runner reads the first word of `Status`:
  - `needs-plan`: waiting for a plan. A run's plan slot drafts one as `planned`, or leaves a
    `Planning note` saying why it couldn't; a planning session settles the rest with
    {{owner}}.
  - `planned`: drafted and checked, but nothing builds from it until a planning session
    approves it (`ready`): {{owner}} does, or the session without asking when its review left
    nothing of theirs to decide.
  - `ready`: a run may take it.
  - `blocked: <what>`: waiting on {{owner}} or something outside the repo. Skipped.
  - `in-progress (<slot>)`: set by the runner; the next run resumes it first.
  - `land-retry: <why>`: built and reviewed, landing failed for a reason outside the change;
    the next run lands it without rebuilding it.
  - `fix-retry: <why>`: reviewed, with must-fix findings left (`Left to fix`) that an agent may
    fix alone; the next run gives it one more fix round, then lands it. A retry that fails asks
    {{owner}} a question instead.
  - `needs-review: <why>`: the runner stopped; partial work is on `wip/<id>`.
  - `done <sha>` / `done-partial <sha>: unmet …`: landed on `auto/integration`.
- **Answering.** The runner writes `Question:` on the item and a line under "Waiting on
  {{owner}}". Write `Answer:`, set `Status: ready`, delete the line.
- **Fields.** `Plan`, `Depends on`, `Scope`, `Done when`; the plan slot adds `Decide alone`,
  `Plan decisions` and `Planning note`; the runner adds `Decisions`, `Unmet`, `Unverified`,
  `Question` and `For {{owner}}`.
- **Archive.** Each launch moves entries that landed over three days ago (the config's
  `archive`) whole into `archive/QUEUE-<yyyy-mm>.md` beside this file. A stub stays here with
  the heading, the `Status` and an `Archived:` line naming the file, so ids and dependencies
  still resolve. `node <silkie>/engine/queue-tool.mjs entry --repo . --id <id>` prints an
  item's full entry, from there or from here.
- **Ids.** Take a new one with
  `node <silkie>/engine/queue-tool.mjs next-id --repo . --lane <lane>`: it is past every id
  named here or in a plan document.

## Waiting on {{owner}}

(The runner adds blocking questions here.)

## For {{owner}} (non-blocking)

Checks the runner can't do unattended. They don't hold up the queue.

{{lanes}}
