export const U1_HOST = process.env.U1_HOST ?? "";
if (!U1_HOST) throw new Error("Set U1_HOST to your U1's IP or hostname, e.g. U1_HOST=192.168.1.50");
const BASE = `http://${U1_HOST}`;

async function req(method: string, path: string, body?: BodyInit): Promise<any> {
  const res = await fetch(BASE + path, { method, body, signal: AbortSignal.timeout(15000) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> HTTP ${res.status}: ${text.slice(0, 300)}`);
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
  const form = new FormData();
  form.set("root", "gcodes");
  form.set("file", new Blob([new Uint8Array(data)]), filename);
  return req("POST", "/server/files/upload", form);
}

export async function cameraSnapshot(): Promise<{ bytes: Buffer; ageSeconds: number }> {
  const meta = (await get("/server/files/list?root=camera")).result.find(
    (f: any) => f.path === "monitor.jpg",
  );
  const res = await fetch(`${BASE}/server/files/camera/monitor.jpg`, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`camera HTTP ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  return { bytes, ageSeconds: meta ? Math.round(Date.now() / 1000 - meta.modified) : -1 };
}
