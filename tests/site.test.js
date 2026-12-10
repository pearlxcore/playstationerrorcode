// Browser acceptance tests for the v2 site (Playwright, no test framework).
// Usage: node tests/site.test.js [baseUrl]
const path = require("path");
const { chromium } = require(path.join(__dirname, "node_modules", "playwright"));

const BASE = process.argv[2] || "http://127.0.0.1:8123/ps4errorcode/";
let passed = 0, failed = 0;
const consoleErrors = [];

function ok(name, cond, extra) {
  if (cond) { passed++; console.log("PASS", name); }
  else { failed++; console.log("FAIL", name, extra ?? ""); }
}

async function search(page, q) {
  await page.fill("#search-input", q);
  await page.waitForFunction(() => !document.querySelector("#result-count").textContent.includes("Loading"), null, { timeout: 10000 });
  await page.waitForTimeout(250); // debounce + render
  return page.evaluate(() => ({
    count: document.querySelector("#result-count").textContent.trim(),
    codes: [...document.querySelectorAll(".result-row .code")].map((n) => n.textContent.trim()),
  }));
}

async function openDetail(page, code) {
  await page.evaluate((c) => {
    const row = [...document.querySelectorAll(".result-row")].find((r) => r.querySelector(".code").textContent.trim() === c);
    if (row) row.querySelector(".result-row-head").click();
  }, code);
  await page.waitForSelector(".result-row.expanded", { timeout: 5000 });
  return page.evaluate(() => ({
    title: document.querySelector(".result-row.expanded .detail-code")?.textContent.trim(),
    text: document.querySelector(".result-row.expanded .result-expand").textContent,
    url: location.search,
  }));
}

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
  page.on("pageerror", (e) => consoleErrors.push(String(e)));

  // 1. boot
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.querySelector("#code-count").textContent.trim() !== "", { timeout: 15000 });
  const boot = await page.evaluate(() => ({
    count: document.querySelector("#code-count").textContent,
    snapshot: document.querySelector("#snapshot-date").textContent,
    addLink: document.querySelector("a[href*='issues/new']")?.getAttribute("href") || null,
    chips: document.querySelectorAll(".chip").length,
  }));
  ok("boot: code count populated", /^[\d,]+$/.test(boot.count), boot.count);
  ok("boot: snapshot date", boot.snapshot.trim() !== "" && boot.snapshot !== "unknown", boot.snapshot);
  ok("boot: add-code GitHub link", Boolean(boot.addLink && boot.addLink.includes("github.com")), boot.addLink);
  ok("boot: popular chips removed", boot.chips === 0, boot.chips);

  // 2. exact code search
  let r = await search(page, "CE-34878-0");
  ok("exact CE-34878-0 first", r.codes[0] === "CE-34878-0", r.codes.slice(0, 3));

  // 3. without hyphens / lowercase / partial
  r = await search(page, "ce348780");
  ok("no-hyphen search", r.codes.includes("CE-34878-0"), r.codes.slice(0, 3));
  r = await search(page, "ce-34878-0");
  ok("lowercase search", r.codes[0] === "CE-34878-0", r.codes.slice(0, 3));
  r = await search(page, "ce-348");
  ok("partial search", r.codes.includes("CE-34878-0"), r.codes.slice(0, 5));

  // 4. macro + aliases
  r = await search(page, "SCE_KERNEL_ERROR_EAGAIN");
  ok("macro search finds CE-30035-1", r.codes.includes("CE-30035-1"), r.codes.slice(0, 3));
  let d = await openDetail(page, "CE-30035-1");
  ok("CE-30035-1 both aliases shown", d.text.includes("EAGAIN") && d.text.includes("EWOULDBLOCK"));

  // 5. hex with/without 0x
  r = await search(page, "0x80BA000C");
  ok("hex search (0x)", r.codes.includes("CE-34878-0"), r.codes.slice(0, 3));
  r = await search(page, "80ba000c");
  ok("hex search (bare)", r.codes.includes("CE-34878-0"), r.codes.slice(0, 3));

  // 6. seed codes present
  for (const code of ["NP-36006-5", "WS-38495-9", "E-8222D405", "WC-40360-3"]) {
    r = await search(page, code);
    ok(`seed code ${code}`, r.codes.includes(code), r.codes.slice(0, 3));
  }

  // 7. description keyword
  r = await search(page, "trophy");
  ok("keyword 'trophy' finds NP-36006-5", r.codes.includes("NP-36006-5"), r.codes.slice(0, 5));

  // 8. unknown query -> empty state
  r = await search(page, "ZZ-99999-9");
  ok("unknown query empty state", r.count.startsWith("0") && (await page.$(".state-card")) !== null, r.count);

  // 9. detail view contents + deep link
  await search(page, "CE-34878-0");
  d = await openDetail(page, "CE-34878-0");
  ok("detail opens with code", d.title === "CE-34878-0", d.title);
  ok("detail has mappings", /0x80BA000C/.test(d.text));
  ok("detail has sources", /Sources/.test(d.text) && /playstation\.com/.test(d.text));
  ok("URL carries code", d.url.includes("code=CE-34878-0"), d.url);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.querySelector("#code-count")?.textContent.trim() !== "", { timeout: 15000 });
  // Results are queried off the main thread, so wait for the row, not just the header.
  await page.waitForFunction(() => document.querySelectorAll(".result-row").length === 1, null, { timeout: 15000 });
  const afterReload = await page.evaluate(() => ({
    detailVisible: Boolean(document.querySelector(".result-row.expanded")),
    urlHasCode: location.search.includes("code=CE-34878-0"),
    searchValue: document.querySelector("#search-input").value,
    rowCount: document.querySelectorAll(".result-row").length,
  }));
  ok("deep link reload: filtered to code, kept collapsed", afterReload.urlHasCode && !afterReload.detailVisible && afterReload.searchValue === "CE-34878-0" && afterReload.rowCount === 1, afterReload);

  // 9a. no confidence classification anywhere on the page
  const conf = await page.evaluate(() => ({
    statusFilter: Boolean(document.querySelector("#filter-status")),
    badges: [...document.querySelectorAll(".badge")].map((b) => b.textContent.trim()),
    bodyText: document.body.textContent,
  }));
  ok("no confidence filter control", !conf.statusFilter, conf.statusFilter);
  ok("no confidence badges", conf.badges.every((t) => !/Official|Community|Legacy/i.test(t)), conf.badges);
  ok("no 'Legacy' or 'Confidence' copy", !/Legacy|Confidence/.test(conf.bodyText));

  // 9a2. shared URL with obsolete status param still loads
  await page.goto(BASE + "?status=official&q=CE-34878-0", { waitUntil: "domcontentloaded" });
  // "Loading database..." is non-empty, so wait for a rendered result instead.
  await page.waitForFunction(() => {
    const t = document.querySelector("#result-count").textContent;
    return t.trim() !== "" && !t.includes("Loading");
  }, null, { timeout: 15000 });
  await page.waitForFunction(() => document.querySelectorAll(".result-row").length > 0, null, { timeout: 15000 });
  const obsolete = await page.evaluate(() => ({
    rows: [...document.querySelectorAll(".result-row .code")].map((n) => n.textContent.trim()),
    statusSelect: Boolean(document.querySelector("#filter-status")),
  }));
  ok("obsolete ?status= loads without errors", obsolete.rows.includes("CE-34878-0") && !obsolete.statusSelect, obsolete);
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.querySelector("#code-count").textContent.trim() !== "", { timeout: 15000 });
  await page.waitForTimeout(300);

  // 9b. legacy code shows human source name
  await search(page, "CE-32834-0");
  const leg = await openDetail(page, "CE-32834-0");
  ok("legacy code shows 'Community Database'", /Community Database/.test(leg.text), leg.text.slice(0, 200));

  // 9c. back returns to collapsed list
  await search(page, "CE-34878-0");
  await openDetail(page, "CE-34878-0");
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.querySelector("#code-count")?.textContent.trim() !== "", { timeout: 15000 });
  await page.goBack();
  await page.waitForSelector("#search-input", { timeout: 15000 });
  await page.waitForFunction(() => document.querySelectorAll(".result-row").length > 0, null, { timeout: 15000 });
  await page.waitForTimeout(200);
  const backState = await page.evaluate(() => ({
    expanded: Boolean(document.querySelector(".result-row.expanded")),
    urlHasCode: location.search.includes("code="),
  }));
  ok("back returns to collapsed list", !backState.expanded && !backState.urlHasCode, backState);

  // 9b. collapse control returns to a single row
  await search(page, "CE-34878-0");
  await openDetail(page, "CE-34878-0");
  await page.evaluate(() => {
    const row = document.querySelector(".result-row.expanded");
    const btn = [...row.querySelectorAll(".detail-actions .btn")].find((b) => b.textContent.trim() === "Collapse");
    btn.click();
  });
  await page.waitForTimeout(200);
  const collapsed = await page.evaluate(() => ({
    expanded: Boolean(document.querySelector(".result-row.expanded")),
    urlHasCode: location.search.includes("code="),
    rows: document.querySelectorAll(".result-row").length,
  }));
  ok("collapse returns to single row", !collapsed.expanded && !collapsed.urlHasCode && collapsed.rows > 0, collapsed);

  // 10. keyboard shortcuts
  await page.click("body", { position: { x: 5, y: 5 } });
  await page.keyboard.press("/");
  const focused = await page.evaluate(() => document.activeElement.id);
  ok("'/' focuses search", focused === "search-input", focused);
  await page.fill("#search-input", "CE-34878-0");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  await page.keyboard.press("Escape"); // first Escape closes an open detail, second clears the query
  await page.waitForTimeout(300);
  const cleared = await page.evaluate(() => document.querySelector("#search-input").value);
  ok("Escape clears query", cleared === "", cleared);

  // 11. advanced filters: multi-select, counts, chips, URL, relax suggestions
  await page.click("#multi-toggle-family");
  await page.waitForSelector("#multi-panel-family .multi-option", { timeout: 5000 });
  const famOptions = await page.evaluate(() =>
    [...document.querySelectorAll("#multi-panel-family .multi-option")].map((o) => o.textContent));
  ok("family options list every prefix", famOptions.length === 9 && famOptions.some((t) => t.startsWith("CE")), famOptions.length);
  await page.check('#multi-panel-family input[value="CE"]');
  await page.waitForTimeout(300);
  const ceState = await page.evaluate(() => ({
    result: document.querySelector("#result-count").textContent,
    url: location.search,
    pills: [...document.querySelectorAll(".pill")].map((p) => p.textContent.trim()),
  }));
  ok("family filter narrows results", ceState.result.startsWith("3,476"), ceState.result);
  ok("family filter writes URL", ceState.url.includes("family=CE"), ceState.url);
  ok("active filter chip shown", ceState.pills.length === 1, ceState.pills);

  // cascading counts: type options reflect the CE selection
  await page.click("#multi-toggle-type");
  await page.waitForSelector("#multi-panel-type .multi-option", { timeout: 5000 });
  const typeCounts = await page.evaluate(() =>
    [...document.querySelectorAll("#multi-panel-type .multi-option")].map((o) => parseInt(o.querySelector(".opt-count").textContent, 10)));
  ok("cascading option counts", typeCounts.length > 0 && typeCounts.every((c) => c > 0 && c <= 3476), typeCounts);

  // OR within a group: adding CD widens the selection
  await page.click("#multi-toggle-family");
  await page.check('#multi-panel-family input[value="CD"]');
  await page.waitForTimeout(300);
  const orState = await page.evaluate(() => ({
    result: parseInt(document.querySelector("#result-count").textContent.replace(/,/g, ""), 10),
    url: location.search,
  }));
  ok("OR within a group widens results", orState.result === 3477 && decodeURIComponent(orState.url).includes("family=CE,CD"), orState);

  // AND across groups: adding a type narrows them
  await page.click("#multi-toggle-type");
  await page.check('#multi-panel-type input[value="Network"]');
  await page.waitForTimeout(300);
  const andState = await page.evaluate(() => ({
    result: parseInt(document.querySelector("#result-count").textContent.replace(/,/g, ""), 10),
    url: location.search,
  }));
  ok("AND across groups narrows results", andState.result > 0 && andState.result < 3477 && andState.url.includes("type=Network"), andState);

  // back to a single family selection, then remove a chip
  await page.click("#multi-toggle-family");
  await page.uncheck('#multi-panel-family input[value="CD"]');
  await page.waitForTimeout(300);
  await page.keyboard.press("Escape"); // close the panel so chips are clickable
  await page.waitForTimeout(200);
  await page.click(".pill .pill-remove");
  await page.waitForTimeout(300);
  const afterRemove = await page.evaluate(() => ({
    result: parseInt(document.querySelector("#result-count").textContent.replace(/,/g, ""), 10),
    url: location.search,
    pills: [...document.querySelectorAll(".pill")].map((p) => p.textContent.trim()),
  }));
  ok("chip removes its filter", afterRemove.result === 480 && afterRemove.pills.length === 1 && afterRemove.pills[0].startsWith("Error Type"), afterRemove);

  await page.click(".pill .pill-remove");
  await page.waitForTimeout(300);

  // first option toggles on AND off with real mouse clicks (chips must not
  // intercept clicks over the open panel). Re-measure before each click: the
  // result list re-renders between clicks, so a cached screen position can
  // point at a different element after the browser clamps the scroll.
  await page.click("#multi-toggle-family");
  await page.waitForSelector("#multi-panel-family .multi-option", { timeout: 5000 });
  const firstOptionPoint = () => page.evaluate(() => {
    const label = document.querySelector('#multi-panel-family input[value="CD"]').closest("label");
    const r = label.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  let firstBox = await firstOptionPoint();
  await page.mouse.click(firstBox.x, firstBox.y);
  await page.waitForTimeout(300);
  const firstOn = await page.evaluate(() => document.querySelector('#multi-panel-family input[value="CD"]').checked);
  ok("first option checks with a real click", firstOn === true, firstOn);
  firstBox = await firstOptionPoint();
  await page.mouse.click(firstBox.x, firstBox.y);
  await page.waitForTimeout(300);
  const firstOff = await page.evaluate(() => ({
    checked: document.querySelector('#multi-panel-family input[value="CD"]').checked,
    result: document.querySelector("#result-count").textContent,
  }));
  ok("first option unchecks with a real click", firstOff.checked === false && firstOff.result.startsWith("4,139"), firstOff);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);

  // clear all filters
  await page.click("#clear-filters");
  await page.waitForTimeout(300);
  const clearedFilters = await page.evaluate(() => ({
    result: document.querySelector("#result-count").textContent,
    url: location.search,
  }));
  ok("clear all resets filters", clearedFilters.result.startsWith("4,139") && !clearedFilters.url.includes("family"), clearedFilters);

  // shared filter URL loads state
  await page.goto(BASE + "?family=CE,NW&type=Network&trouble=1&sort=code", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.querySelector("#result-count").textContent.trim() !== "" && !document.querySelector("#result-count").textContent.includes("Loading"), { timeout: 15000 });
  await page.waitForTimeout(400);
  const shared = await page.evaluate(() => ({
    pills: [...document.querySelectorAll(".pill")].map((p) => p.textContent.trim()),
    trouble: document.querySelector("#filter-trouble").checked,
    sort: document.querySelector("#sort-select").value,
  }));
  ok("shared filter URL restores state", shared.pills.length === 4 && shared.trouble && shared.sort === "code", shared);

  // obsolete parameters are ignored
  await page.goto(BASE + "?facility=Network%20stack&status=official", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.querySelector("#result-count").textContent.trim().startsWith("4,139"), null, { timeout: 15000 });
  const obsoleteFilters = await page.evaluate(() => ({
    result: document.querySelector("#result-count").textContent,
    pills: document.querySelectorAll(".pill").length,
  }));
  ok("obsolete params ignored, page loads", obsoleteFilters.result.startsWith("4,139") && obsoleteFilters.pills === 0, obsoleteFilters);

  // empty-result relax suggestions
  await page.goto(BASE + "?symptom=Disc+reading+failure&component=Bluetooth&trouble=1", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.querySelector("#result-count").textContent.trim() !== "" && !document.querySelector("#result-count").textContent.includes("Loading"), { timeout: 15000 });
  await page.waitForTimeout(400);
  const relax = await page.evaluate(() => ({
    result: document.querySelector("#result-count").textContent,
    suggestions: [...document.querySelectorAll(".relax-btn")].map((b) => b.textContent.trim()),
  }));
  ok("empty state suggests relaxing filters", relax.result.startsWith("0") && relax.suggestions.length > 0, relax);
  if (relax.suggestions.length) {
    await page.click(".relax-btn");
    await page.waitForTimeout(400);
    const relaxed = await page.evaluate(() => ({
      result: document.querySelector("#result-count").textContent,
      pills: [...document.querySelectorAll(".pill")].map((p) => p.textContent.trim()),
    }));
    ok("relax suggestion widens results", !relaxed.result.startsWith("0"), relaxed);
  }

  // keyboard: Escape closes an open filter panel
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.querySelector("#code-count")?.textContent.trim() !== "", { timeout: 15000 });
  await page.waitForTimeout(400);
  await page.click("#multi-toggle-symptom");
  await page.waitForSelector("#multi-panel-symptom .multi-option", { timeout: 5000 });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  const panelClosed = await page.evaluate(() => document.querySelector("#multi-panel-symptom").hidden);
  ok("Escape closes an open filter panel", panelClosed === true, panelClosed);

  // related chip under an active filter still opens its detail (pinned target)
  await page.goto(BASE + "?code=CE-34878-0&component=Wi-Fi", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.querySelector("#code-count")?.textContent.trim() !== "", { timeout: 15000 });
  await page.waitForTimeout(500);
  const pinned = await page.evaluate(() => ({
    rows: [...document.querySelectorAll(".result-row")].map((r) => r.dataset.code),
    pills: document.querySelectorAll(".pill").length,
  }));
  ok("deep-linked code pinned under an excluding filter", pinned.rows[0] === "CE-34878-0" && pinned.pills === 1, pinned);
  await page.evaluate(() => document.querySelector(".result-row-head").click());
  await page.waitForSelector(".result-row.expanded", { timeout: 5000 });
  await page.waitForSelector(".result-row.expanded .related .chip", { timeout: 5000 });
  const hasRelated = await page.evaluate(() => document.querySelectorAll(".related .chip, .related button").length);
  ok("pinned code expands with related chips", hasRelated > 0, hasRelated);
  await page.evaluate(() => document.querySelector(".related .chip, .related button").click());
  await page.waitForTimeout(500);
  const afterRelated = await page.evaluate(() => {
    const open = document.querySelector(".result-row.expanded");
    return {
      openCode: open ? open.dataset.code : null,
      hasDetail: Boolean(open && open.querySelector(".classification")),
      filterKept: document.querySelectorAll(".pill").length === 1,
    };
  });
  ok("related chip opens its detail despite the filter", afterRelated.openCode === "CE-30001-4" && afterRelated.hasDetail && afterRelated.filterKept, afterRelated);

  // leave a clean page for the following tests
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.querySelector("#code-count")?.textContent.trim() !== "", { timeout: 15000 });
  await page.waitForTimeout(300);

  // 12. theme toggle + persistence
  const t0 = await page.evaluate(() => document.documentElement.dataset.theme);
  await page.click("#theme-toggle");
  const t1 = await page.evaluate(() => document.documentElement.dataset.theme);
  ok("theme toggle flips", t0 !== t1, `${t0} -> ${t1}`);
  await page.reload({ waitUntil: "domcontentloaded" });
  const t2 = await page.evaluate(() => document.documentElement.dataset.theme);
  ok("theme persists", t2 === t1, `${t1} -> ${t2}`);

  // 13. XSS rendered as text
  r = await search(page, "<img src=x onerror=alert(1)>");
  const imgCount = await page.evaluate(() => document.querySelectorAll("#results img").length);
  ok("malicious text not injected", imgCount === 0, imgCount);

  // 14. load-more batching
  await search(page, "CE-");
  const loadMoreVisible = await page.evaluate(() => !document.querySelector("#load-more").hidden);
  ok("batched results with load-more", loadMoreVisible);
  const domRows = await page.evaluate(() => document.querySelectorAll(".result-row").length);
  ok("DOM row count bounded (<=40)", domRows <= 40, domRows);

  // 15. CSV still available at public path
  const csvRes = await page.request.get(BASE.replace(/\/$/, "") + "/Error_Code.csv");
  ok("Error_Code.csv available", csvRes.status() === 200, csvRes.status());

  // 16. mobile layout
  const mctx = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  const mpage = await mctx.newPage();
  mpage.on("pageerror", (e) => consoleErrors.push("mobile: " + e));
  await mpage.goto(BASE, { waitUntil: "domcontentloaded" });
  await mpage.waitForFunction(() => document.querySelector("#code-count").textContent.trim() !== "", { timeout: 15000 });
  const overflow = await mpage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  ok("mobile 375: no horizontal overflow", !overflow);
  const tapTarget = await mpage.evaluate(() => {
    const el = document.querySelector("#search-input");
    return el ? el.getBoundingClientRect().height : 0;
  });
  ok("mobile: search input >= 44px", tapTarget >= 44, tapTarget);
  await search(mpage, "CE-34878-0");
  const mOverflow2 = await mpage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  ok("mobile: no overflow with results", !mOverflow2);

  // 17. reduced motion
  const rctx = await browser.newContext({ viewport: { width: 1024, height: 800 }, reducedMotion: "reduce" });
  const rpage = await rctx.newPage();
  await rpage.goto(BASE, { waitUntil: "domcontentloaded" });
  await rpage.waitForFunction(() => document.querySelector("#code-count")?.textContent.trim() !== "", { timeout: 15000 });
  const dur = await rpage.evaluate(() => getComputedStyle(document.querySelector(".result-row")).transitionDuration);
  ok("reduced motion honoured", parseFloat(dur) <= 0.01, dur);

  // 18. error + retry state
  const ectx = await browser.newContext();
  const epage = await ectx.newPage();
  await epage.route("**/data/errors.json", (route) => route.fulfill({ status: 500, body: "boom" }));
  await epage.goto(BASE, { waitUntil: "domcontentloaded" });
  await epage.waitForSelector(".state-card button", { timeout: 10000 });
  ok("fetch failure shows retry UI", true);
  await epage.unroute("**/data/errors.json");
  await epage.click(".state-card button");
  await epage.waitForFunction(() => document.querySelector("#code-count")?.textContent.trim() !== "", { timeout: 15000 });
  ok("retry recovers", true);

  // 19. deep link opens as a filtered list (no auto-expand)
  const dpage = await ctx.newPage();
  await dpage.goto(BASE + "?code=SU-41283-8", { waitUntil: "domcontentloaded" });
  await dpage.waitForFunction(() => document.querySelector("#code-count")?.textContent.trim() !== "", { timeout: 15000 });
  await dpage.waitForTimeout(400);
  const deepLink = await dpage.evaluate(() => ({
    searchValue: document.querySelector("#search-input").value,
    rowCount: document.querySelectorAll(".result-row").length,
    codeShown: document.querySelector(".result-row .code")?.textContent.trim(),
    expanded: Boolean(document.querySelector(".result-row.expanded")),
  }));
  ok("deep link filters list to the code", deepLink.rowCount === 1 && deepLink.codeShown === "SU-41283-8", deepLink);
  ok("deep link stays collapsed on load", !deepLink.expanded, deepLink);
  await dpage.close();

  // 20. back-to-top button
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(500);
  const btt = await page.evaluate(() => ({
    visible: document.querySelector("#back-to-top").classList.contains("visible"),
  }));
  ok("back-to-top appears when scrolled", btt.visible, btt);
  await page.click("#back-to-top");
  await page.waitForTimeout(1200);
  const backHome = await page.evaluate(() => window.scrollY);
  ok("back-to-top returns to top", backHome === 0, backHome);

  // summary
  ok("no console errors", consoleErrors.length === 0, consoleErrors.slice(0, 5));
  console.log(`\n${passed} passed, ${failed} failed`);
  await browser.close();
  process.exit(failed ? 1 : 0);
})();
