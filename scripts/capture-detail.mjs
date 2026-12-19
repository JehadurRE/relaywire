// Distinct handoff-detail capture: opened task thread + webhook deliveries,
// cropped to the feed and side columns so it differs from dashboard-hero.png.
// Run from repo root with the demo/dev server on 127.0.0.1:8787.
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const token = readFileSync(".relaywire/admin.token", "utf8").trim();
const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 1440, height: 980 },
  deviceScaleFactor: 2,
});
await page.goto("http://127.0.0.1:8787/", { waitUntil: "domcontentloaded" });
await page.fill("#token", token);
await page.click("button[type=submit]");
await page.waitForSelector("#login", { state: "hidden" });
await page.waitForSelector(".task");
await page.waitForSelector("#thread:not([hidden])");
// Open the first task explicitly so the thread detail is the subject.
await page.locator(".task").first().click();
await page.waitForTimeout(600);
const feed = await page.locator(".col.feed").boundingBox();
const side = await page.locator(".col.side").boundingBox();
const x = Math.max(0, feed.x - 12);
const y = Math.max(0, Math.min(feed.y, side.y) - 12);
await page.screenshot({
  path: "assets/handoff-detail.png",
  clip: {
    x,
    y,
    width: side.x + side.width - x + 12,
    height: 980 - y,
  },
});
await browser.close();
console.log("captured assets/handoff-detail.png");
