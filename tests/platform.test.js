// Platform, deep-link, export and cached-switch tests for PS4 + PS5.
// Usage: node tests/platform.test.js [baseUrl]
const path = require("path");
const { chromium } = require(path.join(__dirname, "node_modules", "playwright"));

const BASE = process.argv[2] || "http://127.0.0.1:8123/ps4errorcode/";
let passed = 0, failed = 0;
const consoleErrors = [];

function ok(name, cond, extra) {
  if (cond) { passed++; console.log("PASS", name); }
  else { failed++; console.log("FAIL", name, extra ?? ""); }
}

async function waitBoot(page) {
  await page.waitForFunction(() => document.querySelector("#code-count")?.textContent.trim() !== "", { timeout: 20000 });
  await page.waitForTimeout(200);
}

async function waitCount(page, count) {
  await page.waitForFunction((n) => document.querySelector("#code-count")?.textContent.trim() === n.toLocaleString("en-US"), count, { timeout: 20000 });
  await page.waitForTimeout(200);
}

async function search(page, q) {
  await page.fill("#search-input", q);
  await page.waitForTimeout(350);
  return page.evaluate(() => ({
    count: document.querySelector("#result-count").textContent.trim(),
    rows: [...document.querySelectorAll(".result-row")].map((r) => ({
      code: r.querySelector(".code").textContent.trim(),
      platform: r.dataset.platform,
      badges: [...r.querySelectorAll(".badge")].map((b) => b.textContent.trim()),
    })),
  }));
}

async function openFirstRow(page) {
  await page.evaluate(() => document.querySelector(".result-row-head").click());
  await page.waitForSelector(".result-row.expanded", { timeout: 5000 });
  return page.evaluate(() => ({
    code: document.querySelector(".result-row.expanded .detail-code")?.textContent.trim(),
    text: document.querySelector(".result-row.expanded .result-expand").textContent,
    links: [...document.querySelectorAll(".result-row.expanded .source-list a")].map((a) => a.getAttribute("href")),
  }));
}

async function copyLink(page) {
  return page.evaluate(async () => {
    const btn = [...document.querySelectorAll(".result-row.expanded .detail-actions .btn")].find((b) => b.textContent.trim() === "Copy link");
    btn.click();
    await new Promise((r) => setTimeout(r, 300));
    return navigator.clipboard.readText();
  });
}

