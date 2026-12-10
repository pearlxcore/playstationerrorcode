// Final screenshots: desktop 1440 + mobile 375, list and detail views.
const path = require("path");
const { chromium } = require(path.join(__dirname, "node_modules", "playwright"));

const BASE = process.argv[2] || "http://127.0.0.1:8123/ps4errorcode/";
const OUT = path.join(__dirname, "..", "reports");

(async () => {
  const browser = await chromium.launch();

  // desktop, dark, search results
  const d = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
  const p = await d.newPage();
  await p.goto(BASE, { waitUntil: "networkidle" });
  await p.waitForFunction(() => document.querySelector("#code-count")?.textContent.trim() !== "");
  await p.screenshot({ path: path.join(OUT, "final-desktop-home.png") });

  await p.fill("#search-input", "CE-348");
  await p.waitForTimeout(400);
  await p.screenshot({ path: path.join(OUT, "final-desktop-search.png") });

  await p.evaluate(() => {
    const row = [...document.querySelectorAll(".result-row")].find((r) => r.querySelector(".code").textContent.trim() === "CE-34878-0");
    if (row) row.querySelector(".result-row-head").click();
  });
  await p.waitForSelector(".result-row.expanded");
  await p.waitForTimeout(400);
  await p.screenshot({ path: path.join(OUT, "final-desktop-detail.png"), fullPage: false });

  // desktop: filter UI with the advanced panel open and an active selection
  await p.evaluate(() => document.querySelector(".result-row.expanded .detail-actions .btn")?.click());
  await p.click("#more-filters");
  await p.check('#multi-toggle-family ~ .multi-panel input[value="CE"]', { force: true }).catch(async () => {
    await p.click("#multi-toggle-family");
    await p.check('#multi-panel-family input[value="CE"]');
  });
  await p.waitForTimeout(400);
  await p.screenshot({ path: path.join(OUT, "final-desktop-filters.png") });

  // desktop: light theme (filters state), then back to dark for the platform views
  await p.click("#theme-toggle");
  await p.waitForTimeout(300);
  await p.screenshot({ path: path.join(OUT, "final-desktop-detail-light.png") });
  await p.click("#theme-toggle");
  await p.waitForTimeout(300);

  // desktop: PS5 dataset and the combined view
  await p.goto(BASE, { waitUntil: "networkidle" });
  await p.waitForFunction(() => document.querySelector("#code-count")?.textContent.trim() !== "");
  await p.click('.platform-btn[data-platform="ps5"]');
  await p.waitForFunction(() => document.querySelector("#code-count")?.textContent.trim() === "21,176", null, { timeout: 30000 });
  await p.waitForTimeout(300);
  await p.screenshot({ path: path.join(OUT, "final-desktop-ps5.png") });

  await p.fill("#search-input", "CE-108255-1");
  await p.waitForTimeout(500);
  await p.evaluate(() => document.querySelector(".result-row-head")?.click());
  await p.waitForSelector(".result-row.expanded");
  await p.waitForSelector(".result-row.expanded .related .chip", { timeout: 5000 }).catch(() => {});
  await p.waitForTimeout(400);
  await p.screenshot({ path: path.join(OUT, "final-desktop-ps5-detail.png") });

  await p.click('.platform-btn[data-platform="all"]');
  await p.waitForFunction(() => document.querySelector("#code-count")?.textContent.trim() === "25,315", null, { timeout: 30000 });
  await p.fill("#search-input", "0x80020001");
  await p.waitForTimeout(500);
  await p.screenshot({ path: path.join(OUT, "final-desktop-both.png") });

  // mobile 375, dark
  const m = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, colorScheme: "dark" });
  const mp = await m.newPage();
  await mp.goto(BASE, { waitUntil: "networkidle" });
  await mp.waitForFunction(() => document.querySelector("#code-count")?.textContent.trim() !== "");
  await mp.screenshot({ path: path.join(OUT, "final-mobile-home.png") });
  await mp.fill("#search-input", "CE-34878-0");
  await mp.waitForTimeout(400);
  await mp.evaluate(() => {
    const row = [...document.querySelectorAll(".result-row")].find((r) => r.querySelector(".code").textContent.trim() === "CE-34878-0");
    if (row) row.querySelector(".result-row-head").click();
  });
  await mp.waitForSelector(".result-row.expanded");
  await mp.waitForTimeout(400);
  await mp.screenshot({ path: path.join(OUT, "final-mobile-detail.png") });

  // mobile: advanced filters drawer sheet
  await mp.goto(BASE, { waitUntil: "networkidle" });
  await mp.waitForFunction(() => document.querySelector("#code-count")?.textContent.trim() !== "");
  await mp.click("#more-filters");
  await mp.waitForTimeout(300);
  await mp.click("#multi-toggle-component");
  await mp.waitForTimeout(500);
  await mp.screenshot({ path: path.join(OUT, "final-mobile-filters.png") });

  // mobile: PS5 dataset
  await mp.goto(BASE, { waitUntil: "networkidle" });
  await mp.waitForFunction(() => document.querySelector("#code-count")?.textContent.trim() !== "");
  await mp.click('.platform-btn[data-platform="ps5"]');
  await mp.waitForFunction(() => document.querySelector("#code-count")?.textContent.trim() === "21,176", null, { timeout: 30000 });
  await mp.fill("#search-input", "CE-108255-1");
  await mp.waitForTimeout(500);
  await mp.screenshot({ path: path.join(OUT, "final-mobile-ps5.png") });

  // 768 tablet check
  const t = await browser.newContext({ viewport: { width: 768, height: 1024 }, colorScheme: "dark" });
  const tp = await t.newPage();
  await tp.goto(BASE, { waitUntil: "networkidle" });
  await tp.waitForFunction(() => document.querySelector("#code-count")?.textContent.trim() !== "");
  const overflow768 = await tp.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  console.log("768 overflow:", overflow768);
  await tp.screenshot({ path: path.join(OUT, "final-tablet-home.png") });

  await browser.close();
  console.log("screenshots written to", OUT);
})();

