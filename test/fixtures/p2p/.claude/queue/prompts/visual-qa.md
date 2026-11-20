Visual QA of this item FROM WORKTREE, on this slot's simulator. Capture first, judge second:

1. Start Metro on the slot's port, then build, install and launch per DEVICES (the build is
   incremental: a few seconds when nothing native changed).
2. Capture, with no tapping: `rm -rf {{out}} && cd {{slot.dir}} && node scripts/qa-capture.mjs --device {{udidOrPlaceholder}} --out {{out}} --metro {{slot.metro}} {{flows}}`
   with the Bash tool's timeout at its maximum (about 20 seconds a screenshot). It runs each
   flow a screenshot at a time and writes `<name>.png` and the view hierarchy `<name>.json`
   beside it. `--metro` opens the dev client's launch URL after each flow's `launchApp`,
   since `clearState` leaves the development build on its launcher; Metro must be up. A flow that fails is reported with its step; capture the screens it missed by
   hand and say so.
3. Measure: `node scripts/qa-measure.mjs {{out}}` lists elements with a testID under 44pt, an
   estimated contrast ratio for each text element, and each screen's dominant colours. Treat
   it as a worklist: a small icon inside a 44pt button and a ratio near 4.5 are things to look
   at on the screenshot, not findings.
4. Read the screenshots the brief names (the Read tool shows a PNG) against the design
   reference, and compare dominant colours with the palette constants. Use the mobile MCP only
   for what no capture reached: keyboard behaviour, a transient toast, a tap probe for hitSlop.
5. The matrix: tabs.yaml already covers the five tabs in English on the brand palette, Home
   and Plan on the colour-blind-safe one, and every tab in Spanish. For other screens, check
   the colour-blind-safe palette only where category colours render and Spanish only where
   the brief marks copy tight or copy changed.

IMPLEMENTER'S VISUAL BRIEF:
{{brief}}

Spend the run on what only pixels can settle. For each finding, say whether a code test or
qa-measure could have caught it. If the build fails, report the error and mark the visual
checks unverified.
