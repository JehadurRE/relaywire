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
  it("prints relaywire 0.1.3 for --version and -v", () => {
    for (const flag of ["--version", "-v"]) {
      const result = runCli([flag]);
      expect(result.status).toBe(0);
      expect(result.stdout.trim()).toBe("relaywire 0.1.3");
    }
  });

  it("shows the agent webhook command in --help", () => {
    const result = runCli(["--help"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("relaywire agent webhook <name> --url <url> [--secret <secret>]");
    expect(result.stdout).toContain("relaywire agent webhook <name> --clear");
    expect(result.stdout).toContain("relaywire task list [--status queued|claimed|completed|failed|canceled]");
    expect(result.stdout).toContain("relaywire task complete <task_id> [--result <json>]");
    expect(result.stdout).toContain("relaywire task cancel <task_id>");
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

  it("rejects invalid task command usage without echoing tokens", () => {
    const badStatus = runCli(["task", "list", "--status", "bogus", "--token", "do-not-print-this"]);
    expect(badStatus.status).toBe(1);
    expect(badStatus.stderr).toContain("Invalid --status bogus");
    expect(badStatus.stderr).not.toContain("do-not-print-this");
    expect(badStatus.stdout).not.toContain("do-not-print-this");

    const badLimit = runCli(["task", "list", "--limit", "0"]);
    expect(badLimit.status).toBe(1);
    expect(badLimit.stderr).toContain("Invalid --limit 0");

    const badJson = runCli(["task", "complete", "tsk_123", "--result", "{not json"]);
    expect(badJson.status).toBe(1);
    expect(badJson.stderr).toContain("Invalid --result JSON");

    const missingId = runCli(["task", "cancel"]);
    expect(missingId.status).toBe(1);
    expect(missingId.stderr).toContain("Usage: relaywire task");

    const badRelay = runCli(["task", "list", "--relay", "not-a-url", "--token", "do-not-print-this"]);
    expect(badRelay.status).toBe(1);
    expect(badRelay.stderr).toContain("Invalid --relay URL");
    expect(badRelay.stderr).not.toContain("do-not-print-this");

    const unknown = runCli(["task", "frobnicate"]);
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toContain("Usage: relaywire task");
  });
});
