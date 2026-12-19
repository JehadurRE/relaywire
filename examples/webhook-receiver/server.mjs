import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

const secret = process.env.RELAYWIRE_WEBHOOK_SECRET;
if (!secret) {
  console.error("Set RELAYWIRE_WEBHOOK_SECRET");
  process.exit(1);
}

createServer((req, res) => {
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    const raw = Buffer.concat(chunks).toString("utf8");
    if (!verify(secret, req.headers, raw)) {
      res.writeHead(401).end("invalid signature");
      return;
    }
    console.log("wake", raw);
    res.writeHead(204).end();
  });
}).listen(8790, () => console.log("receiver on :8790"));

function verify(secret, headers, rawBody) {
  const id = headers["x-relaywire-id"];
  const timestamp = headers["x-relaywire-timestamp"];
  const signature = headers["x-relaywire-signature"];
  if (!id || !timestamp || !signature) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const expected =
    "v1=" + createHmac("sha256", secret).update(`${id}.${timestamp}.${rawBody}`).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature));
  return a.length === b.length && timingSafeEqual(a, b);
}
