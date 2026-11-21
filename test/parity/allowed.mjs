// The deliberate differences between the configured runner's agent calls and the extracted
// copy's, each with its reason. `normalize` rewrites a recorded call so that only these are
// forgiven; anything else the parity check reports is a regression. The rewrites take the
// extracted copy's words to the configured runner's, so they change nothing on that side.

// Words an agent reads that named P2P's owner or AWS, now the engine's own.
const RENAMES = [
  // The implementer's and planner's result fields, and queue-tool's spec keys.
  ['forNick', 'forOwner'],
  ['waitingOnNick', 'waitingOnOwner'],
  // Setup's check of whatever the project deploys with (P2P: the dev AWS profile).
  ['awsDevReady', 'deployReady'],
  ['\n5. AWS: ', '\n5. Deploys: '],
  // P2P's refresh-fingerprint became the generic `refresh` of a configured file, and verify's
  // timeout is described without P2P's output line ("VERIFY FAIL timeout") and flag.
  ["queue-tool.mjs' refresh-fingerprint --repo", "queue-tool.mjs' refresh --repo"],
  [
    'The last full verify you ran still ended \\"VERIFY FAIL timeout\\" after its --resume runs.',
    'The last full verify you ran was still cut short by its deadline after its resumes.',
  ],
  // P2P's commands became the plugin's skills: the line a planned item's Question leaves under
  // "Waiting on" names the one that redrafts it.
  ['`/review-plans <id>` redrafts it', '`/silkie:plan <id>` redrafts it'],
  // Pronouns: the owner is named, never guessed at.
  [
    "Nick isn't available. He reads every plan\nafter the run,",
    "Nick isn't available, and reads every\nplan after the run,",
  ],
  [
    'so he can answer and approve in one read.',
    'so Nick can answer and approve in one read.',
  ],
  ['judged as if he accepts each proposal:', 'judged as if each proposal is accepted:'],
  [
    'would overwrite his uncommitted edits; the JSON says so.',
    "would overwrite uncommitted edits in Nick's checkout; the JSON says so.",
  ],
];
// Reviewers listed the full verify as unverified on every item, beside the Verified line land
// writes once queue-tool's verify passed (P2P A276, 2026-11-21): they are told the runner runs it.
RENAMES.push([
  'Anything you could not check goes in `unverified`. Do not\nmodify files.',
  "Anything you could not check goes in `unverified`, but\nfor the full verify: the runner runs it on the item's tree before landing and records the result.\nDo not modify files.",
]);
const renamed = (text) => RENAMES.reduce((t, [from, to]) => t.split(from).join(to), text);

// The land result's `runtimeMove` became the generic `landNotes` (a project's land hooks: P2P's
// runtime move is one, test/fixtures/p2p/.claude/queue/runtime-move.mjs). `unverified` is new
// (2026-11-20): land says it refused for want of a queue-tool verify pass, and the runner parks.
const DROPPED_SCHEMA_KEYS = new Set(['runtimeMove', 'landNotes', 'unverified']);
function dropKeys(schema) {
  if (Array.isArray(schema)) return schema.map(dropKeys);
  if (!schema || typeof schema !== 'object') return schema;
  return Object.fromEntries(
    Object.entries(schema)
      .filter(([k]) => !DROPPED_SCHEMA_KEYS.has(k))
      .map(([k, v]) => [k, dropKeys(v)]),
  );
}
const strip = (opts) => {
  if (!opts || !opts.schema) return opts;
  return { ...opts, schema: JSON.parse(renamed(JSON.stringify(dropKeys(opts.schema)))) };
};

// Not a difference at all: which slots a pick lists as busy, and which items it excludes as
// finished, depend on which stub's timer fired first. `parity.mjs --self` (the extracted copy
// against itself) differs in exactly these on 2 to 4 picks a run (2026-11-18), so they are left
// out; the scheduling tests hold what the pick decides.
const withoutTiming = (prompt) => prompt.replace(/ --(busy|exclude) '[^']*'/g, '');

// Every queue-tool command now names the checkout its config comes from, the owner's, which is
// where `config` read the runner's; the extracted copy had nothing to name.
const withoutProject = (prompt) => prompt.replace(/ --project '[^']*'/g, '');

// The landing verify is run by queue-tool, which records a pass against the tree it saw, and land
// lands only that tree (2026-11-20). Before, prepare-land ran verify itself and land took its
// --verify-passed, so a green verify was an agent's word. The step now names the tool's command;
// land gets no --verify-passed and writes the Verified line itself, so the runner's is gone.
const VERIFY_STEP_OLD =
  /VERIFY, always: this is the item's one full verify\. Run\n {3}(`[^`]*`) with step 3's "onto" sha in place of <onto>([\s\S]*?)\.\n/;
const REBASE_COMMAND =
  /node ('[^']*queue-tool\.mjs') rebase(?: --project '[^']*')? --repo ('[^']*') --slot-dir ('[^']*') --branch ('[^']*')/;
function verifiedByTool(prompt) {
  let out = prompt
    .split(' --verify-passed')
    .join('')
    .replace(/,"Verified":"full verify passed at [0-9a-f]+, before landing"/g, '')
    .replace(/"Verified":"full verify passed at [0-9a-f]+, before landing",?/g, '');
  const rebase = REBASE_COMMAND.exec(out);
  if (rebase) {
    const [, tool, repo, slotDir, branch] = rebase;
    out = out.replace(
      VERIFY_STEP_OLD,
      (_, command, sinceNote) => `VERIFY, always: this is the item's one full verify. Run
   \`node ${tool} verify --repo ${repo} --slot-dir ${slotDir} --branch ${branch}\`.
   It runs ${command} on the committed tree, filling in step 3's "onto" sha
   for <onto>${sinceNote}, prints verify's own output, then JSON with "passed" and "seconds".
   It records a pass for land, which refuses any tree without one, so never run verify another
   way. A \`--resume\` added to this command is passed on to verify.
`,
    );
  }
  return out;
}

// The item's Unverified field lists a gap two reviewers both noted once (2026-11-21).
const dedupedUnverified = (prompt) =>
  prompt.replace(/"Unverified":(\[[^\]]*\])/g, (_, list) => {
    const unique = [...new Set(JSON.parse(list))];
    return `"Unverified":${JSON.stringify(unique)}`;
  });

export function normalize(call) {
  return {
    label: call.label,
    prompt: dedupedUnverified(
      withoutProject(verifiedByTool(withoutTiming(renamed(call.prompt)))),
    ),
    opts: strip(call.opts),
  };
}
