# PlayStation Error Code Database - progress checklist

Master spec: `../PS4_Local_LLM_Master_Prompt.md` (research pack)
Verified seed: `../PS4_Verified_Error_Code_Seed.json` (30 codes)
Branch: `modernize-v2` @ base commit `0d6e69f`

## Phase 1 - Baseline & inventory  ✅
- [x] Inventory source/assets/history, file sizes (CSV SHA-256 `DCDA240C…`, 117,935 B)
- [x] CSV audit: 1,603 physical lines (spec predicted 1,613 - reported as observed), 1,601 data rows, 1,597 distinct codes, 8 families, 27 blank remarks, 0 malformed labels, 3 legitimate alias duplicates + 1 exact duplicate (WS-37504-9)
- [x] Tail verified: `SU-30746-0` remark carries dangling `NP-36006-5;;` - repaired on exact-context match only
- [x] Old site run on local HTTP server: 0 JS errors, 11 requests, DataTables paginates at 10; baseline desktop + mobile screenshots (`reports/baseline-*.png`)

## Phase 2 - Research & migration  ✅
- [x] `tools/prepare_db.py` + `tools/test_prepare_db.py` (21 unit tests, all pass)
- [x] Baseline-only audit run (`reports/fresh-audit`, pre-snapshots)
- [x] Official indexes fetched: 9/9 regions HTTP 200 (242-243 codes each)
- [x] psdevwiki captured via real browser (Cloudflare 403 on plain fetch): `Error_Codes` current + oldid 296511 (4,098 codes / 4,115 macros / 4,215 hex) + `Category:Errorcodes` (listing only - zero-match recorded)
- [x] 243 official detail pages + Safe Mode + system software guides fetched (245/245 OK)
- [x] Full audit run with `--scan-dir`; diagnostics reviewed (zero-match sources, region gaps CE-41839-5/SU-41350-3, wiki row stats 4,261 with-code / 59 without)
- [x] Merge: 30/30 seed codes + tail recovery; canonical `data/errors.json` + compat `Error_Code.csv`; 4,139 records (+2,541 new), 243 official / 3,883 community / 13 legacy-unverified, 74 with official troubleshooting (risk-marked)
- [x] Source registry with URLs/dates/hashes (`research/snapshots/manifest*.json`, `provenance.json`)
- [x] License/attribution: GFDL 1.2 note + legacy credits on About page and CHANGELOG

## Phase 3 - UI/UX  ✅
- [x] Dependency-free vanilla ES-module site (`index.html`, `about.html`, `css/app.css`, `js/app.js`)
- [x] Dark default + light + system preference + persisted toggle
- [x] Header (wordmark, PS4 badge, theme toggle, About/Sources, GitHub); compact hero; big search; computed unique-code count; snapshot date (popular chips later removed at owner request)
- [x] Search: exact / no-hyphen / lowercase / Unicode-dash / partial / macro / hex ±0x / keyword; tiered scoring; safe highlighting; `/` + Escape; `?q=` `?code=` deep links (refresh + back/forward verified)
- [x] Filters (facility, topic, confidence, troubleshooting) + active pills + clear; sort; batched rendering (40)
- [x] Detail view: copy code/hex/link, mappings table, risk-marked troubleshooting, sources w/ dates, related codes, GitHub correction link
- [x] About/Sources page; JSON/CSV export links
- [x] Responsive 375/768/1440 (no overflow, ≥44px targets), WCAG AA contrast fixed, reduced motion, focus rings

## Phase 4 - Build, tests, verification  ✅
- [x] `tools/build.py` deterministic build; idempotent (identical `errors.json` hashes across runs, `c2579c11…`)
- [x] Unit tests 21/21 pass
- [x] Browser tests 39/39 pass (all spec §5 cases incl. CE-34878-0, CE-30035-1 aliases, NP-36006-5, WS-38495-9, E-8222D405, WC-40360-3)
- [x] Served under `/ps4errorcode/` base path; `/ps4errorcode/Error_Code.csv` returns 200
- [x] Screenshots: desktop 1440 (home/search/detail/light), mobile 375 (home/detail), tablet 768 - in `reports/`
- [x] Lighthouse (lab, desktop): Accessibility **96**, SEO **100**, Best Practices **100**
- [x] Payload: 3.5 MB raw / 119 KB gzip; search input→render median 117 ms incl. 100 ms debounce
- [x] GitHub Actions CI (`.github/workflows/ci.yml`): unit + build + browser jobs

## Phase 5 - Delivery  ✅ (published 2026-12-11)
- [x] CHANGELOG + README (setup, data refresh, attribution, deployment)
- [x] Final before/after audit: `reports/final-audit.md`
- [x] Legacy stack archived (`archive/legacy-site/`, `archive/Error_Code.original.csv`)
- [x] Published to `master` (`83cb738`) and GitHub Pages on 2026-12-11; live at https://pearlxcore.github.io/playstationerrorcode/
- Remaining/known: 13 legacy-unverified codes kept + labelled; region gaps documented; field LCP/CLS/INP not measured (lab only)

