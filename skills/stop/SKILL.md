---
name: stop
description: Stop the running silkie queue run gracefully, letting items already in flight finish and land. Use when the owner asks to stop, halt or wind down the queue.
disable-model-invocation: true
---

Run:

```bash
node "${CLAUDE_PLUGIN_ROOT}/engine/launch.mjs" stop --repo .
```

It writes `STOP` under the worktree root that `.claude/silkie.config.mjs` names, and prints its
path as `file`. If it prints `"ok": false`, report its `problem` and stop there.

Then tell the owner in one or two lines: the running run starts no new items from its next
pick; items already in flight finish, land or park as usual, then wrap-up runs and removes the
file. Nothing else to do. To take the stop back before the run sees it: `rm <file>`. A stale
file is harmless: the next run's Setup removes it. When `worktreeRootExisted` is false, no run
has set up there yet, so there is probably nothing running to stop; say so.
