// P2P's queue config. It lives in the engine's tests until P2P switches over (PLAN.md phase 3),
// where the parity check holds the runner's prompts under it to the extracted copy's word for word.
// The prompt fragments under queue/prompts/ were cut from that copy, not retyped.
import { readFileSync } from 'node:fs';

import visualChecks from './queue/visual-checks.schema.mjs';

const t = (name) =>
  readFileSync(new URL(`./queue/prompts/${name}.md`, import.meta.url), 'utf8').replace(
    /\n$/,
    '',
  );

export default {
  worktreeRoot: '/Users/nick/dev/p2p-auto',
  queue: 'plan/expense-tracker-epic/QUEUE.md',
  planDir: 'plan/expense-tracker-epic/',
  trunk: 'dev',
  // Change only by pull request (features/31 decision 3).
  protectedBranches: ['staging', 'main'],
  // A release reaches main by pull request; /silkie:run merges it back before launch when the
  // merge-back workflow left it to a person (features/31 decision 15).
  alsoMerge: ['origin/main'],
  owner: 'Nick',
  // P2P's own agent until it switches to the plugin's silkie:finding-verifier (PLAN.md phase 3).
  verifier: 'finding-verifier',
  // Under plan/, only what a test reads makes an item verify again: references/, which
  // outcome-instruments.parity.test.ts reads, constitution.md, whose bundle figure
  // bundle-budget.test.ts pins, and features/32's proposal.json, which
  // expense-type.parity.test.ts compares the catalog with. The rest is prose no test opens, so a
  // stage-planning commit on the trunk doesn't re-verify every item in flight.
  verifiedInPlan: {
    exempt: 'plan/',
    dirs: ['plan/expense-tracker-epic/references/'],
    files: [
      'plan/expense-tracker-epic/constitution.md',
      'plan/expense-tracker-epic/features/32-type-catalog/evidence/proposal.json',
    ],
  },
  lanes: [
    {
      id: 'app',
      prefix: 'A',
      heading: 'App lane',
      slots: 2,
      reviewers: [
        {
          key: 'staff-eng',
          agentType: 'rn-staff-engineer',
          batch: true,
          prompt:
            '{{context}}\n\nReview as a senior staff engineer per your instructions. Run the lint command and treat its React Compiler errors as confirmed findings.',
        },
        {
          key: 'tests',
          agentType: 'rn-test-reviewer',
          batch: true,
          prompt:
            '{{context}}\n\nReview test quality and coverage per your instructions. Read the tests AND the code they cover.',
        },
        {
          key: 'product',
          agentType: 'product-gate',
          when: 'userFacing',
          prompt:
            "{{context}}\n\nAssess against the spec and the item's plan per your instructions: scope creep, missing states, en/es.",
        },
        {
          key: 'visual-qa',
          agentType: 'visual-qa',
          when: 'visual',
          prompt: '{{context}}\n\n{{visualQa}}',
        },
      ],
      gate: { agentType: 'rn-staff-engineer' },
    },
    {
      // API, CDK and Portal. The rn-* agents are tuned for the mobile app, so these use the
      // default agent with a lens.
      id: 'platform',
      prefix: 'P',
      heading: 'Platform lane',
      slots: 1,
      reviewers: [
        {
          key: 'staff-eng',
          batch: true,
          prompt: `{{context}}\n\n${t('lens-platform-staff-eng')}`,
        },
        { key: 'security', prompt: `{{context}}\n\n${t('lens-platform-security')}` },
        {
          key: 'tests',
          batch: true,
          prompt: `{{context}}\n\n${t('lens-platform-tests')}`,
        },
        {
          key: 'product',
          agentType: 'product-gate',
          when: 'userFacing',
          prompt:
            "{{context}}\n\nAssess against the spec and the item's plan per your instructions: scope creep and missing states.",
        },
      ],
    },
  ],
  verify: {
    quick: 'node scripts/verify.mjs --slot {{slot.id}} --quick',
    full: 'node scripts/verify.mjs --slot {{slot.id}}{{since}}',
    rules: t('verify-rules'),
    finish: t('verify-finish'),
    sinceNote: t('verify-since-note'),
    landing: t('verify-landing'),
    // scripts/verify.mjs --resume runs only the steps not yet passed on these files.
    resumes: 2,
  },
  // Nothing before prepare-land regenerates the production fingerprint, so an item that moved a
  // source it reads landed a stale copy and fingerprint-production.test.ts parked it (A201a2,
  // A143b, A72d). The land hook records the runtime move the refresh makes.
  refresh: {
    title: 'FINGERPRINT',
    file: 'apps/mobile/fingerprint.production.json',
    command: 'npm run fingerprint --silent',
    cwd: 'apps/mobile',
  },
  // Each slot gets its own iOS simulator and Android AVD, named for the slot, and its own Metro
  // port and emulator console. Nick's Metro is 8081 and his emulator console 5554.
  devices: {
    prefix: 'p2p-auto-',
    metroBase: 8091,
    emulatorBase: 5580,
    // The App Store's required screenshot size is the 6.9" display (A250, A264).
    simulator: {
      name: 'iPhone 17 Pro Max',
      type: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro-Max',
      display: '6.9", screenshots 1320×2868',
    },
    rules: t('devices'),
    ios: { withSim: t('ios-with-sim'), none: t('ios-none') },
    android: { withAvd: t('android-with-avd'), none: t('android-none') },
    setup: t('setup-devices'),
    implementBrief: t('implement-visual'),
    visualQa: {
      prompt: t('visual-qa'),
      out: '/tmp/qa/{{slot.id}}',
      baseFlows: ['apps/mobile/.maestro/capture/tabs.yaml'],
      flowRoot: 'apps/mobile/',
      flags: {
        tightCopy: 'Spanish copy may overflow here: check es.',
        categoryColours:
          'Category colours render here: check the colour-blind-safe palette.',
      },
      schema: visualChecks,
    },
  },
  // The dev environment's account, a member of Nick's Organization, reached through the
  // p2p-dev-app profile; the nick-personal profile is that Organization's management account.
  deploy: {
    name: 'the p2p-dev-app profile',
    allowed: t('deploy-allowed'),
    denied: t('deploy-denied'),
    setup: t('deploy-setup'),
  },
  text: {
    timeLimits: t('time-limits'),
    network: t('network'),
    implementDecisions: t('implement-decisions'),
    resolveGenerated: t('resolve-generated'),
    resolveCollide: t('resolve-collide'),
    planSettled: t('plan-settled'),
    planTiming: t('plan-timing'),
    planSources: t('plan-sources'),
    ownerDecides: t('owner-decides'),
    touchedUi: 'Rendered UI changed (app screens or Portal pages).',
    userFacing: 'Behavior a learner, facilitator or Elisabeth would notice.',
  },
  postMerge: [
    {
      match: '(^|/)package(-lock)?\\.json$',
      step: 'npm install (from the repo root): a package.json or the lockfile changed',
    },
    {
      match: '^apps/mobile/src/db/migrations/',
      step: 'Delete the dev build from your simulator and phone and reinstall it: the baseline migration changed',
    },
    {
      match:
        '^apps/mobile/(app\\.json|app\\.config\\.\\w+|package\\.json|modules/|plugins/)',
      step: 'npm run ios:sim (prebuild) if a native dependency or config plugin changed: apps/mobile/package.json, app.json or modules/ changed',
    },
    { step: 'npm run verify' },
  ],
  landHooks: [
    {
      file: 'apps/mobile/fingerprint.production.json',
      module: '.claude/queue/runtime-move.mjs',
    },
  ],
};
