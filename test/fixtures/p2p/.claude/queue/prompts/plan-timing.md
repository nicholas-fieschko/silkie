If the plan changes a fingerprint input of the production build (a native package's version,
the production config from apps/mobile's app.json or app.config.ts, a file under plugins/ or
modules/, or an asset the config names), write `moves the production runtime: <inputs>` in
timing. When docs/releasing.md § Native changes: the release train says the train is in force,
timing also says `next binary`. A plan that changes only inputs listed under `binaryOnly` in
apps/mobile/fingerprint.production.json writes `binary-only: <paths>` in timing instead. Set
no status for either: /review-plans does.
