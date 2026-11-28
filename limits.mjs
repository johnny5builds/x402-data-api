// Cold-work budget. Cache hits are always free; only fresh scans spend. Exhaustion degrades to a
// 429 with retry_after and a queue position, never a 500 and never a hang.
const MINUTE = 60_000;
const DAY = 86_400_000;

const env = (k, d) => Number(process.env[k] ?? d);

export function makeBudget({ perMinute = env("COLD_PER_MIN", 60), perDay = env("COLD_PER_DAY", 2000), perIpPerMinute = env("PER_IP_PER_MIN", 10), now = () => Date.now() } = {}) {
  const global = [];
  const perIp = new Map();
  const trim = (arr, t, window) => { while (arr.length && t - arr[0] > window) arr.shift(); };

  return {
    // { ok } or { ok:false, retry_after, queue, reason }
    take(ip = "anon") {
      const t = now();
      trim(global, t, DAY);
      const minute = global.filter((x) => t - x <= MINUTE);
      if (minute.length >= perMinute) {
        const oldestMinute = minute[0];
        return { ok: false, reason: "minute budget", retry_after: Math.ceil((MINUTE - (t - oldestMinute)) / 1000), queue: minute.length - perMinute + 1 };
      }
      if (global.length >= perDay) {
        return { ok: false, reason: "daily budget", retry_after: Math.ceil((DAY - (t - global[0])) / 1000), queue: global.length - perDay + 1 };
      }
      const mine = perIp.get(ip) || [];
      trim(mine, t, MINUTE);
      if (mine.length >= perIpPerMinute) {
        return { ok: false, reason: "per-client budget", retry_after: Math.ceil((MINUTE - (t - mine[0])) / 1000), queue: mine.length - perIpPerMinute + 1 };
      }
      mine.push(t);
      perIp.set(ip, mine);
      global.push(t);
      return { ok: true };
    },
    used() { return { minute: global.filter((x) => now() - x <= MINUTE).length, day: global.length, dayCap: perDay, minuteCap: perMinute }; },
  };
}

export const budget = makeBudget();
