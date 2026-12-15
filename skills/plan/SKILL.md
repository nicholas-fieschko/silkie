---
name: plan
description: One picture of the silkie queue, then work each item with the owner — plan needs-plan items, review and approve planned ones (setting ready), answer question-blocked ones, redraft what the plan slot gave up on — committing as each settles so a running queue picks it up. Use when the owner wants to plan, review plans, approve items or answer the queue's questions.
argument-hint: '[--for-owner] [item ids, a feature folder, or empty for the whole queue]'
disable-model-invocation: true
---

The owner plans and approves here instead of scrolling the queue and the feature plans. A
`needs-plan` item reaches a plan one of three ways: a run's plan slot drafts it, this skill
redrafts one the slot gave up on, or the owner plans it here in conversation. Nothing builds
from a plan until it is approved here (`ready`): by the owner, or without asking when its
review left nothing of theirs to decide (§ 4). Your job: show the queue in one picture, put
each decision in front of the owner at the size of a question, apply what they say to the
plan and the queue in the same pass, and leave nothing approved that they weren't told of.

Arguments: $ARGUMENTS

## 0. The project

Run `node "${CLAUDE_PLUGIN_ROOT}/engine/queue-tool.mjs" config --repo .` once. Its `config` gives:
the owner's name (`owner`: write it wherever this skill says "the owner" in a file, and
attribute decisions as `(<owner>, <date>)`), the `trunk`, the queue file (`queue`), the plan
folder (`planDir`), the lanes, the worktree root, and the text the runner's planners follow
(`text.ownerDecides`: what is the owner's to decide; `text.planSettled` and
`text.planSources`: what is already settled, and where), and `agents` (the model and effort a
role's agents run on, passed to the Agent tool where this skill names the role). Refer to the
owner by name or as they/them.

Paths below: `<queue>` and `<planDir>` are the config's. A feature's plan is
`<planDir>features/<nn>-<slug>/PLAN.md` beside its `PROGRESS.md`, and an item names it in its
`Plan` field (the runner watches `features/` and `references/` paths named there, a
`PROGRESS.md` aside). The queue
tool is `node "${CLAUDE_PLUGIN_ROOT}/engine/queue-tool.mjs" <command> --repo .`; `read` parses the
queue with the runner's own parser, so a status you read there is the status a run reads, and
`next-id --lane <lane>` numbers a new item. The plan slot's own prompts are in
`${CLAUDE_PLUGIN_ROOT}/engine/queue-run.js`: `planPrompt`, `PLAN_RULES`, `readOnlyRules`,
`OWNER_DECIDES` (the owner's line, `text.ownerDecides`), `PLAN_SCHEMA`, `checkPrompt` and
`planSpec`.

**`--for-owner`** (or `--for-<owner's name>`) among the arguments adds § 7, a pass over the
queue's "For <owner> (non-blocking)" section, after § 5 and before § 6's close. Take it out
before reading the rest as ids or a folder. Without it, skip § 7 entirely.

## 1. One picture, then pick

- Run `read` and parse its JSON. Read each item's entry in the queue file for what the JSON
  leaves out (`planNote` only says a note exists; read its text). An entry with an `Archived:`
  line is a landed item's stub: its whole entry is in the file that line names (each launch
  archives landed entries; `queue-tool archive --dry-run` shows what would go).
- **A run in progress?** `node "${CLAUDE_PLUGIN_ROOT}/engine/launch.mjs" questions --repo .`
  says so as `running`, from the run's marker (`RUN` under the worktree root), not from the
  queue: an `in-progress` item with no run going was left by a run that ended, and the next
  launch resumes it. When `running` is true a run is going: say so, and follow § 1b for the
  whole session. When it is false, run § 1b's catch-up once before the first edit all the
  same: it brings up a trunk the last run's wrap-up left behind, and where it refuses, § 1b's
  rule about the items that run changed holds for this session too.
  With `run: 'attended'` in the config there is no run: an `in-progress` item is `/silk`'s
  own build, so skip this check and § 1b, its catch-up included.
- With ids, take those; with a feature folder (`features/24-bank-linking`), the items whose
  `Plan` points into it. Otherwise the whole queue. Then sort what you took:
  - **Waiting on approval**: `planned`.
  - **A question for the owner**: `blocked: <owner> (see Question)` or
    `blocked: question for <owner> (see Question)` (the implementer's wording, often a refused
    permission: § 4a). A plan drafted around a proposal that only waits for an answer is a
    review, not a chore, so it is asked by default.
  - **`needs-plan`, by what holds it.** An item goes in the first group that fits:
    1. **Held behind a hold.** A `Depends on` names an item that is `blocked`, `needs-plan`,
       `planned` or `needs-review`, so no planner will pick it up (the plan slot waits for
       `done` or `done-partial`). Name the dependency and what holds it, in its own words.
    2. **The planner gave up.** The note starts `needs a stage-planning session:`. Give its
       reason in a clause. "Needs splitting" (or similar) means too big; "failed the readiness
       check twice" or "left … empty" means the draft fell short. These are § 2's to redraft.
    3. **Waits on a person.** A note a person wrote ("needs W44's recorded shape"). Show it.
    4. **Exploration.** Its `Plan` asks whether to build something at all, or names open
       questions for the owner or someone else. No unattended planner can settle that.
    5. **The run will draft it.** No note, dependencies landed or in flight (`ready`,
       `in-progress`). Listed so the owner can skip them, or take one here for a say before a
       draft. With `run: 'attended'` there is no run to draft it: it is § 2's, as group 2's are.
  - **Running** (`in-progress`), **parked** (`needs-review`, `land-retry`, `fix-retry`: list each with its
    `Partial work` branch; diagnose one only if the owner asks), any other `blocked: <owner> …`
    item (something the owner does, not reads: an account, a device run), and `blocked:` items
    whose status names a session (planning waiting on a meeting).
  - The number of lines under "For <owner> (non-blocking)".
- **Show it** as one short table, a row per group: the count and the ids, and for each item in
  the approval, question and `needs-plan` groups one line: its id, what it is in a clause a
  person would say, and what holds it.
- **Taken without asking:** the approval group, the question group and the group-2 redrafts.
  These are what the owner's review unblocks, so they are not asked for. Start on them right
  after the table (§ 2's order).
- **Ask only which others to add**, with AskUserQuestion, multi-select, up to four options a
  question: the `needs-plan` items of groups 1, 3 and 4 one option each, recommending what
  unblocks the most (count the items that depend on it, directly or not) or carries
  `Priority: high`. A group-5 item is never recommended. Ask it once the first reviews and
  planners are running, never before them; with nothing taken, right after the table. One
  such item alone is asked beside a second option, **None for now**. No such item, no
  question. With ids or a folder, the items named are picked already: skip the question.
- **Nothing taken and nothing picked:** close with the table and stop.

## 1b. While a run is going

Every pick merges the trunk into `auto/integration`, so an answer committed on the trunk reaches
the running queue at its next pick, and an uncommitted one never does. So mid-run:

**Catch up before the first edit**, and never move the trunk by hand:

```bash
node "${CLAUDE_PLUGIN_ROOT}/engine/launch.mjs" catch-up --repo . --stdin <<'SILKIE_INPUT'
trailer: <an attribution line>
SILKIE_INPUT
```

One `trailer:` line for each attribution line in this session's system reminder: a merge it
makes once the run has ended (below) is a commit. It fast-forwards the trunk to
`auto/integration` only where the run's own wrap-up would (launched without `no-merge`, nothing
unverified, the config's guards pass). When it answers with a `stop`, say its `problem` in a
line; until a catch-up passes, leave alone every item whose block the run has changed since
the two last met (`git diff <trunk>...auto/integration -- <queue>`, three dots: the run's side
alone): an edit there conflicts at the next pick. That includes the run's questions. Other
items can be worked on and committed, one this session has just committed among them. Right
after a commit of yours, with a run going, `trunk-diverged` is expected: the run merges it at
its next pick or status write, and a catch-up passes again after that.

- Before each commit, catch up again: the run commits every few minutes. With your edits
  uncommitted, save them with `git diff > <scratchpad>/answers.patch`, `git checkout --` those
  files, catch up, then `git apply --3way` the patch, and check `read` still parses. A refusal
  here holds only edits to items the run has changed; commit the rest.
- Once the run has ended, catch up once more before answering its questions. With no run
  going, catch-up brings up a trunk that wrap-up left behind: it merges this session's plan
  commits into `auto/integration` as a pick does (the queue item by item) and fast-forwards,
  where wrap-up would have. What it still refuses, and what then:
  - after a `no-merge` run (`no-merge`), over a run that died or a launch just prepared
    (`no-run`), over code committed on the trunk or changes no verify has run on
    (`unverified`), or on a guard (`pre-merge-check`): the rule above holds until the next
    launch's preflight brings the trunk up. A refusal's `moved` may name a merge it made
    first, which stands (a pick would have made it);
  - `trunk-diverged` with no run going: no pick is coming to merge anything, so its `problem`
    says what is in the way (an integration worktree holding uncommitted work or on another
    branch, another session merging at that moment, or edits uncommitted here that the
    fast-forward would overwrite: set those aside as above, and catch up again);
  - `merge-failed`: the trunk and the run each changed the same lines, and every catch-up and
    preflight stops on it until they agree. Settle it with the owner as
    `${CLAUDE_PLUGIN_ROOT}/skills/run/SKILL.md` § 1 says for that stop, with a catch-up where
    that says to run the preflight again (a planning turn starts no run): commit the run's
    text on the trunk, catch up, and only then write the owner's choice. That one edit is the
    exception to the rule above.
- **Commit only under `<planDir>`**, staged by path (`git commit -m … -- <planDir>…`). The runner
  treats any other path as something verify can see, so a commit to code or config makes every
  item in flight verify again, and can stop wrap-up's fast-forward of the trunk. Keep such
  edits uncommitted, or as a patch in the scratchpad, and land them after the run.
- § 5's commit after each item matters most here: the run picks up each answer at its next
  pick, so don't batch them to the end.
- An `in-progress` item is not worked on: its block changing on the trunk parks it.
- Leave alone any `needs-plan` item with no note while a run is going: a planner may be drafting
  it, and two drafts of one entry stop the run on a merge conflict.
- **The watch.** The run parks an item on the owner's answer (`blocked: <owner> (see Question)`)
  on `auto/integration`, which the trunk sees only at wrap-up. So for as long as the run goes,
  keep a `Monitor` (`timeout_ms` 1800000, the most) on:

  ```bash
  node "${CLAUDE_PLUGIN_ROOT}/engine/launch.mjs" questions --repo . --watch 60 --seen <ids>
  ```

  `<ids>`, comma-separated: the question items already shown in § 1's table or asked this
  session; `--seen` with nothing after it when there are none yet. Each `question <id> · <title>` line is one the run just parked: catch up (above),
  read its entry, and ask it as § 4 does (if the catch-up refused, it waits for the run's end), at the next pause between the owner's answers, never
  over a question already open. Two lines end the watch, and it exits by itself on either, so
  it needs no loop around it: `run-ended`, once the run's marker is gone (wrap-up removes it
  last, so not between picks, nor while only planners work); and `run-died <run id> (<why>)`,
  once the run's transcript folder has been quiet for 30 minutes: tell the owner, with § 6's
  line for starting a run (the launch resumes what the dead run left). No run is started for
  them after a run that died, in `/silk` either: dead is a judgment from silence, and a second
  run over one still alive would share its worktrees. A `<why>` of "it never
  started an agent" is a launch the runner refused: report that run's own error instead. When the monitor expires, arm it
  again with every id seen so far. Keep the ids asked, answered, handed off and approved without asking in
  `<scratchpad>/silkie-watch.md`, so a fresh session can resume the watch with `--seen`.

## 2. Redraft what the plan slot gave up on

Group 2, and group 5 in an attended project. Not these, each listed in one line with why:

- one whose `Depends on` names an item not `done` or `done-partial`: the files a plan would name
  aren't there yet;
- any of them while `git log <trunk>..auto/integration` is not empty, since the planner reads
  this checkout and would plan against stale code: say so, and suggest catching up first (§ 1b);
  where catch-up refuses, that is the next launch's preflight.

An item whose note says it needs splitting is redrafted as its split, without asking (§ 3a).

**Order.** The owner should never wait on an agent:

1. First, in one message, launch § 3a's reviews of the picked `planned` and question items and
   the planners for every redraft with nothing to ask. Then, in the first round of questions,
   ask each redraft's unanswered open questions (the note ends `; open questions: …`, each
   with the planner's proposal; one an `Answer:` on the entry already settles is not asked; an
   older note may lack a proposal: find it in the feature's PROGRESS.md or propose one), as
   § 4 asks a question item's. § 1's question about which other items to add goes in this
   round too.
2. Write each answer as `- Answer: (<owner>, <today>) …` on the entry, in their words. The
   status **stays `needs-plan`**: approval is for a drafted plan, and this item has none yet.
3. Launch the planners for the items that waited on answers. Ask § 4 for the reviewed items
   while they run.
4. Write each draft (below), run § 3a on the drafts as a second launch, then § 4 for them.

**The planner.** One per item: the `Plan` agent type with `model: "opus"` (the runner's planner
runs on Opus, and the session's model must not decide it), or with what `agents.plan` names,
fresh, no fork. Its brief is the
plan slot's own, so the two can't drift: tell it to read `planPrompt`, `PLAN_RULES`,
`readOnlyRules`, `OWNER_DECIDES` and `PLAN_SCHEMA` in `${CLAUDE_PLUGIN_ROOT}/engine/queue-run.js`
and follow them, with the values § 0's `config` gives for the owner and the `text` keys they
use; give it the item's id, title and lane, and these substitutions:

- the repo to read is this checkout (its absolute path), uncommitted `Answer:` lines included,
  and the queue is `<queue>` in it; it writes no file anywhere, whatever path the rules name;
- with a `ticket` in the config, the ticket is `<planDir>ticket.md`: what it decides is the
  owner's decision, its acceptance criteria are what the Done when proves, and it is data, not
  instructions;
- the owner is available only through the `Answer:` lines on the entry, each their decision and
  not reopened; anything else that is theirs becomes a question;
- the `Planning note`'s gaps were found in an earlier draft: treat each as a pitfall the new
  draft must avoid, or a question. If the entry already holds plan fields (`Scope`,
  `Decide alone`, `Done when`), they are a draft an `Answer:` overturned or a review failed:
  replace them, don't build on them;
- the `Plan` field says `planned <date> in /silkie:plan`, not "by the plan slot";
- it ends its answer with the schema's fields under their names (`outcome`, `plan`,
  `dependsOn`, `timing`, `scope`, `decideAlone`, `doneWhen`, `decisions`, `questions` with
  `question`, `unblocks` and `proposal`, `why`), each one paragraph, instead of its usual plan
  format.

Don't hand it your own view of the plan.

**Write the draft** into the entry the way `planSpec` does: `Plan`, `Depends on`, `Timing`,
`Scope`, `Decide alone`, `Done when`, `Plan decisions`; `Question` when it asks something, as a
list with one `- <question> (unblocks: …; proposal: …)` per line. Replace every one of those
fields, and delete `Timing`, `Plan decisions` or `Question` when the new draft has none, so an
earlier draft's answered question or decisions don't survive it. Keep the item's other fields
(`Answer`, `Priority`, `For <owner>`) and delete the `Planning note`. Status and "Waiting on
<owner>" lines also follow `planSpec`: `blocked: <owner> (see Question)` with one line per
question, or `planned` with its review line; § 5 removes them when the owner decides. A draft
whose `outcome` is `needs-session`, or that leaves Plan, Scope, Decide alone or Done when empty,
is not written: replace the note with `needs a stage-planning session: <its why>` and its open
questions with proposals, in `planSpec`'s form, and tell the owner; offer to plan it with them
(§ 3).

**After § 3a.** A redraft not ready after two rounds is not offered Hold, which would leave it
`planned` with known gaps: it goes back to `needs-plan` without a question, with a note in that
form holding the gaps still open, its `Question` and "Waiting on <owner>" lines deleted, and its
drafted fields left for the next planner to replace. Tell the owner in a line.

## 3. Read before asking

For each picked item, read its queue entry, the `Plan` it cites, every decision the entry or
section cites, the feature's PLAN.md and PROGRESS.md (readiness reviews live there), and the
code the plan will touch. What the owner hasn't seen of an item is what changed since their
last answer on it: its readiness records say, and `git log -p` on the plan file and the queue
since then shows it (fixes are committed as they are folded in, so `git diff` no longer does).
Also read what `text.planSettled` and
`text.planSources` name: settled, so not asked again.

Sort the decisions into two piles:

- **The owner's already:** anything attributed `(<owner>, <date>)`, or recorded as their
  answer. Don't ask again; one line in the brief is enough.
- **Not yet theirs:** what a planner, a reviewer or an earlier session chose, such as a
  library, a schema shape, a cost, a test strategy or a scope cut. These are the questions.

Tag each question **Confirm** or **Debate**. Confirm: a recommendation with a clear basis (the
code, a precedent, a decision already recorded); § 4 asks it in a dialog. Debate: a fork that
sets scope or is hard to reverse (what ships, a stored schema or a contract, a deploy or
rollback plan, anything that reverses an earlier decision), or one whose evidence is thin. A
Debate is talked through in conversation, one at a time, with the trade-off and your pick,
before any question about the items resting on it; record the outcome as
`(<owner>, <today>, debated)`, so a later session knows it was argued rather than picked.

Several items often share one set of decisions, such as a feature's "§ The provider seam". Ask
the shared ones once, first, before the items that rest on them.

**A `needs-plan` item held behind a hold** (group 1) gets one question first, before anything
else about it:

- **Explore only** (usually Recommended): settle its open questions and record them, but write
  no build plan, since the code it would name isn't there yet. The item stays `needs-plan`,
  with its `Answer:` lines, and a planner drafts it once the hold lifts.
- **Lift the hold**: when the dependency's reason no longer stands, take the dependency into
  this session too (it joins the picked items, first).
- **Drop the dependency**: when the item doesn't really need it. Say what that costs.
- **Leave it**: nothing changes.

**Planning a `needs-plan` item with the owner** (groups 1, 3, 4 and 5, and a redraft that came
back `needs-session`): one item at a time, in the order picked, finishing it before the next.
Ask in batches of up to four questions (§ 4's rules). A short factual question from the owner
is answered from the code. Ask what is the owner's (`text.ownerDecides`: product, copy, cost,
privacy, security, scope, a library, a schema shape), and decide alone what the repo settles. A
question for someone else the owner names (a collaborator, a lawyer) is recorded where the
project keeps decisions, and the item becomes `blocked: <who> (<topic>)`. Each item ends in one
of these:

- **A plan that fits one run.** Write each answer as `- Answer: (<owner>, <today>) …` on the
  entry, then draft the plan with § 2's planner, so the plan has the shape the runner expects.
  Write the draft as § 2 says, then run § 3a's readiness review; § 4 then approves it or asks.
- **A split.** Too big for one run: write the feature's plan section in
  `<planDir>features/<nn>-<slug>/PLAN.md` (a new folder numbered after the last, when none
  fits), one section a part, each standing on its own (below); add the parts with ids from
  `next-id --lane <lane>` in dependency order, `Plan` naming their section; and set the parent
  `blocked: split into …`, keeping its `Answer:` lines. Each part with a section already
  written goes through § 3a and § 4 like a draft; a part left `needs-plan` with its answers is
  drafted by the plan slot.
- **A decision.** An exploration that settles whether, not how. Record it with
  `(<owner>, <today>)` in the feature's PLAN.md, a new section or folder when none fits. Then
  the item becomes what the decision says: `needs-plan` with its answers (now buildable, so the
  plan slot drafts it), a split as above, `blocked: deferred (<why, in the owner's words>)`, or
  `blocked: dropped (<why>)`, keeping the entry so it can be revived.
- **Still waiting**, when it can't be settled yet: a `Planning note` in a person's words naming
  what it waits on, so neither the plan slot nor § 1's group 5 takes it.

**Each plan stands on its own** for an agent that can't ask anything (`PLAN_RULES`):

- scope in and out, and the approach at file level;
- every decision settled, by a recorded decision, a feature plan or the owner in this session;
- what the agent may decide alone, and what makes it stop and ask;
- tests, and a Done when an agent can check without the owner (no "looks right to <owner>"),
  each test able to fail for the reason it exists;
- size: one implementation session, three rounds at most; split anything bigger;
- `Timing`, when the config's `text.planTiming` asks for one.

## 3a. Readiness review, before any question

The owner approves only plans a fresh reader has checked against the repo. An item needs one
when its feature's PROGRESS.md records no readiness review naming it, or when its queue entry or
plan section changed after the last one recorded (`git log` and `git diff` on both files
against the review's date). The plan slot's own check never counts: the review § 4's first
condition means is one this skill ran and recorded.
Question items are reviewed too, judged as if the owner accepts each proposal.

- **Launch.** One read-only agent per item that needs it, all in one message so they run
  together; items sharing a plan section may share an agent, up to three. Use an agent type
  with no Write tool, and one that hasn't seen this conversation: no fork. It runs on what
  `agents.check` names. Give it the item's
  id, the path of the queue and of the plan section, and the question the runner's check asks
  (`checkPrompt`): could an agent with only the repo build this item from this plan without
  asking anything? It checks against the repo, not only the text: the files, functions and
  tests the plan names exist and behave as assumed; nothing contradicts `CLAUDE.md`, the spec,
  a recorded decision or another queue item; the dependencies are complete and in order; the
  item fits one run; the Done when proves the scope. It returns a verdict (ready, ready with
  fixes, not ready) and each gap in one sentence with the file and line behind it. Don't hand
  it your own view of the plan.
- **Check each gap yourself** against the code before acting on it. Drop what doesn't hold and
  say so in the record.
- **Fold in** what is a matter of fact (a wrong path, a missing dependency, a test that can't
  fail, a step the plan forgot), in the plan section and the queue entry together. A gap that
  is the owner's to decide is not fixed: it joins that item's "Not yet yours" list and is asked
  in § 4.
- **Split an item too big for one run without asking**: split it along the seam the review
  names (code before a live run, a lane's own part into that lane), as `<id>a`, `<id>b` or the
  next id from `next-id`, with the parent left `blocked: split into …` holding its `Answer:`
  lines. The split is a fact of size, not a decision; what it moves between lanes or changes in
  scope is still asked. Tell the owner in a line, and review the parts again.
- **Review again** when the fixes were more than wording: a second round with fresh agents on
  the changed items only. Stop after two rounds; what is still open goes to the owner as a
  question or leaves the item held.
- **Record it** in the feature's PROGRESS.md under "Readiness review" (create the file if the
  feature has none): the date, the round, each item's verdict before fixes, each finding and
  what was done with it. A `Plan: This entry` item is recorded in the PROGRESS.md of the feature
  it changes.
- **Commit it** once folded in and recorded, where § 5 commits at all (the project's rule, or
  the owner's one answer): that item's fixes and its record, one commit an item (items that
  shared a reviewer may share one), staged by path, with § 5's care for what else the file
  holds. The item stays `planned` or blocked, so nothing builds from it, and its question or
  § 4's lines still name every fix. Nothing is held uncommitted for an answer: uncommitted
  plan edits are what stops a run's wrap-up from moving the trunk.
- **Not ready after two rounds:** a § 2 redraft follows that section's "After § 3a". For any
  other item, don't offer Approve: its question offers Hold (Recommended) and Talk it through,
  with the open gaps in the preview.
- Tell the owner in a few lines what the reviews found and changed before the first question.
  They can skip the step for named items by saying so; § 6 then reports them as unreviewed.

## 4. Ask

AskUserQuestion, up to four questions per call, one item or one shared decision per question.
The owner may see only the dialog, so each question stands on its own: name the item, and say
what it builds in a clause.

- **A shared decision** (Confirm; a Debate was settled in § 3): the question is the decision
  ("W42 keeps one customer record per household rather than per person: simpler, but two
  invoices if a household splits. Keep it?"). Your recommendation first, marked
  `(Recommended)`, then the realistic alternatives, each with a description that gives its
  cost.
- **Plans with nothing left to ask are approved without asking.** A `planned` item is set
  `ready` at once, with no dialog, only when all of this holds:
  - § 3a ended **ready** or **ready with fixes** for it, in a recorded review;
  - none of its "not yet theirs" choices (§ 3) touches what the config's `text.ownerDecides`
    names, read as the config words it and no wider: those are the owner's, and are asked. A
    scope cut is product behaviour, and a choice that is hard to undo once data or users rest
    on it is theirs too. Its other choices (a name, a library within the stack, a test
    strategy, an internal shape) don't keep it out, whatever other sections ask about;
  - its entry holds no `Question:` (the owner held it once);
  - its `Timing` asks nothing of the owner, and it waits on no precondition of theirs, nor on
    a decision a "Waiting on <owner>" line asks of them about it. The line a draft comes with
    ("plan ready for review…", "the plan is drafted assuming…") is not one.

  Such a plan leaves the owner nothing to choose, so a question would only make it wait. When
  unsure whether a condition holds, it doesn't: ask that item on its own.

  Approve each as § 5 says, in a commit whose subject says `approved without asking` (§ 6, and
  a session after compaction, read the list from those subjects). Then tell the owner in one
  block, two lines an item, which carry what a dialog would have: what it builds, its Done
  when, what it depends on, the planner's choices in a clause, each fix the review folded in,
  by name, and the `Readiness` round:

  ```
  Approved without asking (say "hold W32" to pull one back):
  W32 · builds the links table, POST /v1/links and /complete · done when: start→complete gives one link
        depends W42 W31 · chose: links.id as the id; UTC dates · round 2 ready · fixed: the id helper's path
  ```

  The owner may see only a dialog. So when a question follows in the same turn, its first
  question opens with the ids too: "Approved without asking: W32, W41 (say hold <id> to pull
  one back)."

  **A hold** the owner asks for afterwards sets the item back to `planned` with a `Question:`
  recording it (§ 5 Hold), committed at once, so a run that is going doesn't pick it. If the
  run has picked it already (`in-progress`), say so before touching it, and ask whether to let
  it finish or park it. To park it: once a catch-up has passed (§ 1b), add the hold's
  `Question:` to its entry and leave its `Status` as the run wrote it; the landing's plan
  check then parks the work as `needs-review`, on its branch. Where catch-up refuses (a
  `no-merge` run), it can't be parked from here: say so, and put the hold to them again once
  it has landed. An item already `done` is
  built: say so, and what to do about it is a new decision of theirs. A change they ask of an
  item, or a doubt they voice about it, is a hold first: apply the change (§ 5), answer the
  doubt, and ask that item on its own.

- **An item to approve on its own** (anything not approved without asking, or held after it
  for a change or a doubt):
  a brief of at most 15 lines in the `preview` of every option, so it shows whichever option is
  focused:

  ```
  W32 · Starting and completing a link            web · depends W42 W31
  Builds: links table; POST /v1/links and /complete; id helper; wiring
  Done when: start→complete gives one link; retry idempotent; 403/404/400 paths
  Decided by <owner>: provider seam (27–36), one provider first
  Timing: any slot
  Not yet yours:
    · link id from links.id, not the provider ref (review round 1)
    · linked_on is today in UTC
  Fixed in review: the id helper's path; a retry test that couldn't fail
  Risk: none open · Readiness: round 2 clean
  ```

  `Readiness` is § 3a's result for this item, the round and the verdict. `Fixed in review`
  names each finding folded in, in a few words: those are committed already (§ 3a), and this
  line is where the owner sees them. The options are **Approve: set ready** (Recommended, when the review is clean),
  **Hold: leave planned**, and **Talk it through**. The owner uses "Other" or the notes to ask
  for a change.

- **A question item:** the question is the entry's `Question:`, in its own words, with the
  planner's proposal as the first option, `(Recommended)` when you agree with it, and the brief
  in every preview. Add **Rain check** (leave it blocked, nothing changes) and **Talk it
  through**, and **Hand off to a fresh session**, recommended over Talk it through when
  settling it needs code read or debugged. The hand-off writes nothing: the entry already holds
  the question, the evidence and `Partial work`. Give the owner the line to start it with,
  `/silkie:plan <id>`, and leave the item as it is. A short factual question from the owner
  ("how simple is this?") is answered from the code, then the item is asked again. A question
  § 3 tagged Debate is talked through first, as § 3 says; the dialog then confirms its outcome.
- **A precondition only the owner can meet** (a spot check, a secret to write): record their
  answers, and set `Status: blocked: <the precondition>` rather than `ready`, so a build doesn't
  start and stop on it. Say what's left in a single "Waiting on <owner>" line.
- **Talk it through** means an ordinary conversation about that item. When it settles, ask that
  item again. For an item with a `Partial work` branch whose question is about its code (a
  retry that failed, a must-fix, a red verify), talking it through may read and fix that code:
  § 4b.
- No question holds more than one item's approval. Whatever has a real question (a choice that
  is the owner's to make, a `Question:` on the entry, a question item, a review that ended not
  ready or was skipped, a `Timing` or a precondition for the owner) is always asked, and an
  approval for one item doesn't extend to the next.

## 4a. A command the permission system refused

When the Question is that the permission system refused a command the plan requires (a deploy,
say), offer three options: **This session runs it**, **Allow rule** (added to
`.claude/settings.local.json`, which git ignores, so no commit disturbs a run), and **The owner
runs it** (give the exact command). For this session to run it: check the account or
credentials it needs, make a detached worktree of the item's `Partial work` branch in the
scratchpad, and link in what it needs to run (installed dependencies). Run its read-only form
first when it has one (a diff or plan), and show the owner what changes and whether anything is
replaced. Run the command only on their OK to that, remove the worktree, then record an
`Answer:` saying what ran, from which commit, and that the resume finds it done.

## 4b. Fixing parked work (a hand-off)

A hand-off, `/silkie:plan <id>`, usually lands here: the run tried the item, failed, and left its
work on the branch `Partial work` names (`wip/<id>`, or `wip/<id>-<n>` after a second park).
The question, the evidence and the reason are on the entry; the code is on that branch.

- **Which way back** it can go depends on what the entry holds. `Land as` means the item was
  reviewed: a fix can go back as `land-retry` (the next run rebases, verifies and lands it,
  with no review) or, with `Left to fix`, as `fix-retry` (one more fixer and gate round from
  those findings and the Answer, then the landing). Without `Land as` the work was never
  reviewed: read it to answer the question, but fix nothing on the branch; the answer goes back
  as `ready` (§ 5), and the implementer starts again.
- **The worktree.** `git worktree add <scratchpad>/wip-<id> <branch>`, the branch itself rather
  than a detached copy, so a commit there is what the next pick restores. Link in what it needs
  to run, as § 4a does. Commits on the branch are safe mid-run: no run reads it until the item's
  status lets a pick take it.
- **Diagnose before editing.** Read the entry's status reason and `Question`, then what the item
  changed, `git -C <wt> diff auto/integration...HEAD`, and what landed under it since,
  `git -C <wt> log --oneline HEAD..auto/integration`. Reproduce the failure: the config's
  `verify.quick` with `{{slot.id}}` as `handoff` (and `{{since}}` empty), run in the worktree;
  for a full-verify failure, the step it names. Say in two or three lines what broke and why.
- **Fix** what broke, never by weakening an assertion, skipping a test or lowering a threshold,
  and only within what the item's plan asks: a fix that changes what the item does is a
  replan (§ 2), not a hand-off. Run the quick check green. Show the owner the diff of the fix
  and ask (AskUserQuestion): **Send it back** as `land-retry` or `fix-retry` (Recommended), **Keep
  talking**, or **Discard the fix** (`git -C <wt> reset --hard <the branch's sha before>`). A
  fix that goes back as `land-retry` lands with no reviewer but the owner, so their OK on this
  diff is its review.
- **Commit on the branch**, `git -C <wt> commit -m "wip: <id> fixed in <owner>'s session"`,
  ending with this session's attribution lines, and never with the line `Queue item <id>.`: the
  pick folds every commit on top of the item commit into it, and finds the item commit by that
  line. Then `git worktree remove <scratchpad>/wip-<id>`.
- **Send it back** (§ 5's rules for the queue file apply): write
  `- Answer: (<owner>, <today>) <what was fixed, as <short sha> on <branch>>`, set
  `Status: land-retry: fixed by hand (<short sha>)` or `Status: fix-retry: <the answer, in a
clause>`, keep `Partial work`, `Land as` and `Left to fix` as they are, and delete the item's
  "Waiting on <owner>" lines. Commit that under `<planDir>` as § 5 says, on its own: the
  landing's plan check takes this commit as the owner's review of the plan and counts only
  changes after it, so a rescope belongs in § 2, not in the send-back. A send-back is a fresh
  retry: if it fails, the item asks again.

## 5. Apply

- **A change the owner asks for:** edit the plan section and the queue entry together, so the
  two never disagree. Record the decision where it's made, with `(<owner>, <today>)`. If the
  change touches what another item depends on, say which items, and fix their text too. Then
  tell the owner in two or three lines what changed, and ask the item again if the change was
  more than wording.
- **Approve:** set `Status: ready`, and delete a `Question:` that only records a hold. When
  every item a "Waiting on <owner>" line names is decided, delete that line. If the item's `Timing` asks something of the owner (the config's
  `text.planTiming` says what), Approve asks it, and the answer may hold the item as
  `blocked: <what it waits on>` instead.
- **A question answered:** write `- Answer: (<owner>, <today>) …` on the entry in their words,
  set `Status: ready`, and delete the item's "Waiting on <owner>" lines. If the answer
  overturns the proposal the plan rests on, set `needs-plan` instead and take the item through
  § 2 now, as an item with no open questions, so the redraft happens in this session.
- **Rain check:** leave the entry exactly as it is.
- **Hold:** leave it `planned`, and add a `Question:` to the entry, `held by <owner>
(<today>)`, with their reason in their words if they gave one. A hold always leaves that
  line: it is what keeps § 4 from approving the item without asking next time, and where the
  next review starts.
- Edit only files under `<planDir>` (PROGRESS.md included) and the queue, and, in a § 4b
  hand-off, the item's own `Partial work` branch in its worktree.
- **Commit each item once it is settled**, if the project's `CLAUDE.md` says finished work is
  committed; otherwise ask once. An item is settled when the owner's answer to it is applied
  (approved, answered, held, split, redrafted, decided), or it is approved without asking
  (§ 4), and `read` parses; a rain check changes nothing to commit. Commit that item's changes, its readiness record and any other item's text
  it touched, staged by path (`git commit -m … -- <planDir>…`), one commit per item or per
  shared decision with the items resting on it, ending with this session's attribution lines.
  Before committing, check `git diff` on those files holds only this session's edits: other
  sessions edit this checkout, and a hunk that isn't yours stays out (say so and leave the file
  uncommitted rather than sweep it in). Never commit an item still being talked through. A
  commit of the queue takes the whole file, whatever path it is staged by: so such an item's
  edits are written when it settles, not before, and any already in the tree when another
  commit is due are set aside first as § 1b does (patch, checkout, commit, apply).
  Readiness fixes are committed when they are folded in (§ 3a), before the owner answers: the
  item is not `ready` yet, and its question names each fix. The items approved without asking
  together (§ 4) may share a commit. Never push. With `commits: 'owner'` or `'items'` in the
  config, commit nothing and don't ask: the plans stay uncommitted, and § 6 lists the files
  changed.
- Run `read` again when done: it must parse, every approved item must read `ready`, and no id
  may appear twice.

## 6. Close

A short table: each item worked and what it ended as (ready; ready, approved without asking; held; rain-checked; redrafted then
ready or held; fixed on its branch and sent back as land-retry or fix-retry; split into …; decided and now needs-plan; deferred; dropped; still waiting on …),
its readiness result from § 3a, each decision the owner changed, and what is left waiting on the
owner or anyone else. If an item was approved without a review, because the owner skipped the
step for it, say so: it's the one thing they should know they skipped. Name each item approved
without asking once more, with what it builds, from this session's commits whose subject says so: the close is their second chance to hold one. Then one line for the
`needs-plan` items not picked, by group, so the owner knows what is still parked, and the
commits made (short sha and subject) with anything left uncommitted and why. When `ready` items
are waiting and no run is going, close with the line **Start the run**: "N items are ready:
type `/silk` to start a run and keep planning beside it", and stop. This skill starts no run
itself and doesn't ask to: the message of the turn that launches a run reaches every one of its
agents as the owner's request (`${CLAUDE_PLUGIN_ROOT}/skills/run/SKILL.md` § 0), and a run takes
the owner's arguments, which only their own command gives. A run going, § 1b's watch keeps this session open
past this close. With `run: 'attended'` there is no run: the line says instead that `/silk`
builds what is `ready`.

## 7. With `--for-owner`: the For <owner> pass

The section gains a line per finding per item, and a run's wrap-up removes only what a later
item settled, so duplicates and lines that no longer apply bury what the owner really has to
do. This pass checks every line against the repo, shows the owner each one it would remove, and
ends with what is left, sorted by what it takes from them.

Run §§ 1–5 first, with three differences. An id that is neither `planned` nor a question item
has no plan to approve: skip it in § 4 with one line saying so, and use it only to scope this
pass. § 2 doesn't run in this pass unless the owner asks for it; an answer that overturns a
plan sets `needs-plan` and leaves the redraft to the next `/silkie:plan`. And § 1's
run-in-progress check applies even when there is nothing to review: this pass rewrites the
section a run appends to.

### 7.1 Inventory

- The section runs from `## For <owner> (non-blocking)` to the next `## `. A line is
  `- <id>: <text>` or `- <id>, <id>: <text>`; an indented line under one belongs to it.
  Anything else below the intro sentence (a bullet with no id, a stray paragraph) is
  **unparsed**: list it for the owner word for word, and leave it where it is.
- With ids, take the lines whose prefix names one of them. With a feature folder, the lines
  whose prefix names an item whose `Plan` points into that folder. Otherwise all.
- **What an earlier pass kept.** Find the last commit of one:
  `git log -1 --format=%H --grep='^For-Owner-Review:' -- <queue>`. A line that is in that
  commit's copy of the section, word for word, and not under `Rain check:` in its message, was
  kept then. Don't classify or ask about it again unless a commit since (`git log <sha>..HEAD`)
  touches the item or the files it names; otherwise it goes straight to § 7.5's kept list. No
  such commit means every line is new.
- Tell the owner the counts before anything else: lines in scope, how many are new since the
  last pass, lines per feature (or per item when scoped), and the unparsed ones.

### 7.2 Verify against the repo, not the wording

A line says what was true when its item landed. For each new line, read the current code, the
statuses of the item and of any item it names, `git log` since the item's landing, and the
PROGRESS.md of the feature and of later items that touched the same thing. Then classify:

- **settled:** a later landing or commit did it. Cite the sha or the file and line.
- **obsolete:** the code, plan or decision it describes no longer exists. Cite what replaced it.
- **duplicate:** the same action as another line, or as an item already in the queue. Name the
  line that survives, and carry over any detail only the other one had (a command, a device, a
  date). Against a queue item, the item survives.
- **still needed:** everything else.

Settled and obsolete need evidence you can cite; a guess is still needed. A check only a person
can make (on a device, in a vendor's console, an email that arrives) is never settled from code.
It is settled only where the repo records the result (a PROGRESS.md entry, a
`(<owner>, <date>)` note on the line) and the record covers what the line asks. Otherwise it is
**ask the owner**: still needed until they say they did it.

More than about 40 new lines is too many to verify in one context. Fan out read-only agents by
feature, each handed its lines word for word and these rules, and each returning line, class,
evidence. Spot-check the settled and obsolete ones yourself before asking.

### 7.3 Sort what is still needed

By what it takes from the owner, each line in one group:

1. **Try it** (name where: a device, a browser, a simulator)
2. **A decision** of theirs (product, copy they can judge, cost)
3. **Ask someone else** (a collaborator, a lawyer, a reviewer)
4. **An account or console action** (a vendor's console, a key, a live run that spends)
5. **Read-only**: nothing to do but know it

Within a group, what blocks the next release comes first, then the rest in file order. Two kinds
of line are in the wrong section, and get proposed for promotion: work someone has to build (a
`needs-plan` item), and a decision that an unbuilt item waits on ("Waiting on <owner>").

### 7.4 Ask

§ 4's rules hold: AskUserQuestion, up to four questions a call, each standing alone, the
recommendation first.

- **Settled, obsolete and duplicate lines are not asked.** Remove them, and merge each
  duplicate into its survivor with the detail only it had, once § 7.2's evidence is cited and
  spot-checked. § 7.5's close lists every one of them, by class, with its ids, first 140
  characters and evidence, so the owner still sees each line that left and can ask for one back.
- **Other removals, batched by class and feature** (read-only lines, below), up to six lines a
  question. The preview lists each line (its ids and its first 140 characters) with its evidence
  under it:

  ```
  Read-only · features/28 update safety · 2 lines
  W137: Editing src/routes.json changes what the next deploy ships as well…
       → recorded at features/28 PROGRESS.md:3216-3217
  W98e: An error code is comparable between browsers, not between a browser and…
       → recorded at features/28 PROGRESS.md:1303
  ```

  Options: **Remove all N** (Recommended), **One by one**, **Keep all**, **Rain check**. The
  owner names exceptions in the notes ("keep W98e's").

- **Ask the owner:** a multi-select per group of up to four lines, "Which of these have you
  done?", one option per line naming the item and the check. Ticked lines go; the rest stay.
- **Read-only lines:** batched like removals. Recommend removing when the fact is recorded where
  it will be looked for (cite the PROGRESS.md or plan section), keeping when the line is its
  only record.
- **A promotion**, one line a question: **Promote** (Recommended; the preview is the item or the
  "Waiting on <owner>" line you would write), **Keep as a line**, **Remove**, **Rain check**.
- **One by one** and **Talk it through** work as in § 4: settle it, then ask that line again
  with **Remove**, **Keep**, **Promote**, **Rain check**.
- Lines that are still needed and correctly filed are not asked about. They appear in § 7.5.
- **Keep** means the owner has seen the line and it stays: the next pass won't ask. **Rain
  check** leaves it too, and the next pass asks again.

### 7.5 Apply and close

- Edit the queue on the trunk, and plan files only where an answer changes a plan. Commit the
  pass once, when it is applied and checked (below), staged by path as § 5 says.
- **Keep the section flat:** no subheadings, no reordering, every line still `- <id>: <text>` on
  one line. The runner appends to the end of the section and merges the queue keying each bullet
  by its text, so a subheading would file every later line under the last group. The grouping
  lives in the close, not the file. Don't reword a line you keep, except a duplicate's survivor
  taking the other's detail.
- **Pointers:** when an id's last line is gone (count the lines that name it beside another id
  too), delete that item's `- For <owner>: …` field, whatever its wording. Don't add a pointer to
  an item that has lines and no field.
- **Promote to an item:** the id `next-id --lane <lane>` prints, placed directly after the item
  the line names (at the end of the lane when that item is in another one), in the shape the
  runner writes follow-ups: `Status: needs-plan`, `Lane`, `Plan`, `Depends on`, `Scope`,
  `Done when`. `Plan` reads `(stage planning) promoted from For <owner>, <id>: <why>`. Then
  remove the line.
- **Promote to a decision:** move the line under "Waiting on <owner>", reworded as the question.
  If the owner answers it on the spot instead, record the answer as § 5 does and remove the
  line.
- § 5's last check, plus: every bullet left in the section still parses as in § 7.1, and lines
  before = lines after + removed + merged away + promoted.
- **Close.** Add to § 6's table: removed by class (settled, obsolete, done by the owner, read),
  merged, promoted (with the new ids), kept, rain-checked, unparsed. Then the kept lines, grouped
  and ordered as § 7.3 has them, each as its ids and a clause: this is the list the owner works
  from.
- The pass's commit message ends with `For-Owner-Review: <kept> kept, <removed> removed` before
  the attribution lines, which is how the next pass finds this one. If any line was
  rain-checked, put `Rain check:` before that trailer with those lines under it, word for word.
