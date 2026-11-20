// P2P's land hook: a landing that changes apps/mobile/fingerprint.production.json records the
// production runtime move (A137) as the item's Runtime field and lines for Nick.
//
// apps/mobile/fingerprint.production.json is the production runtime per platform with the
// sources hashed into it, and the native inputs the fingerprint misses (A137). Comparing the
// copy a slot lands with auto/integration's records a runtime move at landing, before it
// reaches the trunk. Parsed and compared by key and hash, as `describeDrift` in
// apps/mobile/scripts/fingerprint.ts does: this file imports nothing from node_modules, so not
// @expo/fingerprint.

export const FINGERPRINT_REL = 'apps/mobile/fingerprint.production.json';
const RUNTIME_PLATFORMS = ['ios', 'android'];

const parseFingerprint = (text) => {
  if (typeof text !== 'string') return null;
  try {
    const parsed = JSON.parse(text);
    return RUNTIME_PLATFORMS.every((p) => typeof parsed?.[p]?.hash === 'string')
      ? parsed
      : null;
  } catch {
    return null;
  }
};

const changedKeys = (before = [], after = [], key, hash) => {
  const old = new Map(before.map((x) => [key(x), x]));
  const now = new Map(after.map((x) => [key(x), x]));
  return [
    ...[...now].filter(([k, x]) => !old.has(k) || hash(old.get(k)) !== hash(x)),
    ...[...old].filter(([k]) => !now.has(k)),
  ].map(([k]) => k);
};

// Null when either side is missing or unparseable, or nothing differs.
export function runtimeMove(beforeText, afterText) {
  const before = parseFingerprint(beforeText);
  const after = parseFingerprint(afterText);
  if (!before || !after) return null;
  const platforms = RUNTIME_PLATFORMS.filter((p) => before[p].hash !== after[p].hash).map(
    (platform) => ({
      platform,
      from: before[platform].hash,
      to: after[platform].hash,
      sources: changedKeys(
        before[platform].sources,
        after[platform].sources,
        (s) => s.id ?? s.filePath,
        (s) => s.hash,
      ),
    }),
  );
  const binaryOnly = changedKeys(
    before.binaryOnly,
    after.binaryOnly,
    (b) => b.path,
    (b) => b.sha256,
  );
  return platforms.length || binaryOnly.length ? { platforms, binaryOnly } : null;
}

// The landing record's lines: one for a runtime move, one for binary-only inputs.
export function runtimeMoveLines(move) {
  if (!move) return [];
  const lines = [];
  if (move.platforms.length) {
    lines.push(
      `moves the production runtime: ${move.platforms
        .map(
          (p) =>
            `${p.platform} ${p.from.slice(0, 8)}→${p.to.slice(0, 8)} (${p.sources.join(', ') || 'no source named'})`,
        )
        .join('; ')}`,
    );
  }
  if (move.binaryOnly.length) {
    lines.push(
      `changes binary-only native inputs: ${move.binaryOnly.join(', ')} (reach learners only in the next binary)`,
    );
  }
  return lines;
}

export function onLand(beforeText, afterText) {
  const lines = runtimeMoveLines(runtimeMove(beforeText, afterText));
  return lines.length
    ? { fields: { Runtime: lines.join('; ') }, ownerLines: lines }
    : null;
}
