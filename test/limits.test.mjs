import { test } from "node:test";
import assert from "node:assert/strict";
import { makeBudget } from "../limits.mjs";

test("allowance is spent and then refused with a retry hint", () => {
  let t = 1000;
  const b = makeBudget({ perMinute: 2, perDay: 99, perIpPerMinute: 99, now: () => t });
  assert.equal(b.take("1.1.1.1").ok, true);
  assert.equal(b.take("1.1.1.1").ok, true);
  const no = b.take("1.1.1.1");
  assert.equal(no.ok, false);
  assert.equal(no.reason, "minute budget");
  assert.ok(no.retry_after > 0 && no.retry_after <= 60);
  t += 61_000;
  assert.equal(b.take("1.1.1.1").ok, true);
});

test("one client cannot eat the shared budget", () => {
  const b = makeBudget({ perMinute: 99, perDay: 99, perIpPerMinute: 2, now: () => 1000 });
  b.take("a"); b.take("a");
  const no = b.take("a");
  assert.equal(no.ok, false);
  assert.equal(no.reason, "per-client budget");
  assert.equal(b.take("b").ok, true);
});

test("the daily cap wins over everything", () => {
  const b = makeBudget({ perMinute: 99, perDay: 2, perIpPerMinute: 99, now: () => 1000 });
  b.take("a"); b.take("b");
  const no = b.take("c");
  assert.equal(no.ok, false);
  assert.equal(no.reason, "daily budget");
  assert.ok(no.retry_after > 60);
});

test("usage reports what a caller can see in /health", () => {
  const b = makeBudget({ perMinute: 5, perDay: 10, perIpPerMinute: 5, now: () => 1000 });
  b.take("a");
  const u = b.used();
  assert.equal(u.minute, 1);
  assert.equal(u.minuteCap, 5);
});
