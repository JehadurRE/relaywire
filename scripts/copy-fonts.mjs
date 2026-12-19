import { copyFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dest = join(root, "packages/dashboard/public/fonts");
mkdirSync(dest, { recursive: true });

const files = [
  ["@fontsource/newsreader", "files/newsreader-latin-500-normal.woff2", "newsreader.woff2"],
  ["@fontsource/ibm-plex-sans", "files/ibm-plex-sans-latin-400-normal.woff2", "ibm-plex-sans.woff2"],
  ["@fontsource/ibm-plex-mono", "files/ibm-plex-mono-latin-400-normal.woff2", "ibm-plex-mono.woff2"],
];

for (const [pkg, from, to] of files) {
  const src = join(dirname(require.resolve(`${pkg}/package.json`)), from);
  if (!existsSync(src)) throw new Error(`Missing font ${src}`);
  copyFileSync(src, join(dest, to));
}
