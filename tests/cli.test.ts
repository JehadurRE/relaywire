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
  it("prints relaywire 0.1.2 for --version and -v", () => {
    for (const flag of ["--version", "-v"]) {
      const result = runCli([flag]);
      expect(result.status).toBe(0);
      expect(result.stdout.trim()).toBe("relaywire 0.1.2");
    }
  });

  it("shows the agent webhook command in --help", () => {
    const result = runCli(["--help"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("relaywire agent webhook <name> --url <url> [--secret <secret>]");
    expect(result.stdout).toContain("relaywire agent webhook <name> --clear");
  });

  it("rejects invalid agent webhook usage without echoing secrets", () => {
    const missing = runCli(["agent", "webhook"]);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("Usage: relaywire agent webhook");

    const conflict = runCli([
      "agent",
      "webhook",
      "muse",
      "--clear",
      "--secret",
      "do-not-print-this",
    ]);
    expect(conflict.status).toBe(1);
    expect(conflict.stderr).not.toContain("do-not-print-this");
    expect(conflict.stdout).not.toContain("do-not-print-this");

    const badUrl = runCli(["agent", "webhook", "muse", "--url", "not-a-url"]);
    expect(badUrl.status).toBe(1);
    expect(badUrl.stderr).toContain("Invalid webhook URL");
  });
});
