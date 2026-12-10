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
