import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function runCli(args: string[]) {
  const dist = join(process.cwd(), "packages/cli/dist/index.js");
  const command = existsSync(dist)
    ? { bin: process.execPath, argv: [dist, ...args] }
    : {
        bin: process.execPath,
        argv: ["--import", "tsx", join(process.cwd(), "packages/cli/src/index.ts"), ...args],
      };
  return spawnSync(command.bin, command.argv, { encoding: "utf8" });
}

describe("relaywire CLI", () => {
  it("prints relaywire 0.1.1 for --version and -v", () => {
    for (const flag of ["--version", "-v"]) {
      const result = runCli([flag]);
      expect(result.status).toBe(0);
      expect(result.stdout.trim()).toBe("relaywire 0.1.1");
    }
  });
});
