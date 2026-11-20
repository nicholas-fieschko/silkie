// silkie's config for {{project}}: what makes a run this project's. The keys and their defaults
// are in silkie's README; everything left out uses silkie's own wording and reviewers.
export default {
  worktreeRoot: '{{worktreeRoot}}', // outside the repo, so the dev tools here never see it
  queue: 'plan/QUEUE.md',
  planDir: 'plan/',
  trunk: '{{trunk}}',
  owner: '{{owner}}',
  lanes: [{{laneConfig}}],
  // The quick check covers what an item changed; the full one runs once per item, at landing.
  verify: { quick: '{{verifyQuick}}', full: '{{verifyFull}}' },
};
