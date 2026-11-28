import { test } from "node:test";
import assert from "node:assert/strict";
import { decode, explain } from "../decode.mjs";

const APPROVE_DRAINER =
  "0x095ea7b3" +
  "0000000000000000000000007a250d5630b4cf539739df2c5dacb4c659f2488d" +
  "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";

test("rejects non-hex and short data", () => {
  assert.equal(decode("hello").ok, false);
  assert.equal(decode("0x1234").ok, false);
});

test("rejects a partial trailing word", () => {
  const r = decode("0x095ea7b3" + "00".repeat(31));
  assert.equal(r.ok, false);
});

test("splits selector from whole words", () => {
  const r = decode(APPROVE_DRAINER);
  assert.equal(r.ok, true);
  assert.equal(r.selector, "0x095ea7b3");
  assert.equal(r.words.length, 2);
});

test("decodes an unlimited approve into a readable intent", async () => {
  const out = await explain(APPROVE_DRAINER);
  // registry may be unreachable in CI: only assert shape when it answered
  if (out.signature) {
    assert.equal(out.signature, "approve(address,uint256)");
    assert.match(out.intent, /unlimited/);
    assert.equal(out.args[1].unlimited, true);
  }
  assert.equal(out.selector, "0x095ea7b3");
});

test("unknown selector is a clean answer, not a throw", async () => {
  const out = await explain("0xdeadbeef" + "00".repeat(32));
  assert.ok(out.matches === 0 || out.unknown_selector === true || typeof out.signature === "string");
});
