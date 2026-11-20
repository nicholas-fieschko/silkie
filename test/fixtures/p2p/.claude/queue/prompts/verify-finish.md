Finish with the affected-files check green (`{{verifyQuick}}`: Prettier, typecheck, ESLint
and related tests for what you changed, but no coverage thresholds, bundle check or Portal
smoke), plus everything the item's "Done when" names. A "Done when" line that says root
`npm run verify` green is met by the full verify at landing, which parks the item if it fails,
so never list it in unmetCriteria.
Run the full one yourself (`{{verifyFull}}`) only if you changed a coverage threshold,
jest.config.js, the Metro or Expo config, or deleted tests, because a red landing costs the
whole item.
