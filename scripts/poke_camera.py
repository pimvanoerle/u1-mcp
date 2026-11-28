"""Wake the U1 camera over Moonraker's websocket using only the Python standard library.

Used by u1-mcp when Node's WebSocket is blocked by macOS Local Network privacy
(background sessions): Apple's /usr/bin/python3 is not blocked, like curl.

Usage: /usr/bin/python3 -I poke_camera.py <host>
Exit code 0 once the request was sent (the reply is read for up to 3 s but not required).
"""
import base64, json, os, select, socket, struct, sys, time

host = sys.argv[1]
s = socket.create_connection((host, 80), timeout=5)
key = base64.b64encode(os.urandom(16)).decode()
s.sendall((f"GET /websocket HTTP/1.1\r\nHost: {host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
           f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n").encode())
buf = b""
while b"\r\n\r\n" not in buf:
    chunk = s.recv(4096)
    if not chunk:
        sys.exit("connection closed during handshake")
    buf += chunk
if b" 101 " not in buf.split(b"\r\n")[0]:
    sys.exit("websocket upgrade refused: " + buf.split(b"\r\n")[0].decode())

msg = json.dumps({"jsonrpc": "2.0", "method": "camera.start_monitor",
                  "params": {"domain": "lan", "interval": 0}, "id": 1}).encode()
mask = os.urandom(4)
header = bytes([0x81, 0x80 | len(msg)]) if len(msg) < 126 else bytes([0x81, 0x80 | 126]) + struct.pack(">H", len(msg))
s.sendall(header + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(msg)))

# Best effort: read the reply for a few seconds, then leave either way.
deadline = time.time() + 3
data = buf.partition(b"\r\n\r\n")[2]
while time.time() < deadline:
    if b'"id": 1' in data or b'"id":1' in data:
        break
    if select.select([s], [], [], 0.25)[0]:
        chunk = s.recv(65536)
        if not chunk:
            break
        data += chunk
s.close()
