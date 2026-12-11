#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import * as m from "./moonraker.js";
import { createRequest, consume } from "./approvals.js";
import { verbalEnabled, issue as issueVerbal, consumeVerbal } from "./verbal.js";

const server = new McpServer({ name: "u1-mcp", version: "0.1.0" });
const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const json = (o: unknown) => text(JSON.stringify(o, null, 2));

server.tool("u1_status", "Print state, progress, bed and four toolhead temperatures.", {}, async () => {
  const s = await m.status();
  return json({
    state: s.print_stats.state,
    filename: s.print_stats.filename,
    progress: s.virtual_sdcard.progress,
    print_duration_s: s.print_stats.print_duration,
    message: s.print_stats.message || undefined,
    bed: { temp: s.heater_bed.temperature, target: s.heater_bed.target },
    toolheads: [s.extruder, s.extruder1, s.extruder2, s.extruder3].map((e: any, i: number) => ({
      index: i,
      temp: e.temperature,
      target: e.target,
    })),
  });
});

server.tool("u1_list_files", "List G-code files stored on the U1.", {}, async () =>
  json((await m.listGcodes()).map((f: any) => ({ path: f.path, size: f.size, modified: f.modified }))),
);

server.tool(
  "u1_camera",
  "Fresh camera frame: wakes the U1 camera (camera.start_monitor) and waits for a new image. If the wake-up fails the last stored frame is returned, so check age_seconds.",
  {},
  async () => {
    const { bytes, ageSeconds } = await m.cameraSnapshot();
    return {
      content: [
        { type: "text" as const, text: `age_seconds: ${ageSeconds}` },
        { type: "image" as const, data: bytes.toString("base64"), mimeType: "image/jpeg" },
      ],
    };
  },
);

server.tool(
  "u1_upload",
  "Upload a local .gcode file to the U1. Does not start it.",
  { path: z.string().describe("Absolute path to a .gcode file on this machine") },
  async ({ path }) => {
    if (!path.endsWith(".gcode")) throw new Error("only .gcode files");
    if (statSync(path).size > 200 * 1024 * 1024) throw new Error("file too large");
    return json(await m.upload(basename(path), readFileSync(path)));
  },
);

server.tool("u1_pause", "Pause the current print.", {}, async () => json(await m.post("/printer/print/pause")));
server.tool("u1_resume", "Resume a paused print.", {}, async () => json(await m.post("/printer/print/resume")));
server.tool(
  "u1_cancel",
  "Cancel the current print. Allowed when a failure is visible (spaghetti, detached part).",
  {},
  async () => json(await m.post("/printer/print/cancel")),
);

server.tool(
  "u1_request_start",
  "Ask a human to approve printing a file already on the U1. Returns a code; Pim must run `u1-approve <code>` himself in a terminal. You cannot approve it.",
  { filename: z.string(), note: z.string().describe("What it is, material, rough duration") },
  async ({ filename, note }) => {
    const files = await m.listGcodes();
    if (!files.some((f: any) => f.path === filename)) throw new Error(`${filename} is not on the U1`);
    const fp = await m.gcodeFingerprint(filename);
    const r = createRequest(filename, note, fp.sha256, fp.size);
    return text(`Request ${r.code} created for ${filename} (${fp.size} bytes). Tell Pim to run: u1-approve ${r.code}. Then call u1_start with this code. The approval is for this exact file content: if the file changes, request again.`);
  },
);

server.tool(
  "u1_start",
  "Start a print using a code Pim approved out-of-band. Single use, 10 minutes.",
  { filename: z.string(), code: z.string() },
  async ({ filename, code }) => {
    const s = await m.status();
    if (!["standby", "complete", "cancelled", "error"].includes(s.print_stats.state))
      throw new Error(`printer is ${s.print_stats.state}, not idle`);
    const fp = await m.gcodeFingerprint(filename);
    const c = consume(code, filename, fp.sha256, fp.size);
    if (!c.ok) throw new Error(c.reason);
    return json(await m.post(`/printer/print/start?filename=${encodeURIComponent(filename)}`));
  },
);

if (verbalEnabled()) {
  server.tool(
    "u1_request_verbal",
    "Verbal-approval path, step 1. Captures a fresh bed camera frame for a G-code file already on the U1 and returns it with a token. LOOK at the frame, tell the human whether the bed is clear, and show them the picture. Only after they clearly say go, call u1_start_verbal. Refused for prints over the length limit; use u1_request_start for those.",
    { filename: z.string() },
    async ({ filename }) => {
      const s = await m.status();
      if (!["standby", "complete", "cancelled", "error"].includes(s.print_stats.state))
        throw new Error(`printer is ${s.print_stats.state}, not idle`);
      const files = await m.listGcodes();
      if (!files.some((f: any) => f.path === filename)) throw new Error(`${filename} is not on the U1`);
      const fp = await m.gcodeFingerprint(filename);
      const est = await m.gcodeEstimateMinutes(filename);
      const { bytes, ageSeconds } = await m.cameraSnapshot();
      const { token } = issueVerbal(filename, fp.sha256, fp.size, est, bytes, ageSeconds);
      return {
        content: [
          {
            type: "text" as const,
            text: `Token ${token} for ${filename} (~${Math.round(est!)} min, frame ${ageSeconds}s old). Valid 5 min, single use. Check the bed in the frame below, show the human, and wait for their go before u1_start_verbal.`,
          },
          { type: "image" as const, data: bytes.toString("base64"), mimeType: "image/jpeg" },
        ],
      };
    },
  );

  server.tool(
    "u1_start_verbal",
    "Verbal-approval path, step 2. Start the print after the human said go in chat, having seen the bed frame. Quote their exact words.",
    {
      filename: z.string(),
      token: z.string(),
      approval_quote: z.string().describe("The human's own words approving this print, verbatim"),
    },
    async ({ filename, token, approval_quote }) => {
      const s = await m.status();
      if (!["standby", "complete", "cancelled", "error"].includes(s.print_stats.state))
        throw new Error(`printer is ${s.print_stats.state}, not idle`);
      const fp = await m.gcodeFingerprint(filename);
      const c = consumeVerbal(token, filename, fp.sha256, fp.size, approval_quote);
      if (!c.ok) throw new Error(c.reason);
      return json(await m.post(`/printer/print/start?filename=${encodeURIComponent(filename)}`));
    },
  );
}

await server.connect(new StdioServerTransport());
