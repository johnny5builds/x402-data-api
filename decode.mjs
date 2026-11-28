// calldata -> intent. Deterministic: selector lookup + ABI-less arg slicing, no model calls.
const SELECTORS = new Map(); // selector -> [{ name, types }]
const CACHE_MS = 6 * 60 * 60 * 1000;
const cache = new Map(); // selector -> { at, sigs }

const SIG = /^([a-zA-Z_][a-zA-Z0-9_]*)\(([a-zA-Z0-9_,\[\]]*)\)$/;

export async function selector(sel) {
  if (cache.has(sel) && Date.now() - cache.get(sel).at < CACHE_MS) return cache.get(sel).sigs;
  let sigs = [];
  try {
    const r = await fetch(`https://www.4byte.directory/api/v1/signatures/?hex_signature=${sel}`, {
      signal: AbortSignal.timeout(8000),
    });
    if (r.ok) {
      const j = await r.json();
      sigs = (j.results || [])
        .map((x) => x.text_signature)
        .filter((t) => SIG.test(t))
        .sort((a, b) => a.length - b.length) // shortest == simplest plausible form
        .slice(0, 5);
    }
  } catch {
    /* registry miss is not an error: UNKNOWN selector is a valid answer */
  }
  cache.set(sel, { at: Date.now(), sigs });
  return sigs;
}

// 32-byte word slicing, ABI-less. Good enough for intent; never claims more than it can prove.
const WORD = 64;
function words(data) {
  const h = data.startsWith("0x") ? data.slice(2) : data;
  const out = [];
  for (let i = 0; i + WORD <= h.length; i += WORD) out.push(h.slice(i, i + WORD));
  return out;
}

const asAddress = (w) => "0x" + w.slice(24).toLowerCase();
const asUint = (w) => BigInt("0x" + w);
const UNLIMITED = 2n ** 256n - 1n;

function render(name, types, ws) {
  const args = [];
  types.forEach((t, i) => {
    const w = ws[i];
    if (!w) return args.push({ type: t, value: null });
    if (t === "address") return args.push({ type: t, value: asAddress(w) });
    if (t.startsWith("uint")) {
      const v = asUint(w);
      return args.push({ type: t, value: v.toString(), ...(t === "uint256" && v === UNLIMITED ? { unlimited: true } : {}) });
    }
    if (t === "bytes32") return args.push({ type: t, value: "0x" + w });
    args.push({ type: t, value: "0x" + w });
  });
  return args;
}

const VERBS = {
  approve: (a) => `approve ${a[0]?.value ?? "spender"} to spend ${a[1]?.unlimited ? "unlimited" : a[1]?.value ?? "an amount"}`,
  transfer: (a) => `send ${a[1]?.value ?? "an amount"} to ${a[0]?.value ?? "a recipient"}`,
  transferFrom: (a) => `move ${a[2]?.value ?? "tokens"} from ${a[0]?.value} to ${a[1]?.value}`,
  "setApprovalForAll": (a) => `${a[1]?.value ? "grant" : "revoke"} operator ${a[0]?.value} for all tokens`,
  swap: () => "swap tokens",
  swapExactTokensForTokens: () => "swap an exact token amount for a minimum of another",
  swapExactETHForTokens: () => "swap ETH for a minimum of tokens",
  addLiquidity: () => "add liquidity",
  removeLiquidity: () => "withdraw liquidity",
  multicall: () => "batch several calls in one transaction",
  mint: () => "mint",
  deposit: () => "deposit",
  withdraw: () => "withdraw",
  claim: () => "claim",
  permit: () => "approve by signature (permit)",
};

export function decode(data) {
  const h = (data || "").toLowerCase();
  if (!/^0x[0-9a-f]*$/.test(h) || h.length < 10) {
    return { ok: false, reason: "data must be 0x-hex with at least a 4-byte selector" };
  }
  const sel = h.slice(0, 10);
  const body = h.slice(10);
  if (body.length && body.length % WORD !== 0) {
    return { ok: false, reason: "argument section is not a whole number of 32-byte words" };
  }
  return { ok: true, selector: sel, words: body ? words(body) : [] };
}

export async function explain(data) {
  const d = decode(data);
  if (!d.ok) return { selector: null, matches: 0, signature: null, intent: null, args: [], reason: d.reason };
  const sigs = await selector(d.selector);
  if (!sigs.length) {
    return {
      selector: d.selector,
      matches: 0,
      signature: null,
      intent: null,
      args: [],
      unknown_selector: true,
      note: "selector not in the public registry: treat the call as unverified",
    };
  }
  // first registry hit wins; the rest are alternates a caller may want to see
  const [name, typesRaw] = sigs[0].replace(/\)$/, "").split("(");
  const types = typesRaw ? typesRaw.split(",") : [];
  const args = render(name, types, d.words);
  const verb = VERBS[name];
  return {
    selector: d.selector,
    matches: sigs.length,
    signature: sigs[0],
    intent: verb ? verb(args) : null,
    args,
    ...(sigs.length > 1 ? { alternates: sigs.slice(1) } : {}),
  };
}
