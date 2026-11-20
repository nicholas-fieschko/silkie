// The engine names no branch of a project's: the trunk and the protected branches come from the
// project config (TRUNK, PROTECTED), and the engine's own are auto/* and wip/*. A `main` or `dev`
// left in code is a git argument that merges, reads or fast-forwards one project's branch in
// every project, or a prompt that forbids one branch and so permits another. Comments may name
// them: they explain P2P's history.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const FILES = ['queue-tool.mjs', 'queue-run.js', 'config.mjs', 'launch.mjs'];
const BRANCHES = new Set(['main', 'master', 'dev', 'develop', 'staging']);

// A line's words, with camelCase and CONSTANT_CASE split into their parts: mergeMain,
// MAIN_CONFLICT and --main-checkout name main, `remaining` only holds the letters.
const words = (line) =>
  line
    .split(/[^A-Za-z]+/)
    .flatMap((word) => word.split(/(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/));
const isComment = (line) => /^\s*(\/\/|\*)/.test(line);
const namesBranch = (line) =>
  !isComment(line) && words(line).some((w) => BRANCHES.has(w.toLowerCase()));

// Lines as the runner had them before the trunk moved, and as it has them now.
const CASES = [
  [
    true,
    'MISSED: a git argument',
    "  const merge = tryGit(repo, ['merge', '--no-edit', 'main']);",
  ],
  [
    true,
    'MISSED: a range in a template',
    '  const commits = commitsIn(repo, `${picked}..dev`, paths);',
  ],
  [true, 'MISSED: a branch in a constant name', 'const MAIN_CONFLICT = 1;'],
  [
    true,
    'MISSED: a prompt naming the release branches',
    'never ${TRUNK}, staging or main; never push',
  ],
  [
    true,
    'MISSED: a phase detail naming the trunk',
    "  { title: 'Queue', detail: 'Merge dev, pick items' },",
  ],
  [
    false,
    'FLAGGED: the git argument read from the constant',
    "  const merge = tryGit(repo, ['merge', '--no-edit', TRUNK]);",
  ],
  [
    false,
    'FLAGGED: a comment on P2P history',
    '// P2P moved its trunk from main to dev (features/31).',
  ],
  [
    false,
    'FLAGGED: a word that only holds the letters',
    '  if (budget.total && budget.remaining() < BUDGET_FLOOR) {',
  ],
  [
    false,
    'FLAGGED: devices, which only start with dev',
    '  const DEVICES = P.devices || null;',
  ],
];

describe('the engine names no project branch', () => {
  for (const [flagged, why, line] of CASES) {
    it(why.replace(/^MISSED: /, 'flags ').replace(/^FLAGGED: /, 'spares '), () => {
      assert.equal(namesBranch(line), flagged, why);
    });
  }

  for (const file of FILES) {
    it(`${file} takes every branch of the project's from the config`, () => {
      const lines = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8').split(
        '\n',
      );
      assert.ok(
        lines.length > 50,
        `${file} looks empty: the scan is reading the wrong file`,
      );
      const stray = lines
        .map((line, n) => (namesBranch(line) ? `${file}:${n + 1}: ${line.trim()}` : null))
        .filter(Boolean);
      assert.deepEqual(
        stray,
        [],
        'Name the branch through the config (TRUNK, PROTECTED).',
      );
    });
  }
});
