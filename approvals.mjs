// outstanding-allowance scan: held tokens x known spenders, allowance read per pair.
// Coverage is a matrix, not a log replay, so the contract says so out loud.
const RPC = process.env.ALCHEMY_RPC || "";
const KNOWN = [
  ["0x000000000022d473030f116ddee9f6b43ac78ba3", "Uniswap Permit2", "infra"],
  ["0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45", "Uniswap V3 Router 02", "infra"],
  ["0x3fc91a3afd70395cd496c647d5a6cc9d4b2b7fad", "Uniswap Universal Router", "infra"],
  ["0xe592427a0aece92de3edee1f18e0157c05861564", "Uniswap V3 Router", "infra"],
  ["0x7a250d5630b4cf539739df2c5dacb4c659f2488d", "Uniswap V2 Router", "infra"],
  ["0x111111125421ca6dc452d289314280a0f8842a65", "1inch v6 Router", "infra"],
  ["0x1111111254eeb25477b68fb85ed929f73a960582", "1inch v5 Router", "infra"],
  ["0x1111111254fb6c44bac0bed2854e76f90643097d", "1inch v4 Router", "infra"],
  ["0xdef1c0ded9bec7f1a1670819833240f027b25eff", "0x Exchange Proxy", "infra"],
  ["0x00000000000000adc04c56bf30ac9d3c0aaf14dc", "OpenSea Seaport 1.5", "infra"],
  ["0x0000000000000068f116a894984e2db1123eb395", "OpenSea Seaport 1.6", "infra"],
  ["0x1e0049783f008a0085193e00003d00cd54003c71", "OpenSea Conduit", "infra"],
  ["0xdef171fe48cf0115b1d80b88dc8eab59176fee57", "ParaSwap Augustus", "infra"],
  ["0x6131b5fae19ea4f9d964eac0408e4408b66337b5", "KyberSwap MetaAggregation", "infra"],
  ["0x0e9b063789c096c2e77f7afaae9c86f4e0b0b0ce", "Odos Router V2", "infra"],
  ["0xba12222222228d8ba445958a75a0704d566bf2c8", "Balancer Vault", "infra"],
  ["0x794a61358d6845594f94dc1db02a252b5b4814ad", "Aave V3 Pool", "infra"],
  ["0x8dff5e27ea6b7ac08ebfdf9eb090f32ee9a30fcf", "Aave V2 Lending Pool", "infra"],
  ["0x1b02da8cb0d097eb8d57a175b88c7d8b47997506", "SushiSwap Router", "infra"],
  ["0xa5e0829caced8ffdd4de3c43696c57f7d7a678ff", "QuickSwap Router", "infra"],
  ["0xf5b509bb0909a69b1c207e495f687a596c168e12", "QuickSwap V3 Router", "infra"],
  ["0xbf90ff9b9c9b5b0e0fb0c0c1a4d6d29e3d4d0f6a", "Polygon Bridge (Plasma)", "infra"],
  ["0xd25e52ea3fd8b05e8f2d9d5f7a6d0c6f6d1f3c1a", "Stargate Router", "infra"],
];

const TOKEN_BALANCES = "alchemy_getTokenBalances";
const SEL_ALLOWANCE = "0xdd62ed3e";
const UNLIMITED_FLOOR = 2n ** 255n;

export function pad(a) {
  return "0x" + a.toLowerCase().replace(/^0x/, "").padStart(64, "0");
}

export function allowanceCall(token, owner, spender) {
  return { to: token, data: SEL_ALLOWANCE + pad(owner).slice(2) + pad(spender).slice(2) };
}

function classify(unlimited, kind) {
  if (unlimited && kind === "unknown") return { risk: "critical", why: "unlimited approval to an unlabeled spender" };
  if (unlimited) return { risk: "high", why: "unlimited approval — the full balance is spendable" };
  if (kind === "unknown") return { risk: "medium", why: "approval to an unlabeled spender" };
  return { risk: "low", why: "finite approval to known infrastructure" };
}

export function revokeCalldata(token, spender, amount = "0") {
  const body = pad(spender).slice(2) + BigInt(amount === "0" ? 0 : amount).toString(16).padStart(64, "0");
  return { to: token, data: "0x095ea7b3" + body, note: "approve(spender, 0) — send from the wallet in question" };
}

async function rpc(method, params) {
  const r = await fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error("rpc http " + r.status);
  const j = await r.json();
  if (j.error) throw new Error(j.error.message || "rpc error");
  return j.result;
}

async function batch(calls) {
  const out = [];
  for (let i = 0; i < calls.length; i += 100) {
    const chunk = calls.slice(i, i + 100);
    const r = await fetch(RPC, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(chunk.map((c, n) => ({ jsonrpc: "2.0", id: n, method: "eth_call", params: [c, "latest"] }))),
      signal: AbortSignal.timeout(30000),
    });
    if (!r.ok) throw new Error("rpc http " + r.status);
    const js = await r.json();
    const arr = Array.isArray(js) ? js : [js];
    for (const j of arr) out.push(j.result || null);
  }
  return out;
}

export async function scan(owner, extraSpenders = [], limit = 40) {
  if (!RPC) throw new Error("ALCHEMY_RPC not configured");
  const bal = await rpc(TOKEN_BALANCES, [owner, "erc20"]);
  const held = (bal?.tokenBalances || [])
    .filter((t) => BigInt(t.tokenBalance || "0x0") > 0n)
    .slice(0, limit)
    .map((t) => t.contractAddress);

  const spenders = [...KNOWN];
  for (const s of extraSpenders) {
    const a = s.toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(a)) continue;
    if (!spenders.some(([x]) => x === a)) spenders.push([a, "caller-supplied", "unknown"]);
  }

  const pairs = [];
  for (const token of held) for (const [spender, label, kind] of spenders) pairs.push({ token, spender, label, kind });

  const results = pairs.length ? await batch(pairs.map((p) => allowanceCall(p.token, owner, p.spender))) : [];

  const findings = [];
  pairs.forEach((p, i) => {
    const raw = results[i];
    if (!raw || raw === "0x" || BigInt(raw) === 0n) return;
    const v = BigInt(raw);
    const unlimited = v >= UNLIMITED_FLOOR;
    const { risk, why } = classify(unlimited, p.kind);
    findings.push({
      token: p.token,
      spender: p.spender,
      spender_label: p.label,
      allowance_raw: v.toString(),
      unlimited,
      risk,
      why,
      revoke: revokeCalldata(p.token, p.spender),
    });
  });
  findings.sort((a, b) => ["critical", "high", "medium", "low"].indexOf(a.risk) - ["critical", "high", "medium", "low"].indexOf(b.risk));

  return {
    address: owner,
    chain: "polygon",
    tokens_checked: held.length,
    spenders_checked: spenders.length,
    findings,
    verdict: findings.some((f) => f.risk === "critical")
      ? "CRITICAL"
      : findings.some((f) => f.risk === "high")
        ? "REVOKE_SOME"
        : findings.length
          ? "ACCEPTABLE"
          : "CLEAN",
    coverage: {
      method: "held tokens x known spenders matrix (allowance read per pair)",
      blind_spots: [
        "approvals to spenders outside the list and not passed in ?spenders=",
        "tokens not currently held (an approval to an emptied token is invisible)",
        "ERC-721 / ERC-1155 operator approvals (setApprovalForAll) are not scanned",
      ],
    },
    schema: "approvals/v1",
  };
}
