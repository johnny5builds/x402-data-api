import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyReport, flag, seal, confidence, validate, isChain, SCHEMA, METHODOLOGY } from "../contract.mjs";
import * as cache from "../cache.mjs";

const base = (over = {}) => Object.assign(emptyReport({ chain: "base", address: "0xabc", block: 100 }), over);

test("SAFE only when every asked source answered and nothing fired", () => {
  const r = base({ sources_ok: ["honeypot"] });
  flag(r, { id: "honeypot", severity: "pass", evidence: "sim ok", source: "t" });
  const sealed = seal(r);
  assert.equal(sealed.verdict, "SAFE");
  assert.equal(sealed.partial, false);
});

test("an unanswered asked source forces UNKNOWN, not SAFE", () => {
  const r = base({ sources_ok: ["honeypot", "mint_auth"] });
  flag(r, { id: "honeypot", severity: "pass", evidence: "sim ok", source: "t" });
  const sealed = seal(r);
  assert.equal(sealed.verdict, "UNKNOWN");
  assert.equal(sealed.score, null);
  assert.deepEqual(sealed.sources_pending, ["mint_auth"]);
});

test("an unknown flag does not count as an answer", () => {
  const r = base({ sources_ok: ["honeypot"] });
  flag(r, { id: "honeypot", severity: "unknown", evidence: "source 404", source: "source error" });
  const sealed = seal(r);
  assert.equal(sealed.verdict, "UNKNOWN");
  assert.deepEqual(sealed.sources_pending, ["honeypot"]);
});

test("a fail outranks missing sources", () => {
  const r = base({ sources_ok: ["honeypot", "mint_auth"] });
  flag(r, { id: "honeypot", severity: "pass", evidence: "sim ok", source: "t" });
  flag(r, { id: "mint_auth", severity: "fail", evidence: "mintable", source: "t" });
  assert.equal(seal(r).verdict, "DANGER");
});

test("warnings give CAUTION and never a perfect score", () => {
  const r = base({ sources_ok: ["honeypot"] });
  flag(r, { id: "honeypot", severity: "pass", evidence: "sim ok", source: "t" });
  flag(r, { id: "tax", severity: "warn", evidence: "12% sell", source: "t" });
  const sealed = seal(r);
  assert.equal(sealed.verdict, "CAUTION");
  assert.ok(sealed.score < 100);
});

test("confidence is weighted coverage, monotonic and bounded", () => {
  assert.equal(confidence(["honeypot"], []), 0);
  assert.equal(confidence(["honeypot"], ["honeypot"]), 1);
  const half = confidence(["honeypot", "liquidity"], ["honeypot"]);
  assert.ok(half > 0 && half < 1);
});

test("validation catches what would break a consumer", () => {
  const good = base({ sources_ok: ["honeypot"], confidence: 1, verdict: "SAFE", score: 90 });
  assert.equal(validate(good).ok, true);
  assert.equal(validate(base({ chain: "dogechain" })).ok, false);
  assert.equal(validate(base({ verdict: "SAFE", confidence: 0 })).ok, false);
  assert.equal(validate(base({ score: 140 })).ok, false);
});

test("schema identity is frozen", () => {
  assert.equal(SCHEMA, "tokencheck/v1");
  assert.equal(METHODOLOGY, "1.0.0");
  assert.equal(isChain("solana") && isChain("base"), true);
});

test("cache serves fresh inside TTL and marks stale outside it", () => {
  cache.clear();
  const rep = { verdict: "SAFE" };
  cache.put("base", "0xAbC", 100, rep, 60, { now: 1000 });
  assert.equal(cache.get("base", "0xabc", 100, { now: 20_000 }).fresh, true);
  const old = cache.get("base", "0xabc", 100, { now: 1000 + 61_000 });
  assert.equal(old.fresh, false);
  assert.equal(old.report.stale, true);
});

test("a new block is a different entry", () => {
  cache.clear();
  cache.put("base", "0xabc", 100, { verdict: "SAFE" }, 3600, { now: 1 });
  assert.equal(cache.get("base", "0xabc", 101, { now: 2 }), null);
});

test("young tokens get a shorter TTL than old ones", () => {
  assert.ok(cache.ttlFor(60) < cache.ttlFor(4000));
  assert.ok(cache.ttlFor(4000) < cache.ttlFor(86400 * 3));
});
