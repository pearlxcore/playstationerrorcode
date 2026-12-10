# CHANGELOG

## v3.1 (2026-12-11)

### Site
- Removed the "Both" platform tab at the owner's request: PS4 and PS5 are
  separate views. `platform=all` links from the brief period when the view
  existed resolve to PS4. The combined CSV remains at
  `data/Error_Code.combined.csv` and is linked from the About page.
- Header shows the full site name "PlayStation Error Code Database" on desktop
  and the compact "Error Code Database" form on mobile.
- The repository and Pages URL moved to `pearlxcore/playstationerrorcode`
  (`https://pearlxcore.github.io/playstationerrorcode/`); canonical links,
  GitHub links, issue links and the README were updated. The old
  `/ps4errorcode/` Pages path returns 404.
- CI derives the served base path from the repository name, so the browser job
  follows the renamed repository.

### Tests
- Platform tests verify the shared hex per view (PS4 `CE-30001-4`, PS5
  `CE-100001-2`) instead of the removed Both view, and check the About page's
  combined CSV link.

## v3 (PS4 + PS5 platform, 2026-12)

### Data
- Added a second dataset: **PS5**, built by `tools/prepare_ps5.py` from seven
  PlayStation Support regional indexes, 156 official detail pages, the PS5
  Developer Wiki `Error_Codes` tables, its firmware 9.60 deobfuscation table
  (21,250 hex-to-code rows), the MIT-licensed PS5 Software ErrorLookup CSV and
  two community guides.
- 21,176 PS5 records, 21,159 unique hex mappings, 10,944 macro names. 156
  records are official; the rest are community-documented. Every record carries
  `platform` and `namespace`, so record identity is platform + namespace +
  normalized display code (the same code on two platforms is two records).
- PS5 data quality rules enforced by the pipeline and tests:
  - Display codes are never derived from hex values. `E2-xxxxxxxx` codes are
    accepted only where a source documents them as display codes.
  - Five-digit PS4 codes (and the 5-digit `CE-10028-1` typo in one guide) are
    quarantined, never guessed into PS5 records.
  - Symptoms and components come from recorded prose only. Macro identifiers
    can no longer create false symptoms: `change` no longer matches "hang",
    `boottype` no longer matches "boot", `discard` no longer matches "disc".
  - Types and topics may use an exact macro subsystem token from a curated map
    (NP, NET, SSL, UPDATER, KERNEL, ...); unmapped tokens contribute nothing.
  - Troubleshooting steps are Sony's ordered lists, verbatim. Pages without a
    list contribute only paragraphs that contain an instruction. Navigation
    labels ("Account & Security", "Subscriptions", ...) are excluded
    structurally by slicing the article between its heading and the feedback
    widget; a test asserts no page publishes them.
  - Community (wiki) guidance is used only where the official page lists no
    steps, and only when the text reads as an instruction.
  - Risk labels follow Sony's documented wording: Reset PS5 / Reset Your Console
    / Reinstall System Software are "Potential data loss"; Rebuild Database is
    "Caution" (Sony documents a scan, not data loss); negated sentences such as
    "this option does not erase data" are never destructive.
- PS5 retrieval metadata: every source id resolves to an entry with URL,
  retrieval date, HTTP status, byte count and SHA-256 (168 sources). Source
  preserved with per-mapping attribution. Seven pairings are genuine source
  disagreements (one source pairs the hex with a different display code than
  another); eleven are many-to-many mappings that the same sources document.
  Both groups are listed separately in `audit.json`.
- PS5 output is serialized compactly with empty values omitted: 11.1 MB raw /
  442 KB gzip instead of 18 MB, with no information loss.
- New exports: `data/ps5/Error_Code.csv` and `data/Error_Code.combined.csv`
  (25,315 rows). The root `Error_Code.csv` remains the PS4-only 3-column compat
  export and is byte-identical (`7586f388…`).
- `data/manifest.json` registers both platforms (paths, counts, build dates,
  combined export) and is the loader's source of truth.
- Integrity: `tools/build.py` now stages, validates and promotes both
  databases, then rebuilds into a second staging directory to prove
  byte-identical idempotency. `tools/verify_outputs.py` checks counts, spot
  codes, identities, source references, exports and step hygiene.
- Reproducibility: research snapshots are committed, the verified seed lives in
  `research/seed/`, and a missing seed or scan directory is a hard build error.