async function switchTo(page, platform) {
  await page.click(`.platform-btn[data-platform="${platform}"]`);
  await page.waitForFunction((p) => document.querySelector(`.platform-btn[data-platform="${p}"]`).getAttribute("aria-pressed") === "true", platform, { timeout: 20000 });
  await page.waitForTimeout(250);
}

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(BASE).origin });
  const page = await ctx.newPage();
  const dataRequests = [];
  page.on("request", (r) => { if (/errors\.json/.test(r.url())) dataRequests.push(r.url()); });
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
  page.on("pageerror", (e) => consoleErrors.push(String(e)));

  // 1. PS4 is the default dataset
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await waitBoot(page);
  let view = await page.evaluate(() => ({
    count: document.querySelector("#code-count").textContent.trim(),
    scope: document.querySelector("#code-scope").textContent.trim(),
    h1: document.querySelector("#hero-title").textContent.trim(),
    title: document.title,
    pressed: [...document.querySelectorAll(".platform-btn")].filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.dataset.platform),
    exports: [...document.querySelectorAll("#export-links a")].map((a) => a.getAttribute("href")),
  }));
  ok("default view is PS4", view.count === "4,139" && view.scope === "PS4" && view.h1 === "PlayStation 4 Error Codes", view);
  ok("default view marks PS4 pressed", view.pressed.length === 1 && view.pressed[0] === "ps4", view.pressed);
  ok("default exports point at PS4 files", view.exports.includes("data/errors.json") && view.exports.includes("data/ps5/Error_Code.csv") === false, view.exports);
  ok("default document title names the platform", /PlayStation Error Code Database: PS4 error codes/.test(view.title), view.title);

  // 2. PS5 loads on demand and renders its own records
  await switchTo(page, "ps5");
  view = await page.evaluate(() => ({
    count: document.querySelector("#code-count").textContent.trim(),
    scope: document.querySelector("#code-scope").textContent.trim(),
    h1: document.querySelector("#hero-title").textContent.trim(),
    exports: [...document.querySelectorAll("#export-links a")].map((a) => a.getAttribute("href")),
  }));
  ok("PS5 dataset loads with 21,176 records", view.count === "21,176" && view.scope === "PS5", view);
  ok("PS5 exports point at PS5 files", view.exports.includes("data/ps5/errors.json") && view.exports.includes("data/ps5/Error_Code.csv"), view.exports);

  let r = await search(page, "CE-108255-1");
  ok("PS5 exact code search", r.rows.length === 1 && r.rows[0].code === "CE-108255-1" && r.rows[0].platform === "ps5", r.rows.slice(0, 3));
  let detail = await openFirstRow(page);
  ok("PS5 detail shows the official summary", /An error occurred with the game\/application/.test(detail.text), detail.text.slice(0, 160));
  ok("PS5 detail shows the official step", /Try updating your game/.test(detail.text), detail.text.slice(0, 240));
  ok("PS5 detail shows technical mappings", /0x80BA000C/.test(detail.text), detail.text.slice(0, 300));
  ok("PS5 detail lists PlayStation Support", /PlayStation Support/.test(detail.text)
    && detail.links.some((h) => /playstation\.com\/en-us\/support\/error-codes\/ps5\/ce-108255-1/.test(h)), detail.links.slice(0, 4));

  // 4. Copy link for a PS5 record carries the platform
  const copyUrl = await copyLink(page);
  ok("PS5 copy link includes platform and code", /platform=ps5/.test(copyUrl) && /code=CE-108255-1/.test(copyUrl), copyUrl);

  r = await search(page, "SCE_MIRANDA_AUDIO_RENDERER_ERROR_NOT_INITIALIZED");
  ok("PS5 macro search finds CE-112515-5", r.rows.some((x) => x.code === "CE-112515-5"), r.rows.slice(0, 3));
  r = await search(page, "0x816DB706");
  ok("PS5 hex search finds CE-112515-5", r.rows.some((x) => x.code === "CE-112515-5"), r.rows.slice(0, 3));

  // 5. PS5 facet counts respect the search and other groups
  await search(page, "CE-108255-1");
  await page.click("#multi-toggle-type");
  await page.waitForSelector("#multi-panel-type .multi-option", { timeout: 5000 });
  const facet = await page.evaluate(() => [...document.querySelectorAll("#multi-panel-type .multi-option")]
    .map((o) => ({ label: o.querySelector(".opt-label").textContent.trim(), count: parseInt(o.querySelector(".opt-count").textContent, 10) })));
  ok("PS5 facet counts stay within the search result", facet.length > 0 && facet.every((o) => o.count > 0 && o.count <= 1), facet);
  await page.keyboard.press("Escape");

  // 6. Switching back to PS4 is served from cache (no second request)
  const before = dataRequests.length;
  const t0 = Date.now();
  await switchTo(page, "ps4");
  const switchMs = Date.now() - t0;
  const cached = await page.evaluate(() => document.querySelector("#code-count").textContent.trim());
  ok("cached switch back to PS4", cached === "4,139", cached);
  ok("cached switch issues no new database request", dataRequests.length === before, dataRequests);
  ok("cached switch is fast", switchMs < 1000, `${switchMs} ms (includes test harness overhead)`);

  // 7. Shared hex values resolve per platform, never as one global ID
  r = await search(page, "0x80020001");
  ok("PS4 view resolves the shared hex to its PS4 record",
    r.rows.some((x) => x.code === "CE-30001-4" && x.platform === "ps4"), r.rows.slice(0, 4));

  await switchTo(page, "ps5");
  r = await search(page, "0x80020001");
  ok("PS5 view resolves the shared hex to its PS5 record",
    r.rows.some((x) => x.code === "CE-100001-2" && x.platform === "ps5"), r.rows.slice(0, 4));

  await switchTo(page, "ps4");
  r = await search(page, "CE-34878-0");
  ok("PS4 view finds the PS4 record", r.rows.length === 1 && r.rows[0].platform === "ps4", r.rows);
  await openFirstRow(page);
  const ps4Link = await copyLink(page);
  ok("PS4 copy link stays platform-free", /code=CE-34878-0/.test(ps4Link) && !/platform=/.test(ps4Link), ps4Link);

  // 7. Legacy links resolve to PS4 even with a remembered PS5 preference
  const legacyCtx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  const legacy = await legacyCtx.newPage();
  await legacy.addInitScript(() => { try { localStorage.setItem("ps4ec-platform", "ps5"); } catch (e) {} });
  await legacy.goto(BASE + "?code=CE-34878-0", { waitUntil: "domcontentloaded" });
  await waitBoot(legacy);
  const legacyView = await legacy.evaluate(() => ({
    scope: document.querySelector("#code-scope").textContent.trim(),
    rows: [...document.querySelectorAll(".result-row")].map((r) => r.dataset.code),
    expanded: Boolean(document.querySelector(".result-row.expanded")),
    search: document.querySelector("#search-input").value,
    platform: window.__state.platform,
  }));
  ok("legacy ?code= resolves to the PS4 record", legacyView.platform === "ps4" && legacyView.rows.length === 1 && legacyView.rows[0] === "CE-34878-0", legacyView);
  ok("legacy ?code= stays collapsed and filters the list", !legacyView.expanded && legacyView.search === "CE-34878-0", legacyView);

  await legacy.goto(BASE + "?q=CE-34878-0", { waitUntil: "domcontentloaded" });
  await waitBoot(legacy);
  const legacyQuery = await legacy.evaluate(() => ({ platform: window.__state.platform, rows: document.querySelectorAll(".result-row").length }));
  ok("legacy ?q= stays on PS4", legacyQuery.platform === "ps4" && legacyQuery.rows > 0, legacyQuery);

  // A link from the brief period when the Both view existed still resolves.
  await legacy.goto(BASE + "?platform=all&q=CE-34878-0", { waitUntil: "domcontentloaded" });
  await waitBoot(legacy);
  const allLink = await legacy.evaluate(() => ({ platform: window.__state.platform, rows: document.querySelectorAll(".result-row").length }));
  ok("platform=all links resolve to PS4", allLink.platform === "ps4" && allLink.rows > 0, allLink);

  // 8. A bare URL honours the remembered platform
  await legacy.goto(BASE, { waitUntil: "domcontentloaded" });
  await waitBoot(legacy);
  const remembered = await legacy.evaluate(() => ({ platform: window.__state.platform, scope: document.querySelector("#code-scope").textContent.trim() }));
  ok("bare URL honours the remembered platform", remembered.platform === "ps5" && remembered.scope === "PS5", remembered);

  // 9. Explicit PS5 deep link
  await legacy.goto(BASE + "?platform=ps5&code=CE-108255-1", { waitUntil: "domcontentloaded" });
  await waitBoot(legacy);
  const ps5Link = await legacy.evaluate(() => ({
    platform: window.__state.platform,
    rows: [...document.querySelectorAll(".result-row")].map((r) => r.dataset.code),
    expanded: Boolean(document.querySelector(".result-row.expanded")),
  }));
  ok("PS5 deep link opens the PS5 record", ps5Link.platform === "ps5" && ps5Link.rows.length === 1 && ps5Link.rows[0] === "CE-108255-1" && !ps5Link.expanded, ps5Link);
  await legacyCtx.close();

  // 10. Wrong-platform code offers the other dataset
  await switchTo(page, "ps4");
  r = await search(page, "CE-108255-1");
  ok("PS4 search of a PS5 code is empty", r.rows.length === 0 && r.count.startsWith("0"), r);
  const hint = await page.evaluate(() => {
    const btn = [...document.querySelectorAll(".state-card button")].find((b) => /Search PS5/.test(b.textContent));
    return btn ? btn.textContent.trim() : null;
  });
  ok("empty state offers the PS5 dataset", hint === "Search PS5 for CE-108255-1", hint);
  await page.click(".state-card button");
  await page.waitForTimeout(800);
  const afterHint = await page.evaluate(() => ({
    platform: window.__state.platform,
    rows: [...document.querySelectorAll(".result-row")].map((r) => r.dataset.code),
  }));
  ok("platform hint switches and keeps the query", afterHint.platform === "ps5" && afterHint.rows.length === 1 && afterHint.rows[0] === "CE-108255-1", afterHint);

  // 11. Mobile layout with the switcher
  const mctx = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  const mpage = await mctx.newPage();
  mpage.on("pageerror", (e) => consoleErrors.push("mobile: " + e));
  await mpage.goto(BASE, { waitUntil: "domcontentloaded" });
  await waitBoot(mpage);
  const mobile = await mpage.evaluate(() => {
    const btn = document.querySelector('.platform-btn[data-platform="ps5"]').getBoundingClientRect();
    return {
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      buttonHeight: Math.round(btn.height),
      switchWidth: Math.round(document.querySelector(".platform-switch").getBoundingClientRect().width),
    };
  });
  ok("mobile: no overflow with the switcher", !mobile.overflow, mobile);
  ok("mobile: platform buttons are 44px tap targets", mobile.buttonHeight >= 44, mobile);
  await mpage.click('.platform-btn[data-platform="ps5"]');
  await mpage.waitForFunction(() => document.querySelector("#code-count").textContent.trim() === "21,176", null, { timeout: 20000 });
  const mOverflow = await mpage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  ok("mobile: no overflow on the PS5 dataset", !mOverflow);
  await mctx.close();

  // 12. Exactly one database request per platform for the whole session
  const perUrl = dataRequests.reduce((acc, url) => { acc[url] = (acc[url] || 0) + 1; return acc; }, {});
  const ps4Requests = Object.entries(perUrl).filter(([u]) => /\/data\/errors\.json/.test(u));
  const ps5Requests = Object.entries(perUrl).filter(([u]) => /\/data\/ps5\/errors\.json/.test(u));
  ok("one PS4 database request", ps4Requests.length === 1 && ps4Requests[0][1] === 1, ps4Requests);
  ok("one PS5 database request", ps5Requests.length === 1 && ps5Requests[0][1] === 1, ps5Requests);

  // 13. About page still documents the sources
  const about = await ctx.newPage();
  about.on("pageerror", (e) => consoleErrors.push("about: " + e));
  await about.goto(BASE.replace(/\/$/, "") + "/about.html", { waitUntil: "domcontentloaded" });
  const aboutText = await about.evaluate(() => document.body.textContent);
  const aboutExports = await about.evaluate(() => [...document.querySelectorAll("a[href*='Error_Code']")].map((a) => a.getAttribute("href")));
  ok("about page documents both platforms", /PS4/.test(aboutText) && /PS5/.test(aboutText) && /PS5 Software ErrorLookup/.test(aboutText));
  ok("about page documents the deobfuscation source", /deobfuscation/i.test(aboutText));
  ok("about page offers the combined CSV export", aboutExports.includes("data/Error_Code.combined.csv"), aboutExports);

  ok("no console errors", consoleErrors.length === 0, consoleErrors.slice(0, 5));
  console.log(`\n${passed} passed, ${failed} failed`);
  await browser.close();
  process.exit(failed ? 1 : 0);
})();
