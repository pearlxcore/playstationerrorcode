/* PS4 Error Code Database v2. Vanilla ES module app.
   No dependencies. All database text rendered via textContent / safe DOM ops.
   Results are an accordion: clicking a row expands detail in place. */

const $ = (sel) => document.querySelector(sel);

const els = {
  search: $("#search-input"),
  clearSearch: $("#clear-search"),
  codeCount: $("#code-count"),
  snapshotDate: $("#snapshot-date"),

  filterPrimary: $("#filter-primary"),
  advancedFilters: $("#advanced-filters"),
  advancedGroups: $("#advanced-groups"),
  moreFilters: $("#more-filters"),
  moreCount: $("#more-count"),
  trouble: $("#filter-trouble"),
  clearFilters: $("#clear-filters"),
  activeFilters: $("#active-filters"),
  resultCount: $("#result-count"),
  sort: $("#sort-select"),
  results: $("#results"),
  loadMore: $("#load-more"),
  resultsSection: $("#results-section"),
  themeToggle: $("#theme-toggle"),
};

const BATCH = 40;

let DB = null;            // { meta, sources, errors }
let INDEX = [];           // per-record search index entries
let BY_CODE = new Map();  // normalized code -> record
let state = {
  query: "",
  code: null,
  trouble: false,
  sort: "relevance",
  sel: {},                // filter group key -> array of selected values
};
let matches = [];
let shown = 0;

/* ---------------------------------------------------------------- utils */

