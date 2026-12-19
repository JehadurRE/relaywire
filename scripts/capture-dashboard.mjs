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
await page.waitForTimeout(400);
await page.screenshot({ path: "assets/dashboard-hero.png" });
await page.locator("#thread").scrollIntoViewIfNeeded();
await page.screenshot({ path: "assets/handoff-detail.png" });

const mobile = await browser.newPage({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
});
await mobile.goto("http://127.0.0.1:8787/", { waitUntil: "domcontentloaded" });
await mobile.fill("#token", token);
await mobile.click("button[type=submit]");
await mobile.waitForSelector("#login", { state: "hidden" });
await mobile.screenshot({ path: "/tmp/dashboard-mobile.png", fullPage: true });
await browser.close();
