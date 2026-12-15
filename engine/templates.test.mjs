// /silkie:brainstorm starts a new project from templates/: filled in as it fills them, the
// config must load and the queue must parse, or the project's first run fails on its setup.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const template = (name) =>
  readFileSync(new URL(`../templates/${name}`, import.meta.url), 'utf8');
const fill = (text, vars) =>
  text.replace(/\{\{(\w+)\}\}/g, (_, k) => {
    assert.ok(k in vars, `the template names {{${k}}}, which the skill doesn't fill`);
    return vars[k];
  });

describe('a new project from the templates', () => {
  it('loads its config and parses its queue', () => {
    const root = mkdtempSync(join(tmpdir(), 'silkie-new-'));
    try {
      const vars = {
        project: 'Sample',
        date: '2026-11-19',
        owner: 'Sam',
        // Forward slashes, as the brainstorm writes it: the template puts it in a JS string.
        worktreeRoot: join(root, 'sample-auto').replaceAll('\\', '/'),
        trunk: 'main',
        laneConfig: "{ id: 'web', prefix: 'W' }",
        verifyQuick: 'npm run check',
        verifyFull: 'npm test',
        lanes: [
          '## Web lane',
          '',
          '### W01 · Scaffold the app and its checks',
          '- Status: needs-plan',
          '- Lane: web',
          '- Plan: (to be planned) spec § First release',
          '- Depends on: —',
          '- Scope: the app skeleton, lint, typecheck, test runner',
          '- Done when: npm run check and npm test pass',
          '',
          '### W02 · Sign in',
          '- Status: needs-plan',
          '- Lane: web',
          '- Plan: (to be planned) spec § Accounts',
          '- Depends on: W01',
          '- Scope: email sign-in',
          '- Done when: a test signs in',
          '',
        ].join('\n'),
      };
      mkdirSync(join(root, '.claude'));
      mkdirSync(join(root, 'plan'));
      writeFileSync(
        join(root, '.claude/silkie.config.mjs'),
        fill(template('silkie.config.mjs'), vars),
      );
      writeFileSync(join(root, 'plan/QUEUE.md'), fill(template('QUEUE.md'), vars));
      const tool = fileURLToPath(new URL('./queue-tool.mjs', import.meta.url));
      const run = (...args) =>
        JSON.parse(
          spawnSync(process.execPath, [tool, ...args], { encoding: 'utf8' }).stdout,
        );
      const config = run('config', '--repo', root);
      assert.equal(config.ok, true, config.problem);
      const read = run('read', '--repo', root);
      assert.equal(read.ok, true, read.problem);
      assert.deepEqual(
        read.items.map((i) => [i.id, i.lane, i.status, i.dependsOn]),
        [
          ['W01', 'web', 'needs-plan', []],
          ['W02', 'web', 'needs-plan', ['W01']],
        ],
      );
      const id = run('next-id', '--repo', root, '--lane', 'web');
      assert.equal(id.id, 'W03');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
