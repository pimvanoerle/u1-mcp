#!/usr/bin/env node
// Human-run approval CLI: `u1-approve` lists pending requests, `u1-approve 123456` approves one.
import { approve, listPending, readRequest } from "./approvals.js";

const code = process.argv[2];
if (!code) {
  const pending = listPending();
  if (!pending.length) console.log("No pending print requests.");
  for (const r of pending) console.log(`${r.code}  ${r.filename}  ${r.note}`);
  process.exit(0);
}
const req = readRequest(code);
if (!req) {
  console.error("Unknown code.");
  process.exit(1);
}
console.log(`Print ${req.filename}\n${req.note}\nThe U1 will heat up. Are the bed clear and the cats elsewhere? Type 'yes' to approve:`);
process.stdin.setEncoding("utf8");
process.stdin.once("data", (d: string) => {
  if (d.trim().toLowerCase() !== "yes") {
    console.log("Not approved.");
    process.exit(1);
  }
  console.log(approve(code) ? "Approved. Valid for 10 minutes, single use." : "Expired.");
  process.exit(0);
});
