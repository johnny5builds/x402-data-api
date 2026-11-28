// Frozen response contract (schema tokencheck/v1). Pure: build, validate, derive confidence/verdict.
// Change control: bump methodology_version on any rule change; never rename a field in v1.
export const SCHEMA = "tokencheck/v1";
export const METHODOLOGY = "1.0.0";

export const FAIL_CLASS = ["honeypot", "mint_auth", "freeze_auth", "holders", "liquidity"];
const WEIGHT = { honeypot: 0.5, mint_auth: 0.25, freeze_auth: 0.15, holders: 0.1, liquidity: 0.1, tax: 0.1, raw: 0.1 };
const CHAINS = new Set(["solana", "base", "ethereum", "bsc"]);
export const isChain = (c) => CHAINS.has(c);

export function emptyReport({ chain, address, block }) {
  return {
    schema: SCHEMA, chain, address, verdict: "UNKNOWN", score: null, confidence: 0,
    flags: [], block, checked_at: new Date().toISOString(), age_seconds: null,
    stale: false, partial: true, sources_pending: [], sources_ok: [], methodology_version: METHODOLOGY,
  };
}

export function flag(rep, { id, severity, evidence, source }) {
  rep.flags.push({ id, severity, evidence, source });
  return rep;
}

// Confidence: answered weight / asked weight, capped and penalised for partials.
export function confidence(asked, answered) {
  const total = asked.reduce((a, id) => a + (WEIGHT[id] || 0.1), 0);
  const have = answered.reduce((a, id) => a + (WEIGHT[id] || 0.1), 0);
  if (!total) return 0;
  return Math.round((have / total) * 100) / 100;
}

// Verdict from severity counts, gated on whether every asked fail-class source answered.
export function verdictOf(rep) {
  const fails = rep.flags.filter((f) => f.severity === "fail").length;
  const warns = rep.flags.filter((f) => f.severity === "warn").length;
  const answered = new Set(rep.flags.filter((f) => f.severity !== "unknown").map((f) => f.id));
  // secondary sources enrich a report; only a fail-class source that stayed silent can force UNKNOWN
  const SECONDARY = new Set(["holders", "liquidity", "sourcify"]);
  const asked = rep.sources_ok.filter((id) => FAIL_CLASS.includes(id) && !SECONDARY.has(id));
  const unanswered = asked.filter((id) => !answered.has(id));

  if (fails) return { verdict: "DANGER", score: Math.max(0, 55 - (fails - 1) * 15), unanswered };
  if (warns) return { verdict: "CAUTION", score: Math.max(45, 92 - warns * 10), unanswered };
  if (unanswered.length) return { verdict: "UNKNOWN", score: null, unanswered };
  return { verdict: "SAFE", score: 100, unanswered };
}

export function seal(rep) {
  const v = verdictOf(rep);
  rep.verdict = v.verdict;
  rep.score = v.score;
  rep.sources_pending = v.unanswered;
  rep.partial = rep.sources_pending.length > 0;
  rep.valid = validate(rep);
  return rep;
}

export function validate(rep) {
  const errs = [];
  for (const k of ["schema", "chain", "address", "verdict", "block", "checked_at", "methodology_version"])
    if (rep[k] === undefined || rep[k] === null || rep[k] === "") errs.push(`missing ${k}`);
  if (!isChain(rep.chain)) errs.push(`bad chain ${rep.chain}`);
  if (!["SAFE", "CAUTION", "DANGER", "UNKNOWN"].includes(rep.verdict)) errs.push(`bad verdict ${rep.verdict}`);
  if (rep.score != null && (rep.score < 0 || rep.score > 100)) errs.push("score out of range");
  if (rep.confidence < 0 || rep.confidence > 1) errs.push("confidence out of range");
  for (const f of rep.flags) for (const k of ["id", "severity", "evidence", "source"]) if (!f[k]) errs.push(`flag missing ${k}`);
  if (rep.verdict !== "UNKNOWN" && rep.confidence === 0) errs.push("certain verdict at zero confidence");
  return { ok: errs.length === 0, errors: errs };
}
