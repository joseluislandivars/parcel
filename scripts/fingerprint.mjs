import { createHash } from "node:crypto";
import { globSync, readFileSync, writeFileSync } from "node:fs";

export function fingerprint(patterns) {
  const hash = createHash("sha256").update(process.version + process.platform + process.arch);
  for (const file of globSync(patterns, { withFileTypes: false }).sort()) {
    hash.update(file).update(readFileSync(file));
  }
  return hash.digest("hex");
}

export function dependencyFingerprint() {
  return fingerprint(["package*.json", "scripts/copy-*.mjs", "scripts/fingerprint.mjs"]);
}

export function writeInstallStamp() {
  writeFileSync("node_modules/.installed-local", dependencyFingerprint());
}
