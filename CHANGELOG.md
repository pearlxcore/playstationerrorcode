# CHANGELOG

## v2 (modernize-v2 branch, 2026-12)

### Data
- Added `tools/prepare_db.py`: deterministic legacy-CSV parser with verified tail
  repair (`SU-30746-0` remark carried a dangling `NP-36006-5;;`; split into two
  logical rows only on exact context match).
- Merged the verified 30-code research seed; every new entry carries source provenance.
- Added cached source snapshots: 9 official PlayStation regional PS4 error-code
  indexes, 243 official en-us detail pages, Safe Mode + system software guides,
  and psdevwiki `Error_Codes` (current + oldid 296511) / `Category:Errorcodes`
  captured through Cloudflare. Manifest with URLs, dates, hashes and failures.
- Canonical JSON (`data/errors.json`) with platform/displayCode/facility/aliases/
  mappings (macro+hex, per-source)/consumerSummary/technicalSummary/
  troubleshooting (risk levels)/sourceIds/status/lastVerified/notes, plus
  `provenance.json` and before/after `audit` artifacts.
- Backwards-compatible `Error_Code.csv` regenerated at the repository root:
  legacy rows preserved verbatim (order included), new codes appended.
  Pristine legacy CSV archived at `archive/Error_Code.original.csv`.
- Legacy unconfirmed entries kept and labelled; conflicts flagged, never silently merged.

### Site
- Replaced Bootstrap 3 / jQuery / DataTables stack with a dependency-free
  vanilla ES-module app (`index.html`, `about.html`, `css/app.css`, `js/app.js`).
- Results are an accordion: clicking a row expands the detail **in place**
  (no page jump), with a Collapse button back to a single row; user-initiated
  expansion pushes a history entry so Back returns to the collapsed list.
- Owner polish pass: em/en dashes removed from all site copy and generated
  notes; hero retitled "PS4 error codes"; popular chips removed; added an
  "Add it on GitHub" link (prefilled new-issue URL) for submitting new codes.
- Dark graphite default + light theme (system preference, persisted toggle).
- Instant search over exact codes, hyphen-less/lowercase/Unicode-dash variants,
  partial prefixes, macro names, hex values (± `0x`) and description keywords;
  exact-match-first tiering, safe highlighting, `/` and Escape shortcuts.
- Filters (facility, topic, confidence, has-troubleshooting), sort, batched
  rendering (40 rows), live result count, error/retry states.
- Detail views via `?code=` deep links (refresh/back safe under the Pages base
  path): copy code/hex/link, mappings table, risk-marked troubleshooting,
  sources with retrieval dates, related codes, correction link.
- About & Sources page: methodology, GFDL 1.2 / legacy attribution, no
  affiliation disclaimer, scope limits.

### Engineering
- `tools/build.py` orchestrates the deterministic build; verified idempotent.
- Unit tests (`tools/test_prepare_db.py`): CSV quoting/BOM/newlines, tail repair
  guards, malformed rows, normalization, hex collisions, alias retention,
  idempotency, legacy preservation, JSON↔CSV consistency, real snapshots.
- Browser acceptance tests (`tests/site.test.js`, Playwright): exact/partial/
  macro/hex/keyword search, aliases, deep links, reload/back, keyboard,
  filters, theme persistence, XSS-as-text, batching, mobile 375 overflow,
  reduced motion, fetch-failure retry, console-error watch.
- GitHub Actions CI: unit tests + deterministic build + browser tests.
- Baseline audit of the old site preserved in `reports/` (screenshots, row
  counts, SHA-256 `DCDA240C…`).