### Site
- Platform switcher (PS4 / PS5 / Both) with the platform remembered for the bare
  URL. PS5 loads on demand and stays cached; switching back is instant.
- Legacy links stay deterministic: any old parameter (`?code=`, `?q=`, filters)
  without `platform=` resolves to the PS4 dataset, even if the visitor last used
  PS5. PS5 links carry `platform=ps5`; Both links carry `platform=all`.
- Unified search in the Both view, with platform badges on mixed results.
  Cross-platform hex collisions are real: 3,915 hex values appear in both
  datasets (for example `0x80020001` is PS4 `CE-30001-4` and PS5
  `CE-100001-2`), and both records are returned.
- Search indexes aliases in addition to mapping macros, so a record whose alias
  is not a mapping is still findable.
- Facet counts are now genuinely cascading: they reflect the current search and
  the other active filters (previously they counted the whole database). Options
  that would return nothing are hidden when a panel opens but never disappear
  while the user is interacting with the panel.
- Empty results for a code from the other platform offer a one-click switch
  ("Search PS5 for CE-108255-1").
- Platform-aware header (title, document title, code count, export links) and a
  source list that shows PS5 retrieval dates and regions.
- Both-view detail pages show the platform badge; "Copy link" includes the
  platform only when needed, so PS4 links stay short and legacy-compatible.
- Layout stability: reserved widths for the count/date, one meta line item per
  row on mobile, and filter controls built before the data loads. CLS went from
  0.121 to 0 in the in-page measurement (Lighthouse 0-0.023).

