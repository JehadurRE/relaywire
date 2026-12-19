import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomToken } from "@relaywire/core";

export type RelaywireConfig = {
  mode: "local" | "cloudflare";
  url: string;
  port: number;
  dataDir: string;
  customDomain?: string;
};

export function configDir(cwd = process.cwd()): string {
  return join(cwd, ".relaywire");
}

export function configPath(cwd = process.cwd()): string {
  return join(cwd, "relaywire.config.json");
}

export function loadConfig(cwd = process.cwd()): RelaywireConfig {
  const path = configPath(cwd);
  if (!existsSync(path)) {
    throw new Error("No relaywire.config.json found. Run `npx relaywire init` first.");
  }
  return JSON.parse(readFileSync(path, "utf8")) as RelaywireConfig;
}

export function saveConfig(config: RelaywireConfig, cwd = process.cwd()): void {
  writeFileSync(configPath(cwd), JSON.stringify(config, null, 2) + "\n");
}

export function ensureLocalSecrets(dataDir: string): { adminToken: string; masterSecret: string } {
  mkdirSync(dataDir, { recursive: true });
  const adminPath = join(dataDir, "admin.token");
  const masterPath = join(dataDir, "master.secret");
  let adminToken: string;
  let masterSecret: string;
  if (existsSync(adminPath)) adminToken = readFileSync(adminPath, "utf8").trim();
  else {
    adminToken = randomToken("rwadm");
    writeFileSync(adminPath, adminToken + "\n", { mode: 0o600 });
  }
  if (existsSync(masterPath)) masterSecret = readFileSync(masterPath, "utf8").trim();
  else {
    masterSecret = randomToken("rwsec");
    writeFileSync(masterPath, masterSecret + "\n", { mode: 0o600 });
  }
  return { adminToken, masterSecret };
}

export function saveAgentToken(name: string, token: string, cwd = process.cwd()): void {
  const dir = configDir(cwd);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "agents.json");
  const current = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, string>) : {};
  current[name] = token;
  writeFileSync(path, JSON.stringify(current, null, 2) + "\n", { mode: 0o600 });
}

export function loadAgentToken(name: string, cwd = process.cwd()): string | null {
  const path = join(configDir(cwd), "agents.json");
  if (!existsSync(path)) return null;
  const current = JSON.parse(readFileSync(path, "utf8")) as Record<string, string>;
  return current[name] ?? null;
}

export function defaultDataDir(cwd = process.cwd()): string {
  return join(cwd, ".relaywire");
}

export function homeHint(): string {
  return homedir();
}