## Phase 7 - PS4 + PS5 platform expansion  ✅ (published 2026-12-11)
- [x] Re-audit of the live PS4 build: 4,139 unique codes, 4,534 mappings, 451 aliases, 259 sources, compat CSV `7586f388…`; defects reproduced (missing seed silently dropped `CD-30774-1`, whole-database facet counts, CI serving the wrong base path, gitignored snapshots)
- [x] Integrity: in-repo verified seed, hard failure on missing inputs, staged build with record-level validation and byte-identical idempotency
- [x] Reproducibility: research snapshots committed so a clean checkout rebuilds the full database
- [x] PS5 research with retrieval metadata: 7 regional indexes, 156 detail pages, 4 support docs, wiki tables + firmware 9.60 deobfuscation table (21,250 rows), MIT community CSV, 2 community guides; 168 sources with URL/status/date/hash/licence
- [x] PS5 pipeline (`tools/prepare_ps5.py`): 21,176 records, 21,159 hex mappings, 10,944 macros, 156 official; prose-only symptoms/components, curated macro-subsystem types, official steps only (navigation excluded structurally), documented risk labels
- [x] Data quality fixes: false-positive symptoms from identifier substrings removed; wiki notes no longer published as steps; 7 source disagreements and 11 many-to-many hex mappings preserved with per-mapping attribution and reported
- [x] Platform architecture: `data/manifest.json`, shared model (`js/model.js`), Web Worker (`js/db-worker.js`), lazy PS5 load with in-memory cache, one request per platform
- [x] UI: PS4/PS5 switcher, remembered platform, deterministic legacy links, platform hint for wrong-dataset codes, platform-aware exports and header
- [x] Search/filters: alias indexing, truly cascading facet counts (search + other groups), stable option rows during interaction, one-click platform switch
- [x] Troubleshooting: PS5 Safe Mode methods (Repair Console Storage, Clear System Software Cache, Reset PS5), documented risk semantics with negation handling
- [x] Exports/URLs: per-platform JSON/CSV, combined CSV (25,315 rows), PS5 deep links, platform-free PS4 links
- [x] Performance (measured): Lighthouse mobile performance 96-100 across runs (TBT 0-220 ms), accessibility/best-practices/SEO 100, CLS 0.023; search work 9-10 ms median; filters 33 ms incl. frame floor; cached switch 18 ms net; first PS5 load 250 ms; main-thread heap 10 MB
- [x] Owner change: removed the Both tab; PS4 and PS5 are separate views. `platform=all` links resolve to PS4; the combined CSV stays on the About page
- [x] UI/UX audit at 320/375/768/1440 px in both themes: fixed the hidden-panel regression, mobile filter sheet scrolling and pinned actions, mapping-table cards, header wrapping, 44 px touch targets, related-code ordering, source grouping, viewport-aware dropdowns, number formatting and a skip link; report in `reports/ui-audit-2026-12-11.md`
- [x] Layout stability: CLS 0.121 -> 0 in-page (reserved count/date width, mobile meta line, filter controls built before load); removed backdrop blur
- [x] Tests: 63 Python, 108 browser, zero console errors; CI builds, verifies and runs both suites at `/ps4errorcode/`
- [x] Docs: README, CHANGELOG v3, About page, `reports/perf-2026-12-11.md`, updated screenshots (PS4/PS5, desktop/mobile)
- [x] Full regression of the PS4 contract: 4,139 records and compat CSV unchanged, all PS4 browser tests pass
- Remaining/known: PS5 is documented but mostly without consumer descriptions (169 of 21,176); 66 `WB-` codes have no documented family and stay family-less; PS4 "Rebuild Database" still uses the older conservative risk label (PS5 uses the documented "Caution"); PS4 JSON export format intentionally unchanged

## Phase 6 - Advanced filtering & classification  ✅ (published 2026-12-11)
- [x] Confidence classification removed from the public UI (no badges, filter, copy or styling); sources shown as human names
- [x] About page copy replaced with owner-provided text
- [x] Pipeline classification pass: families, types, symptoms, components, methods, risks, technical/description flags, genuine dates, improved topics
- [x] 1,013 records carry evidence-based classifications; 691 categorised topics (3,987 catch-all entries eliminated)
- [x] Multi-select filters with cascading counts, OR-in-group / AND-across-groups, removable chips, Clear all, relax suggestions, shareable URLs, Back/Forward, keyboard + click-outside dismissal, mobile drawer sheet
- [x] Unit tests **29/29**; browser tests **63/63**; zero console errors
- [x] Measured filter latency: 12 scenarios, median 33.3 ms / max 33.7 ms incl. ~31 ms rAF floor (net < 3 ms), all under the 100 ms target
- [x] Payload 4.8 MB raw / 137 KB gzip; compat CSV byte-identical (`7586f388…`)
- [x] Screenshots incl. new `final-desktop-filters.png` and `final-mobile-filters.png`
- Remaining/known: recency filters report only codes with real dates (legacy rows undated by design); section 5 of the owner brief arrived truncated, existing visual identity kept
