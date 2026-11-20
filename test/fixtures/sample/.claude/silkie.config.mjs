// The smallest config: one lane, no devices, no deploys, the engine's own reviewers and wording.
// sample-project.test.mjs runs the runner under it and checks that nothing of P2P reaches an
// agent.
export default {
  worktreeRoot: '/tmp/sample-auto',
  queue: 'plan/QUEUE.md',
  planDir: 'plan/',
  trunk: 'main',
  owner: 'Sam',
  lanes: [{ id: 'web', prefix: 'W', heading: 'Web lane', slots: 2 }],
  verify: { quick: 'npm test', full: 'npm test' },
};
