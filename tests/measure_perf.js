// Payload sizes and in-page latency measurements for PS4, PS5 and Both.
// Usage: node tests/measure_perf.js [baseUrl]
const path = require("path");
const fs = require("fs");
const zlib = require("zlib");
const { chromium } = require(path.join(__dirname, "node_modules", "playwright"));

const BASE = process.argv[2] || "http://127.0.0.1:8123/ps4errorcode/";
const root = path.join(__dirname, "..");
const DEBOUNCE_MS = 100;

function payload(rel) {
  const raw = fs.readFileSync(path.join(root, rel));
  return { rawBytes: raw.length, gzipBytes: zlib.gzipSync(raw, { level: 9 }).length };
}

(async () => {
  console.log(JSON.stringify({
    payload: {
      "data/errors.json": payload("data/errors.json"),
      "data/ps5/errors.json": payload("data/ps5/errors.json"),
      "data/Error_Code.combined.csv": payload("data/Error_Code.combined.csv"),
      "js/app.js": payload("js/app.js"),
      "css/app.css": payload("css/app.css"),
    },
  }, null, 2));

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  // Measure layout shift from the first paint.
  await page.addInitScript(() => {
    window.__cls = 0;
    window.__clsEntries = [];
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.hadRecentInput) continue;
          window.__cls += entry.value;
          window.__clsEntries.push({
            value: Math.round(entry.value * 10000) / 10000,
            sources: (entry.sources || []).map((s) => ({
              node: s.node ? `${s.node.nodeName}${s.node.id ? "#" + s.node.id : ""}${s.node.className ? "." + String(s.node.className).split(" ")[0] : ""}` : null,
              previous: s.previousRect ? [Math.round(s.previousRect.x), Math.round(s.previousRect.y)] : null,
              current: s.currentRect ? [Math.round(s.currentRect.x), Math.round(s.currentRect.y)] : null,
            })),
          });
        }
      }).observe({ type: "layout-shift", buffered: true });
    } catch (e) { /* unsupported */ }
  });
  const t0 = Date.now();
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.querySelector("#code-count")?.textContent.trim() !== "", { timeout: 30000 });
  const firstLoadMs = Date.now() - t0;
  await page.waitForTimeout(400);

  const nav = await page.evaluate(() => {
    const t = performance.getEntriesByType("navigation")[0];
    return {
      domContentLoadedMs: Math.round(t.domContentLoadedEventEnd),
      loadEventMs: Math.round(t.loadEventEnd),
      cls: Math.round(window.__cls * 10000) / 10000,
      clsSources: (window.__clsEntries || []).slice(0, 6),
    };
  });
  console.log(JSON.stringify({ firstLoad: { ps4ReadyMs: firstLoadMs, ...nav } }, null, 2));

  async function searchLatencies(queries) {
    return page.evaluate(async ({ queries, debounce }) => {
      const input = document.querySelector("#search-input");
      const results = document.querySelector("#results");
      const rows = [];
      for (const q of queries) {
        // Completion signal: the results container is re-rendered after the
        // debounce, even when the new query yields the same result count.
        const done = new Promise((resolve) => {
          const observer = new MutationObserver(() => {
            observer.disconnect();
            resolve();
          });
          observer.observe(results, { childList: true, subtree: true });
          setTimeout(() => { observer.disconnect(); resolve(); }, 3000);
        });
        const start = performance.now();
        input.value = q;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await done;
        const total = Math.round(performance.now() - start);
        rows.push({ q, totalMs: total, workMs: Math.max(0, total - debounce) });
      }
      return rows;
    }, { queries, debounce: DEBOUNCE_MS });
  }

  function summarise(samples, key) {
    const values = samples.map((s) => s[key]).sort((a, b) => a - b);
    return {
      samples: values.length,
      min: values[0],
      median: values[Math.floor(values.length / 2)],
      max: values[values.length - 1],
      allUnder100ms: values.every((v) => v < 100),
    };
  }

  const ps4Queries = ["CE-34878-0", "ce348780", "EAGAIN", "0x80BA000C", "trophy", "SU-", "NW-31", "e-8222d405", "wc-403", "np-36006"];
  let search = await searchLatencies(ps4Queries);
  console.log(JSON.stringify({
    ps4Search: {
      samples: search,
      endToEnd: summarise(search, "totalMs"),
      workAfterDebounce: summarise(search, "workMs"),
    },
  }, null, 2));

  // PS4 filter latency (no debounce involved). Clear the search first so the
  // facet options are computed over the full dataset.
  await page.fill("#search-input", "");
  await page.waitForTimeout(300);
  const filterLatency = await page.evaluate(async () => {
    const toggle = (key) => document.querySelector(`#multi-toggle-${key}`).click();
    const check = (key, value) => document.querySelector(`#multi-panel-${key} input[value="${value}"]`).click();
    const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const floorStart = performance.now();
    await frames();
    const rafFloorMs = Math.round((performance.now() - floorStart) * 10) / 10;
    const samples = [];
    const measure = async (label, run) => {
      const t0 = performance.now();
      await run();
      await frames();
      samples.push({ label, ms: Math.round((performance.now() - t0) * 10) / 10 });
    };
    await measure("open Error Family panel", () => toggle("family"));
    await measure("select CE", () => check("family", "CE"));
    await measure("add CD (OR within group)", () => check("family", "CD"));
    await measure("remove CD", () => check("family", "CD"));
    await measure("open Error Type panel", () => toggle("type"));
    await measure("select Network", () => check("type", "Network"));
    await measure("remove Network", () => check("type", "Network"));
    await measure("open advanced panel", () => document.querySelector("#more-filters").click());
    await measure("open Component panel", () => toggle("component"));
    await measure("select Wi-Fi", () => check("component", "Wi-Fi"));
    await measure("clear all filters", () => document.querySelector("#clear-filters").click());
    return { samples, rafFloorMs };
  });
  const filterMs = filterLatency.samples.map((s) => s.ms);
  console.log(JSON.stringify({
    ps4Filter: {
      rafFloorMs: filterLatency.rafFloorMs,
      samples: filterLatency.samples,
      min: Math.min(...filterMs),
      median: filterMs.slice().sort((a, b) => a - b)[Math.floor(filterMs.length / 2)],
      max: Math.max(...filterMs),
      netMaxMs: Math.round((Math.max(...filterMs) - filterLatency.rafFloorMs) * 10) / 10,
      allUnder100ms: filterMs.every((m) => m < 100),
    },
  }, null, 2));

  // Platform switching: first PS5 load (network + parse), cached returns, Both.
  const switchOnce = async (id) => page.evaluate(async (platform) => {
    const btn = document.querySelector(`.platform-btn[data-platform="${platform}"]`);
    const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const floorStart = performance.now();
    await frames();
    const rafFloorMs = Math.round((performance.now() - floorStart) * 10) / 10;
    const t0 = performance.now();
    btn.click();
    await new Promise((resolve) => {
      const tick = () => {
        if (btn.getAttribute("aria-pressed") === "true") resolve();
        else if (performance.now() - t0 > 60000) resolve();
        else requestAnimationFrame(tick);
      };
      tick();
    });
    await frames();
    return {
      platform,
      ms: Math.round((performance.now() - t0) * 10) / 10,
      netMs: Math.round((performance.now() - t0 - rafFloorMs) * 10) / 10,
      records: Number(document.querySelector("#code-count").textContent.replace(/,/g, "")),
    };
  }, id);

  const switches = [];
  switches.push({ step: "PS4 -> PS5 (first load)", ...(await switchOnce("ps5")) });
  switches.push({ step: "PS5 -> PS4 (cached)", ...(await switchOnce("ps4")) });
  switches.push({ step: "PS4 -> PS5 (cached)", ...(await switchOnce("ps5")) });
  switches.push({ step: "PS5 -> Both (builds merged view)", ...(await switchOnce("all")) });
  switches.push({ step: "Both -> PS4 (cached)", ...(await switchOnce("ps4")) });
  switches.push({ step: "PS4 -> Both (cached)", ...(await switchOnce("all")) });
  console.log(JSON.stringify({ platformSwitch: switches }, null, 2));

  const cachedSwitches = switches.filter((s) => !/first load|builds merged/.test(s.step));
  console.log(JSON.stringify({
    cachedSwitch: {
      samples: cachedSwitches.map((s) => s.netMs),
      maxNetMs: Math.max(...cachedSwitches.map((s) => s.netMs)),
      target: 150,
      allUnder150ms: cachedSwitches.every((s) => s.netMs < 150),
    },
  }, null, 2));

  // PS5 search + filters
  await switchOnce("ps5");
  await page.evaluate(() => { document.querySelector("#search-input").value = ""; document.querySelector("#search-input").dispatchEvent(new Event("input", { bubbles: true })); });
  await page.waitForTimeout(300);
  const ps5Queries = ["CE-108255-1", "ce1082551", "SCE_MIRANDA_AUDIO_RENDERER_ERROR_NOT_INITIALIZED", "0x816DB706", "0x80020001", "CE-10", "WS-116", "PS VR2"];
  search = await searchLatencies(ps5Queries);
  console.log(JSON.stringify({
    ps5Search: {
      samples: search,
      endToEnd: summarise(search, "totalMs"),
      workAfterDebounce: summarise(search, "workMs"),
    },
  }, null, 2));

  // Clear the last query so the facet options are computed over the dataset.
  await page.evaluate(() => {
    const input = document.querySelector("#search-input");
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.waitForTimeout(300);

  const ps5Filter = await page.evaluate(async () => {
    const toggle = (key) => document.querySelector(`#multi-toggle-${key}`).click();
    const check = (key, value) => {
      const box = document.querySelector(`#multi-panel-${key} input[value="${value}"]`);
      if (box) box.click();
      return Boolean(box);
    };
    const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const floorStart = performance.now();
    await frames();
    const rafFloorMs = Math.round((performance.now() - floorStart) * 10) / 10;
    const samples = [];
    const measure = async (label, run) => {
      const t0 = performance.now();
      const applied = await run();
      await frames();
      samples.push({ label, ms: Math.round((performance.now() - t0) * 10) / 10, applied });
    };
    await measure("open Error Family panel", () => toggle("family"));
    await measure("select CE", () => check("family", "CE"));
    await measure("select WS", () => check("family", "WS"));
    await measure("open Error Type panel", () => toggle("type"));
    await measure("select Service", () => check("type", "Service"));
    await measure("open Component panel", () => toggle("component"));
    await measure("clear all filters", () => { document.querySelector("#clear-filters").click(); return true; });
    return { samples, rafFloorMs };
  });
  const ps5Ms = ps5Filter.samples.map((s) => s.ms);
  console.log(JSON.stringify({
    ps5Filter: {
      rafFloorMs: ps5Filter.rafFloorMs,
      samples: ps5Filter.samples,
      min: Math.min(...ps5Ms),
      median: ps5Ms.slice().sort((a, b) => a - b)[Math.floor(ps5Ms.length / 2)],
      max: Math.max(...ps5Ms),
      netMaxMs: Math.round((Math.max(...ps5Ms) - ps5Filter.rafFloorMs) * 10) / 10,
      allUnder100ms: ps5Ms.every((m) => m < 100),
    },
  }, null, 2));

  const memory = await page.evaluate(() => (performance.memory
    ? { usedJSHeapMB: Math.round(performance.memory.usedJSHeapSize / 1048576), totalJSHeapMB: Math.round(performance.memory.totalJSHeapSize / 1048576) }
    : null));
  console.log(JSON.stringify({ memoryAfterBothViews: memory }, null, 2));

  await browser.close();
})();
