// `npm run release`: moves the copy projects load, ../silkie-live on the `live` branch, to main.
// Projects load silkie in place and agents call its engine by path all run long, so an edit here
// reaches a live run mid-item. Development happens on main in this checkout instead, and only
// this fast-forward reaches projects, refused while any project has a run going or an item in
// progress that no fast stop recorded (launch.mjs releaseBlockers).
//
// Projects are the sibling folders holding `.claude/silkie.config.mjs`; `--project <dir>` names
// one elsewhere (repeatable).
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CONFIG_REL } from '../engine/config.mjs';
import { projectConfig, releaseBlockers } from '../engine/launch.mjs';

const DEV = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LIVE = join(dirname(DEV), 'silkie-live');
const git = (dir, ...argv) =>
  execFileSync('git', ['-C', dir, ...argv], { encoding: 'utf8' }).trim();
const fail = (why) => {
  console.error(`release refused: ${why}`);
  process.exit(1);
};

const extra = [];
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--project') extra.push(resolve(argv[++i]));
  else fail(`unknown argument ${argv[i]}`);
}

if (!existsSync(LIVE)) {
  fail(`no ${LIVE}: git -C ${DEV} worktree add ${LIVE} live`);
}
if (git(DEV, 'symbolic-ref', '--short', 'HEAD') !== 'main') fail(`${DEV} is not on main`);
if (git(DEV, 'status', '--porcelain'))
  fail(`${DEV} has uncommitted changes: commit them first`);
if (git(LIVE, 'status', '--porcelain'))
  fail(`${LIVE} has uncommitted changes, which nothing should make`);
const from = git(LIVE, 'rev-parse', 'HEAD');
const to = git(DEV, 'rev-parse', 'main');
if (from === to) {
  console.log(`live is already at main (${to.slice(0, 7)})`);
  process.exit(0);
}

const projects = [
  ...readdirSync(dirname(DEV), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => join(dirname(DEV), d.name))
    .filter((dir) => dir !== DEV && dir !== LIVE && existsSync(join(dir, CONFIG_REL))),
  ...extra,
];
const held = [];
const resuming = [];
for (const repo of projects) {
  const { blockers, resumes } = releaseBlockers(repo, await projectConfig(repo));
  if (blockers.length) held.push(`${repo}: ${blockers.join('; ')}`);
  if (resumes.length) resuming.push(`${repo}: ${resumes.join(', ')}`);
}
if (held.length) {
  fail(
    `a run is going, or left work no fast stop recorded:\n  ${held.join('\n  ')}\nRelease once the run has wrapped up (or, for a run that died, once its next launch has resumed and finished).`,
  );
}

const verify = spawnSync('npm', ['run', 'verify'], { cwd: DEV, stdio: 'inherit' });
if (verify.status !== 0) fail('npm run verify failed on main');

git(LIVE, 'merge', '--ff-only', 'main');
const log = git(DEV, 'log', '--oneline', `${from}..${to}`);
if (resuming.length) {
  console.log(
    `Stopped by /silkie:stop, resuming under this version at the next run:\n  ${resuming.join('\n  ')}`,
  );
}
console.log(
  `live ${from.slice(0, 7)} → ${to.slice(0, 7)} (checked ${projects.length} project${projects.length === 1 ? '' : 's'}):\n${log}\nSessions pick it up at their next start or /reload-plugins.`,
);
