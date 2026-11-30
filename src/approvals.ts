// Out-of-band start gate.
//
// The model can ask for a print (request_start) and gets a short code back.
// Only a human running `u1-approve <code>` in a real terminal (a separate process,
// not an MCP tool) turns that request into an approval. Approvals are single
// use, expire quickly, are bound to the exact file content (SHA-256 and size,
// not just the name), and are SIGNED with a key only the human can unlock.
//
// Why a signature: the agent usually runs as the same OS user as the human, so
// any file it can read it can also write. A plain "approved: true" in a JSON file
// is therefore forgeable. Here the private key is encrypted with a passphrase the
// human types at the approver CLI; the server only holds the public key and
// verifies. Writing approvedAt into the JSON by hand gets you nothing.
import { mkdirSync, readFileSync, writeFileSync, existsSync, unlinkSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  randomInt,
  randomBytes,
  scryptSync,
  createCipheriv,
  createDecipheriv,
  generateKeyPairSync,
  createPrivateKey,
  createPublicKey,
  sign,
  verify,
} from "node:crypto";

const HOME_DIR = process.env.U1_HOME ?? join(homedir(), ".u1-mcp");
export const APPROVAL_DIR = process.env.U1_APPROVAL_DIR ?? join(HOME_DIR, "approvals");
export const KEY_DIR = process.env.U1_KEY_DIR ?? HOME_DIR;
const PRIV_PATH = join(KEY_DIR, "approver-key.json");
const PUB_PATH = join(KEY_DIR, "approver.pub");
const TTL_MS = 10 * 60 * 1000;
const MIN_PASSPHRASE = 12;
const SCRYPT_N = 2 ** 17;

export interface Request {
  code: string;
  filename: string;
  sha256: string;
  size: number;
  note: string;
  createdAt: number;
  approvedAt?: number;
  sig?: string; // base64 Ed25519 signature over signedPayload()
}

const path = (code: string) => join(APPROVAL_DIR, `${code}.json`);

const signedPayload = (r: Pick<Request, "code" | "filename" | "sha256" | "size" | "approvedAt">) =>
  Buffer.from(JSON.stringify(["u1-approval-v2", r.code, r.filename, r.sha256, r.size, r.approvedAt]));

export const keysConfigured = () => existsSync(PRIV_PATH) && existsSync(PUB_PATH);

/** One-time setup, run by the human: makes the approval key pair, private half encrypted. */
export function setupKeys(passphrase: string, N: number = SCRYPT_N): void {
  if (passphrase.length < MIN_PASSPHRASE) throw new Error(`passphrase must be at least ${MIN_PASSPHRASE} characters`);
  if (existsSync(PRIV_PATH)) throw new Error(`keys already exist in ${KEY_DIR}; delete them first to rotate`);
  mkdirSync(KEY_DIR, { recursive: true, mode: 0o700 });
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = scryptSync(passphrase, salt, 32, { N, r: 8, p: 1, maxmem: 512 * 1024 * 1024 });
  const c = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(privateKey.export({ type: "pkcs8", format: "der" })), c.final()]);
  const blob = {
    v: 1,
    N,
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    tag: c.getAuthTag().toString("base64"),
    ct: ct.toString("base64"),
  };
  writeFileSync(PRIV_PATH, JSON.stringify(blob), { mode: 0o600 });
  writeFileSync(PUB_PATH, publicKey.export({ type: "spki", format: "pem" }) as string, { mode: 0o644 });
}

function unlockPrivateKey(passphrase: string) {
  if (!existsSync(PRIV_PATH)) throw new Error("no approval key yet: run `u1-approve --setup` first");
  const b = JSON.parse(readFileSync(PRIV_PATH, "utf8"));
  const key = scryptSync(passphrase, Buffer.from(b.salt, "base64"), 32, { N: b.N, r: 8, p: 1, maxmem: 512 * 1024 * 1024 });
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(b.iv, "base64"));
  d.setAuthTag(Buffer.from(b.tag, "base64"));
  try {
    const der = Buffer.concat([d.update(Buffer.from(b.ct, "base64")), d.final()]);
    return createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  } catch {
    throw new Error("wrong passphrase");
  }
}

export function createRequest(filename: string, note: string, sha256: string, size: number): Request {
  mkdirSync(APPROVAL_DIR, { recursive: true, mode: 0o700 });
  const code = String(randomInt(100000, 999999));
  const req: Request = { code, filename, sha256, size, note, createdAt: Date.now() };
  writeFileSync(path(code), JSON.stringify(req), { mode: 0o600 });
  return req;
}

export function readRequest(code: string): Request | null {
  if (!/^\d{6}$/.test(code) || !existsSync(path(code))) return null;
  try {
    return JSON.parse(readFileSync(path(code), "utf8")) as Request;
  } catch {
    return null;
  }
}

export function listPending(): Request[] {
  if (!existsSync(APPROVAL_DIR)) return [];
  return readdirSync(APPROVAL_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => readRequest(f.slice(0, -5)))
    .filter((r): r is Request => !!r && !r.approvedAt && Date.now() - r.createdAt < TTL_MS);
}

/** Called by the human CLI only, with the passphrase typed at a terminal. */
export function approve(code: string, passphrase: string): Request | null {
  const req = readRequest(code);
  if (!req || req.approvedAt || Date.now() - req.createdAt > TTL_MS) return null;
  const priv = unlockPrivateKey(passphrase);
  req.approvedAt = Date.now();
  req.sig = sign(null, signedPayload(req), priv).toString("base64");
  writeFileSync(path(code), JSON.stringify(req), { mode: 0o600 });
  return req;
}

/**
 * Called by the server at start time. `sha256` and `size` are of the file as it is
 * on the printer right now. Consumes the approval (single use) only on success.
 */
export function consume(
  code: string,
  filename: string,
  sha256: string,
  size: number,
): { ok: true } | { ok: false; reason: string } {
  const req = readRequest(code);
  if (!req) return { ok: false, reason: "unknown code" };
  if (!keysConfigured()) return { ok: false, reason: "approval key not set up: Pim must run `u1-approve --setup` once" };
  if (!req.approvedAt || !req.sig) return { ok: false, reason: "not approved yet: Pim must run `u1-approve " + code + "`" };
  let valid = false;
  try {
    valid = verify(null, signedPayload(req), createPublicKey(readFileSync(PUB_PATH)), Buffer.from(req.sig, "base64"));
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: "approval signature is not valid" };
  if (req.filename !== filename) return { ok: false, reason: "code was issued for a different file" };
  if (req.sha256 !== sha256 || req.size !== size)
    return { ok: false, reason: "the file on the printer changed since it was approved: request again" };
  if (Date.now() - req.approvedAt > TTL_MS) return { ok: false, reason: "approval expired, request again" };
  unlinkSync(path(code));
  return { ok: true };
}
