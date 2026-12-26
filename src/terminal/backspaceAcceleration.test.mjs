import assert from "node:assert/strict";
import test from "node:test";
import { BackspaceAcceleration } from "./backspaceAcceleration.ts";

const key = (changes = {}) => ({
  type: "keydown", key: "Backspace", repeat: false, isComposing: false,
  keyCode: 8, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...changes,
});

test("only continuous system repeats accelerate at the two thresholds", () => {
  const held = new BackspaceAcceleration();
  assert.equal(held.count(key(), true, 0), 1);
  for (const [time, expected] of [[999, 1], [1000, 3], [1999, 3], [2000, 10], [60000, 10]]) {
    assert.equal(held.count(key({ repeat: true }), true, time), expected);
  }
  assert.equal(held.count(key(), true, 60001), 1);
  assert.equal(held.count(key({ repeat: true }), true, 60002), 1);
});

test("release, other input, IME and modified keys restart the hold", () => {
  for (const event of [
    key({ type: "keyup" }), key({ key: "a" }), key({ isComposing: true }),
    key({ keyCode: 229 }), ...["altKey", "ctrlKey", "metaKey", "shiftKey"].map(name => key({ [name]: true })),
  ]) {
    const held = new BackspaceAcceleration();
    held.count(key(), true, 0);
    assert.equal(held.count(event, true, 2500), 1);
    assert.equal(held.count(key({ repeat: true }), true, 2501), 1);
  }
});

test("alternate buffer and focus reset never inherit elapsed hold time", () => {
  const held = new BackspaceAcceleration();
  held.count(key(), true, 0);
  assert.equal(held.count(key({ repeat: true }), false, 2500), 1);
  assert.equal(held.count(key({ repeat: true }), true, 2600), 1);
  held.reset();
  assert.equal(held.count(key({ repeat: true }), true, 6000), 1);
});
