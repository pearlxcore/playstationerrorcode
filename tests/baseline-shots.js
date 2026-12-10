// Baseline screenshots of the legacy site (desktop 1440 + mobile 375).
const { chromium } = require("playwright");
const path = require("path");

(async () => {
  const browser = await chromium.launch();
  const outDir = path.join(__dirname, "..", "reports");
  const url = "http://127.0.0.1:8123/ps4errorcode/";

  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await desktop.newPage();
  const consoleErrors = [];
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
  page.on("pageerror", (e) => consoleErrors.push(String(e)));
  await page.goto(url, { waitUntil: "networkidle" });
  await page.waitForSelector("table tbody tr", { timeout: 15000 });
  await page.screenshot({ path: path.join(outDir, "baseline-desktop.png") });

  const mobile = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  const mpage = await mobile.newPage();
  await mpage.goto(url, { waitUntil: "networkidle" });
  await mpage.waitForSelector("table tbody tr", { timeout: 15000 });
  await mpage.screenshot({ path: path.join(outDir, "baseline-mobile.png") });
  const overflow = await mpage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);

  console.log(JSON.stringify({ consoleErrors, mobileHorizontalOverflow: overflow }, null, 2));
  await browser.close();
})();
