// Night-1 source layer: exactly one fail-class source per chain, plus the block and token age.
// EVM -> honeypot.is (real buy+sell simulation). Solana -> GoPlus mint/freeze authority.
import { emptyReport, flag, seal, confidence, FAIL_CLASS } from "./contract.mjs";
import { scanSource } from "./safety.mjs";
import { rpcCall, dexOne } from "./market.mjs";

const HP = { base: "8453", ethereum: "1", bsc: "56" };

export async function blockOf(chain, address) {
  if (chain === "solana") return (await rpcCall.sol("getSlot", [{ commitment: "confirmed" }])).result;
  return parseInt(await rpcCall.evm(chain, "eth_blockNumber", []), 16);
}

async function evm(chain, address, rep) {
  const cid = HP[chain];
  if (!cid) throw new Error(`no simulation for ${chain}`);
  const r = await fetch(`https://api.honeypot.is/v2/IsHoneypot?address=${address}&chainID=${cid}`, { signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw new Error(`honeypot.is ${r.status}`);
  const j = await r.json();
  if (!j.simulationResult && !j.honeypotResult) throw new Error("no simulation data for this address");
  const sim = j.simulationResult || {};
  if (j.honeypotResult?.isHoneypot)
    flag(rep, { id: "honeypot", severity: "fail", evidence: `Simulated sell failed${j.honeypotResult.honeypotReason ? `: ${j.honeypotResult.honeypotReason}` : ""}.`, source: "honeypot.is" });
  else flag(rep, { id: "honeypot", severity: "pass", evidence: "Simulated buy and sell both succeeded.", source: "honeypot.is" });

  const worst = Math.max(sim.buyTax || 0, sim.sellTax || 0);
  if (worst || j.honeypotResult)
    flag(rep, { id: "tax", severity: worst >= 30 ? "fail" : worst > 10 ? "warn" : "info", evidence: `Buy ${(sim.buyTax || 0).toFixed(1)}%, sell ${(sim.sellTax || 0).toFixed(1)}%.`, source: "honeypot.is" });
  if (j.contractCode && j.contractCode.openSource === false && j.contractCode.rootOpenSource === true)
    flag(rep, { id: "sourcify", severity: "fail", evidence: "Verified token calls an unverified contract on trade.", source: "honeypot.is" });
  if (Number(j.flags?.highFailRate) || /high_fail/i.test(JSON.stringify(j.flags || {})))
    flag(rep, { id: "holders", severity: "fail", evidence: "A large share of real holders cannot sell.", source: "honeypot.is holder analysis" });
}

async function solana(address, rep) {
  // authoritative, no third party: read the mint account itself
  const info = await rpcCall.sol("getAccountInfo", [address, { encoding: "jsonParsed" }]);
  const parsed = info?.result?.value?.data?.parsed;
  if (parsed?.type !== "mint") throw new Error("not a mint account");
  const mintAuth = parsed.info?.mintAuthority;
  const freezeAuth = parsed.info?.freezeAuthority;

  flag(rep, {
    id: "mint_auth",
    severity: mintAuth ? "fail" : "pass",
    evidence: mintAuth ? `Mint authority is live (${mintAuth.slice(0, 6)}…).` : "Mint authority revoked.",
    source: "solana rpc",
  });
  flag(rep, {
    id: "freeze_auth",
    severity: freezeAuth ? "fail" : "pass",
    evidence: freezeAuth ? `Freeze authority is live (${freezeAuth.slice(0, 6)}…).` : "No freeze authority.",
    source: "solana rpc",
  });

  // extras from goplus: metadata, permanent delegate, closable. Losing it must not cost the verdict.
  try {
    const r = await fetch(`https://api.gopluslabs.io/api/v1/solana/token_security?contract_addresses=${address}`, {
      headers: { accept: "application/json" }, signal: AbortSignal.timeout(4500),
    });
    const g = r.ok ? (await r.json())?.result?.[address] : null;
    if (g) {
      rep.name = g.metadata?.name || rep.name;
      rep.symbol = g.metadata?.symbol || rep.symbol;
      if (String(g.balance_mutable_authority) === "1") flag(rep, { id: "holders", severity: "fail", evidence: "Permanent delegate can move tokens from any wallet.", source: "goplus" });
      if (String(g.closable) === "1") flag(rep, { id: "liquidity", severity: "warn", evidence: "Mint account can be closed.", source: "goplus" });
      if (mintAuth && freezeAuth) flag(rep, { id: "holders", severity: "warn", evidence: "Mint and freeze both live.", source: "goplus" });
    }
  } catch {}
}

// ---- secondaries: run AFTER the first response is already served, patch the cached report.
async function evmEnrich(address, rep) {
  const cid = HP[rep.chain];
  const [gp, src] = await Promise.allSettled([
    fetch(`https://api.gopluslabs.io/api/v1/token_security/${cid}?contract_addresses=${address}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(12000) }).then((r) => (r.ok ? r.json() : null)),
    fetch(`https://sourcify.dev/server/v2/contract/${cid}/${address}?fields=sources`, { signal: AbortSignal.timeout(12000) }).then((r) => (r.ok ? r.json() : { notVerified: true })),
  ]);
  const g = gp.status === "fulfilled" ? gp.value?.result?.[address.toLowerCase()] : null;
  if (g) {
    rep.sources_ok.push("holders", "liquidity");
    const holders = g.holders || [];
    const top10 = holders.slice(0, 10).reduce((a, h) => a + Number(h.percent || 0), 0);
    if (holders.length) flag(rep, { id: "holders", severity: top10 > 0.8 ? "fail" : top10 > 0.5 ? "warn" : "pass", evidence: `Top 10 hold ${(top10 * 100).toFixed(1)}%.`, source: "goplus" });
    if (g.lp_holders?.length) {
      const locked = g.lp_holders.reduce((a, h) => a + Number(h.percent || 0), 0);
      flag(rep, { id: "liquidity", severity: locked > 0.9 ? "pass" : locked > 0.5 ? "warn" : "fail", evidence: `LP ${(locked * 100).toFixed(1)}% locked/burned.`, source: "goplus" });
    }
    if (String(g.is_open_source) === "0") flag(rep, { id: "sourcify", severity: "warn", evidence: "Contract is not verified.", source: "goplus" });
    if (String(g.can_take_back_ownership) === "1") flag(rep, { id: "mint_auth", severity: "fail", evidence: "Renounced owner can reclaim ownership.", source: "goplus" });
  }
  if (src.status === "fulfilled" && src.value?.files) {
    const files = {};
    for (const [k, v] of Object.entries(src.value.files)) if (v?.content) files[k] = v.content;
    rep.sources_ok.push("sourcify");
    for (const f of scanSource(files).slice(0, 3))
      flag(rep, { id: "sourcify", severity: f.level === "fail" ? "fail" : f.level === "warn" ? "warn" : "info", evidence: `${f.why.split(".")[0]} (${f.file}:${f.line}).`, source: "source scan" });
  } else if (src.status === "fulfilled" && src.value?.notVerified) {
    rep.sources_ok.push("sourcify");
    flag(rep, { id: "sourcify", severity: "warn", evidence: "Source code not verified.", source: "sourcify" });
  }
}

async function solanaEnrich(address, rep) {
  rep.sources_ok.push("holders");
  try {
    const [largest, supplyResp] = await Promise.all([
      rpcCall.sol("getTokenLargestAccounts", [address, { commitment: "confirmed" }]),
      rpcCall.sol("getTokenSupply", [address]),
    ]);
    const supply = Number(supplyResp?.result?.value?.uiAmountString || 0);
    const accs = (largest?.result?.value || []).slice(0, 10);
    const top = accs.reduce((a, x) => a + Number(x.uiAmountString || 0), 0);
    if (supply && accs.length)
      flag(rep, { id: "holders", severity: top / supply > 0.8 ? "fail" : top / supply > 0.5 ? "warn" : "pass", evidence: `Top ${accs.length} hold ${((top / supply) * 100).toFixed(1)}% (pool included).`, source: "solana rpc" });
  } catch (e) {
    // huge supplies overflow the largest-accounts call; say so instead of doubtful
    const huge = /too many accounts/i.test(e.message || "");
    flag(rep, {
      id: "holders",
      severity: huge ? "info" : "unknown",
      evidence: huge ? "Holder table too large to page; concentration not measured." : `Holder read failed (${e.message}).`,
      source: "solana rpc",
    });
  }
}

export async function enrich(chain, address, rep) {
  try {
    if (chain === "solana") await solanaEnrich(address, rep);
    else await evmEnrich(address, rep);
  } catch (e) {
    flag(rep, { id: "holders", severity: "unknown", evidence: `Enrichment failed (${e.message}).`, source: "error" });
  }
  const answered = [...new Set(rep.flags.filter((f) => f.severity !== "unknown").map((f) => f.id))];
  rep.confidence = confidence([...new Set(rep.sources_ok)], answered);
  return seal(rep);
}

export async function check(chain, address) {
  // block key and dexscreener metadata are independent: fetch together
  const [block, pair] = await Promise.all([blockOf(chain, address), dexOne(chain, address).catch(() => null)]);
  const rep = emptyReport({ chain, address, block });
  rep.sources_ok = chain === "solana" ? ["mint_auth", "freeze_auth"] : ["honeypot"];

  if (pair?.pairCreatedAt) rep.age_seconds = Math.round((Date.now() - pair.pairCreatedAt) / 1000);
  rep.name = pair?.baseToken?.name || rep.name;
  rep.symbol = pair?.baseToken?.symbol || rep.symbol;

  try {
    if (chain === "solana") await solana(address, rep);
    else await evm(chain, address, rep);
  } catch (e) {
    flag(rep, { id: rep.sources_ok[0], severity: "unknown", evidence: `${rep.sources_ok[0]} did not answer (${e.message}).`, source: "source error" });
  }

  const answered = [...new Set(rep.flags.filter((f) => f.severity !== "unknown").map((f) => f.id))].filter((id) => FAIL_CLASS.includes(id));
  rep.confidence = confidence(rep.sources_ok, answered);
  rep.sources_pending = rep.sources_ok.filter((id) => !answered.includes(id));
  return seal(rep);
}
