# PlayStation Error Code Database - before/after audit

Date: 2026-12-10 · Branch: `modernize-v2` · Base commit: `0d6e69f`
Master spec: research pack `PS4_Local_LLM_Master_Prompt.md` + `PS4_Verified_Error_Code_Seed.json`

## 1. Before (legacy site + CSV)

| Metric | Value |
| --- | --- |
| Git commit | `0d6e69f266eab478d231847fd3884996c4f7d494` |
| `Error_Code.csv` SHA-256 | `DCDA240CD0CEF9FA794989B8A0076964F113D0C1ED46BD345B3CBBF379E175A9` |
| CSV size | 117,935 bytes |
| Physical lines | **1,603** (spec predicted 1,613 - observed value reported as-is) |
| CSV records (header + data) | 1,602 (1 header + 1,601 data rows) |
| Logical records after tail repair | 1,602 (repair splits the malformed tail into two) |
| Distinct codes (before repair view) | 1,597 |
| Distinct codes (incl. recovered NP-36006-5) | 1,598 |
| Families | CE 1206, NW 228, WV 40, WS 38, SU 23, E 25, NP 22, WC 19 |
| Blank remarks | 27 |
| Malformed code labels | 0 |
| Duplicate code occurrences | CE-30035-1 (EAGAIN/EWOULDBLOCK - legitimate aliases), NW-31175-7 (EAGAIN/EWOULDBLOCK), NW-31185-8 (ENOTSUP/EOPNOTSUPP), WS-37504-9 (exact duplicate row) |
| Malformed tail | Confirmed: last record `SU-30746-0` carried `"\nNP-36006-5;;"` inside its quoted remark (truncated future record). Repaired on exact context match only. |

Old site baseline (local HTTP server, `/ps4errorcode/`):

- Stack: Bootstrap 3.3.4, jQuery 1.11.2, DataTables 1.10.6, jquery.csv - 11 network requests, **0 JS console errors**, table paginates at 10 rows (all 1,601 records built as DOM nodes before pagination).
- No download control; three columns (Error code / Name / Remarks); long format explanation above the table.
- Baseline screenshots: `reports/baseline-desktop.png`, `reports/baseline-mobile.png` (375 px, no horizontal overflow observed).

## 2. Sources acquired (all cached under `research/snapshots/`, hashes + dates in manifests)

| Source group | Count | Result |
| --- | --- | --- |
| Official PS4 error-code indexes (en-us, en-my, en-gb, en-au, en-ca, en-ie, en-in, en-id, ja-jp) | 9 | 9× HTTP 200, 242-243 PS4 codes each |
| Official per-code detail pages (en-us) | 243 | 243× HTTP 200 (+1 odd Sony slug `ce-34878-00`, resolves to CE-34878-0) |
| Official reference guides (Safe Mode, system software) | 2 | 2× HTTP 200 |
| psdevwiki `Error_Codes` (current + oldid 296511) | 2 | 403 on plain fetch (Cloudflare) → captured via real browser; 4,098 codes, 4,115 macros, 4,215 hex values, 20 tables |
| psdevwiki `Category:Errorcodes` | 1 | Captured; listing page only - **0 code rows** (zero-match source, recorded in provenance) |

Fetch failures / notes:

- psdevwiki blocks non-browser clients (403). Workaround: in-app browser capture POSTed to a local capture server; manifest records the method.
- `wiki-Category-Errorcodes` yielded no identifiers (category listing, not data) - kept for provenance only.
- Region gaps in official coverage: `CE-41839-5` absent from en-us; `SU-41350-3` absent from en-in. Both present elsewhere → union coverage 243.

## 3. After (merged database)

| Metric | Value |
| --- | --- |
| Canonical records (`data/errors.json`) | **4,139** distinct codes |
| New codes vs legacy | **+2,541** |
| Status: official (Sony-sourced) | 243 |
| Status: community-documented (wiki/seed) | 3,883 |
| Status: legacy-unverified (kept, labelled) | 13 |
| Records with official troubleshooting steps | 74 (risk-marked; destructive steps flagged with backup-first note) |
| Legacy rows preserved verbatim | 1,602 (order kept in compat CSV) |
| Verified seed codes merged | 30/30 (incl. NP-36006-5 tail recovery) |
| Alias pairs retained | CE-30035-1, NW-31175-7, NW-31185-8 (both macros kept per code) |
| Exact duplicate row | WS-37504-9 deduplicated at record level, mapping retained |
| Quarantined rows | 0 |
| Conflicts | flagged in `audit.json` / record notes, never silently merged |
| Hex collisions | kept per-code (hex is a hint, not a key) |
| Cross-console entries | none (PS4 namespace only) |

Facilities: System/application 3,476 · Network stack 232 · Web service 111 · Web video 102 · Network/web API 75 · Wallet 44 · Update 50 · Web API hex 48 · Content download 1.

## 4. Site (before → after)

