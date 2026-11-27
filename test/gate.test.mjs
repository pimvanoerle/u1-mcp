import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.U1_APPROVAL_DIR = mkdtempSync(join(tmpdir(), "u1-appr-"));
const a = await import("../build/approvals.js");

test("unapproved code cannot start", () => {
  const r = a.createRequest("x.gcode", "t");
  assert.equal(a.consume(r.code, "x.gcode").ok, false);
});

test("approval is bound to the filename", () => {
  const r = a.createRequest("x.gcode", "t");
  a.approve(r.code);
  assert.equal(a.consume(r.code, "y.gcode").ok, false);
});

test("approval is single use", () => {
  const r = a.createRequest("x.gcode", "t");
  a.approve(r.code);
  assert.equal(a.consume(r.code, "x.gcode").ok, true);
  assert.equal(a.consume(r.code, "x.gcode").ok, false);
});

test("garbage codes are rejected", () => {
  assert.equal(a.consume("../../etc/passwd", "x.gcode").ok, false);
});
