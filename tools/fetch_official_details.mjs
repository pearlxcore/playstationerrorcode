// Fetch official PS4 error-code detail pages (en-us) for every code in the index.
import { writeFile, mkdir, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "research", "snapshots");
await mkdir(outDir, { recursive: true });

const indexHtml = await readFile(join(outDir, "official-en-us.html"), "utf8");
const slugs = [...new Set([...indexHtml.matchAll(/\/en-us\/support\/error-codes\/ps4\/([a-z0-9-]+)\//g)].map((m) => m[1]))];
console.log("detail slugs:", slugs.length);

const manifest = [];
const extra = [
  ["official-detail-safe-mode", "https://www.playstation.com/en-my/support/hardware/safe-mode-playstation/"],
  ["official-detail-system-software", "https://www.playstation.com/en-gb/support/hardware/ps4/system-software/"],
];

async function grab(slug, url, file) {
  const entry = { file, url, fetched: new Date().toISOString(), status: null, bytes: null, sha256: null, error: null };
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": "ps4errorcode-db-research/1.0 (research snapshot)" },
        redirect: "follow",
        signal: AbortSignal.timeout(45000),
      });
      const body = await res.text();
      entry.status = res.status;
      entry.finalUrl = res.url;
      entry.bytes = Buffer.byteLength(body);
      entry.sha256 = createHash("sha256").update(body).digest("hex");
      if (res.ok) {
        await writeFile(join(outDir, file), body, "utf8");
        break;
      }
      entry.error = `HTTP ${res.status}`;
    } catch (e) {
      entry.error = String(e && e.message ? e.message : e);
    }
    if (attempt === 1) await new Promise((r) => setTimeout(r, 2000));
  }
  manifest.push(entry);
  console.log(entry.status ?? "ERR", file, entry.error ?? "");
}

for (const slug of slugs) {
  await grab(slug, `https://www.playstation.com/en-us/support/error-codes/ps4/${slug}/`, `official-detail-${slug}.html`);
  await new Promise((r) => setTimeout(r, 500));
}
for (const [file, url] of extra) {
  await grab(file, url, `${file}.html`);
  await new Promise((r) => setTimeout(r, 500));
}

await writeFile(join(outDir, "details-manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
const ok = manifest.filter((m) => m.status === 200).length;
console.log(`done: ${ok}/${manifest.length} OK`);
