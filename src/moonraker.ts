import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const U1_HOST = process.env.U1_HOST ?? "";
if (!U1_HOST) throw new Error("Set U1_HOST to your U1's IP or hostname, e.g. U1_HOST=192.168.1.50");
const BASE = `http://${U1_HOST}`;

// macOS Local Network privacy can block Node's fetch in background (launchd) sessions
// while /usr/bin/curl still works. If fetch fails at the network level, retry via curl.
// Set U1_TRANSPORT=curl to force curl, or U1_TRANSPORT=fetch to disable the fallback.
const TRANSPORT = process.env.U1_TRANSPORT ?? "auto";

function curl(args: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(
      "curl",
      ["-sS", "--max-time", "15", "-w", "\n%{http_code}", ...args],
      { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 },
      (err, stdout, stderr) => (err ? reject(new Error(`curl: ${stderr.toString().trim() || err.message}`)) : resolve(stdout)),
    );
  });
}

type Raw = { status: number; body: Buffer };

async function curlRaw(method: string, path: string, form?: { filename: string; data: Uint8Array }): Promise<Raw> {
  let dir: string | undefined;
  try {
    const args = ["-X", method, BASE + path];
    if (form) {
      dir = await mkdtemp(join(tmpdir(), "u1-"));
      const file = join(dir, "upload.bin");
      await writeFile(file, form.data);
      // Quote the filename so characters like ; or , in it cannot break the -F syntax.
      const safe = form.filename.replace(/["\\]/g, "_");
      args.push("-F", "root=gcodes", "-F", `file=@${file};filename="${safe}"`);
    }
    const out = await curl(args);
    const nl = out.lastIndexOf(0x0a);
    return { status: Number(out.subarray(nl + 1).toString()), body: out.subarray(0, nl) };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}

async function fetchRaw(method: string, path: string, form?: { filename: string; data: Uint8Array }): Promise<Raw> {
  let body: FormData | undefined;
  if (form) {
    body = new FormData();
    body.set("root", "gcodes");
    body.set("file", new Blob([new Uint8Array(form.data)]), form.filename);
  }
  const res = await fetch(BASE + path, { method, body, signal: AbortSignal.timeout(15000) });
  return { status: res.status, body: Buffer.from(await res.arrayBuffer()) };
}

async function raw(method: string, path: string, form?: { filename: string; data: Uint8Array }): Promise<Raw> {
  if (TRANSPORT === "curl") return curlRaw(method, path, form);
  if (TRANSPORT === "fetch") return fetchRaw(method, path, form);
  try {
    return await fetchRaw(method, path, form);
  } catch (e: any) {
    // Only fall back on network-level failures (fetch throws before any HTTP response).
    if (e?.name === "TimeoutError" || e?.name === "AbortError") throw e;
    return curlRaw(method, path, form);
  }
}

async function req(method: string, path: string, form?: { filename: string; data: Uint8Array }): Promise<any> {
  const { status, body } = await raw(method, path, form);
  const text = body.toString();
  if (status < 200 || status >= 300) throw new Error(`${method} ${path} -> HTTP ${status}: ${text.slice(0, 300)}`);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export const get = (p: string) => req("GET", p);
export const post = (p: string) => req("POST", p);

export async function status(): Promise<any> {
  const q =
    "print_stats&display_status&virtual_sdcard&heater_bed&extruder&extruder1&extruder2&extruder3&toolhead";
  const r = await get(`/printer/objects/query?${q}`);
  return r.result.status;
}

export async function listGcodes(): Promise<any> {
  return (await get("/server/files/list?root=gcodes")).result;
}

/** SHA-256 and size of a stored G-code file, as it is on the printer right now. */
export async function gcodeFingerprint(file: string): Promise<{ sha256: string; size: number }> {
  const url = "/server/files/gcodes/" + file.split("/").map(encodeURIComponent).join("/");
  const { status: code, body } = await raw("GET", url);
  if (code !== 200) throw new Error(`could not read ${file} from the U1 (HTTP ${code})`);
  return { sha256: createHash("sha256").update(body).digest("hex"), size: body.length };
}

/** Slicer's estimated print time in minutes, read from the stored G-code comments; null if absent. */
export async function gcodeEstimateMinutes(file: string): Promise<number | null> {
  const url = "/server/files/gcodes/" + file.split("/").map(encodeURIComponent).join("/");
  const { status: code, body } = await raw("GET", url);
  if (code !== 200) throw new Error(`could not read ${file} from the U1 (HTTP ${code})`);
  const m = /estimated printing time[^=\n]*=\s*([^\n]+)/i.exec(body.toString("latin1"));
  if (!m) return null;
  const t = (u: string) => Number(new RegExp(`(\\d+)\\s*${u}`).exec(m[1])?.[1] ?? 0);
  return t("d") * 1440 + t("h") * 60 + t("m") + t("s") / 60;
}

export async function upload(filename: string, data: Uint8Array): Promise<any> {
  return req("POST", "/server/files/upload", { filename, data });
}

const PY_POKE = fileURLToPath(new URL("../scripts/poke_camera.py", import.meta.url));

/** Ask the U1 to start refreshing camera/monitor.jpg (JSON-RPC camera.start_monitor over the websocket). */
function pokeViaNode(): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://${U1_HOST}/websocket`);
    const timer = setTimeout(() => { ws.close(); reject(new Error("camera poke timed out")); }, 4000);
    ws.onopen = () =>
      ws.send(JSON.stringify({ jsonrpc: "2.0", method: "camera.start_monitor", params: { domain: "lan", interval: 0 }, id: 1 }));
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.id !== 1) return; // notify_* broadcasts
      clearTimeout(timer);
      ws.close();
      m.error ? reject(new Error(`camera.start_monitor: ${m.error.message}`)) : resolve();
    };
    ws.onerror = () => { clearTimeout(timer); reject(new Error("websocket error")); };
  });
}

