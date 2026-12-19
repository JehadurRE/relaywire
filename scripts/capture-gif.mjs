import { mkdirSync, readFileSync } from "node:fs";
import { chromium } from "playwright";

mkdirSync("/tmp/relaywire-gif", { recursive: true });
const token = readFileSync(".relaywire/admin.token", "utf8").trim();
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1280, height: 800 },
  recordVideo: { dir: "/tmp/relaywire-gif", size: { width: 1280, height: 800 } },
});
const page = await context.newPage();
await page.goto("http://127.0.0.1:8787/");
await page.evaluate((value) => sessionStorage.setItem("relaywire.admin", value), token);
await page.reload();
await page.waitForSelector("#login", { state: "hidden" });
await page.waitForSelector(".task");
await page.waitForTimeout(900);
await page.click(".task:nth-child(2)");
await page.waitForTimeout(1000);
await page.click(".task:nth-child(1)");
await page.waitForTimeout(1200);
await context.close();
await browser.close();
