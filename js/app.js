/* PlayStation Error Code Database. Vanilla ES module app.
   No dependencies. All database text rendered via textContent / safe DOM ops.
   Results are an accordion: clicking a row expands detail in place.

   Platforms: data/manifest.json lists the available datasets. PS4 loads by
   default; PS5 loads on demand and stays cached, so switching back is instant.
   Record identity is platform + namespace + normalized display code, so the
   same display code on two platforms is two different records.

   The datasets are fetched, parsed and queried in js/db-worker.js so that a
   multi-megabyte JSON file never blocks the page. This module renders the
   answers and owns the UI state. */

import {
  FILTER_GROUPS, GROUP_BY_KEY, RECENT_DAYS, normCode, recKey, hasSteps,
} from "./model.js";

const $ = (sel) => document.querySelector(sel);

const els = {
  search: $("#search-input"),
  clearSearch: $("#clear-search"),
  codeCount: $("#code-count"),
  codeScope: $("#code-scope"),
  snapshotDate: $("#snapshot-date"),
  exportLinks: $("#export-links"),
  heroTitle: $("#hero-title"),
  platformButtons: [...document.querySelectorAll(".platform-btn")],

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

const DEFAULT_PLATFORM = "ps4";
const ALL = "all";
const PLATFORM_IDS = ["ps4", "ps5"];

/* The default dataset path is known before the manifest arrives so the first
   database request can start in parallel with the manifest request. A build
   test asserts it matches data/manifest.json. */
const DEFAULT_DATA_PATH = "data/errors.json";

/* Every parameter the site has ever written. A link carrying any of these but
   no explicit platform is a pre-PS5 link and resolves to the PS4 dataset. */
const LEGACY_PARAMS = ["q", "code", "family", "type", "symptom", "component", "method",
  "risk", "tech", "description", "topic", "recent", "trouble", "sort"];

const PS4_NUM_RE = /^[A-Z]{1,2}-\d{5}-\d$/;
const PS5_NUM_RE = /^[A-Z]{2}-\d{6}-\d$/;
const PS4_HEX_RE = /^E-[0-9A-F]{8}$/;
const PS5_HEX_RE = /^E\d-[0-9A-F]{8}$/;

let MANIFEST = null;
const PLATFORM_CACHE = new Map(); // id -> { id, loaded, meta, sources, possible, promise }
let VIEW = { id: DEFAULT_PLATFORM, meta: null, sources: [], sourcesById: new Map(), possible: {} };
let SOURCE_MAP = new Map();
let state = {
  platform: DEFAULT_PLATFORM,
  query: "",
  code: null,             // normalized display code
  codePlatform: null,     // "ps4" | "ps5" | null (resolve in either)
  trouble: false,
  sort: "relevance",
  sel: {},                // filter group key -> array of selected values
};

let querySeq = 0;
let relatedSeq = 0;
let shownMatched = 0;
let pageState = { total: 0, pinned: false };
let lastQuery = null;

/* ---------------------------------------------------------------- utils */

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
  const needle = q.toLowerCase().replace(/[\u2010-\u2015\u2212]/g, "-");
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

function mark(name) {
  try { performance.mark(name); } catch { /* unsupported */ }
}

const NUMBER_FORMAT = new Intl.NumberFormat("en-US");

function formatNumber(value) {
  return NUMBER_FORMAT.format(value);
}

/* ---------------------------------------------------------------- worker */

const worker = new Worker(new URL("./db-worker.js", import.meta.url), { type: "module" });
const pending = new Map();
let rpcSeq = 0;

worker.addEventListener("message", (event) => {
  const data = event.data || {};
  const slot = pending.get(data.id);
  if (!slot) return;
  pending.delete(data.id);
  if (data.error) slot.reject(new Error(data.error));
  else slot.resolve(data);
});

worker.addEventListener("error", (event) => {
  const err = new Error(event.message || "Database worker failed");
  for (const slot of pending.values()) slot.reject(err);
  pending.clear();
});

function rpc(msg) {
  const id = ++rpcSeq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ ...msg, id });
  });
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

/* ---------------------------------------------------------------- platforms */

function platformInfo(id) {
  if (id === ALL) {
    return { platform: ALL, displayName: "PlayStation", namespace: "software", dataPath: null, exportPath: null, recordCount: 0 };
  }
  const found = (MANIFEST?.platforms || []).find((p) => p.platform === id);
  if (found) return found;
  return {
    platform: id,
    displayName: id === "ps4" ? "PlayStation 4" : "PlayStation 5",
    namespace: "software",
    dataPath: id === DEFAULT_PLATFORM ? DEFAULT_DATA_PATH : `data/${id}/errors.json`,
    exportPath: `data/${id}/Error_Code.csv`,
    recordCount: 0,
  };
}

