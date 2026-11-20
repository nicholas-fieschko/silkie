export default {
  type: 'array',
  description:
    'With touchedUi only: one entry per app screen or state whose rendering changed, for visual QA.',
  items: {
    type: 'object',
    properties: {
      screen: {
        type: 'string',
        description: 'Home, Profile › Account, the §4.3 prompt…',
      },
      reach: {
        type: 'string',
        description:
          'How to get there from a fresh install: tabs and testIDs to tap, text to type, a deep link.',
      },
      states: {
        type: 'string',
        description:
          'The states worth seeing: empty, with data, loading, error, keyboard up.',
      },
      lookFor: {
        type: 'string',
        description:
          'What changed and what the design reference says it should look like.',
      },
      captureFlow: {
        type: 'string',
        description:
          'The Maestro capture flow under apps/mobile/.maestro/capture/ that reaches it, relative to apps/mobile, if you wrote or extended one.',
      },
      tightCopy: {
        type: 'boolean',
        description: 'Spanish copy could overflow here (a row, a button, a chip).',
      },
      categoryColours: {
        type: 'boolean',
        description:
          'Category colours render here, so the colour-blind-safe palette matters.',
      },
    },
    required: ['screen', 'reach', 'states', 'lookFor'],
  },
};
