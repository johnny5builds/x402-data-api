// shared data deps for the paid endpoints: RPC reads + DexScreener lookup + text renderer.
const SOL_RPC = process.env.SOLANA_RPC || "https://api.mainnet-beta.solana.com";
const EVM_RPC = {
  ethereum: process.env.ETH_RPC || "https://ethereum-rpc.publicnode.com",
  bsc: process.env.BSC_RPC || "https://bsc-rpc.publicnode.com",
  base: process.env.BASE_RPC || "https://base-rpc.publicnode.com",
};
const DEX_CHAIN = { solana: "solana", ethereum: "ethereum", bsc: "bsc", base: "base" };

async function rpc(url, method, params) {
  const r = await fetch(url, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(20000),
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message || "RPC error");
  return j.result;
}

export const deps = {
  solRpc: (method, params) => rpc(SOL_RPC, method, params),
  evmRpc: (chain, method, params) => {
    if (!EVM_RPC[chain]) throw new Error(`no RPC for ${chain}`);
    return rpc(EVM_RPC[chain], method, params);
  },
  async dexLookup(addresses, chain) {
    const out = new Map();
    const r = await fetch(`https://api.dexscreener.com/tokens/v1/${DEX_CHAIN[chain]}/${addresses.join(",")}`, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) return out;
    const pairs = await r.json();
    for (const a of addresses) {
      const mine = (pairs || []).filter((p) => p.baseToken?.address?.toLowerCase() === a.toLowerCase());
      mine.sort((x, y) => (Number(y.liquidity?.usd) || 0) - (Number(x.liquidity?.usd) || 0));
      if (mine[0]) out.set(a, { pair: mine[0] });
    }
    return out;
  },
};


export const rpcCall = {
  sol: async (method, params) => {
    const r = await fetch(SOL_RPC, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(12000),
    });
    const j = await r.json();
    if (j.error) throw new Error(j.error.message);
    return j;
  },
  evm: async (chain, method, params) => {
    const r = await fetch(EVM_RPC[chain], {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(12000),
    });
    const j = await r.json();
    if (j.error) throw new Error(j.error.message);
    return j.result;
  },
};

export async function dexOne(chain, address) {
  const r = await fetch(`https://api.dexscreener.com/tokens/v1/${DEX_CHAIN[chain]}/${address}`, { signal: AbortSignal.timeout(10000) });
  if (!r.ok) return null;
  const pairs = await r.json();
  return (pairs || []).sort((a, b) => (Number(b.liquidity?.usd) || 0) - (Number(a.liquidity?.usd) || 0))[0] || null;
}

const ICON = { fail: "✗", warn: "!", pass: "✓", info: "i", unknown: "?" };

export function render(rep) {
  const lines = [`${rep.name || "(unnamed)"} ${rep.symbol ? `(${rep.symbol})` : ""} on ${rep.chain}: ${rep.address}`];
  lines.push(`Verdict: ${rep.verdict.toUpperCase()}${rep.score != null ? ` (score ${rep.score}/100)` : ""}. ${rep.summary}`, "");
  for (const c of rep.checks) lines.push(`  ${ICON[c.status] || "-"} ${c.label}: ${c.detail}`);
  lines.push("", `Sources: ${[...new Set(rep.sources)].join(", ") || "none"}.`);
  return lines.join("\n");
}
