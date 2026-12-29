import assert from "node:assert/strict";
import { test } from "node:test";
import { redact } from "../runtime/redact.mjs";

test("personal data in free text is removed", () => {
  for (const [text, expected] of [
    ["Call 121212-1212 today", "Call [identity number] today"],
    ["191212121212", "[identity number]"],
    ["Email anna@example.com.", "Email [email]"],
    ["Reach me at 070-123 45 67", "Reach me at [phone]"],
    ["+46 70 123 45 67", "[phone]"],
  ]) assert.equal(redact(text), expected);
});

test("ordinary text and other numbers are left alone", () => {
  for (const text of ["Broken lamp <b>", "Order 1212121213", "2026-12-28 at 10:30", "Room 12, floor 3", "7 @ 20 each"]) {
    assert.equal(redact(text), text);
  }
});

test("long text does not take long", () => {
  const start = performance.now();
  for (const part of ["a", "0", "0 ", "a@", "1"]) redact(part.repeat(10_000));
  assert.ok(performance.now() - start < 500);
});
