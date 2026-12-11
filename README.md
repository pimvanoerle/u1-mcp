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

One-time setup, by you: `u1-approve --setup` asks for a passphrase (12+ characters) and creates an Ed25519 key pair in `~/.u1-mcp` (override with `U1_KEY_DIR`). The private half is encrypted with your passphrase (scrypt + AES-256-GCM). Until this is done, `u1_start` refuses everything.

1. Agent calls `u1_request_start`. The server records the file's SHA-256 and size and returns a code.
2. A human runs `u1-approve <code>` in a real terminal, types `yes`, then the passphrase. The CLI refuses to run if stdin or stdout is not a TTY, so it cannot be piped or scripted.
3. Agent calls `u1_start` with the code. The server re-hashes the file on the printer and checks the signature, the filename and the hash. The code is single use and valid 10 minutes. The printer must be idle.

Approvals live in `~/.u1-mcp/approvals` (override with `U1_APPROVAL_DIR`).

What this stops:
- **Swapping the file** after approval (upload a different file under the approved name): the hash no longer matches.
- **Forging the approval** by editing the JSON: the approval is a signature, and only the passphrase unlocks the key that makes one.
- **Piping `yes` into `u1-approve`**: no TTY, no approval, and no passphrase either.

**Limits:** an agent that runs as your OS user can still read and write your files, including `approver.pub` and the MCP config. It could swap in its own public key, or register a differently configured server. Keep shell access for the agent tight: add deny rules for `u1-approve` and for writes under `~/.u1-mcp`, and treat the MCP config as part of the gate. The hash is checked just before the start call, so a file swap in that last few milliseconds is not covered. This is a guard against a manipulated agent, not against someone with full control of your account.

## Optional: verbal approval (weaker, opt-in)

Set `U1_APPROVAL=verbal` in the MCP server's environment to add two tools. This trusts the chat channel instead of a passphrase, so only enable it for sessions where that channel is your own authenticated account (not voice terminals).

1. `u1_request_verbal` checks the printer is idle, refuses prints longer than `U1_VERBAL_MAX_MINUTES` (default 60, read from the slicer's estimate in the G-code; unknown means refused), captures a fresh bed camera frame (refused if older than 30 s) and returns it with a token. The agent looks at the frame and shows you.
2. After you say go, `u1_start_verbal` takes the token plus your quoted words. The token is single use, in memory only, valid 5 minutes, and bound to the file's SHA-256 and size.

Every start is appended to `~/.u1-mcp/verbal-audit/audit.jsonl` (override with `U1_VERBAL_AUDIT_DIR`) next to the frame that was shown. The signed gate above stays available and is the right tool for long or unattended prints. This path stops accidents, not someone who controls the chat channel.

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
