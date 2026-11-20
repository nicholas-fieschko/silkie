- **If rendered UI changed, brief visual QA.** Fill visualChecks: each screen or state whose
  rendering changed, how to reach it from a fresh install (tabs, testIDs, typed text, a deep
  link), the states worth seeing, and what the design reference says it should look like. For
  a screen the five tabs don't reach directly, write or extend a Maestro capture flow under
  apps/mobile/.maestro/capture/ (named for the screen, not this item; see tabs.yaml there and
  .maestro/README.md) that gets to it and ends each state with `- takeScreenshot: <name>`, and
  name it in captureFlow. Visual QA runs these flows with scripts/qa-capture.mjs instead of
  tapping through the app by hand, so a state no flow reaches costs minutes of its run.
