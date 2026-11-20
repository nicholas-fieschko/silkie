// Configures queue-tool with P2P's config, as the CLI does from --repo. Import it before anything
// that parses a queue: the engine's suites still describe P2P's queue (lanes app and platform,
// owner Nick), as they did before the extraction.
import { fileURLToPath } from 'node:url';

import { loadConfig } from '../engine/config.mjs';
import { configure, loadHooks } from '../engine/queue-tool.mjs';

export const P2P = await loadConfig(
  fileURLToPath(new URL('./fixtures/p2p', import.meta.url)),
);
configure(P2P, await loadHooks(P2P));
