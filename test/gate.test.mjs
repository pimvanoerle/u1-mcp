import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const base = mkdtempSync(join(tmpdir(), "u1-gate-"));
process.env.U1_APPROVAL_DIR = join(base, "approvals");
process.env.U1_KEY_DIR = join(base, "keys");
const a = await import("../build/approvals.js");

const PASS = "correct horse battery staple";
const H = "a".repeat(64);
const approveFile = (code) => join(process.env.U1_APPROVAL_DIR, `${code}.json`);

test("nothing starts before the key is set up", () => {
  const r = a.createRequest("x.gcode", "t", H, 100);
  const c = a.consume(r.code, "x.gcode", H, 100);
  assert.equal(c.ok, false);
  assert.match(c.reason, /--setup/);
});

test("setup rejects a short passphrase and works with a good one", () => {
  assert.throws(() => a.setupKeys("short", 2 ** 10), /at least/);
  a.setupKeys(PASS, 2 ** 10);
  assert.equal(a.keysConfigured(), true);
  assert.throws(() => a.setupKeys(PASS, 2 ** 10), /already exist/);
});

test("unapproved code cannot start", () => {
  const r = a.createRequest("x.gcode", "t", H, 100);
  assert.equal(a.consume(r.code, "x.gcode", H, 100).ok, false);
});

test("a hand-written approval (no signature) does not start", () => {
  const r = a.createRequest("x.gcode", "t", H, 100);
  const f = approveFile(r.code);
  const j = JSON.parse(readFileSync(f, "utf8"));
  j.approvedAt = Date.now();
  writeFileSync(f, JSON.stringify(j));
  assert.equal(a.consume(r.code, "x.gcode", H, 100).ok, false);
});

test("a forged signature does not start", () => {
  const r = a.createRequest("x.gcode", "t", H, 100);
  const f = approveFile(r.code);
  const j = JSON.parse(readFileSync(f, "utf8"));
  j.approvedAt = Date.now();
  j.sig = Buffer.alloc(64, 1).toString("base64");
  writeFileSync(f, JSON.stringify(j));
  const c = a.consume(r.code, "x.gcode", H, 100);
  assert.equal(c.ok, false);
  assert.match(c.reason, /signature/);
});

test("wrong passphrase cannot approve", () => {
  const r = a.createRequest("x.gcode", "t", H, 100);
  assert.throws(() => a.approve(r.code, "not the right passphrase"), /wrong passphrase/);
});

test("approval is bound to the filename", () => {
  const r = a.createRequest("x.gcode", "t", H, 100);
  a.approve(r.code, PASS);
  assert.equal(a.consume(r.code, "y.gcode", H, 100).ok, false);
});

test("approval is bound to the file content (same name, different file)", () => {
  const r = a.createRequest("x.gcode", "t", H, 100);
  a.approve(r.code, PASS);
  const swapped = a.consume(r.code, "x.gcode", "b".repeat(64), 100);
  assert.equal(swapped.ok, false);
  assert.match(swapped.reason, /changed/);
  assert.equal(a.consume(r.code, "x.gcode", H, 101).ok, false);
  // the failed attempts did not burn the approval
  assert.equal(a.consume(r.code, "x.gcode", H, 100).ok, true);
});

test("editing the approved record (swap the hash) invalidates the signature", () => {
  const r = a.createRequest("x.gcode", "t", H, 100);
  a.approve(r.code, PASS);
  const f = approveFile(r.code);
  const j = JSON.parse(readFileSync(f, "utf8"));
  j.sha256 = "c".repeat(64);
  writeFileSync(f, JSON.stringify(j));
  assert.equal(a.consume(r.code, "x.gcode", "c".repeat(64), 100).ok, false);
});

test("approval is single use", () => {
  const r = a.createRequest("x.gcode", "t", H, 100);
  a.approve(r.code, PASS);
  assert.equal(a.consume(r.code, "x.gcode", H, 100).ok, true);
  assert.equal(existsSync(approveFile(r.code)), false);
  assert.equal(a.consume(r.code, "x.gcode", H, 100).ok, false);
});

test("an approved request cannot be re-approved", () => {
  const r = a.createRequest("x.gcode", "t", H, 100);
  assert.ok(a.approve(r.code, PASS));
  assert.equal(a.approve(r.code, PASS), null);
});

test("garbage codes are rejected", () => {
  assert.equal(a.consume("../../etc/passwd", "x.gcode", H, 100).ok, false);
});
