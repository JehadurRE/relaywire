const encoder = new TextEncoder();

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return bufferToHex(digest);
}

export function randomToken(prefix = "rw"): string {
  const buf = new Uint8Array(32);
  crypto.getRandomValues(buf);
  return `${prefix}_${base64Url(buf)}`;
}

export async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return bufferToHex(sig);
}

export function timingSafeEqual(a: string, b: string): boolean {
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  if (left.length !== right.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) {
    diff |= left[i]! ^ right[i]!;
  }
  return diff === 0;
}

export async function signWebhook(
  secret: string,
  id: string,
  timestamp: string,
  body: string,
): Promise<string> {
  const hex = await hmacSha256Hex(secret, `${id}.${timestamp}.${body}`);
  return `v1=${hex}`;
}

/** GitHub-style `X-Hub-Signature-256` value: `sha256=<lowercase hex HMAC-SHA256(secret, rawBody)>`. */
export async function signHubSignature256(secret: string, body: string): Promise<string> {
  const hex = await hmacSha256Hex(secret, body);
  return `sha256=${hex}`;
}

export async function verifyWebhookSignature(options: {
  secret: string;
  id: string;
  timestamp: string;
  body: string;
  signature: string;
  nowSeconds?: number;
  toleranceSeconds?: number;
}): Promise<boolean> {
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const tolerance = options.toleranceSeconds ?? 300;
  const ts = Number(options.timestamp);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > tolerance) {
    return false;
  }
  const expected = await signWebhook(
    options.secret,
    options.id,
    options.timestamp,
    options.body,
  );
  return timingSafeEqual(expected, options.signature);
}

export async function encryptSecret(plaintext: string, masterSecret: string): Promise<string> {
  const key = await aesKey(masterSecret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    key,
    encoder.encode(plaintext),
  );
  return `v1.${base64Url(iv)}.${base64Url(new Uint8Array(cipher))}`;
}

export async function decryptSecret(payload: string, masterSecret: string): Promise<string> {
  const [version, ivPart, dataPart] = payload.split(".");
  if (version !== "v1" || !ivPart || !dataPart) {
    throw new Error("Invalid encrypted secret");
  }
  const key = await aesKey(masterSecret);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64UrlDecode(ivPart) as BufferSource },
    key,
    base64UrlDecode(dataPart) as BufferSource,
  );
  return new TextDecoder().decode(plain);
}

async function aesKey(masterSecret: string): Promise<CryptoKey> {
  const hash = await crypto.subtle.digest("SHA-256", encoder.encode(masterSecret));
  return crypto.subtle.importKey("raw", hash, "AES-GCM", false, ["encrypt", "decrypt"]);
}

function bufferToHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, "0")).join("");
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function base64UrlDecode(value: string): Uint8Array {
  const padded = value.replaceAll("-", "+").replaceAll("_", "/") + "===".slice((value.length + 3) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}
