// Payload sizes + in-page search latency measurements.
const path = require("path");
const fs = require("fs");
const zlib = require("zlib");
const { chromium } = require(path.join(__dirname, "node_modules", "playwright"));

const BASE = process.argv[2] || "http://127.0.0.1:8123/ps4errorcode/";
const root = path.join(__dirname, "..");

(async () => {
  const raw = fs.readFileSync(path.join(root, "data", "errors.json"));
  const gz = zlib.gzipSync(raw, { level: 9 });
  console.log(JSON.stringify({
    errorsJsonBytes: raw.length,
    errorsJsonGzipBytes: gz.length,
    appJsBytes: fs.statSync(path.join(root, "js", "app.js")).size,
    appCssBytes: fs.statSync(path.join(root, "css", "app.css")).size,
  }, null, 2));

  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForFunction(() => document.querySelector("#code-count")?.textContent.trim() !== "");

  const latencies = await page.evaluate(async () => {
    const queries = ["CE-34878-0", "ce348780", "EAGAIN", "0x80BA000C", "trophy", "SU-", "NW-31", "e-8222d405", "wc-403", "np-36006"];
    const input = document.querySelector("#search-input");
    const results = [];
    for (const q of queries) {
      const before = document.querySelector("#result-count").textContent;
      const t0 = performance.now();
      input.value = q;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      // wait for debounce (100ms) + render; poll for a change or timeout
      await new Promise((resolve) => {
        const start = performance.now();
        const tick = () => {
          const now = document.querySelector("#result-count").textContent;
          if (now !== before && performance.now() - t0 > 100) return resolve();
          if (performance.now() - start > 2000) return resolve();
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      results.push(Math.round(performance.now() - t0));
    }
    return results;
  });
  latencies.sort((a, b) => a - b);
  console.log(JSON.stringify({
    searchLatencyMs_includingDebounce: {
      samples: latencies.length,
      min: latencies[0],
      median: latencies[Math.floor(latencies.length / 2)],
      max: latencies[latencies.length - 1],
    },
  }, null, 2));

  // Filter latency: pure filter+render time (no debounce involved).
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
  const ms = filterLatency.samples.map((s) => s.ms);
  console.log(JSON.stringify({
    filterLatencyMs: {
      rafFloorMs: filterLatency.rafFloorMs,
      samples: filterLatency.samples,
      min: Math.min(...ms),
      median: ms.slice().sort((a, b) => a - b)[Math.floor(ms.length / 2)],
      max: Math.max(...ms),
      allUnder100ms: ms.every((m) => m < 100),
      netMaxMs: Math.round((Math.max(...ms) - filterLatency.rafFloorMs) * 10) / 10,
    },
  }, null, 2));

  await browser.close();
})();
