#!/usr/bin/env node
// Human-run approval CLI.
//   u1-approve --setup     one-time: create the approval key (asks for a passphrase)
//   u1-approve             list pending print requests
//   u1-approve 123456      approve one (asks for 'yes', then the passphrase)
// Refuses to run unless stdin and stdout are a real terminal, so it cannot be piped.
import { approve, keysConfigured, listPending, readRequest, setupKeys, KEY_DIR } from "./approvals.js";

function die(msg: string): never {
  console.error(msg);
  process.exit(1);
}

if (!process.stdin.isTTY || !process.stdout.isTTY) die("u1-approve needs an interactive terminal (no pipes, no scripts).");

/** Read one line from the terminal. hidden=true echoes nothing. */
function ask(question: string, hidden = false): Promise<string> {
  return new Promise((resolve) => {
    process.stdout.write(question);
    const stdin = process.stdin;
    stdin.setEncoding("utf8");
    stdin.setRawMode(true);
    stdin.resume();
    let buf = "";
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\u0003") {
          stdin.setRawMode(false);
          process.stdout.write("\n");
          process.exit(130);
        }
        if (ch === "\r" || ch === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          process.stdout.write("\n");
          return resolve(buf);
        }
        if (ch === "\u007f" || ch === "\b") {
          if (buf.length && !hidden) process.stdout.write("\b \b");
          buf = buf.slice(0, -1);
        } else {
          buf += ch;
          if (!hidden) process.stdout.write(ch);
        }
      }
    };
    stdin.on("data", onData);
  });
}

const arg = process.argv[2];

if (arg === "--setup") {
  console.log(`Creates the key that signs print approvals (stored in ${KEY_DIR}).\nThe passphrase never leaves your head: the agent cannot approve without it.`);
  const p1 = await ask("New passphrase (12+ characters): ", true);
  const p2 = await ask("Again: ", true);
  if (p1 !== p2) die("Passphrases differ.");
  try {
    setupKeys(p1);
  } catch (e: any) {
    die(e.message);
  }
  console.log("Done. You can now approve prints with `u1-approve <code>`.");
  process.exit(0);
}

if (!arg) {
  const pending = listPending();
  if (!pending.length) console.log("No pending print requests.");
  for (const r of pending) console.log(`${r.code}  ${r.filename}  ${(r.size / 1024).toFixed(0)} KB  ${r.note}`);
  process.exit(0);
}

if (!keysConfigured()) die("No approval key yet. Run `u1-approve --setup` first.");
const req = readRequest(arg);
if (!req) die("Unknown code.");
console.log(
  `Print ${req.filename}\n  size   ${req.size} bytes\n  sha256 ${req.sha256.slice(0, 16)}...\n  note   ${req.note}\n` +
    `The U1 will heat up. Are the bed clear and the cats elsewhere?`,
);
if ((await ask("Type 'yes' to continue: ")).trim().toLowerCase() !== "yes") die("Not approved.");
const passphrase = await ask("Passphrase: ", true);
try {
  console.log(approve(arg, passphrase) ? "Approved. Valid for 10 minutes, single use, for this exact file." : "Expired or already approved.");
} catch (e: any) {
  die(e.message);
}
process.exit(0);