function pokeViaPython(): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile("/usr/bin/python3", ["-I", PY_POKE, U1_HOST], { timeout: 10000 }, (err, _out, stderr) =>
      err ? reject(new Error(`camera poke (python): ${String(stderr).trim() || err.message}`)) : resolve(),
    );
  });
}

async function pokeCamera(): Promise<void> {
  if (TRANSPORT === "curl") return pokeViaPython();
  if (TRANSPORT === "fetch") return pokeViaNode();
  try {
    await pokeViaNode();
  } catch {
    await pokeViaPython();
  }
}

async function monitorModified(): Promise<number> {
  const files = (await get("/server/files/list?root=camera")).result;
  return files.find((f: any) => f.path === "monitor.jpg")?.modified ?? 0;
}

export async function cameraSnapshot(): Promise<{ bytes: Buffer; ageSeconds: number }> {
  const before = await monitorModified();
  let pokeError: string | undefined;
  try {
    await pokeCamera();
  } catch (e: any) {
    pokeError = e.message; // still return the last frame; its age tells the story
  }
  // Wait for a new frame to be written (the file is rewritten in place).
  let modified = before;
  if (!pokeError) {
    for (const deadline = Date.now() + 6000; modified === before && Date.now() < deadline; ) {
      await new Promise((r) => setTimeout(r, 250));
      modified = await monitorModified();
    }
  }
  // A read can catch half a JPEG while it is being rewritten, so check the markers and retry.
  let bytes: Buffer = Buffer.alloc(0);
  for (let i = 0; i < 4; i++) {
    const { status: code, body } = await raw("GET", "/server/files/camera/monitor.jpg");
    if (code !== 200) throw new Error(`camera HTTP ${code}`);
    bytes = body;
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  if (pokeError) console.error(`u1_camera: ${pokeError}; returning the last stored frame`);
  return { bytes, ageSeconds: modified ? Math.round(Date.now() / 1000 - modified) : -1 };
}
