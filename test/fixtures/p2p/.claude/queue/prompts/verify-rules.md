VERIFY: run only the commands this prompt gives you, never `npm run verify` or a hand-assembled
chain of tsc, eslint and jest. They are `node scripts/verify.mjs` with flags, which runs the
steps in parallel under a deadline (5 minutes quick, 9 full) and ends with one line, `VERIFY PASS` or
`VERIFY FAIL <step>`, plus a log path (`node_modules/.cache/verify/` in WORKTREE). Run it
with the Bash tool's timeout at its maximum. On FAIL, read the log for that step. On a
"timeout" line, run it once more; a second timeout goes under unverified, not a third try.