| Aspect | Before | After |
| --- | --- | --- |
| Stack | Bootstrap 3 + jQuery + DataTables (~11 requests, legacy JS) | Vanilla ES modules + CSS, zero runtime dependencies (app JS 23 KB, CSS 17 KB) |
| Data delivery | CSV parsed client-side into full DOM | `data/errors.json` 3.5 MB raw / **119 KB gzip**, batched rendering (40 rows) |
| Search | DataTables column filter only | Exact / hyphen-less / lowercase / Unicode-dash / partial / macro / hex (±0x) / keyword, tiered scoring, safe highlighting |
| Deep links | none | `?q=` and `?code=` work under `/ps4errorcode/` with refresh + back/forward |
| Themes | one light theme | Dark default + light + system preference + persisted toggle |
| Accessibility | untested | Lighthouse **Accessibility 100, SEO 100, Best Practices 100** (desktop, lab; 96 before ARIA/contrast fixes) |
| Trust | unlabelled rows | Official / Community / Legacy badges, source links with retrieval dates, risk-marked steps |
| Public CSV path | `/ps4errorcode/Error_Code.csv` | Kept (regenerated, backwards-compatible; pristine original archived) |

## 5. Verification evidence

- Unit tests: `python -m unittest tools.test_prepare_db` - **21/21 pass** (CSV quoting/BOM/newlines, tail-repair guards, malformed rows, normalization, hex collisions, alias retention, idempotency, legacy preservation, JSON↔CSV consistency, real-snapshot extraction + failure cases).
- Browser tests: `node tests/site.test.js` - **42/42 pass** (exact/partial/macro/hex/keyword search, both CE-30035-1 aliases, NP-36006-5, WS-38495-9, E-8222D405, WC-40360-3, deep link + reload + back, inline row expand + Collapse control, `/` and Escape, filters + pills, theme persistence, XSS-as-text, batching, mobile 375 overflow + tap targets, reduced motion, fetch-failure retry, zero console errors).
- Deterministic build: `python tools/build.py` - two consecutive `errors.json` hashes identical (`c2579c11…`, idempotent).
- Performance (lab, this desktop, localhost): search input→render median **117 ms including the 100 ms debounce** (≈17 ms compute for 4,139 records); payload 119 KB gzipped. Field LCP/CLS/INP not measured - no field data claimed.
- Screenshots: `reports/final-desktop-home.png`, `final-desktop-search.png`, `final-desktop-detail.png`, `final-desktop-detail-light.png`, `final-mobile-home.png`, `final-mobile-detail.png`, `final-tablet-home.png` (768/1024/1440 checked for overflow programmatically: none).

## 6. Known limits / remaining items

- 13 legacy codes remain **legacy-unverified** (CE-32834-0, CE-33114-2, CE-33121-0, CE-33123-2, CE-33124-3, CE-34876-8, CE-34877-9, CE-35463-1, CE-35230-3, CE-35657-6, CE-35662-2, CE-35888-2, CE-36433-9) - kept and labelled, not dropped.
- Coverage is reported against the snapshots captured on 2026-12-10, not "all PS4 errors worldwide".
- Legacy remedies with destructive steps are archived in the record trace, presented only where an official page confirms them.
- WiKi GFDL 1.2 redistribution: identifiers are factual data; prose summarised; attribution retained (About page + CHANGELOG).
- Published to `master` (`83cb738`) and GitHub Pages on 2026-12-11; live at https://pearlxcore.github.io/playstationerrorcode/. The repository was renamed from `ps4errorcode` to `playstationerrorcode` on 2026-12-11; the old `/ps4errorcode/` Pages path now returns 404.

## 7. v2.1 addendum - advanced filtering & classification

| Area | Before | After |
|---|---|---|
| Confidence | Dropdown filter + Official/Community/Legacy badges + confidence copy | Removed from the public UI entirely; internal `status` kept for maintenance only |
| Sources | Raw internal ids (`legacy-csv`, `official-en-au`) | Human names: PlayStation Support (region), PS4 Developer Wiki, Community Database |
| Filters | Facility + Topic single-select dropdowns | Error Family / Error Type / Symptom + Has fix steps in the main bar; Component, Method, Risk, Technical information, Description availability, Topic, Recency in an expandable advanced panel (mobile: fixed bottom sheet) |
| Selection | One value per filter | Multi-select with live cascading counts, OR inside a group, AND across groups |
| Active filters | Non-interactive pills | Removable chips + Clear all filters + relax suggestions on empty results |
| URLs | `q`, `code`, `facility`, `topic`, `status`, `trouble`, `sort` | `q`, `code`, per-group params, `trouble`, `sort`; obsolete `facility`/`status` ignored silently; Back/Forward restore state |
| Classification | Topic only, 3,987 entries in a catch-all | Evidence-driven families/types/symptoms/components/methods/risks/flags; 1,013 records classified, 691 categorised topics; unsupported associations left empty |
| Dates | None | `addedOn` only for codes that genuinely entered on 2026-12-10 (legacy rows undated); `updatedOn` fires only on real content changes |