### UI/UX audit (2026-12-11)
- Fixed a regression where closed filter panels stayed rendered (`display:
  flex` overrode the browser's `[hidden]` rule) and covered the active-filter
  chips, blocking chip clicks.
- Mobile: the filter sheet scrolls its options and keeps "Clear selection" and
  "Done" pinned and visible; the technical mappings table becomes labelled
  cards instead of a squeezed three-column table; the header stays on one line
  (short "About" label, site name hidden at 420 px and below).
- Touch targets are 44 px on mobile (sort select, related chips, hex copy,
  panel actions, help summary, theme toggle). No horizontal overflow at 320,
  375, 768 or 1440 px, in either theme.
- Related codes now precede the "Suggest a correction" link; regional
  PlayStation Support sources are grouped into one row with per-region links
  (PS5 CE-108255-1 went from 12 source rows to 6).
- The mobile filter bar shrank from 182 to 128 px, so results start at 670 px
  instead of 769 px on a 375x812 viewport; counts use thousands separators
  ("4,139"); "Fix steps" is consistent across control, chip and badge; a
  "Skip to results" link is available to keyboard users.
- Desktop dropdowns place themselves above the toggle when there is no room
  below and clamp to the viewport, with a matching max-height.
- Report: `reports/ui-audit-2026-12-11.md`.

### Performance
- The datasets are now fetched, parsed, indexed and queried in a Web Worker
  (`js/db-worker.js`) with shared model code (`js/model.js`). The main thread
  never parses the multi-megabyte JSON, so the page stays interactive while the
  database loads.
- Lighthouse mobile (gzip server, simulated throttling): Performance
  **96-100** across runs (TBT 0-220 ms), Accessibility **100**, Best Practices
  **100**, SEO **100**, CLS **0-0.023**, LCP 1.4-1.7 s. Before the worker:
  Performance 69-70 with 1.9-2.1 s TBT.
- In-page measurements: search work after the 100 ms debounce median 9 ms (PS4)
  and 10 ms (PS5); filters median 33 ms including the ~30 ms frame floor; cached
  platform switch max 18 ms net; first PS5 load 250 ms; main-thread JS heap
  ~10 MB (the database lives in the worker).
- Removed `backdrop-filter` from the sticky header (solid background instead) to
  avoid continuous blur work while scrolling.

### Tests
- `tools/test_prepare_db.py`: 34 unit tests (new: in-repo seed requirement, hard
  failure on missing inputs, validation catches removed codes and lost fields).
- `tools/test_prepare_ps5.py`: 29 unit tests (code formats, instruction filter,
  risk labels incl. negations, official page parsing, navigation exclusion, CSV
  line count vs unique codes, community typo quarantine, wiki cause parsing,
  published-data identity/sources/steps, slim serialization, manifest
  consistency).
- `tests/platform.test.js`: 40 browser tests (platform loading, PS5 search and
  detail, cached switching without duplicate requests, Both view and
  cross-platform hex, legacy link determinism, remembered platform, PS5 deep
  links, platform hint, exports, mobile switcher, one database request per
  platform, About page).
- `tests/site.test.js`: 68 browser tests (unchanged PS4 contract; one
  coordinate cache fixed to re-measure after the list re-renders, plus waits for
  asynchronous facets/related codes).
- Total: 63 Python tests and 108 browser tests, zero console errors.

## v2.1 (advanced filtering + database classification, 2026-12)

### Data (pipeline-level classification, no invented associations)
- `tools/prepare_db.py` gained a deterministic classification pass run inside
  the build: `families`, `types`, `symptoms`, `components`, `methods`, `risks`,
  `techFlags`, `descriptionFlags`, `addedOn`, `updatedOn`, plus improved
  `topics` (macro-subsystem aware). Every value must be supported by the code
  prefix, a macro name, recorded prose or a troubleshooting step; unsupported
  groups stay empty instead of falling into "Other".
- Coverage of the current database: 1,013 of 4,139 records carry at least one
  type/symptom/component classification; topics are categorised for 691 records
  (previously 3,987 were dumped into a catch-all).
- Risk filters derive from the recorded steps of each entry (Standard / Caution /
  Potential data loss), never from the code itself; per-step risk levels are kept.
- Genuine dates only: legacy rows carry no `addedOn`; the 2,541 codes that
  entered during this project's merge carry the real migration date
  (`2026-12-10`). `updatedOn` fires only when a build detects a real change in
  source content (`tools/build.py` keeps `data/errors.previous.json` for that
  comparison), so nothing is retro-marked as new.
- `meta.vocabularies` publishes the controlled vocabularies the UI renders; the
  audit artifact now reports family/type/symptom/component/method/risk counts.
- `Error_Code.csv` output is byte-identical to the previous build
  (SHA-256 `7586f388…`): classification never touches the compat CSV.

### Site
- Confidence classification removed from the public UI: no status filter, no
  Official/Community/Legacy badges, no "Legacy"/"Confidence" copy. Sources are
  shown as human names (PlayStation Support, PS4 Developer Wiki, Community
  Database). About page copy replaced with owner text.
- New filter system: Error Family, Error Type, Symptom and Has fix steps in the
  main bar; Component, Troubleshooting method, Troubleshooting risk, Technical
  information, Description availability, Topic and Recency inside an expandable
  advanced panel (a fixed bottom sheet on mobile).
- Multi-select checkbox panels with live, cascading option counts; OR inside a
  group, AND across groups; removable active-filter chips; Clear all filters;
  empty-result suggestions that name the filter to relax and the results it
  would return; shareable URL parameters per group; Back/Forward restore state;
  Escape closes an open panel; click-outside closes it.
- Obsolete `?facility=`/`?status=` parameters from older shared links are
  ignored without errors.
- Expanded details show a read-only Classification block (family, type,
  symptom, component, method, risk) with a note that it is not a diagnosis.
- Deep-linked or related-selected codes are pinned to the top of the result
  list when an active filter would otherwise hide them, so their detail
  always opens without manually removing filters.
- Fixed: the active-filter chip row overlapped the open dropdown panel and
  intercepted clicks on the first option (options could be checked but not
  unchecked). The panel now stacks above the chip row.

### Performance (measured, not assumed)
- `tests/measure_perf.js` now measures filter interactions on the full
  database: 12 scenarios, median 33.3 ms and max 33.7 ms including a ~31 ms
  animation-frame floor, i.e. **net filter work under 3 ms**; every scenario is
  under the 100 ms target. Payload 4.8 MB raw / 137 KB gzip.

### Tests
- `tools/test_prepare_db.py`: 29 unit tests (8 new classification cases: family
  from prefix, macro-driven type, no invented classifications, step-derived
  risk, evidence-gated components, availability flags, genuine dates,
  fingerprint excluding derived fields).
- `tests/site.test.js`: 63 browser tests (new: family options, OR/AND logic,
  cascading counts, chip removal, clear all, shared filter URL, obsolete
  params, relax suggestions, Escape closes a panel).