function rememberedPlatform() {
  try {
    const saved = localStorage.getItem("ps4ec-platform");
    if (saved === "ps4" || saved === "ps5" || saved === ALL) return saved;
  } catch { /* private mode */ }
  return DEFAULT_PLATFORM;
}

function rememberPlatform(id) {
  try { localStorage.setItem("ps4ec-platform", id); } catch { /* ignore */ }
}

async function loadManifest() {
  try {
    const res = await fetch("data/manifest.json", { cache: "default" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data && Array.isArray(data.platforms) && data.platforms.length) MANIFEST = data;
  } catch { /* fall back to the documented default paths */ }
  return MANIFEST;
}

/* Load one platform once. Concurrent callers share the same request. */
function loadPlatform(id) {
  const cached = PLATFORM_CACHE.get(id);
  if (cached?.loaded) return Promise.resolve(cached);
  let entry = cached;
  if (!entry) {
    entry = { id, loaded: false, promise: null };
    PLATFORM_CACHE.set(id, entry);
  }
  if (!entry.promise) {
    const info = platformInfo(id);
    const url = new URL(info.dataPath, document.baseURI).href;
    mark(`db-${id}-start`);
    entry.promise = rpc({ type: "load", platform: id, url }).then((res) => {
      mark(`db-${id}-loaded`);
      Object.assign(entry, {
        loaded: true, meta: res.meta, sources: res.sources || [],
        possible: res.possible || {}, promise: null,
      });
      return entry;
    }).catch((err) => {
      PLATFORM_CACHE.delete(id);
      throw err;
    });
  }
  return entry.promise;
}

async function setView(id) {
  const info = await rpc({ type: "meta", platform: id });
  VIEW = {
    id,
    meta: info.meta,
    sources: info.sources || [],
    sourcesById: new Map((info.sources || []).map((s) => [s.id, s])),
    possible: info.possible || {},
  };
  SOURCE_MAP = VIEW.sourcesById;
}

function viewScopeLabel() {
  return state.platform === ALL ? "PS4 or PS5" : platformInfo(state.platform).displayName;
}

/* ---------------------------------------------------------------- sources */

const SOURCE_URL_FALLBACK = {
  "official-en-us": "https://www.playstation.com/en-us/support/error-codes/ps4/",
  "wiki-Error_Codes": "https://www.psdevwiki.com/ps4/Error_Codes",
  "wiki-Error_Codes-oldid-296511": "https://www.psdevwiki.com/ps4/index.php?title=Error_Codes&oldid=296511",
  "wiki-Category-Errorcodes": "https://www.psdevwiki.com/ps4/Category:Errorcodes",
};

/* Human-readable source names for the public interface. Internal ids stay in
   the database for provenance; only display names differ. */
const SOURCE_NAME_BY_ID = {
  "legacy-csv": "Community Database",
  "verified-seed": "Verified community seed",
  "wiki-Error_Codes": "PS4 Developer Wiki",
  "wiki-Error_Codes-oldid-296511": "PS4 Developer Wiki (earlier revision)",
  "wiki-Category-Errorcodes": "PS4 Developer Wiki",
  "ps5-errorlookup-csv": "PS5 Software ErrorLookup (community)",
  "wiki-ps5-error-codes": "PS5 Developer Wiki",
  "wiki-ps5-deobfuscation-9-60": "PS5 Developer Wiki (deobfuscation table)",
  "community-pcguide": "PC Guide",
  "community-gamingintel": "GamingIntel (archived)",
};

function sourceById(id) {
  return SOURCE_MAP.get(id) || { id };
}

function sourceUrl(id) {
  const s = sourceById(id);
  if (s.url) return s.url;
  if (SOURCE_URL_FALLBACK[id]) return SOURCE_URL_FALLBACK[id];
  const detail = /^official-(ps[45])?-?detail-(.+)$/.exec(id);
  if (detail) {
    const platform = detail[1] || "ps4";
    return `https://www.playstation.com/en-us/support/error-codes/${platform}/${detail[2]}/`;
  }
  const region = /^official-(ps5-)?([a-z]{2}-[a-z]{2})$/.exec(id);
  if (region) {
    return `https://www.playstation.com/${region[2]}/support/error-codes/${region[1] ? "ps5" : "ps4"}/`;
  }
  return null;
}

function sourceName(id) {
  if (SOURCE_NAME_BY_ID[id]) return SOURCE_NAME_BY_ID[id];
  const s = sourceById(id);
  if (s.type === "official_detail") return "PlayStation Support";
  if (s.type === "official_index") {
    return s.region ? `PlayStation Support (${s.region.toUpperCase()})` : "PlayStation Support";
  }
  if (s.type === "community_wiki" || s.type === "community_wiki_extract"
      || s.type === "community_wiki_revision" || s.type === "community_wiki_category") {
    return "Developer Wiki";
  }
  if (s.type === "community_csv") return "Community dataset";
  if (s.type === "community_guide") return "Community guide";
  const detail = /^official-(ps[45])?-?detail-(.+)$/.exec(id);
  if (detail) return "PlayStation Support";
  const region = /^official-(ps5-)?([a-z]{2}-[a-z]{2})$/.exec(id);
  if (region) return `PlayStation Support (${region[2].toUpperCase()})`;
  return id;
}

/* ---------------------------------------------------------------- filter labels */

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

const TOPIC_GROUP = { labels: TOPIC_LABELS };

function groupLabel(key, value) {
  const g = GROUP_BY_KEY[key];
  if (!g) return value;
  if (g.recent) return RECENT_LABELS[value] || value;
  if (g.flags) return FLAG_LABELS[value] || value;
  if (key === "topic" && TOPIC_GROUP.labels[value]) return TOPIC_GROUP.labels[value];
  if (g.vocab === "families") {
    const fam = (VIEW.meta?.vocabularies?.families || []).find((f) => f.id === value);
    if (fam) return `${fam.id} (${fam.label})`;
  }
  return value;
}

function activeFilterCount() {
  return FILTER_GROUPS.reduce((n, g) => n + ((state.sel[g.key] || []).length), 0) + (state.trouble ? 1 : 0);
}

function hasActiveFilters() {
  return activeFilterCount() > 0;
}

/* Drop selections that do not exist in the current view (platform switch). */
function pruneSelection() {
  const possible = VIEW.possible || {};
  for (const g of FILTER_GROUPS) {
    const allowed = new Set(possible[g.key] || []);
    state.sel[g.key] = (state.sel[g.key] || []).filter((v) => allowed.has(v));
  }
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

/* Place the desktop dropdown so it always fits the viewport: below the toggle
   when there is room, otherwise above it, with a matching max-height. On
   mobile the CSS bottom sheet takes over. */
function positionPanel(entry) {
  const { panel, toggle } = entry;
  panel.style.top = "";
  panel.style.bottom = "";
  panel.style.left = "";
  panel.style.right = "";
  panel.style.maxHeight = "";
  if (matchMedia("(max-width: 760px)").matches) return;
  const rect = toggle.getBoundingClientRect();
  const margin = 12;
  const below = window.innerHeight - rect.bottom - margin;
  const above = rect.top - margin;
  const preferBelow = below >= 240 || below >= above;
  const room = preferBelow ? below : above;
  panel.style.maxHeight = `${Math.max(180, Math.min(330, room))}px`;
  if (preferBelow) {
    panel.style.top = "calc(100% + 6px)";
  } else {
    panel.style.top = "auto";
    panel.style.bottom = "calc(100% + 6px)";
  }
  const panelWidth = Math.min(340, window.innerWidth * 0.84);
  if (rect.left + panelWidth > window.innerWidth - margin) {
    panel.style.left = "auto";
    panel.style.right = "0";
  }
}

function buildMultiSelect(group) {
  const wrap = el("div", "multi");
  wrap.dataset.group = group.key;

  const toggle = el("button", "multi-toggle");
  toggle.type = "button";
  toggle.setAttribute("aria-haspopup", "true");
  toggle.setAttribute("aria-expanded", "false");
  toggle.id = `multi-toggle-${group.key}`;

  const label = el("span", "multi-label");
  if (group.short) {
    label.appendChild(el("span", "label-long", group.label));
    label.appendChild(el("span", "label-short", group.short));
  } else {
    label.textContent = group.label;
  }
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

  const entry = { wrap, toggle, panel, list, value, group, facetSeq: 0 };
  multiRegistry[group.key] = entry;

  toggle.addEventListener("click", () => {
    const isOpen = openMulti.el === entry;
    closeMulti(false);
    if (isOpen) return;
    positionPanel(entry);
    panel.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    openMulti.el = entry;
    renderOptions(entry);
  });

  wrap.append(toggle, panel);
  return wrap;
}

function optionRow(entry, opt) {
  const row = el("label", "multi-option");
  const box = el("input");
  box.type = "checkbox";
  box.value = opt.value;
  box.id = `opt-${entry.group.key}-${opt.value}`;
  const name = el("span", "opt-label", opt.label);
  const count = el("span", "opt-count", String(opt.count));
  row.append(box, name, count);
  row.parts = { box, name, count };
  const value = opt.value;
  box.addEventListener("change", () => {
    const cur = new Set(state.sel[entry.group.key] || []);
    if (box.checked) cur.add(value);
    else cur.delete(value);
    state.sel[entry.group.key] = [...cur];
    refresh();
    // Update counts in place: rows must not vanish under the pointer.
    renderOptions(entry, { full: false });
  });
  return row;
}

function applyOption(row, opt, selected) {
  const p = row.parts;
  p.name.textContent = opt.label;
  p.count.textContent = String(opt.count);
  p.box.checked = selected;
  p.box.disabled = opt.count === 0 && !selected;
}

function paintOptions(entry, options, { full = true } = {}) {
  const { group, list, value } = entry;
  const sel = state.sel[group.key] || [];
  if (full) list.textContent = "";
  const rows = new Map();
  for (const row of [...list.children]) {
    const box = row.querySelector && row.querySelector("input");
    if (box) rows.set(box.value, row);
  }
  const offered = new Set(options.map((o) => o.value));
  for (const opt of options) {
    const labeled = { ...opt, label: groupLabel(group.key, opt.value) };
    let row = rows.get(opt.value);
    if (!row) {
      row = optionRow(entry, labeled);
      list.appendChild(row);
    }
    applyOption(row, labeled, sel.includes(opt.value));
  }
  if (!full) {
    // Keep rows that just dropped to zero visible until the panel is reopened.
    for (const [v, row] of rows) {
      if (offered.has(v)) continue;
      const selected = sel.includes(v);
      row.parts.name.textContent = groupLabel(group.key, v);
      row.parts.count.textContent = "0";
      row.parts.box.checked = selected;
      row.parts.box.disabled = !selected;
    }
  }
  if (!options.length) list.appendChild(el("p", "multi-empty", "No entries carry this filter yet."));
  const n = sel.length;
  value.textContent = n === 0 ? "All" : n === 1 ? "1 selected" : `${n} selected`;
  value.classList.toggle("has-value", n > 0);
}

async function requestFacets(entry, { full = true } = {}) {
  const seq = ++entry.facetSeq;
  let res;
  try {
    res = await rpc({
      type: "facets",
      platform: state.platform,
      group: entry.group.key,
      query: state.query,
      sel: state.sel,
      trouble: state.trouble,
    });
  } catch {
    return;
  }
  if (seq !== entry.facetSeq || openMulti.el !== entry) return;
  paintOptions(entry, res.options || [], { full });
}

function renderOptions(entry, { full = true } = {}) {
  if (full) {
    entry.list.textContent = "";
    entry.list.appendChild(el("p", "multi-empty", "Loading options…"));
  }
  requestFacets(entry, { full });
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

/* ---------------------------------------------------------------- query + render */

async function refresh({ pushUrl = true } = {}) {
  if (!VIEW.meta) return;
  const seq = ++querySeq;
  const params = {
    type: "query",
    platform: state.platform,
    query: state.query,
    sel: state.sel,
    trouble: state.trouble,
    sort: state.sort,
    pinned: state.code,
    pinnedPlatform: state.codePlatform,
    offset: 0,
    limit: BATCH,
  };
  lastQuery = params;
  let res;
  try {
    res = await rpc(params);
  } catch (err) {
    if (seq === querySeq) {
      showError(`Could not read the error database (${err.message}).`, () => refresh({ pushUrl }));
    }
    return;
  }
  if (seq !== querySeq) return;
  shownMatched = (res.records || []).length;
  pageState = { total: res.total || 0, pinned: Boolean(res.pinned) };
  renderActiveFilters();
  renderResults(res);
  if (pushUrl) syncUrl();
}

function renderResults(res) {
  els.results.textContent = "";
  const pinned = res.pinned || null;
  const total = (res.total || 0) + (pinned ? 1 : 0);
  if (!total) {
    const card = el("div", "state-card");
    card.appendChild(el("p", null, state.query
      ? `No ${viewScopeLabel()} codes match “${state.query}”${hasActiveFilters() ? " with the current filters" : ""}.`
      : `No ${viewScopeLabel()} codes match the current filters.`));
    appendPlatformHint(card);
    appendRelaxSuggestions(card);
    els.results.appendChild(card);
    els.resultCount.textContent = "0 results";
    els.loadMore.hidden = true;
    return;
  }
  els.resultCount.textContent = "";
  const strong = el("strong", null, formatNumber(total));
  els.resultCount.append(strong, document.createTextNode(total === 1 ? " result" : " results"));
  if (pinned) els.results.appendChild(resultRow(pinned));
  for (const rec of res.records || []) els.results.appendChild(resultRow(rec));
  const shown = shownMatched + (pinned ? 1 : 0);
  els.loadMore.hidden = total <= shown;
  if (!els.loadMore.hidden) els.loadMore.textContent = `Show more (${formatNumber(total - shown)} left)`;
}

function resultRow(rec) {
  const row = el("div", "result-row");
  row.dataset.code = rec.displayCode;
  row.dataset.platform = String(rec.platform).toLowerCase();
  row.dataset.key = recKey(rec);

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
  if (state.platform === ALL) badges.appendChild(el("span", "badge platform", rec.platform));
  if (hasSteps(rec)) badges.appendChild(el("span", "badge", "Fix steps"));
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

function rowKey(row) {
  return `${row.dataset.platform}|${normCode(row.dataset.code)}`;
}

function collapseRow(row, { pushUrl = true } = {}) {
  const panel = row.querySelector(".result-expand");
  panel.textContent = "";
  panel.hidden = true;
  row.classList.remove("expanded");
  row.querySelector(".result-row-head").setAttribute("aria-expanded", "false");
  if (rowKey(row) === `${state.codePlatform}|${state.code}`) {
    state.code = null;
    state.codePlatform = null;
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
  state.codePlatform = String(rec.platform).toLowerCase();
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
async function expandByCode(code, { push = false, platform = null } = {}) {
  let res;
  try {
    res = await rpc({ type: "record", platform: state.platform, code, recordPlatform: platform });
  } catch {
    return false;
  }
  const rec = res.record;
  if (!rec) return false;
  const norm = normCode(rec.displayCode);
  state.code = norm;
  state.codePlatform = String(rec.platform).toLowerCase();
  if (normCode(state.query) !== norm) {
    els.search.value = rec.displayCode;
    state.query = rec.displayCode;
    els.clearSearch.hidden = false;
  }
  await refresh({ pushUrl: false });
  const row = els.results.querySelector(`.result-row[data-key="${CSS.escape(recKey(rec))}"]`);
  if (!row) return false;
  expandRow(row, rec, { push });
  return true;
}

/* ---------------------------------------------------------------- detail content (inside the row) */

function renderDetailContent(rec, container) {
  container.textContent = "";

  const top = el("div", "detail-top");
  const h2 = el("h2", "detail-code", rec.displayCode);
  top.appendChild(h2);
  if (state.platform === ALL) top.appendChild(el("span", "badge platform", rec.platform));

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
    const url = new URL(location.href);
    url.search = "";
    url.hash = "";
    url.searchParams.set("code", rec.displayCode);
    if (String(rec.platform).toLowerCase() !== DEFAULT_PLATFORM) {
      url.searchParams.set("platform", String(rec.platform).toLowerCase());
    }
    copyText(url.toString()).then((ok) => flashCopied(share, ok));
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
      td.dataset.label = "Mappings";
      tr.appendChild(td);
      tbody.appendChild(tr);
    }
    for (const m of rows) {
      const tr = el("tr");
      const macroTd = el("td", null, m.macro || "no macro");
      macroTd.dataset.label = "Macro";
      tr.appendChild(macroTd);
      const hexTd = el("td");
      hexTd.dataset.label = "Hex";
      if (m.hex) {
        const hexBtn = el("button", "copy-mini", m.hex);
        hexBtn.type = "button";
        hexBtn.title = "Copy hex value";
        hexBtn.addEventListener("click", () => copyText(m.hex).then((ok) => flashCopied(hexBtn, ok)));
        hexTd.appendChild(hexBtn);
      } else hexTd.textContent = "no hex";
      tr.appendChild(hexTd);
      const srcTd = el("td");
      srcTd.dataset.label = "Sources";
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
    // Regional PlayStation Support indexes are one provenance group: showing
    // eight identical rows would bury the other sources.
    const entries = [];
    for (const sid of rec.sourceIds) {
      const s = sourceById(sid);
      if (s.type === "official_index") {
        const last = entries[entries.length - 1];
        if (last && last.kind === "indexes") last.items.push({ sid, s });
        else entries.push({ kind: "indexes", items: [{ sid, s }] });
      } else {
        entries.push({ kind: "source", sid, s });
      }
    }
    for (const entry of entries) {
      const li = el("li");
      if (entry.kind === "indexes") {
        li.appendChild(el("span", null, entry.items.length === 1
          ? "PlayStation Support index"
          : "PlayStation Support indexes"));
        const regions = el("span", "type");
        entry.items.forEach(({ sid, s }, index) => {
          if (index) regions.appendChild(document.createTextNode(" · "));
          const a = el("a", null, (s.region || "index").toUpperCase());
          a.href = sourceUrl(sid) || "#";
          a.rel = "noopener";
          regions.appendChild(a);
        });
        li.appendChild(regions);
        const retrieved = entry.items[0].s.retrieved;
        if (retrieved) li.appendChild(el("span", "type", `retrieved ${retrieved}`));
      } else {
        const { sid, s } = entry;
        const url = sourceUrl(sid);
        if (url) {
          const a = el("a", null, sourceName(sid));
          a.href = url;
          a.rel = "noopener";
          li.appendChild(a);
        } else {
          li.appendChild(el("span", null, sourceName(sid)));
        }
        if (s.fetched || s.retrieved) li.appendChild(el("span", "type", `retrieved ${s.fetched || s.retrieved}`));
        if (s.region) li.appendChild(el("span", "type", s.region));
      }
      ul.appendChild(li);
    }
    sec.appendChild(ul);
    container.appendChild(sec);
  }

  const issue = el("p", "detail-facility detail-issue");
  const a = el("a", null, "Suggest a correction on GitHub");
  a.href = "https://github.com/pearlxcore/playstationerrorcode/issues/new";
  a.rel = "noopener";
  issue.appendChild(a);
  container.appendChild(issue);
  // Related codes load asynchronously; insert them before the correction link
  // so the reading order stays Sources -> Related codes -> Correction.
  appendRelated(rec, container, issue);
}

async function appendRelated(rec, container, before) {
  const token = ++relatedSeq;
  let res;
  try {
    res = await rpc({
      type: "related",
      platform: state.platform,
      code: rec.displayCode,
      recordPlatform: String(rec.platform).toLowerCase(),
      limit: 8,
    });
  } catch {
    return;
  }
  if (token !== relatedSeq || !container.isConnected) return;
  const related = res.records || [];
  if (!related.length) return;
  const sec = el("section", "detail-section");
  sec.appendChild(el("h3", null, "Related codes"));
  const wrap = el("div", "related");
  for (const r of related) {
    const chip = el("button", "chip", r.displayCode);
    chip.type = "button";
    chip.addEventListener("click", () => expandByCode(r.displayCode, { platform: String(r.platform).toLowerCase() }));
    wrap.appendChild(chip);
  }
  sec.appendChild(wrap);
  container.insertBefore(sec, before || null);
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

/* ---------------------------------------------------------------- active filters */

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
    chip("Fix steps", () => {
      state.trouble = false;
      els.trouble.checked = false;
      refresh();
    });
  }
  els.moreCount.textContent = String(activeFilterCount());
  els.moreCount.hidden = activeFilterCount() === 0;
}

/* Suggestions for relaxing restrictive filters when nothing matches. */
async function appendRelaxSuggestions(card) {
  let res;
  try {
    res = await rpc({
      type: "relax",
      platform: state.platform,
      query: state.query,
      sel: state.sel,
      trouble: state.trouble,
    });
  } catch {
    return;
  }
  if (!card.isConnected) return;
  const groups = res.groups || [];
  if (!groups.length) return;
  const wrap = el("div", "relax");
  wrap.appendChild(el("p", "relax-title", "Try relaxing a filter:"));
  for (const item of groups.slice(0, 3)) {
    const label = item.key === "trouble" ? "Fix steps" : GROUP_BY_KEY[item.key].label;
    const btn = el("button", "relax-btn");
    btn.type = "button";
    btn.textContent = `Clear ${label} (${formatNumber(item.count)} results)`;
    btn.addEventListener("click", () => {
      if (item.key === "trouble") {
        state.trouble = false;
        els.trouble.checked = false;
      } else {
        state.sel[item.key] = [];
      }
      syncCheckboxState();
      refresh();
    });
    wrap.appendChild(btn);
  }
  card.appendChild(wrap);
}

/* A PS5-shaped code in the PS4 view (or the reverse) is almost always a
   wrong-dataset search, so offer the matching platform instead of a dead end. */
function appendPlatformHint(card) {
  const q = normCode(state.query);
  if (!q) return;
  let other = null;
  if (state.platform === DEFAULT_PLATFORM && (PS5_NUM_RE.test(q) || PS5_HEX_RE.test(q))) other = "ps5";
  else if (state.platform === "ps5" && (PS4_NUM_RE.test(q) || PS4_HEX_RE.test(q))) other = "ps4";
  if (!other) return;
  const btn = el("button", null, `Search ${other.toUpperCase()} for ${state.query}`);
  btn.type = "button";
  btn.addEventListener("click", () => switchPlatform(other));
  card.appendChild(btn);
}

/* ---------------------------------------------------------------- URL state */

function urlWithState() {
  const params = new URLSearchParams();
  if (state.platform !== DEFAULT_PLATFORM) params.set("platform", state.platform);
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
  const explicit = p.get("platform");
  const legacy = LEGACY_PARAMS.some((k) => p.has(k));
  state.platform = explicit === "ps4" || explicit === "ps5" || explicit === ALL
    ? explicit
    : legacy ? DEFAULT_PLATFORM : rememberedPlatform();
  state.query = p.get("q") || "";
  state.trouble = p.get("trouble") === "1";
  state.sort = p.get("sort") || "relevance";
  for (const g of FILTER_GROUPS) {
    const raw = p.get(g.key);
    state.sel[g.key] = raw ? raw.split(",").filter(Boolean) : [];
  }
  const code = p.get("code") || "";
  state.code = code ? normCode(code) : null;
  state.codePlatform = code
    ? (explicit === "ps4" || explicit === "ps5" ? explicit : (legacy ? DEFAULT_PLATFORM : null))
    : null;
  els.search.value = state.query;
  els.trouble.checked = state.trouble;
  els.sort.value = state.sort;
  els.clearSearch.hidden = !state.query;
}

function applyStateToControls() {
  els.search.value = state.query;
  els.trouble.checked = state.trouble;
  els.sort.value = state.sort;
  els.clearSearch.hidden = !state.query;
}

/* ---------------------------------------------------------------- header / platform UI */

function updateExportLinks() {
  els.exportLinks.textContent = "";
  const ids = state.platform === ALL ? PLATFORM_IDS.slice() : [state.platform];
  const addLink = (label, href) => {
    const a = el("a", null, label);
    a.href = href;
    a.setAttribute("download", "");
    els.exportLinks.appendChild(a);
  };
  ids.forEach((id, index) => {
    const info = platformInfo(id);
    if (index) els.exportLinks.appendChild(document.createTextNode(" · "));
    if (state.platform === ALL) {
      addLink(`${id.toUpperCase()} JSON`, info.dataPath);
      els.exportLinks.appendChild(document.createTextNode(" · "));
      addLink(`${id.toUpperCase()} CSV`, info.exportPath);
    } else {
      addLink("JSON export", info.dataPath);
      els.exportLinks.appendChild(document.createTextNode(" · "));
      addLink("CSV export", info.exportPath);
    }
  });
  if (state.platform === ALL) {
    els.exportLinks.appendChild(document.createTextNode(" · "));
    addLink("Combined CSV", MANIFEST?.combinedExportPath || "data/Error_Code.combined.csv");
  }
}

function updatePlatformButtons() {
  for (const btn of els.platformButtons) {
    const on = btn.dataset.platform === state.platform;
    btn.setAttribute("aria-pressed", String(on));
    btn.disabled = state.loading === true;
  }
}

function updateHeaderForView() {
  const info = platformInfo(state.platform);
  const count = VIEW.meta?.counts?.records ?? 0;
  els.codeCount.textContent = formatNumber(count);
  els.codeScope.textContent = state.platform === ALL ? "PS4 and PS5" : info.platform.toUpperCase();
  els.snapshotDate.textContent = VIEW.meta?.generatedOn ?? "unknown";
  els.heroTitle.textContent = state.platform === ALL ? "PlayStation Error Codes" : `${info.displayName} Error Codes`;
  document.title = state.platform === ALL
    ? "PlayStation Error Code Database: PS4 and PS5 error codes"
    : `PlayStation Error Code Database: ${info.platform.toUpperCase()} error codes`;
  updateExportLinks();
  updatePlatformButtons();
}

function setLoading(on) {
  state.loading = on;
  updatePlatformButtons();
}

/* ---------------------------------------------------------------- events */

const onSearch = debounce(() => {
  state.query = els.search.value;
  els.clearSearch.hidden = !state.query;
  collapseAll();
  state.code = null;
  state.codePlatform = null;
  refresh();
}, 100);

els.search.addEventListener("input", onSearch);

els.clearSearch.addEventListener("click", () => {
  els.search.value = "";
  state.query = "";
  els.clearSearch.hidden = true;
  if (!expandedRow()) { state.code = null; state.codePlatform = null; } // drop a stale deep-link code
  els.search.focus();
  refresh();
});

els.trouble.addEventListener("change", () => { state.trouble = els.trouble.checked; refresh(); });
els.sort.addEventListener("change", () => { state.sort = els.sort.value; refresh(); });

for (const btn of els.platformButtons) {
  btn.addEventListener("click", () => switchPlatform(btn.dataset.platform));
}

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

els.loadMore.addEventListener("click", async () => {
  if (!lastQuery) return;
  const seq = querySeq;
  let res;
  try {
    res = await rpc({ ...lastQuery, offset: shownMatched, limit: BATCH });
  } catch (err) {
    showError(`Could not read the error database (${err.message}).`, () => els.loadMore.click());
    return;
  }
  if (seq !== querySeq) return;
  for (const rec of res.records || []) els.results.appendChild(resultRow(rec));
  shownMatched += (res.records || []).length;
  const shown = shownMatched + (pageState.pinned ? 1 : 0);
  const total = pageState.total + (pageState.pinned ? 1 : 0);
  els.loadMore.hidden = shown >= total;
  if (!els.loadMore.hidden) els.loadMore.textContent = `Show more (${formatNumber(total - shown)} left)`;
});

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

// Keep an open dropdown inside the viewport when the window is resized.
window.addEventListener("resize", () => {
  if (openMulti.el) positionPanel(openMulti.el);
});

window.addEventListener("popstate", () => {
  applyUrlState().catch(() => { /* keep the current view */ });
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
  closeMulti(false);
  for (const key of Object.keys(multiRegistry)) delete multiRegistry[key];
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

function showLoading(message) {
  els.resultCount.textContent = message;
  els.results.textContent = "";
  const card = el("div", "state-card");
  card.appendChild(el("p", null, message));
  els.results.appendChild(card);
}

async function finishBoot() {
  fillFilterOptions();
  applyStateToControls();
  pruneSelection();
  if (state.code) {
    const requested = state.code;
    const known = await rpc({ type: "record", platform: state.platform, code: state.code, recordPlatform: state.codePlatform })
      .then((res) => res.record).catch(() => null);
    if (!known) {
      state.code = null;
      state.codePlatform = null;
      // Unknown code: search for it so the empty state names it.
      if (!state.query) {
        state.query = requested;
        els.search.value = requested;
        els.clearSearch.hidden = false;
      }
    } else if (normCode(state.query) !== normCode(known.displayCode)) {
      // Deep links filter the list to that code on load but do not auto-expand
      // (owner preference). Back/Forward within a session restores expansion.
      state.query = known.displayCode;
      els.search.value = state.query;
      els.clearSearch.hidden = false;
    }
  }
  updateHeaderForView();
  await refresh({ pushUrl: false });
  mark("view-ready");
}

async function switchPlatform(id, { pushUrl = true, remember = true } = {}) {
  if (!VIEW.meta || id === state.platform) return;
  const ids = id === ALL ? PLATFORM_IDS.slice() : [id];
  const needed = ids.filter((p) => !PLATFORM_CACHE.get(p)?.loaded);
  if (needed.length) {
    setLoading(true);
    showLoading(id === ALL ? "Loading both databases…" : `Loading the ${platformInfo(id).displayName} database…`);
    try {
      await Promise.all(needed.map(loadPlatform));
    } catch (err) {
      setLoading(false);
      showError(`Could not load the ${platformInfo(id).displayName} database (${err.message}).`,
        () => switchPlatform(id, { pushUrl, remember: false }));
      return;
    }
    setLoading(false);
  }
  state.platform = id;
  if (remember) rememberPlatform(id);
  if (state.code && !(await rpc({ type: "record", platform: id, code: state.code, recordPlatform: state.codePlatform })
    .then((res) => res.record).catch(() => null))) {
    state.code = null;
    state.codePlatform = null;
  }
  await setView(id);
  fillFilterOptions();
  pruneSelection();
  applyStateToControls();
  updateHeaderForView();
  await refresh({ pushUrl });
}

async function applyUrlState() {
  readUrlState();
  const ids = state.platform === ALL ? PLATFORM_IDS.slice() : [state.platform];
  try {
    await Promise.all(ids.map(loadPlatform));
    await setView(state.platform);
  } catch (err) {
    showError(`Could not load the ${platformInfo(state.platform).displayName} database (${err.message}).`,
      () => applyUrlState());
    return;
  }
  fillFilterOptions();
  pruneSelection();
  applyStateToControls();
  updateHeaderForView();
  await refresh({ pushUrl: false });
  if (state.code) expandByCode(state.code, { push: false, platform: state.codePlatform });
}

async function boot() {
  readUrlState();
  showLoading("Loading database…");
  const manifestPromise = loadManifest();
  // Start the default dataset immediately; it does not depend on the manifest.
  const early = state.platform === DEFAULT_PLATFORM
    ? loadPlatform(DEFAULT_PLATFORM).catch((err) => ({ error: err }))
    : null;
  try {
    await manifestPromise;
    if (early) {
      const result = await early;
      if (result && result.error) throw result.error;
    }
    const ids = state.platform === ALL ? PLATFORM_IDS.slice() : [state.platform];
    await Promise.all(ids.map((p) => loadPlatform(p)));
    await setView(state.platform);
    await finishBoot();
  } catch (err) {
    showError(`Could not load the error database (${err.message}). Check your connection and retry.`,
      () => retryLoad());
  }
}

async function retryLoad() {
  showLoading("Loading database…");
  const ids = state.platform === ALL ? PLATFORM_IDS.slice() : [state.platform];
  try {
    await Promise.all(ids.map(loadPlatform));
    await setView(state.platform);
    await finishBoot();
  } catch (err) {
    showError(`Could not load the error database (${err.message}). Check your connection and retry.`,
      () => retryLoad());
  }
}

window.__state = state; // debug hook (stable reference; fields mutated in place)
// The filter controls are data-independent, so build them before the first
// database request: the filter bar then has its final height from the start
// and loading data cannot shift the page.
fillFilterOptions();
boot();
