// Fetch official PS4 error-code indexes + psdevwiki pages, save snapshots + manifest.
// Usage: node tools/fetch_sources.mjs [--only official|wiki]
import { writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "research", "snapshots");
await mkdir(outDir, { recursive: true });

const regions = ["en-us", "en-my", "en-gb", "en-au", "en-ca", "en-ie", "en-in", "en-id", "ja-jp"];
const targets = [];
for (const r of regions) {
  targets.push({
    file: `official-${r}.html`,
    url: `https://www.playstation.com/${r}/support/error-codes/ps4/`,
    type: "official_index",
    region: r,
  });
}
targets.push(
  { file: "wiki-Error_Codes.html", url: "https://www.psdevwiki.com/ps4/Error_Codes", type: "community_wiki" },
  { file: "wiki-Error_Codes-oldid-296511.html", url: "https://www.psdevwiki.com/ps4/index.php?title=Error_Codes&oldid=296511", type: "community_wiki_revision" },
  { file: "wiki-Category-Errorcodes.html", url: "https://www.psdevwiki.com/ps4/Category:Errorcodes", type: "community_wiki_category" },
);

const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : null;
const manifest = [];
for (const t of targets) {
  if (only === "official" && !t.file.startsWith("official")) continue;
  if (only === "wiki" && !t.file.startsWith("wiki")) continue;
  const entry = { ...t, fetched: new Date().toISOString(), status: null, bytes: null, sha256: null, error: null };
  try {
    const res = await fetch(t.url, {
      headers: { "User-Agent": "ps4errorcode-db-research/1.0 (research snapshot; contact via github.com/pearlxcore)" },
      redirect: "follow",
      signal: AbortSignal.timeout(45000),
    });
    const body = await res.text();
    entry.status = res.status;
    entry.finalUrl = res.url;
    entry.bytes = Buffer.byteLength(body);
    entry.sha256 = createHash("sha256").update(body).digest("hex");
    if (res.ok) {
      await writeFile(join(outDir, t.file), body, "utf8");
    } else {
      entry.error = `HTTP ${res.status}`;
    }
  } catch (e) {
    entry.error = String(e && e.message ? e.message : e);
  }
  manifest.push(entry);
  console.log(`${entry.status ?? "ERR"} ${t.file} ${entry.bytes ?? 0}B ${entry.error ?? ""}`);
  await new Promise((r) => setTimeout(r, 700)); // polite rate limit
}
await writeFile(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
console.log("manifest written:", manifest.length, "entries");