Verification (v2.1): unit **29/29**, browser **63/63**, zero console errors,
filter latency measured at median 33.3 ms / max 33.7 ms including a ~31 ms
animation-frame floor (net work under 3 ms, target 100 ms), payload 4.8 MB raw /
137 KB gzip, compat CSV byte-identical (`7586f388…`), new screenshots
`final-desktop-filters.png` and `final-mobile-filters.png`.

## 3. PS4 + PS5 expansion (2026-12-11)

Scope: turn the PS4 reference into a PlayStation reference without regressing
the PS4 dataset, and make the platform layer measurable.

### PS4 regression baseline (record by record)

| Check | Result |
| --- | --- |
| PS4 records | 4,139 (unchanged) |
| Mappings / aliases / sources | 4,534 / 451 / 259 (unchanged) |
| Compat `Error_Code.csv` SHA-256 | `7586f3884671f910…` (byte-identical) |
| `data/errors.json` content | identical records, meta and sources; only `meta.platform`/`meta.namespace` and the verified-seed count note were added |
| PS4 browser contract | 68/68 tests pass, including 4,139 results, 9 families, legacy `?code=` deep links and the pinned-target behaviour |

### PS5 dataset

| Metric | Value |
| --- | --- |
| Records | 21,176 unique display codes |
| Official / community-documented | 156 / 21,020 |
| Unique hex mappings | 21,159 |
| Macro names | 10,944 |
| Records with a consumer description | 169 |
| Records with troubleshooting steps | 158 (642 steps) |
| Source entries (URL, status, date, hash) | 168 |
| CSV source lines vs unique codes | 12,237 lines, 12,192 unique codes in the CSV (44 duplicate rows), 21,176 records after the deobfuscation table |
| Quarantined rows | 1 (the `CE-10028-1` five-digit typo in a community guide) |
| Source conflicts | 7 genuine disagreements (one source pairs the hex with a different display code than another) plus 11 many-to-many hex mappings documented by the same sources; both preserved with per-mapping attribution |
| Cross-platform hex collisions | 3,915 hex values appear in both datasets |

### Defects found and fixed in this phase

| Defect | Evidence | Fix |
| --- | --- | --- |
| Missing seed silently produced a smaller database | Missing seed gave 4,138 records, dropped `CD-30774-1`, exit 0 | In-repo seed + hard failure (exit 2) on missing inputs |
| Build published without checking content | Only spot codes were checked | Staged build validates removed codes and lost mappings/aliases/descriptions/steps/sources, then proves byte-identical idempotency |
| Clean checkout could not reproduce the database | `research/snapshots/*.html` was gitignored (36 MB, 2,541 codes) | Snapshots committed |
| Facet counts counted the whole database | Counts ignored the search and other groups | Cascading counts from the search + other groups; verified by tests |
| CI served the repo root but tested `/ps4errorcode/` | Browser job would 404 | CI serves the parent directory, matching Pages |
| PS5 navigation labels published as steps | 12 pages leaked "Account & Security", "Subscriptions", ... | Structural article slicing + tests asserting no page publishes them |
| Identifier substrings became symptoms | "change" matched "hang", "boottype" matched "boot", "discard" matched "disc" | Symptoms/components from prose only; types from exact macro tokens |
| Wiki notes published as steps | "No update is needed", "Unknown error occurred" | Instruction filter; community steps only when the official page lists none |
| "Does not erase data" marked destructive | `Repair Console Storage` matched `erase` | Negation handling; documented risk labels |
| PS5 payload 18 MB | Full indentation plus empty values | Compact serialization with empty values omitted: 11.1 MB, no information loss |
| Layout shift on load | CLS 0.121 (meta line reflow + filter controls injected late) | Reserved widths, mobile meta line, controls built before data; CLS 0.023 in Lighthouse (0 in-page) |
| 1.9-2.1 s blocking time | JSON parse on the main thread | Worker-based data layer; TBT 0 ms |

### Verification (v3)

- Python: **63/63** (`tools.test_prepare_db` 34, `tools.test_prepare_ps5` 29).
- Browser: **108/108** (`tests/site.test.js` 68, `tests/platform.test.js` 40),
  zero console errors.
- Build: validation 0 losses, byte-identical second build, compat CSV unchanged.
- `tools/verify_outputs.py`: counts, spot codes, identities, source references,
  exports and step hygiene all pass.
- Performance: Lighthouse mobile performance 96-100 across runs (TBT 0-220 ms),
  accessibility/best-practices/SEO 100, CLS 0.023; search work 9-10 ms median;
  cached platform switch 18 ms net. Details in
  `reports/perf-2026-12-11.md`.
- Screenshots: `final-desktop-ps5.png`, `final-desktop-ps5-detail.png`,
  `final-desktop-both.png`, `final-mobile-ps5.png` plus the refreshed PS4 set.
- UI/UX audit at 320/375/768/1440 px in both themes: fixed a hidden-panel
  regression, mobile sheet scrolling, the mapping-table layout, header
  wrapping, touch targets, related-code ordering, source grouping and dropdown
  placement. Report: `reports/ui-audit-2026-12-11.md`.
