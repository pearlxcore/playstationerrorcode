# PlayStation Error Code Database

A searchable, dependency-free diagnostic reference for PlayStation 4 and
PlayStation 5 error codes: plain-English meanings, technical macro/hex
mappings, and sourced troubleshooting steps with risk levels.

Live site: https://pearlxcore.github.io/playstationerrorcode/

Independent community project by [pearlxcore](https://github.com/pearlxcore) - not affiliated with Sony Interactive Entertainment.

## What's inside

| Path | Purpose |
| --- | --- |
| `index.html`, `about.html` | The site (vanilla ES modules + CSS, no frameworks) |
| `css/app.css` | Site styling |
| `js/app.js` | Application shell: platform switching, filters, results, detail view, URL state |
| `js/model.js` | Shared data model: filter groups, search scoring, selection, facets |
| `js/db-worker.js` | Web Worker: fetches, parses, indexes and queries the datasets |
| `data/manifest.json` | Platform registry: paths, record counts, build dates, combined export |
| `data/errors.json` | PS4 database (built artifact, served by the site) |
| `data/ps5/errors.json` | PS5 database (built artifact, loaded on demand) |
| `Error_Code.csv` | Backwards-compatible 3-column PS4 CSV (legacy path kept) |
| `data/ps5/Error_Code.csv` | PS5 CSV export |
| `data/Error_Code.combined.csv` | Combined PS4 + PS5 CSV export |
| `archive/Error_Code.original.csv` | Pristine legacy CSV, byte-for-byte |
| `archive/legacy-site/` | Old Bootstrap/jQuery/DataTables site (archived) |
| `tools/prepare_db.py` | PS4 deterministic merge/coverage script |
| `tools/prepare_ps5.py` | PS5 deterministic build script |
| `tools/build.py` | Staged, validated, idempotent build of both platforms |
| `tools/verify_outputs.py` | Post-build verification (counts, spots, sources, exports) |
| `tools/fetch_*.mjs` | Source snapshot fetchers (official pages, wiki CSV) |
| `research/snapshots/` | Cached source files + retrieval manifests (URLs, status, hashes, dates) |
| `research/seed/` | Verified PS4 seed used by the build |
| `tools/test_prepare_db.py`, `tools/test_prepare_ps5.py` | Unit tests |
| `tests/site.test.js`, `tests/platform.test.js` | Playwright browser acceptance tests |
| `tests/measure_perf.js` | Payload and latency measurements |
| `tests/serve_gzip.js` | Local server with production-like gzip compression |
| `reports/` | Audits, performance report, screenshots |

## Local setup

Requirements: Python 3.10+, Node 18+ (only for browser tests).

```powershell
# 1. Build both databases (also refreshes the CSV exports)
python tools/build.py
python tools/verify_outputs.py

# 2. Serve the local folder (production is at /playstationerrorcode/)
cd ..            # folder that contains ps4errorcode/
python -m http.server 8123
# open http://127.0.0.1:8123/ps4errorcode/
```

For performance work, serve with gzip like GitHub Pages does:

```powershell
node tests/serve_gzip.js 8124 "C:\path\to\parent-of-ps4errorcode"
```

## Tests

```powershell
# unit tests (both pipelines)
python -m unittest -v tools.test_prepare_db tools.test_prepare_ps5

# browser tests (needs a server; use the gzip server for realistic load)
cd tests; npm install; npx playwright install chromium; cd ..
node tests/site.test.js     http://127.0.0.1:8124/ps4errorcode/
node tests/platform.test.js http://127.0.0.1:8124/ps4errorcode/

# measurements
node tests/measure_perf.js  http://127.0.0.1:8124/ps4errorcode/
```

CI (GitHub Actions) runs the unit tests, a full build, output verification and
both browser suites on push/PR - see `.github/workflows/ci.yml`.

## Refreshing the data

PS4 source priority:

1. **Official Sony** - regional PS4 error-code indexes
   (`https://www.playstation.com/{region}/support/error-codes/ps4/`), per-code
   detail pages, Safe Mode / system software guides.
2. **psdevwiki** - `Error_Codes` (macro names + hex values, GFDL 1.2).
3. **Legacy CSV** - preserved verbatim; unconfirmed rows stay labelled *Legacy*.

PS5 sources:

1. **PlayStation Support PS5** - seven regional indexes, 156 detail pages and
   Safe Mode / system software guides (`node tools/fetch_ps5_official.mjs`).
2. **PS5 Developer Wiki** - `Error_Codes` tables and the firmware 9.60
   deobfuscation table (Cloudflare-protected; captured through the in-app
   browser and described in `research/snapshots/ps5-captured-sources.json`).
3. **PS5 Software ErrorLookup** (apewalkers, MIT) - the community CSV
   (`ps5-default.csv`), itself derived from the PS5 Developer Wiki.

Workflow:

```powershell
node tools/fetch_sources.mjs            # PS4 official indexes + wiki pages
node tools/fetch_official_details.mjs   # PS4 per-code detail pages
node tools/fetch_ps5_official.mjs       # PS5 CSV, detail pages and docs
python tools/build.py                   # staged build + validation + idempotency
python tools/verify_outputs.py
python -m unittest tools.test_prepare_db tools.test_prepare_ps5
```

Review gates: new codes need at least one recorded source; source conflicts are
preserved with per-mapping attribution and listed in `audit.json`; steps are
only published when a source documents them; destructive steps are marked;
snapshots and hashes live in `research/snapshots/*manifest*.json` and in each
database's `sources` list.

## Performance

Measured on 2026-12-11 with `tests/measure_perf.js` and Lighthouse 12.2.1
(mobile preset, simulated throttling) against the gzip server. Full numbers and
method: `reports/perf-2026-12-11.md`.

- Lighthouse mobile: Performance **96-100** across runs (TBT 0-220 ms, final UI
  run 100 with TBT 10 ms), Accessibility **100**, Best Practices **100**,
  SEO **100**, CLS **0-0.023**.
- Search work after the 100 ms input debounce: median **9 ms** (PS4), **10 ms**
  (PS5).
- Filters: median **33 ms** including the animation-frame floor (net max 29 ms).
- Cached platform switch: max **18 ms** net (target 150 ms).
- First PS5 load (fetch + parse + index in the worker): **250 ms** total.
- Payload: PS4 4.9 MB raw / 138 KB gzip; PS5 11.1 MB raw / 442 KB gzip (loaded
  only when PS5 or Both is selected).

## Attribution & licenses

- Legacy table originally sourced from [psdevwiki.com](https://www.psdevwiki.com/ps4/Error_Codes);
  the wiki publishes under [GNU FDL 1.2](https://www.gnu.org/licenses/fdl-1.2.html)
  unless noted otherwise. Identifiers (codes, macros, hex) are factual data;
  prose is summarised, not copied.
- PS5 Software ErrorLookup by apewalkers is used under the MIT license.
- Official Sony pages are linked/summarised with retrieval dates, not redeployed.
- Site code and design: provided as-is for repair and reference use.

## Deployment

Static GitHub Pages - no build step required at deploy time because `data/` and
the CSV exports are committed build artifacts.

Status: published on 2026-12-11 from `master`, live at
https://pearlxcore.github.io/playstationerrorcode/.

The repository was renamed from `ps4errorcode` to `playstationerrorcode` on
2026-12-11, so the public Pages path is now `/playstationerrorcode/`. The old
`/ps4errorcode/` Pages path returns 404 (GitHub redirects the repository URL but
not project Pages). The local checkout folder is still named `ps4errorcode`, so
the local commands above use `/ps4errorcode/`.

Future changes: merge the `modernize-v2` branch into `master` after owner
approval. Pages settings stay as-is (branch `/root`).
