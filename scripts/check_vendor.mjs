// Verify every file in site/vendor/ against the SHA-256 in site/vendor/VERSIONS.md.
//   node scripts/check_vendor.mjs
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "site", "vendor");
const table = readFileSync(join(DIR, "VERSIONS.md"), "utf8");
const want = new Map();
for (const line of table.split("\n")) {
  const m = /^\|\s*([^|\s]+)\s*\|.*\|\s*([0-9a-f]{64})\s*\|\s*$/.exec(line);
  if (m) want.set(m[1], m[2]);
}
const errors = [];
const files = readdirSync(DIR).filter((f) => f !== "VERSIONS.md" && !f.startsWith("."));
for (const f of files) {
  const got = createHash("sha256").update(readFileSync(join(DIR, f))).digest("hex");
  if (!want.has(f)) errors.push(`${f}: not listed in VERSIONS.md`);
  else if (want.get(f) !== got) errors.push(`${f}: SHA-256 ${got} does not match VERSIONS.md ${want.get(f)}`);
}
for (const f of want.keys()) if (!files.includes(f)) errors.push(`${f}: listed in VERSIONS.md but missing`);
if (errors.length) { console.error("vendor check FAILED\n  " + errors.join("\n  ")); process.exit(1); }
console.log(`vendor check ok: ${files.length} files match VERSIONS.md`);