const DASHES = /[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g;

function normCode(code) {
  return code.trim().toUpperCase().replace(DASHES, "-");
}

function stripSep(text) {
  return text.replace(DASHES, "-").replace(/[-\s]/g, "");
}

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function debounce(fn, ms) {
  let t = 0;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fall through */ }
  try {
    const ta = el("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function flashCopied(btn, ok) {
  const prev = btn.textContent;
  btn.textContent = ok ? "Copied" : "Copy failed";
  setTimeout(() => { btn.textContent = prev; }, 1400);
}

/* highlight: split text into safe segments around query matches */
function appendHighlighted(parent, text, query) {
  const q = query.trim();
  if (!q) { parent.textContent = text; return; }
  const hay = text.toLowerCase();
  const needle = q.toLowerCase().replace(DASHES, "-");
  let i = 0;
  while (i < text.length) {
    const hit = hay.indexOf(needle, i);
    if (hit === -1) { parent.appendChild(document.createTextNode(text.slice(i))); break; }
    if (hit > i) parent.appendChild(document.createTextNode(text.slice(i, hit)));
    const mark = el("mark", null, text.slice(hit, hit + needle.length));
    parent.appendChild(mark);
    i = hit + needle.length;
  }
}

/* ---------------------------------------------------------------- theme */

function currentTheme() {
  return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
}

els.themeToggle.addEventListener("click", () => {
  const next = currentTheme() === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  try { localStorage.setItem("ps4ec-theme", next); } catch { /* ignore */ }
});

/* ---------------------------------------------------------------- sources */

const SOURCE_URL_FALLBACK = {
  "official-en-us": "https://www.playstation.com/en-us/support/error-codes/ps4/",
  "wiki-Error_Codes": "https://www.psdevwiki.com/ps4/Error_Codes",
  "wiki-Error_Codes-oldid-296511": "https://www.psdevwiki.com/ps4/index.php?title=Error_Codes&oldid=296511",
  "wiki-Category-Errorcodes": "https://www.psdevwiki.com/ps4/Category:Errorcodes",
};

function sourceById(id) {
  return (DB?.sources || []).find((s) => s.id === id) || { id };
}

function sourceUrl(id) {
  const s = sourceById(id);
  if (s.url) return s.url;
  if (SOURCE_URL_FALLBACK[id]) return SOURCE_URL_FALLBACK[id];
  const detail = /^official-detail-([a-z0-9-]+)$/.exec(id);
  if (detail) return `https://www.playstation.com/en-us/support/error-codes/ps4/${detail[1]}/`;
  const region = /^official-([a-z]{2}-[a-z]{2})$/.exec(id);
  if (region) return `https://www.playstation.com/${region[1]}/support/error-codes/ps4/`;
  return null;
}

/* Human-readable source names for the public interface. Internal ids stay in
   the database for provenance; only display names differ. */
const SOURCE_NAME_FALLBACK = {
  "legacy-csv": "Community Database",
  "verified-seed": "Verified community seed",
  "wiki-Error_Codes": "PS4 Developer Wiki",
  "wiki-Error_Codes-oldid-296511": "PS4 Developer Wiki (earlier revision)",
  "wiki-Category-Errorcodes": "PS4 Developer Wiki",
};

function sourceName(id) {
  if (SOURCE_NAME_FALLBACK[id]) return SOURCE_NAME_FALLBACK[id];
  const detail = /^official-detail-([a-z0-9-]+)$/.exec(id);
  if (detail) return "PlayStation Support";
  const region = /^official-([a-z]{2}-[a-z]{2})$/.exec(id);
  if (region) return `PlayStation Support (${region[1].toUpperCase()})`;
  return id;
}

/* ---------------------------------------------------------------- filter model */

const TOPIC_LABELS = {
  updates: "Updates",
  storage: "Storage",
  network: "Network",
  accounts: "Accounts & profiles",
  payments: "Payments",
  applications: "Applications",
  system: "System & kernel",
  "psn-services": "PSN services",
  peripherals: "Peripherals",
};

const FLAG_LABELS = {
  hasHex: "Has hexadecimal value",
  hasMacro: "Has macro name",
  multipleMappings: "Has multiple mappings",
  multipleAliases: "Has multiple aliases",
  hasExplanation: "Has technical explanation",
  hasDescription: "Has description",
  hasTechnicalExplanation: "Has technical explanation",
  hasTroubleshooting: "Has troubleshooting instructions",
  hasBothExplanations: "Has both consumer and technical text",
};

const RECENT_LABELS = {
  "added-7": "Added in the last 7 days",
  "added-30": "Added in the last 30 days",
  "added-90": "Added in the last 90 days",
  "updated-7": "Updated in the last 7 days",
  "updated-30": "Updated in the last 30 days",
  "updated-90": "Updated in the last 90 days",
};

const RECENT_DAYS = { "added-7": 7, "added-30": 30, "added-90": 90, "updated-7": 7, "updated-30": 30, "updated-90": 90 };

/* Filter groups. `primary` groups sit in the main bar; the rest live in the
   advanced panel. `field` reads a record array, `flags` reads a flag list,
   `recent` is derived from genuine addedOn/updatedOn dates. */
const FILTER_GROUPS = [
  { key: "family", label: "Error Family", primary: true, field: "families", vocab: "families" },
  { key: "type", label: "Error Type", primary: true, field: "types", vocab: "types" },
  { key: "symptom", label: "Symptom", primary: true, field: "symptoms", vocab: "symptoms" },
  { key: "component", label: "Component", field: "components", vocab: "components" },
  { key: "method", label: "Troubleshooting method", field: "methods", vocab: "methods" },
  { key: "risk", label: "Troubleshooting risk", field: "risks", vocab: "risks" },
  { key: "tech", label: "Technical information", flags: "techFlags" },
  { key: "description", label: "Description availability", flags: "descriptionFlags" },
  { key: "topic", label: "Topic", field: "topics", labels: TOPIC_LABELS },
  { key: "recent", label: "Recency", recent: true },
];

const GROUP_BY_KEY = Object.fromEntries(FILTER_GROUPS.map((g) => [g.key, g]));

function groupLabel(key, value) {
  const g = GROUP_BY_KEY[key];
  if (!g) return value;
  if (g.recent) return RECENT_LABELS[value] || value;
  if (g.flags) return FLAG_LABELS[value] || value;
  if (g.labels && g.labels[value]) return g.labels[value];
  if (g.vocab === "families") {
    const fam = (DB?.meta?.vocabularies?.families || []).find((f) => f.id === value);
    if (fam) return `${fam.id} (${fam.label})`;
  }
  return value;
}

/* Build the option list for a group from data that actually exists. */
function groupOptions(key) {
  const g = GROUP_BY_KEY[key];
  const counts = new Map();
  for (const rec of DB.errors) {
    for (const v of recordTags(rec, key)) counts.set(v, (counts.get(v) || 0) + 1);
  }
  let values;
  if (g.recent) values = Object.keys(RECENT_LABELS);
  else if (g.flags) values = DB.meta?.vocabularies?.[g.flags] || Object.keys(FLAG_LABELS);
  else if (g.vocab === "families") {
    // Families present in the database, in vocabulary order.
    const vocab = DB.meta?.vocabularies?.families || [];
    values = vocab.map((f) => f.id).filter((id) => counts.has(id));
  } else {
    const vocab = DB.meta?.vocabularies?.[g.vocab] || [];
    values = vocab.filter((v) => counts.has(v));
    // Anything present in data but missing from the vocabulary is still offered.
    for (const v of counts.keys()) if (!values.includes(v)) values.push(v);
  }
  return values
    .filter((v) => counts.has(v))
    .map((v) => ({ value: v, label: groupLabel(key, v), count: counts.get(v) }));
}

/* Per-record tags for a filter group (recent uses genuine dates only). */
function recordTags(rec, key) {
  const g = GROUP_BY_KEY[key];
  if (!g) return [];
  if (g.recent) {
    const snapshot = DB.meta?.generatedOn;
    const out = [];
    for (const [flag, days] of Object.entries(RECENT_DAYS)) {
      const stamp = flag.startsWith("added") ? rec.addedOn : rec.updatedOn;
      if (!stamp || !snapshot) continue;
      const age = (Date.parse(snapshot) - Date.parse(stamp)) / 86400000;
      if (age >= 0 && age <= days) out.push(flag);
    }
    return out;
  }
  if (g.flags) return rec[g.flags] || [];
  return rec[g.field] || [];
}

const TAG_CACHE = new WeakMap();

function tagsFor(rec) {
  let cache = TAG_CACHE.get(rec);
  if (!cache) {
    cache = {};
    for (const g of FILTER_GROUPS) cache[g.key] = recordTags(rec, g.key);
    TAG_CACHE.set(rec, cache);
  }
  return cache;
}

/* OR inside a group, AND across groups. `except` skips one group (used for
   cascading counts and relax suggestions). */
function matchesSelection(rec, except) {
  const tags = tagsFor(rec);
  for (const g of FILTER_GROUPS) {
    if (g.key === except) continue;
    const sel = state.sel[g.key];
    if (!sel || !sel.length) continue;
    if (!sel.some((v) => tags[g.key].includes(v))) return false;
  }
  return true;
}

function activeFilterCount() {
  return FILTER_GROUPS.reduce((n, g) => n + ((state.sel[g.key] || []).length), 0) + (state.trouble ? 1 : 0);
}

function hasActiveFilters() {
  return activeFilterCount() > 0;
}

/* ---------------------------------------------------------------- multi-select control */

const openMulti = { el: null };
const multiRegistry = {};

function closeMulti(restoreFocus) {
  if (!openMulti.el) return;
  const { toggle, panel } = openMulti.el;
  panel.hidden = true;
  toggle.setAttribute("aria-expanded", "false");
  openMulti.el = null;
  if (restoreFocus) toggle.focus();
}

function buildMultiSelect(group) {
  const wrap = el("div", "multi");
  wrap.dataset.group = group.key;

  const toggle = el("button", "multi-toggle");
  toggle.type = "button";
  toggle.setAttribute("aria-haspopup", "true");
  toggle.setAttribute("aria-expanded", "false");
  toggle.id = `multi-toggle-${group.key}`;

  const label = el("span", "multi-label", group.label);
  const value = el("span", "multi-value", "All");
  const caret = el("span", "multi-caret");
  caret.setAttribute("aria-hidden", "true");
  caret.textContent = "▾";
  toggle.append(label, value, caret);

  const panel = el("div", "multi-panel");
  panel.id = `multi-panel-${group.key}`;
  panel.hidden = true;
  panel.setAttribute("role", "group");
  panel.setAttribute("aria-label", `${group.label} options`);

  const list = el("div", "multi-options");
  panel.appendChild(list);

  const actions = el("div", "multi-actions");
  const clear = el("button", "multi-clear");
  clear.type = "button";
  clear.textContent = "Clear selection";
  clear.addEventListener("click", () => {
    state.sel[group.key] = [];
    syncCheckboxState();
    refresh();
  });
  actions.appendChild(clear);
  const done = el("button", "multi-done");
  done.type = "button";
  done.textContent = "Done";
  done.addEventListener("click", () => closeMulti(true));
  actions.appendChild(done);
  panel.appendChild(actions);

  const entry = { wrap, toggle, panel, list, value, group };
  multiRegistry[group.key] = entry;

  toggle.addEventListener("click", () => {
    const isOpen = openMulti.el === entry;
    closeMulti(false);
    if (isOpen) return;
    panel.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    openMulti.el = entry;
    renderOptions(entry);
  });

  wrap.append(toggle, panel);
  return wrap;
}

function renderOptions(entry) {
  const { group, list, value } = entry;
  list.textContent = "";
  const options = groupOptions(group.key);
  const sel = state.sel[group.key] || [];
  for (const opt of options) {
    const row = el("label", "multi-option");
    const box = el("input");
    box.type = "checkbox";
    box.value = opt.value;
    box.checked = sel.includes(opt.value);
    box.id = `opt-${group.key}-${opt.value}`;
    const name = el("span", "opt-label", opt.label);
    const count = el("span", "opt-count", String(opt.count));
    row.append(box, name, count);
    box.addEventListener("change", () => {
      const cur = new Set(state.sel[group.key] || []);
      if (box.checked) cur.add(opt.value);
      else cur.delete(opt.value);
      state.sel[group.key] = [...cur];
      refresh();
      renderOptions(entry); // refresh sibling counts (cascading)
    });
    list.appendChild(row);
  }
  if (!options.length) list.appendChild(el("p", "multi-empty", "No entries carry this filter yet."));
  const n = sel.length;
  value.textContent = n === 0 ? "All" : n === 1 ? `1 selected` : `${n} selected`;
  value.classList.toggle("has-value", n > 0);
}

function syncCheckboxState() {
  for (const key of Object.keys(multiRegistry)) {
    const entry = multiRegistry[key];
    if (openMulti.el === entry) renderOptions(entry);
    else {
      const n = (state.sel[key] || []).length;
      entry.value.textContent = n === 0 ? "All" : n === 1 ? "1 selected" : `${n} selected`;
      entry.value.classList.toggle("has-value", n > 0);
    }
  }
}

/* ---------------------------------------------------------------- index */

function buildIndex() {
  INDEX = DB.errors.map((rec) => {
    const norm = normCode(rec.displayCode);
    const macros = (rec.mappings || []).map((m) => m.macro).filter(Boolean);
    const hexes = (rec.mappings || []).map((m) => m.hex).filter(Boolean);
    return {
      rec,
      norm,
      noSep: stripSep(norm),
      macrosLower: macros.map((m) => m.toLowerCase()),
      hexNorm: hexes.map((h) => h.toLowerCase()),
      hexNo0x: hexes.map((h) => h.toLowerCase().replace(/^0x/, "")),
      text: [rec.consumerSummary, rec.technicalSummary, ...macros].filter(Boolean).join(" ").toLowerCase(),
      words: [rec.consumerSummary, rec.technicalSummary].filter(Boolean).join(" ").toLowerCase(),
    };
  });
  BY_CODE = new Map(INDEX.map((ix) => [ix.norm, ix.rec]));
}

/* ---------------------------------------------------------------- search */

function scoreEntry(ix, q, qLower, qNoSep, qNoSepLower) {
  const exact = q === ix.norm;
  if (exact) return 1000;
  if (qNoSep.length >= 6 && qNoSep === ix.noSep) return 950;
  if (qLower.length >= 4 && ix.macrosLower.includes(qLower)) return 900;
  if (qLower.length >= 4 && (ix.hexNorm.includes(qLower) || ix.hexNo0x.includes(qLower.replace(/^0x/, "")))) return 900;
  if (q.length >= 3 && ix.norm.startsWith(q)) return 800;
  if (qNoSep.length >= 5 && ix.noSep.startsWith(qNoSep)) return 750;
  if (q.length >= 4 && ix.norm.includes(q)) return 600;
  if (qLower.length >= 4 && ix.macrosLower.some((m) => m.includes(qLower) || m.includes(qNoSepLower))) return 500;
  if (qLower.length >= 4 && ix.hexNo0x.some((h) => h.includes(qNoSepLower.replace(/^0x/, "")))) return 480;
  if (qLower.length >= 4 && ix.text.includes(qLower)) return 300;
  if (qNoSepLower.length >= 4 && ix.words.includes(qNoSepLower)) return 250;
  return 0;
}

function runSearch() {
  const raw = state.query.trim();
  const q = normCode(raw.replace(DASHES, "-"));
  const qLower = q.toLowerCase();
  const qNoSep = stripSep(q);
  const qNoSepLower = qNoSep.toLowerCase();
  if (!raw) {
    matches = INDEX.map((ix) => ix.rec);
    return;
  }
  const scored = [];
  for (const ix of INDEX) {
    const s = scoreEntry(ix, q, qLower, qNoSep, qNoSepLower);
    if (s > 0) scored.push({ rec: ix.rec, s });
  }
  scored.sort((a, b) => b.s - a.s || a.rec.displayCode.localeCompare(b.rec.displayCode));
  matches = scored.map((x) => x.rec);
}

/* A deep-linked or related-selected code must stay reachable even when the
   active filters exclude it: pin it to the top of the list so its detail can
   open without manually removing the filters. */
function withPinnedTarget(list) {
  if (!state.code) return list;
  const rec = BY_CODE.get(state.code);
  if (!rec) return list;
  const norm = normCode(rec.displayCode);
  if (list.some((r) => normCode(r.displayCode) === norm)) return list;
  return [rec, ...list];
}

function applyFilters() {
  let list = matches;
  if (hasActiveFilters()) list = list.filter((r) => matchesSelection(r, null));
  if (state.trouble) list = list.filter((r) => (r.troubleshooting || []).length > 0);
  if (state.sort === "code") list = [...list].sort((a, b) => a.displayCode.localeCompare(b.displayCode));
  else if (state.sort === "facility") list = [...list].sort((a, b) => a.facility.localeCompare(b.facility) || a.displayCode.localeCompare(b.displayCode));
  return withPinnedTarget(list);
}

/* ---------------------------------------------------------------- rendering */

function renderResults(list) {
  els.results.textContent = "";
  shown = 0;
  if (!list.length) {
    const card = el("div", "state-card");
    card.appendChild(el("p", null, state.query
      ? `No codes match “${state.query}”${hasActiveFilters() ? " with the current filters" : ""}.`
      : "No codes match the current filters."));
    appendRelaxSuggestions(card);
    els.results.appendChild(card);
    els.resultCount.textContent = "0 results";
    els.loadMore.hidden = true;
    return;
  }
  els.resultCount.textContent = "";
  const strong = el("strong", null, String(list.length));
  els.resultCount.append(strong, document.createTextNode(list.length === 1 ? " result" : " results"));
  renderBatch(list);
}

function renderBatch(list) {
  const slice = list.slice(shown, shown + BATCH);
  for (const rec of slice) els.results.appendChild(resultRow(rec));
  shown += slice.length;
  els.loadMore.hidden = shown >= list.length;
  if (!els.loadMore.hidden) els.loadMore.textContent = `Show more (${list.length - shown} left)`;
}

function resultRow(rec) {
  const row = el("div", "result-row");
  row.dataset.code = rec.displayCode;

  const head = el("button", "result-row-head");
  head.type = "button";
  head.setAttribute("aria-expanded", "false");

  const code = el("div", "code");
  appendHighlighted(code, rec.displayCode, state.query);
  head.appendChild(code);

  const mid = el("div");
  const summary = el("div", "summary");
  if (rec.consumerSummary) appendHighlighted(summary, rec.consumerSummary, state.query);
  else summary.textContent = "No summary recorded";
  mid.appendChild(summary);
  const macro = (rec.mappings || []).map((m) => m.macro).filter(Boolean)[0];
  if (macro) {
    const m = el("div", "summary macro");
    appendHighlighted(m, macro, state.query);
    mid.appendChild(m);
  }
  head.appendChild(mid);

  const badges = el("div", "badges");
  if ((rec.troubleshooting || []).length) badges.appendChild(el("span", "badge", "Fix steps"));
  head.appendChild(badges);

  head.addEventListener("click", () => {
    if (row.classList.contains("expanded")) collapseRow(row);
    else expandRow(row, rec);
  });

  row.appendChild(head);
  const panel = el("div", "result-expand");
  panel.hidden = true;
  row.appendChild(panel);
  return row;
}

/* ---------------------------------------------------------------- accordion */

function expandedRow() {
  return els.results.querySelector(".result-row.expanded");
}

function collapseRow(row, { pushUrl = true } = {}) {
  const panel = row.querySelector(".result-expand");
  panel.textContent = "";
  panel.hidden = true;
  row.classList.remove("expanded");
  row.querySelector(".result-row-head").setAttribute("aria-expanded", "false");
  if (state.code === normCode(row.dataset.code)) {
    state.code = null;
    if (pushUrl) syncUrl();
  }
}

function collapseAll() {
  const open = expandedRow();
  if (open) collapseRow(open);
  return Boolean(open);
}

function expandRow(row, rec, { push = true } = {}) {
  collapseAll();
  renderDetailContent(rec, row.querySelector(".result-expand"));
  row.querySelector(".result-expand").hidden = false;
  row.classList.add("expanded");
  row.querySelector(".result-row-head").setAttribute("aria-expanded", "true");
  state.code = normCode(rec.displayCode);
  if (push) {
    // user-initiated: new history entry so Back returns to the collapsed list
    history.pushState(null, "", urlWithState());
  } else {
    syncUrl();
  }
  row.scrollIntoView({
    behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    block: "nearest",
  });
}

/* Expand by code: works for deep links and related-code chips. The target
   code is pinned to the top of the list when the active filters would
   otherwise hide it, so its detail always opens. */
function expandByCode(code, { push = false } = {}) {
  const norm = normCode(code);
  const rec = BY_CODE.get(norm);
  if (!rec) return false;
  state.code = norm;
  if (normCode(state.query) !== norm) {
    els.search.value = rec.displayCode;
    state.query = rec.displayCode;
    els.clearSearch.hidden = false;
  }
  refresh({ pushUrl: false });
  const row = els.results.querySelector(`.result-row[data-code="${CSS.escape(norm)}"]`);
  if (!row) return false;
  expandRow(row, rec, { push });
  return true;
}

function rec_of_row(row) {
  return BY_CODE.get(normCode(row.dataset.code));
}

/* ---------------------------------------------------------------- detail content (inside the row) */

function renderDetailContent(rec, container) {
  container.textContent = "";

  const top = el("div", "detail-top");
  const h2 = el("h2", "detail-code", rec.displayCode);
  top.appendChild(h2);

  const actions = el("div", "detail-actions");
  const copyCode = el("button", "btn");
  copyCode.type = "button";
  copyCode.textContent = "Copy code";
  copyCode.addEventListener("click", () => copyText(rec.displayCode).then((ok) => flashCopied(copyCode, ok)));
  actions.appendChild(copyCode);
  const share = el("button", "btn");
  share.type = "button";
  share.textContent = "Copy link";
  share.addEventListener("click", () => {
    const url = location.origin + location.pathname + `?code=${encodeURIComponent(rec.displayCode)}`;
    copyText(url).then((ok) => flashCopied(share, ok));
  });
  actions.appendChild(share);
  const collapse = el("button", "btn");
  collapse.type = "button";
  collapse.textContent = "Collapse";
  collapse.addEventListener("click", () => collapseRow(container.closest(".result-row")));
  actions.appendChild(collapse);
  top.appendChild(actions);
  container.appendChild(top);

  if (rec.consumerSummary) container.appendChild(el("p", "detail-summary", rec.consumerSummary));
  container.appendChild(el("p", "detail-facility", rec.facility || "Facility unknown"));
  appendClassification(rec, container);

  if ((rec.aliases || []).length || (rec.mappings || []).length) {
    const sec = el("section", "detail-section");
    sec.appendChild(el("h3", null, "Technical mappings"));
    const table = el("table", "mapping-table");
    const thead = el("thead");
    const htr = el("tr");
    for (const h of ["Macro", "Hex", "Sources"]) htr.appendChild(el("th", null, h));
    thead.appendChild(htr);
    table.appendChild(thead);
    const tbody = el("tbody");
    const rows = rec.mappings || [];
    if (!rows.length) {
      const tr = el("tr");
      const td = el("td", null, "No macro/hex mapping recorded");
      td.colSpan = 3;
      tr.appendChild(td);
      tbody.appendChild(tr);
    }
    for (const m of rows) {
      const tr = el("tr");
      tr.appendChild(el("td", null, m.macro || "no macro"));
      const hexTd = el("td");
      if (m.hex) {
        const hexBtn = el("button", "copy-mini", m.hex);
        hexBtn.type = "button";
        hexBtn.title = "Copy hex value";
        hexBtn.addEventListener("click", () => copyText(m.hex).then((ok) => flashCopied(hexBtn, ok)));
        hexTd.appendChild(hexBtn);
      } else hexTd.textContent = "no hex";
      tr.appendChild(hexTd);
      const srcTd = el("td");
      const names = (m.sourceIds || []).map(sourceName);
      srcTd.textContent = names.join(", ");
      tr.appendChild(srcTd);
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    sec.appendChild(table);
    if ((rec.aliases || []).length) {
      sec.appendChild(el("p", "detail-facility", `Aliases: ${rec.aliases.join(" · ")}`));
    }
    container.appendChild(sec);
  }

  const ts = rec.troubleshooting || [];
  if (ts.length) {
    const sec = el("section", "detail-section");
    sec.appendChild(el("h3", null, "Troubleshooting"));
    const list = el("ol", "trouble-list");
    ts.forEach((step, i) => {
      const item = el("li", "trouble-item");
      item.appendChild(el("span", "step-no", String(i + 1)));
      const body = el("div");
      body.appendChild(el("p", null, step.text));
      const risk = step.risk || "normal";
      if (risk !== "normal") {
        body.appendChild(el("span", `risk ${risk}`, risk === "destructive" ? "Destructive: back up first" : "Caution"));
      }
      item.appendChild(body);
      list.appendChild(item);
    });
    sec.appendChild(list);
    container.appendChild(sec);
  }

  for (const n of rec.notes || []) container.appendChild(el("p", "note-block", n));

  if ((rec.sourceIds || []).length) {
    const sec = el("section", "detail-section");
    sec.appendChild(el("h3", null, "Sources"));
    const ul = el("ul", "source-list");
    for (const sid of rec.sourceIds) {
      const li = el("li");
      const url = sourceUrl(sid);
      if (url) {
        const a = el("a", null, sourceName(sid));
        a.href = url;
        a.rel = "noopener";
        li.appendChild(a);
      } else {
        li.appendChild(el("span", null, sourceName(sid)));
      }
      const s = sourceById(sid);
      if (s.fetched || s.retrieved) li.appendChild(el("span", "type", `retrieved ${s.fetched || s.retrieved}`));
      if (s.region) li.appendChild(el("span", "type", s.region));
      ul.appendChild(li);
    }
    sec.appendChild(ul);
    container.appendChild(sec);
  }

  const related = findRelated(rec);
  if (related.length) {
    const sec = el("section", "detail-section");
    sec.appendChild(el("h3", null, "Related codes"));
    const wrap = el("div", "related");
    for (const r of related) {
      const chip = el("button", "chip", r.displayCode);
      chip.type = "button";
      chip.addEventListener("click", () => expandByCode(r.displayCode));
      wrap.appendChild(chip);
    }
    sec.appendChild(wrap);
    container.appendChild(sec);
  }

  const issue = el("p", "detail-facility detail-issue");
  const a = el("a", null, "Suggest a correction on GitHub");
  a.href = "https://github.com/pearlxcore/ps4errorcode/issues/new";
  a.rel = "noopener";
  issue.appendChild(a);
  container.appendChild(issue);
}

/* Show the recorded classifications (evidence-based, may be sparse). */
function appendClassification(rec, container) {
  const sections = [
    ["Family", (rec.families || []).map((f) => groupLabel("family", f))],
    ["Type", rec.types || []],
    ["Symptom", rec.symptoms || []],
    ["Component", rec.components || []],
    ["Method", rec.methods || []],
    ["Risk", rec.risks || []],
  ];
  const rows = sections.filter(([, values]) => values.length);
  if (!rows.length) return;
  const sec = el("section", "detail-section");
  sec.appendChild(el("h3", null, "Classification"));
  const dl = el("dl", "classification");
  for (const [label, values] of rows) {
    dl.appendChild(el("dt", null, label));
    const dd = el("dd");
    for (const v of values) dd.appendChild(el("span", "tag", v));
    dl.appendChild(dd);
  }
  sec.appendChild(dl);
  sec.appendChild(el("p", "detail-facility",
    "Recorded from the code family, macro names, documented text and troubleshooting steps. Not a diagnosis."));
  container.appendChild(sec);
}

function findRelated(rec) {
  const prefix = rec.displayCode.split("-", 1)[0];
  const same = INDEX.filter((ix) => ix.rec !== rec && ix.norm.startsWith(prefix));
  const others = INDEX.filter((ix) => ix.rec !== rec && !same.includes(ix)
    && ix.rec.facility === rec.facility
    && (ix.rec.topics || []).some((t) => (rec.topics || []).includes(t)));
  return [...same, ...others].slice(0, 8).map((ix) => ix.rec);
}

/* Removable active-filter chips. */
function renderActiveFilters() {
  els.activeFilters.textContent = "";
  const chip = (label, onRemove) => {
    const pill = el("span", "pill");
    pill.appendChild(document.createTextNode(label));
    if (onRemove) {
      const btn = el("button", "pill-remove");
      btn.type = "button";
      btn.setAttribute("aria-label", `Remove filter: ${label}`);
      btn.textContent = "✕";
      btn.addEventListener("click", onRemove);
      pill.appendChild(btn);
    }
    els.activeFilters.appendChild(pill);
  };
  for (const g of FILTER_GROUPS) {
    for (const value of state.sel[g.key] || []) {
      chip(`${g.label}: ${groupLabel(g.key, value)}`, () => {
        state.sel[g.key] = (state.sel[g.key] || []).filter((v) => v !== value);
        syncCheckboxState();
        refresh();
      });
    }
  }
  if (state.trouble) {
    chip("Has fix steps", () => {
      state.trouble = false;
      els.trouble.checked = false;
      refresh();
    });
  }
  els.moreCount.textContent = String(activeFilterCount());
  els.moreCount.hidden = activeFilterCount() === 0;
}

/* Suggestions for relaxing restrictive filters when nothing matches. */
function appendRelaxSuggestions(card) {
  const active = FILTER_GROUPS
    .map((g) => ({ g, values: state.sel[g.key] || [] }))
    .filter((x) => x.values.length);
  if (state.trouble) active.push({ g: { key: "trouble", label: "Has fix steps" }, values: ["1"] });
  if (!active.length) return;
  const suggestions = [];
  for (const a of active) {
    const saved = a.g.key === "trouble" ? state.trouble : state.sel[a.g.key];
    if (a.g.key === "trouble") state.trouble = false;
    else state.sel[a.g.key] = [];
    const count = matches.filter((r) => matchesSelection(r, null) && (!state.trouble || (r.troubleshooting || []).length)).length;
    if (a.g.key === "trouble") state.trouble = saved;
    else state.sel[a.g.key] = saved;
    if (count > 0) suggestions.push({ label: a.g.label, count });
  }
  suggestions.sort((x, y) => y.count - x.count);
  if (!suggestions.length) return;
  const wrap = el("div", "relax");
  wrap.appendChild(el("p", "relax-title", "Try relaxing a filter:"));
  for (const s of suggestions.slice(0, 3)) {
    const btn = el("button", "relax-btn");
    btn.type = "button";
    btn.textContent = `Clear ${s.label} (${s.count} results)`;
    btn.addEventListener("click", () => {
      if (s.label === "Has fix steps") {
        state.trouble = false;
        els.trouble.checked = false;
      } else {
        const g = FILTER_GROUPS.find((x) => x.label === s.label);
        if (g) state.sel[g.key] = [];
      }
      syncCheckboxState();
      refresh();
    });
    wrap.appendChild(btn);
  }
  card.appendChild(wrap);
}

function refresh({ pushUrl = true } = {}) {
  runSearch();
  const list = applyFilters();
  renderActiveFilters();
  renderResults(list);
  if (pushUrl) syncUrl();
}

/* ---------------------------------------------------------------- URL state */

function urlWithState() {
  const params = new URLSearchParams();
  if (state.query) params.set("q", state.query);
  if (state.code) params.set("code", state.code);
  for (const g of FILTER_GROUPS) {
    const sel = state.sel[g.key] || [];
    if (sel.length) params.set(g.key, sel.join(","));
  }
  if (state.trouble) params.set("trouble", "1");
  if (state.sort !== "relevance") params.set("sort", state.sort);
  const qs = params.toString();
  return location.pathname + (qs ? `?${qs}` : "") + location.hash;
}

function syncUrl() {
  history.replaceState(null, "", urlWithState());
}

function readUrlState() {
  const p = new URLSearchParams(location.search);
  state.query = p.get("q") || "";
  state.code = p.get("code") || "";
  state.trouble = p.get("trouble") === "1";
  state.sort = p.get("sort") || "relevance";
  for (const g of FILTER_GROUPS) {
    const raw = p.get(g.key);
    state.sel[g.key] = raw ? raw.split(",").filter(Boolean) : [];
  }
  // Obsolete parameters from earlier shared links are ignored silently.
  els.search.value = state.query;
  els.trouble.checked = state.trouble;
  els.sort.value = state.sort;
  els.clearSearch.hidden = !state.query;
}

/* ---------------------------------------------------------------- events */

const onSearch = debounce(() => {
  state.query = els.search.value;
  els.clearSearch.hidden = !state.query;
  collapseAll();
  state.code = null;
  refresh();
}, 100);

els.search.addEventListener("input", onSearch);

els.clearSearch.addEventListener("click", () => {
  els.search.value = "";
  state.query = "";
  els.clearSearch.hidden = true;
  if (!expandedRow()) state.code = null; // drop a stale deep-link code
  els.search.focus();
  refresh();
});

els.trouble.addEventListener("change", () => { state.trouble = els.trouble.checked; refresh(); });
els.sort.addEventListener("change", () => { state.sort = els.sort.value; refresh(); });

els.moreFilters.addEventListener("click", () => {
  const open = els.advancedFilters.hidden;
  els.advancedFilters.hidden = !open;
  els.moreFilters.setAttribute("aria-expanded", String(open));
  els.moreFilters.classList.toggle("is-open", open);
});

els.clearFilters.addEventListener("click", () => {
  for (const g of FILTER_GROUPS) state.sel[g.key] = [];
  state.trouble = false;
  els.trouble.checked = false;
  syncCheckboxState();
  refresh();
});

els.loadMore.addEventListener("click", () => renderBatch(applyFilters()));

document.addEventListener("keydown", (e) => {
  const typing = /^(input|textarea|select)$/i.test(e.target.tagName) || e.target.isContentEditable;
  if (e.key === "/" && !typing && !openMulti.el) {
    e.preventDefault();
    els.search.focus();
    els.search.select();
  } else if (e.key === "Escape") {
    if (openMulti.el) closeMulti(true);
    else if (collapseAll()) { /* collapsed an expanded row */ }
    else if (els.search.value) {
      els.search.value = "";
      state.query = "";
      els.clearSearch.hidden = true;
      refresh();
    }
  }
});

// Click outside a multi-select closes it.
document.addEventListener("pointerdown", (e) => {
  if (openMulti.el && !openMulti.el.wrap.contains(e.target)) closeMulti(false);
});

window.addEventListener("popstate", () => {
  readUrlState();
  syncCheckboxState();
  refresh({ pushUrl: false });
  if (state.code) expandByCode(state.code);
});

/* ---------------------------------------------------------------- back to top */

const backToTop = $("#back-to-top");

function updateBackToTop() {
  backToTop.classList.toggle("visible", window.scrollY > 600);
}

window.addEventListener("scroll", updateBackToTop, { passive: true });

backToTop.addEventListener("click", () => {
  window.scrollTo({
    top: 0,
    behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
  });
});

/* ---------------------------------------------------------------- boot */

/* Build the filter UI once the database is loaded. */
function fillFilterOptions() {
  els.filterPrimary.textContent = "";
  els.advancedGroups.textContent = "";
  for (const g of FILTER_GROUPS) {
    const control = buildMultiSelect(g);
    if (g.primary) els.filterPrimary.appendChild(control);
    else {
      const block = el("div", "advanced-group");
      block.appendChild(control);
      els.advancedGroups.appendChild(block);
    }
  }
}

function showError(message, retry) {
  els.resultCount.textContent = "";
  const card = el("div", "state-card");
  card.appendChild(el("p", null, message));
  if (retry) {
    const btn = el("button", null, "Retry");
    btn.type = "button";
    btn.addEventListener("click", retry);
    card.appendChild(btn);
  }
  els.results.textContent = "";
  els.results.appendChild(card);
}

async function loadData(attempt = 1) {
  els.resultCount.textContent = "Loading database…";
  try {
    const res = await fetch("data/errors.json", { cache: "default" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data || !Array.isArray(data.errors) || !data.errors.length) throw new Error("Malformed data file");
    DB = data;
    buildIndex();
    els.codeCount.textContent = String(DB.meta?.counts?.records ?? DB.errors.length);
    els.snapshotDate.textContent = DB.meta?.generatedOn ?? "unknown";
    fillFilterOptions();
    readUrlState();
    // Deep links: ?code= filters the list to that code on load but does not
    // auto-expand (owner preference). Back/Forward within a session still
    // restores the expansion the user had before navigating.
    if (state.code) {
      const rec = BY_CODE.get(normCode(state.code));
      state.query = rec ? rec.displayCode : state.code;
      els.search.value = state.query;
      els.clearSearch.hidden = false;
    }
    refresh({ pushUrl: false });
  } catch (err) {
    if (attempt < 3) {
      showError(`Could not load the error database (${err.message}).`, () => loadData(attempt + 1));
    } else {
      showError(`Could not load the error database (${err.message}). Check your connection and retry.`, () => loadData(1));
    }
  }
}

window.__state = state; // debug hook (stable reference; fields mutated in place)
loadData();
