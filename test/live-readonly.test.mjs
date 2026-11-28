// Read-only check against a real U1. Skipped unless U1_LIVE=1.
import test from "node:test";
import assert from "node:assert/strict";

const live = process.env.U1_LIVE === "1";
const m = live ? await import("../build/moonraker.js") : null;

test("status", { skip: !live }, async () => {
  const s = await m.status();
  assert.ok(s.print_stats.state);
  assert.ok(s.heater_bed);
});

test("camera snapshot is a jpeg", { skip: !live }, async () => {
  const { bytes, ageSeconds } = await m.cameraSnapshot();
  assert.equal(bytes[0], 0xff);
  assert.equal(bytes[1], 0xd8);
  assert.ok(ageSeconds >= 0 && ageSeconds < 30, `frame is stale: ${ageSeconds}s old`);
});
