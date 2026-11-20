Finish with the quick check green (`{{verifyQuick}}`), plus everything the item's "Done when"
names. The full check (`{{verifyFull}}`) runs at landing and parks the item if it fails, so a
"Done when" line that asks only for it is met there; never list it in unmetCriteria. Run the
full one yourself only if you changed what it checks against (a coverage threshold, the test
or build config) or deleted tests, because a red landing costs the
whole item.
