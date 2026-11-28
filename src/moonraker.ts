import { execFile } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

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

export async function upload(filename: string, data: Uint8Array): Promise<any> {
  return req("POST", "/server/files/upload", { filename, data });
}

export async function cameraSnapshot(): Promise<{ bytes: Buffer; ageSeconds: number }> {
  const meta = (await get("/server/files/list?root=camera")).result.find(
    (f: any) => f.path === "monitor.jpg",
  );
  const { status: code, body } = await raw("GET", "/server/files/camera/monitor.jpg");
  if (code !== 200) throw new Error(`camera HTTP ${code}`);
  return { bytes: body, ageSeconds: meta ? Math.round(Date.now() / 1000 - meta.modified) : -1 };
}
