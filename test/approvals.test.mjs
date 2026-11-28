import { test } from "node:test";
import assert from "node:assert/strict";
import { pad, allowanceCall, revokeCalldata } from "../approvals.mjs";

const W = "0xe69c7ECf92E14307CCaA36cCC55C906eD4009D79";
const T = "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359";

test("pad left-aligns an address into a 32-byte word", () => {
  const p = pad(W);
  assert.equal(p.length, 66);
  assert.ok(p.endsWith(W.toLowerCase().replace("0x", "")));
});

test("allowance call carries the selector and both padded args", () => {
  const c = allowanceCall(T, W, "0x000000000022d473030f116ddee9f6b43ac78ba3");
  assert.equal(c.to, T);
  assert.ok(c.data.startsWith("0xdd62ed3e"));
  assert.equal(c.data.length, 10 + 64 + 64);
});

test("revoke calldata is approve(spender, 0) on the token", () => {
  const r = revokeCalldata(T, "0x000000000022d473030f116ddee9f6b43ac78ba3");
  assert.equal(r.to, T);
  assert.ok(r.data.startsWith("0x095ea7b3"));
  assert.equal(r.data.slice(74), "0".repeat(64));
});
