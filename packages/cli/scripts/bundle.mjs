import { chmodSync, copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const cliRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = join(cliRoot, "..", "..");
const outfile = join(cliRoot, "dist", "index.js");

mkdirSync(join(cliRoot, "dist"), { recursive: true });

await esbuild.build({
  absWorkingDir: cliRoot,
  entryPoints: ["src/index.ts"],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  sourcemap: true,
  // Keep public runtime packages external; inline private @relaywire/* workspace code.
  external: ["@modelcontextprotocol/sdk", "@modelcontextprotocol/sdk/*", "zod", "zod/*"],
  logLevel: "info",
});

const bundled = readFileSync(outfile, "utf8");
if (!bundled.startsWith("#!/usr/bin/env node\n")) {
  throw new Error("Bundled CLI is missing the node shebang");
}
if (bundled.startsWith("#!/usr/bin/env node\n#!/usr/bin/env node")) {
  throw new Error("Bundled CLI has a duplicate shebang");
}

chmodSync(outfile, 0o755);
copyFileSync(join(repoRoot, "LICENSE"), join(cliRoot, "LICENSE"));
