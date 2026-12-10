// Fetch PS5 sources that are reachable by plain HTTP: the apewalkers
// ErrorLookup CSV, PlayStation Support PS5 detail pages and PS5 support docs.
//
// Usage: node tools/fetch_ps5_official.mjs [--only docs|codes|csv]
//
// Every attempt is recorded in research/snapshots/ps5-fetch-manifest.json
// (requested URL, final URL, HTTP status, byte count, SHA-256, local date).
// psdevwiki pages are Cloudflare-protected and are captured through the
// in-app browser instead; they are described in ps5-captured-sources.json.
import { writeFile, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "research", "snapshots");
const manifestPath = join(outDir, "ps5-fetch-manifest.json");

const localDate = () => {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const codes = JSON.parse(await readFile(join(outDir, "ps5-official-codes.json"), "utf8"));

const docs = [
  { id: "official-ps5-safe-mode", url: "https://www.playstation.com/en-us/support/hardware/safe-mode-playstation/" },
  { id: "official-ps5-reinstall-system-software", url: "https://www.playstation.com/en-us/support/hardware/reinstall-playstation-system-software-safe-mode/" },
  { id: "official-ps5-system-software", url: "https://www.playstation.com/en-us/support/hardware/ps5/system-software/" },
  { id: "official-ps5-game-launch", url: "https://www.playstation.com/en-us/support/games/game-launch-issues/" },
];

// A few codes are published only in some regional indexes; try en-us first.
const regions = ["en-us", "en-gb", "en-au"];

const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : null;

const targets = [];
if (only === "csv") {
  targets.push({
    id: "ps5-default.csv", file: "ps5-default.csv", type: "community_csv",
    urls: ["https://raw.githubusercontent.com/apewalkers/PS5-Software-ErrorLookup/main/Default.csv"],
  });
}
if (only !== "codes" && only !== "csv") {
  for (const d of docs) targets.push({ id: d.id, file: `${d.id}.html`, type: "official_doc", urls: [d.url] });
}
if (only !== "docs" && only !== "csv") {
  for (const c of codes) {
    targets.push({
      id: `official-ps5-detail-${c}`, file: `official-ps5-detail-${c}.html`, type: "official_detail", code: c,
      urls: regions.map((r) => `https://www.playstation.com/${r}/support/error-codes/ps5/${c}/`),
    });
  }
}

const today = localDate();
let manifest = { fetchedOn: today, sources: [] };
try {
  manifest = JSON.parse(await readFile(manifestPath, "utf8"));
} catch { /* first run */ }
manifest.fetchedOn = today;
manifest.sources = manifest.sources.filter((s) => !targets.some((t) => t.id === s.id));

let ok = 0, failed = 0;
for (const t of targets) {
  const entry = { id: t.id, type: t.type, platform: "ps5", retrieved: today, requestedUrl: t.urls[0] };
  try {
    let res = null, body = "";
    const attempts = [];
    for (const url of t.urls) {
      res = await fetch(url, { redirect: "follow", headers: { "User-Agent": "ps4errorcode-research/1.0" } });
      body = await res.text();
      attempts.push({ url, status: res.status, finalUrl: res.url });
      if (res.ok) break;
    }
    entry.attempts = attempts;
    entry.status = res.status;
    entry.finalUrl = res.url;
    entry.url = res.url;
    if (!res.ok) {
      entry.ok = false;
      failed++;
      console.log("FAIL", res.status, t.urls.join(" | "));
    } else {
      await writeFile(join(outDir, t.file), body, "utf8");
      const bytes = Buffer.from(body, "utf8");
      Object.assign(entry, {
        ok: true, file: t.file, bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      });
      ok++;
    }
  } catch (e) {
    entry.ok = false;
    entry.error = String(e && e.message ? e.message : e);
    failed++;
    console.log("ERROR", t.urls[0], entry.error);
  }
  manifest.sources.push(entry);
  await new Promise((r) => setTimeout(r, 250)); // be polite
}

await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
console.log(`done: ${ok} ok, ${failed} failed, manifest entries ${manifest.sources.length}, date ${today}`);
