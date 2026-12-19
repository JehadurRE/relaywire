import { cpSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(root, "packages/dashboard/public");
const targetName = process.argv[2];
const targets = {
  server: join(root, "packages/server/dashboard"),
  worker: join(root, "packages/worker/public"),
  cli: join(root, "packages/cli/dashboard"),
};

if (!existsSync(source)) {
  throw new Error("Dashboard assets missing");
}

const dest = targets[targetName];
if (!dest) {
  throw new Error(`Unknown target ${targetName}`);
}
mkdirSync(dest, { recursive: true });
cpSync(source, dest, { recursive: true });
