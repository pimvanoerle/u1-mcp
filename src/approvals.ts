// Out-of-band start gate.
//
// The model can ask for a print (request_start) and gets a short code back.
// Only a human running `u1-approve <code>` in a terminal (a separate process,
// not an MCP tool) turns that request into an approval. Approvals are single
// use, expire quickly, and are bound to one filename.
import { mkdirSync, readFileSync, writeFileSync, existsSync, unlinkSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomInt } from "node:crypto";

export const APPROVAL_DIR = process.env.U1_APPROVAL_DIR ?? join(homedir(), ".u1-mcp", "approvals");
const TTL_MS = 10 * 60 * 1000;

export interface Request {
  code: string;
  filename: string;
  note: string;
  createdAt: number;
  approvedAt?: number;
}

const path = (code: string) => join(APPROVAL_DIR, `${code}.json`);

export function createRequest(filename: string, note: string): Request {
  mkdirSync(APPROVAL_DIR, { recursive: true, mode: 0o700 });
  const code = String(randomInt(100000, 999999));
  const req: Request = { code, filename, note, createdAt: Date.now() };
  writeFileSync(path(code), JSON.stringify(req), { mode: 0o600 });
  return req;
}

export function readRequest(code: string): Request | null {
  if (!/^\d{6}$/.test(code) || !existsSync(path(code))) return null;
  return JSON.parse(readFileSync(path(code), "utf8")) as Request;
}

export function listPending(): Request[] {
  if (!existsSync(APPROVAL_DIR)) return [];
  return readdirSync(APPROVAL_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => readRequest(f.slice(0, -5)))
    .filter((r): r is Request => !!r && !r.approvedAt && Date.now() - r.createdAt < TTL_MS);
}

/** Called by the human CLI only. */
export function approve(code: string): Request | null {
  const req = readRequest(code);
  if (!req || Date.now() - req.createdAt > TTL_MS) return null;
  req.approvedAt = Date.now();
  writeFileSync(path(code), JSON.stringify(req), { mode: 0o600 });
  return req;
}

/** Called by the server at start time. Consumes the approval (single use). */
export function consume(code: string, filename: string): { ok: true } | { ok: false; reason: string } {
  const req = readRequest(code);
  if (!req) return { ok: false, reason: "unknown code" };
  if (req.filename !== filename) return { ok: false, reason: "code was issued for a different file" };
  if (!req.approvedAt) return { ok: false, reason: "not approved yet: Pim must run `u1-approve " + code + "`" };
  if (Date.now() - req.approvedAt > TTL_MS) return { ok: false, reason: "approval expired, request again" };
  unlinkSync(path(code));
  return { ok: true };
}
