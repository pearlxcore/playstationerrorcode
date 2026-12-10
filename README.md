# PS4 Error Code Database

A searchable, dependency-free diagnostic reference for PlayStation 4 error codes:
plain-English meanings, technical macro/hex mappings, and verified troubleshooting
steps with risk levels.

Live site: https://pearlxcore.github.io/ps4errorcode/

Independent community project by [pearlxcore](https://github.com/pearlxcore) —
not affiliated with Sony Interactive Entertainment.

## What's inside

| Path | Purpose |
| --- | --- |
| `index.html`, `about.html` | The site (vanilla ES modules + CSS, no frameworks) |
| `css/app.css`, `js/app.js` | Site styling and application logic |
| `data/errors.json` | Canonical database (built artifact, served by the site) |
| `Error_Code.csv` | Backwards-compatible 3-column CSV (built artifact, legacy path kept) |
| `archive/Error_Code.original.csv` | Pristine legacy CSV, byte-for-byte |
| `archive/legacy-site/` | Old Bootstrap/jQuery/DataTables site (archived) |
| `tools/prepare_db.py` | Deterministic merge/coverage script |
| `tools/build.py` | Full build orchestration + idempotency check |
| `tools/fetch_*.mjs/.js` | Source snapshot fetchers (official + wiki) |
| `research/snapshots/` | Cached source HTML + manifests (hashes, dates, failures) |
| `tools/test_prepare_db.py` | Unit tests |
| `tests/site.test.js` | Playwright browser acceptance tests |
| `reports/` | Before/after audits, baseline screenshots |

## Local setup

Requirements: Python 3.10+, Node 18+ (only for browser tests).

```powershell
# 1. Build the database (also refreshes Error_Code.csv + data/errors.json)
python tools/build.py

# 2. Serve under the same base path GitHub Pages uses
cd ..            # folder that contains ps4errorcode/
python -m http.server 8123
# open http://127.0.0.1:8123/ps4errorcode/
```

## Tests

```powershell
# unit tests (data pipeline)
python -m unittest -v tools.test_prepare_db

# browser tests (needs the server from step 2 above)
cd tests; npm install; npx playwright install chromium; cd ..
node tests/site.test.js http://127.0.0.1:8123/ps4errorcode/
```

CI (GitHub Actions) runs both jobs on push/PR — see `.github/workflows/ci.yml`.

## Refreshing the data

Source priority order:

1. **Official Sony** — regional PS4 error-code indexes
   (`https://www.playstation.com/{region}/support/error-codes/ps4/`), per-code
   detail pages, Safe Mode / system software guides.
2. **psdevwiki** — `Error_Codes` (macro names + hex values, GFDL 1.2).
3. **Legacy CSV** — preserved verbatim; unconfirmed rows stay labelled *Legacy*.

Workflow:

```powershell
node tools/fetch_sources.mjs           # official indexes + wiki pages (re-fetch as needed)
node tools/fetch_official_details.mjs  # per-code official detail pages
python tools/build.py                  # regenerate data + CSV + audit, verify idempotency
python -m unittest tools.test_prepare_db
```

Review gates: new codes need at least one recorded source; conflicts are flagged
(`audit.json`) rather than silently merged; destructive troubleshooting steps are
marked; snapshots and hashes live in `research/snapshots/manifest*.json`.

## Attribution & licenses

- Legacy table originally sourced from [psdevwiki.com](https://www.psdevwiki.com/ps4/Error_Codes);
  the wiki publishes under [GNU FDL 1.2](https://www.gnu.org/licenses/fdl-1.2.html)
  unless noted otherwise. Identifiers (codes, macros, hex) are factual data;
  prose is summarised, not copied.
- Official Sony pages are linked/summarised with retrieval dates, not redeployed.
- Site code and design: provided as-is for repair and reference use.

## Deployment

Static GitHub Pages — no build step required at deploy time because `data/`
and `Error_Code.csv` are committed build artifacts:

1. Merge the `modernize-v2` branch (after owner approval).
2. Pages settings stay as-is (branch `/root`). The public URLs
   `/ps4errorcode/` and `/ps4errorcode/Error_Code.csv` keep working.
