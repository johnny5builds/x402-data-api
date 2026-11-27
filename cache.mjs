// Block-keyed cache with age-stratified TTL. Serves stale rather than nothing; never blocks on refresh.
const store = new Map();
const latest = new Map(); // chain:addr -> block, so a fresh hit needs no RPC
const MAX = 5000;

// young tokens rug fastest, so they get minutes; old ones get hours.
export function ttlFor(ageSeconds) {
  if (ageSeconds == null) return 5 * 60_000;
  if (ageSeconds < 3600) return 60_000;
  if (ageSeconds < 86_400) return 5 * 60_000;
  return 60 * 60_000;
}

export const key = (chain, address, block) => `${chain}:${address.toLowerCase()}:${block}`;

export function get(chain, address, block, { now = Date.now() } = {}) {
  const k = key(chain, address, block);
  const hit = store.get(k);
  if (!hit) return null;
  hit.hits++;
  const ageMs = now - hit.at;
  return { report: { ...hit.report, stale: ageMs > hit.ttl, age_seconds: Math.round(ageMs / 1000) }, fresh: ageMs <= hit.ttl };
}

export function put(chain, address, block, report, ageSeconds, { now = Date.now() } = {}) {
  const k = key(chain, address, block);
  latest.set(`${chain}:${address.toLowerCase()}`, block);
  store.set(k, { report, at: now, ttl: ttlFor(ageSeconds), hits: 0 });
  if (store.size > MAX) {
    // drop the least recently used third
    const victims = [...store.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, Math.floor(MAX / 3));
    for (const [vk] of victims) store.delete(vk);
  }
  return report;
}

// newest entry for an address, no block needed
export function latestFor(chain, address, opts = {}) {
  const block = latest.get(`${chain}:${address.toLowerCase()}`);
  return block == null ? null : { block, ...(get(chain, address, block, opts) || {}) };
}

export const size = () => store.size;
export const clear = () => store.clear();
