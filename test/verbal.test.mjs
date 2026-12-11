import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const base = mkdtempSync(join(tmpdir(), "u1-verbal-"));
process.env.U1_VERBAL_AUDIT_DIR = join(base, "audit");
process.env.U1_VERBAL_MAX_MINUTES = "60";
const v = await import("../build/verbal.js");

const H = "b".repeat(64);
const frame = Buffer.from("jpegbytes");

test("disabled unless U1_APPROVAL=verbal", () => {
  delete process.env.U1_APPROVAL;
  assert.equal(v.verbalEnabled(), false);
  process.env.U1_APPROVAL = "verbal";
  assert.equal(v.verbalEnabled(), true);
});

test("refuses a stale camera frame", () => {
  assert.throws(() => v.issue("a.gcode", H, 10, 30, frame, 120), /did not refresh/);
});

test("refuses long prints and unknown durations", () => {
  assert.throws(() => v.issue("a.gcode", H, 10, 120, frame, 2), /over the 60 min limit/);
  assert.throws(() => v.issue("a.gcode", H, 10, null, frame, 2), /signed gate/);
});

test("happy path: single use, audit log written", () => {
  const { token } = v.issue("a.gcode", H, 10, 38, frame, 2);
  assert.equal(v.consumeVerbal(token, "a.gcode", H, 10, "yes go").ok, true);
  assert.equal(v.consumeVerbal(token, "a.gcode", H, 10, "yes go").ok, false);
  const log = readFileSync(join(process.env.U1_VERBAL_AUDIT_DIR, "audit.jsonl"), "utf8");
  assert.match(log, /yes go/);
  assert.ok(existsSync(JSON.parse(log.trim().split("\n")[0]).frame));
});

test("wrong file, changed file and empty quote are refused", () => {
  const { token } = v.issue("a.gcode", H, 10, 38, frame, 2);
  assert.equal(v.consumeVerbal(token, "b.gcode", H, 10, "go").ok, false);
  assert.equal(v.consumeVerbal(token, "a.gcode", "c".repeat(64), 10, "go").ok, false);
  assert.equal(v.consumeVerbal(token, "a.gcode", H, 10, " ").ok, false);
  assert.equal(v.consumeVerbal(token, "a.gcode", H, 10, "go").ok, true);
});
