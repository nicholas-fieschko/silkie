---
name: stop
description: Stop the running silkie queue run gracefully, letting items already in flight finish and land. Use when the owner asks to stop, halt or wind down the queue.
disable-model-invocation: true
---

Run:

```bash
node "${CLAUDE_PLUGIN_ROOT}/engine/launch.mjs" stop --repo .
```

With a run live (its `RUN` marker stands), it writes `STOP` under the worktree root that
`.claude/silkie.config.mjs` names, and prints its path as `file` with `"written": true`. If it
prints `"ok": false`, report its `problem` and stop there.

On `"written": true`, tell the owner in one or two lines: the running run starts no new items
from its next pick; items already in flight finish, land or park as usual, then wrap-up runs
and removes the file. Nothing else to do. To take the stop back before the run sees it:
`rm <file>`.

On `"written": false`, nothing was written, because there is no run to stop: say so in `why`'s
words (no run is going, or the last one died). A stop request left for nobody would stop the
next run instead; the preflight also removes any `STOP` no live run owns.
