import { describe, expect, it } from "vitest";
import {
  decryptSecret,
  encryptSecret,
  hmacSha256Hex,
  sha256Hex,
  signHubSignature256,
  signWebhook,
  verifyWebhookSignature,
} from "../src/crypto.js";

describe("crypto", () => {
  it("hashes tokens with sha256", async () => {
    const hash = await sha256Hex("rwa_test");
    expect(hash).toHaveLength(64);
    expect(hash).toBe(await sha256Hex("rwa_test"));
  });

  it("signs and verifies webhook payloads", async () => {
    const body = JSON.stringify({ event: "task.created", task_id: "tsk_1" });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = await signWebhook("secret", "dlv_1", timestamp, body);
    expect(signature.startsWith("v1=")).toBe(true);
    await expect(
      verifyWebhookSignature({
        secret: "secret",
        id: "dlv_1",
        timestamp,
        body,
        signature,
      }),
    ).resolves.toBe(true);
    await expect(
      verifyWebhookSignature({
        secret: "wrong",
        id: "dlv_1",
        timestamp,
        body,
        signature,
      }),
    ).resolves.toBe(false);
  });

  it("signs GitHub-style X-Hub-Signature-256 over the raw body", async () => {
    const body = JSON.stringify({ event: "task.created", task_id: "tsk_1" });
    const signature = await signHubSignature256("secret", body);
    expect(signature).toBe(`sha256=${await hmacSha256Hex("secret", body)}`);
    expect(signature).toMatch(/^sha256=[0-9a-f]{64}$/);
  });

  it("rejects stale webhook timestamps", async () => {
    const body = "{}";
    const timestamp = "1000";
    const signature = await signWebhook("secret", "dlv_1", timestamp, body);
    await expect(
      verifyWebhookSignature({
        secret: "secret",
        id: "dlv_1",
        timestamp,
        body,
        signature,
        nowSeconds: 2000,
        toleranceSeconds: 300,
      }),
    ).resolves.toBe(false);
  });

  it("round-trips encrypted webhook secrets", async () => {
    const enc = await encryptSecret("rws_secret", "master");
    await expect(decryptSecret(enc, "master")).resolves.toBe("rws_secret");
  });
});
