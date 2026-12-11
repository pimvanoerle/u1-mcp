// Optional "verbal approval" start path (opt-in: U1_APPROVAL=verbal).
//
// Weaker than the signed gate in approvals.ts, on purpose: it trusts the chat
// channel between the human and the agent instead of a passphrase. It exists
// for short, attended prints where the human's real concern is "is the bed
// empty?", which a camera frame answers better than a code does.
//
// Two steps: u1_request_verbal captures a fresh bed frame and returns it with a
// token; the agent shows the frame to the human; after the human says go,
// u1_start_verbal starts the print, quoting their words. Tokens live in memory
// only, are single use, bound to the file content, and expire in 5 minutes.
// Every start is appended to an audit log with the frame that was shown.
//
// It is NOT enabled for voice terminals: set the env var only in the MCP
// config of sessions where the chat channel is the human's authenticated account.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

export const verbalEnabled = () => process.env.U1_APPROVAL === "verbal";
export const maxMinutes = () => Number(process.env.U1_VERBAL_MAX_MINUTES ?? 60);
const TOKEN_TTL_MS = 5 * 60 * 1000;
const MAX_FRAME_AGE_S = 30;
const AUDIT_DIR = process.env.U1_VERBAL_AUDIT_DIR ?? join(homedir(), ".u1-mcp", "verbal-audit");

interface Pending {
  filename: string;
  sha256: string;
  size: number;
  createdAt: number;
  frameFile: string;
  estMinutes: number;
}
const pending = new Map<string, Pending>();

export function issue(
  filename: string,
  sha256: string,
  size: number,
  estMinutes: number | null,
  frame: Buffer,
  frameAgeSeconds: number,
): { token: string } {
  if (frameAgeSeconds > MAX_FRAME_AGE_S) throw new Error(`camera frame is ${frameAgeSeconds}s old (max ${MAX_FRAME_AGE_S}): the camera did not refresh, so the bed cannot be checked`);
  if (estMinutes === null) throw new Error("could not read the estimated print time from the G-code, so the length limit cannot be checked: use the signed gate");
  if (estMinutes > maxMinutes()) throw new Error(`print is ~${Math.round(estMinutes)} min, over the ${maxMinutes()} min limit for verbal approval: use the signed gate (u1_request_start)`);
  mkdirSync(AUDIT_DIR, { recursive: true, mode: 0o700 });
  const token = randomBytes(4).toString("hex");
  const frameFile = join(AUDIT_DIR, `${new Date().toISOString().replace(/[:.]/g, "-")}_${token}.jpg`);
  writeFileSync(frameFile, frame, { mode: 0o600 });
  pending.set(token, { filename, sha256, size, createdAt: Date.now(), frameFile, estMinutes });
  return { token };
}

export function consumeVerbal(
  token: string,
  filename: string,
  sha256: string,
  size: number,
  quote: string,
): { ok: true } | { ok: false; reason: string } {
  const p = pending.get(token);
  if (!p) return { ok: false, reason: "unknown or already used token: call u1_request_verbal again" };
  if (Date.now() - p.createdAt > TOKEN_TTL_MS) {
    pending.delete(token);
    return { ok: false, reason: "token expired (5 min): request again so the bed frame is fresh" };
  }
  if (p.filename !== filename) return { ok: false, reason: "token was issued for a different file" };
  if (p.sha256 !== sha256 || p.size !== size) return { ok: false, reason: "the file on the printer changed since the request: request again" };
  if (quote.trim().length < 2) return { ok: false, reason: "quote the human's actual approval words" };
  pending.delete(token);
  mkdirSync(AUDIT_DIR, { recursive: true, mode: 0o700 });
  appendFileSync(
    join(AUDIT_DIR, "audit.jsonl"),
    JSON.stringify({ at: new Date().toISOString(), filename, sha256, estMinutes: p.estMinutes, quote, frame: p.frameFile }) + "\n",
    { mode: 0o600 },
  );
  return { ok: true };
}
