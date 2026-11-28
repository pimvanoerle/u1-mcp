# u1-mcp

A small MCP server for the [Snapmaker U1](https://www.snapmaker.com/) (Snapmaker's Klipper/Moonraker firmware). It lets an AI agent check the printer, look at the camera, upload G-code and pause or cancel, while **starting a print needs a human approval the model cannot give itself**.

Status: v0.1, early. Tested against firmware 1.5.1.2 (Moonraker 1.5.1) for read-only calls via curl; the Node live tests are pending.

## Why another one

Existing U1 MCP servers either have a `confirm: true` parameter the model can pass itself, or no print control at all. Here the start gate is out-of-band: a separate CLI that only a human runs.

## Tools

| Tool | What it does |
|------|--------------|
| `u1_status` | State, progress, bed and four toolhead temperatures |
| `u1_list_files` | G-code files on the printer |
| `u1_camera` | Latest camera frame, with its age (the U1 only refreshes it while a viewer is attached) |
| `u1_upload` | Upload a local `.gcode` (does not start it) |
| `u1_pause` / `u1_resume` / `u1_cancel` | Print control |
| `u1_request_start` | Ask for approval to print a file; returns a 6-digit code |
| `u1_start` | Start a print using an approved code |

Deliberately absent: heater control, raw G-code, config or firmware changes.

## The start gate

1. Agent calls `u1_request_start` and gets a code.
2. A human runs `u1-approve <code>` in a terminal and types `yes`.
3. Agent calls `u1_start` with the code. The code is single use, valid 10 minutes, and bound to that one file. The printer must be idle.

Approvals live in `~/.u1-mcp/approvals` (override with `U1_APPROVAL_DIR`).

**Limit:** if your agent can also run shell commands, it could run `u1-approve` itself. Add a deny rule for it in your agent's permissions.

## Setup

```bash
npm install && npm run build
U1_HOST=192.168.1.50 node build/index.js
```

Claude Code: `claude mcp add u1 -e U1_HOST=192.168.1.50 -- node /path/to/u1-mcp/build/index.js`

The Moonraker API on the U1 needs no auth on the LAN, so keep it off the internet. On macOS the process needs Local Network permission. In background sessions (launchd, no terminal app) Node's `fetch` can be blocked while `curl` still works, so on a network-level failure the server retries through `curl`. Force it with `U1_TRANSPORT=curl`, or turn the fallback off with `U1_TRANSPORT=fetch`.

`u1_camera` wakes the camera first: the U1 only rewrites `camera/monitor.jpg` while a client sends the JSON-RPC call `camera.start_monitor` over the Moonraker websocket. The server sends it with Node's `WebSocket`, falling back to `scripts/poke_camera.py` (stdlib Python, `/usr/bin/python3`) when Node is blocked, then waits for a new frame. If the wake-up fails it returns the last stored frame and `age_seconds` shows how old it is.

## Tests

```bash
npm test                 # approval gate
U1_HOST=... U1_LIVE=1 npm test   # plus read-only calls against a real printer
```

## License

MIT
