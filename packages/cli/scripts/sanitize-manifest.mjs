import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const cliRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifestPath = join(cliRoot, "package.json");
const backupPath = join(cliRoot, "package.json.pack-backup");
const mode = process.argv[2];

if (mode === "pre") {
  if (existsSync(backupPath)) {
    writeFileSync(manifestPath, readFileSync(backupPath));
    unlinkSync(backupPath);
  }

  const original = readFileSync(manifestPath, "utf8");
  writeFileSync(backupPath, original);

  const manifest = JSON.parse(original);
  for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
    const block = manifest[field];
    if (!block || typeof block !== "object") continue;
    for (const name of Object.keys(block)) {
      if (name.startsWith("@relaywire/")) delete block[name];
    }
    if (Object.keys(block).length === 0) delete manifest[field];
  }
  delete manifest.scripts;
  delete manifest.devDependencies;

  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
} else if (mode === "post") {
  if (existsSync(backupPath)) {
    writeFileSync(manifestPath, readFileSync(backupPath));
    unlinkSync(backupPath);
  }
} else {
  throw new Error("Usage: node scripts/sanitize-manifest.mjs <pre|post>");
}
