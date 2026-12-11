---
name: stop
description: Stop the running silkie queue run quickly and cleanly. Each item in flight stops at its next step and the next run resumes it there; with "drain", items in flight finish and land first. Use when the owner asks to stop, halt or wind down the queue.
disable-model-invocation: true
---

With no argument, a fast stop. Run:

```bash
node "${CLAUDE_PLUGIN_ROOT}/engine/launch.mjs" stop --repo .
```

With the argument `drain`, add `--drain` to that command.

With a run live (its `RUN` marker stands), it writes `STOP` under the worktree root that
`.claude/silkie.config.mjs` names, prints its path as `file` with `"written": true`, and says
which stop it wrote as `mode`. If it prints `"ok": false`, report its `problem` and stop there.

On `"written": true`, tell the owner in two or three lines what happens next:

- `mode: "now"`: the run starts no new items. Each item in flight stops at its next step
  boundary (between implement rounds, before review, before a fix round, before a landing
  attempt). A step already under way finishes first, so the wait is that step: an implement
  round or a landing verify can take a while. A landing verify that passes still lands. A
  stopped item stays in progress in its slot, with what it had so far recorded under the
  worktree root's `checkpoints/`, and the next run resumes it at that step, under a newer
  silkie too (`npm run release` lets such items through). Then wrap-up runs and removes the
  file.
- `mode: "drain"`: the run starts no new items; items already in flight finish, land or park
  as usual, then wrap-up runs and removes the file.

Either can follow the other while the run goes on: `/silkie:stop` after a drain turns it into a
fast stop, and `/silkie:stop drain` after a fast stop lets the items not yet stopped finish
(those already stopped stay stopped, and resume next run). To take the stop back before the run
sees it: `rm <file>`.

On `"written": false`, nothing was written, because there is no run to stop: say so in `why`'s
words (no run is going, or the last one died). A stop request left for nobody would stop the
next run instead; the preflight also removes any `STOP` no live run owns.
