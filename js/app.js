/* PS4 Error Code Database v2 — vanilla ES module app.
   No dependencies. All database text rendered via textContent / safe DOM ops. */

const $ = (sel) => document.querySelector(sel);

const els = {
  search: $("#search-input"),
  clearSearch: $("#clear-search"),
  codeCount: $("#code-count"),
  snapshotDate: $("#snapshot-date"),
  chips: $("#popular-chips"),
  facility: $("#filter-facility"),
  topic: $("#filter-topic"),
  status: $("#filter-status"),
  trouble: $("#filter-trouble"),
  clearFilters: $("#clear-filters"),
  activeFilters: $("#active-filters"),
  resultCount: $("#result-count"),
  sort: $("#sort-select"),
  results: $("#results"),
  loadMore: $("#load-more"),
  detail: $("#detail"),
  resultsSection: $("#results-section"),
  themeToggle: $("#theme-toggle"),
};

const BATCH = 40;
const POPULAR = ["CE-34878-0", "NW-31201-7", "CE-30005-8", "SU-42118-6", "NP-36006-5", "WS-37504-9"];

let DB = null;            // { meta, sources, errors }
let INDEX = [];           // per-record search index entries
let BY_CODE = new Map();  // normalized code -> record
let state = { query: "", code: null, facility: "", topic: "", status: "", trouble: false, sort: "relevance" };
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

function esc(text) {
  return String(text ?? "");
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

function sourceLabel(id) {
  const s = sourceById(id);
  if (s.note) return `${id} — ${s.note}`;
  return id;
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

function applyFilters() {
  let list = matches;
  if (state.facility) list = list.filter((r) => r.facility === state.facility);
  if (state.topic) list = list.filter((r) => (r.topics || []).includes(state.topic));
  if (state.status) list = list.filter((r) => r.status === state.status);
  if (state.trouble) list = list.filter((r) => (r.troubleshooting || []).length > 0);
  if (state.sort === "code") list = [...list].sort((a, b) => a.displayCode.localeCompare(b.displayCode));
  else if (state.sort === "facility") list = [...list].sort((a, b) => a.facility.localeCompare(b.facility) || a.displayCode.localeCompare(b.displayCode));
  return list;
}

/* ---------------------------------------------------------------- rendering */

const STATUS_BADGE = {
  official: ["official", "Official"],
  "community-documented": ["community", "Community"],
  "legacy-unverified": ["legacy", "Legacy"],
};

function renderResults(list) {
  els.results.textContent = "";
  shown = 0;
  if (!list.length) {
    const card = el("div", "state-card");
    card.appendChild(el("p", null, state.query
      ? `No codes match “${state.query}”${hasActiveFilters() ? " with the current filters" : ""}.`
      : "No codes match the current filters."));
    els.results.appendChild(card);
    els.resultCount.innerHTML = "";
    els.resultCount.appendChild(document.createTextNode("0 results"));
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
  const btn = el("button", "result-row");
  btn.type = "button";

  const code = el("div", "code");
  appendHighlighted(code, rec.displayCode, state.query);
  btn.appendChild(code);

  const mid = el("div");
  const summary = el("div", "summary");
  if (rec.consumerSummary) appendHighlighted(summary, rec.consumerSummary, state.query);
  else summary.textContent = "—";
  mid.appendChild(summary);
  const macro = (rec.mappings || []).map((m) => m.macro).filter(Boolean)[0];
  if (macro) {
    const m = el("div", "summary macro");
    appendHighlighted(m, macro, state.query);
    mid.appendChild(m);
  }
  btn.appendChild(mid);

  const badges = el("div", "badges");
  const st = STATUS_BADGE[rec.status] || ["legacy", rec.status || "unknown"];
  badges.appendChild(el("span", `badge ${st[0]}`, st[1]));
  if ((rec.troubleshooting || []).length) badges.appendChild(el("span", "badge", "Fix steps"));
  btn.appendChild(badges);

  btn.addEventListener("click", () => openDetail(rec.displayCode, true));
  return btn;
}

function hasActiveFilters() {
  return Boolean(state.facility || state.topic || state.status || state.trouble);
}

function renderActiveFilters() {
  els.activeFilters.textContent = "";
  const add = (label) => {
    const pill = el("span", "pill");
    pill.appendChild(document.createTextNode(label));
    els.activeFilters.appendChild(pill);
  };
  if (state.facility) add(`Facility: ${state.facility}`);
  if (state.topic) add(`Topic: ${state.topic}`);
  if (state.status) add(`Confidence: ${state.status}`);
  if (state.trouble) add("Has troubleshooting");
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
  if (state.facility) params.set("facility", state.facility);
  if (state.topic) params.set("topic", state.topic);
  if (state.status) params.set("status", state.status);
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
  state.facility = p.get("facility") || "";
  state.topic = p.get("topic") || "";
  state.status = p.get("status") || "";
  state.trouble = p.get("trouble") === "1";
  state.sort = p.get("sort") || "relevance";
  els.search.value = state.query;
  els.facility.value = state.facility;
  els.topic.value = state.topic;
  els.status.value = state.status;
  els.trouble.checked = state.trouble;
  els.sort.value = state.sort;
  els.clearSearch.hidden = !state.query;
}

/* ---------------------------------------------------------------- detail view */

function openDetail(code, push = false) {
  const norm = normCode(code);
  const rec = BY_CODE.get(norm);
  if (!rec) return;
  state.code = norm;
  renderDetail(rec);
  els.detail.hidden = false;
  els.detail.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  syncUrl();
  if (push) history.pushState(null, "", urlWithState());
}

function closeDetail(push = true) {
  state.code = null;
  els.detail.hidden = true;
  els.detail.textContent = "";
  syncUrl();
  if (push) history.pushState(null, "", urlWithState());
}

function renderDetail(rec) {
  const card = el("div", "detail-card");

  const back = el("button", "back-to-results");
  back.type = "button";
  back.textContent = "← Back to results";
  back.addEventListener("click", () => closeDetail());
  card.appendChild(back);

  const top = el("div", "detail-top");
  const h2 = el("h2", null, rec.displayCode);
  h2.id = "detail-code-title";
  top.appendChild(h2);

  const st = STATUS_BADGE[rec.status] || ["legacy", rec.status || "unknown"];
  top.appendChild(el("span", `badge ${st[0]}`, st[1]));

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
  top.appendChild(actions);
  card.appendChild(top);

  if (rec.consumerSummary) card.appendChild(el("p", "detail-summary", rec.consumerSummary));
  card.appendChild(el("p", "detail-facility", rec.facility || "Facility unknown"));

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
      tr.appendChild(el("td", null, m.macro || "—"));
      const hexTd = el("td");
      if (m.hex) {
        const hexBtn = el("button", "copy-mini", m.hex);
        hexBtn.type = "button";
        hexBtn.title = "Copy hex value";
        hexBtn.addEventListener("click", () => copyText(m.hex).then((ok) => flashCopied(hexBtn, ok)));
        hexTd.appendChild(hexBtn);
      } else hexTd.textContent = "—";
      tr.appendChild(hexTd);
      tr.appendChild(el("td", null, (m.sourceIds || []).join(", ")));
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    sec.appendChild(table);
    if ((rec.aliases || []).length) {
      sec.appendChild(el("p", "detail-facility", `Aliases: ${rec.aliases.join(" · ")}`));
    }
    card.appendChild(sec);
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
        body.appendChild(el("span", `risk ${risk}`, risk === "destructive" ? "Destructive — back up first" : "Caution"));
      }
      item.appendChild(body);
      list.appendChild(item);
    });
    sec.appendChild(list);
    card.appendChild(sec);
  }

  const notes = rec.notes || [];
  if (notes.length) {
    for (const n of notes) card.appendChild(el("p", "note-block", n));
  }

  if ((rec.sourceIds || []).length) {
    const sec = el("section", "detail-section");
    sec.appendChild(el("h3", null, "Sources"));
    const ul = el("ul", "source-list");
    for (const sid of rec.sourceIds) {
      const li = el("li");
      const url = sourceUrl(sid);
      if (url) {
        const a = el("a", null, sid);
        a.href = url;
        a.rel = "noopener";
        li.appendChild(a);
      } else {
        li.appendChild(el("span", null, sid));
      }
      const s = sourceById(sid);
      if (s.fetched || s.retrieved) li.appendChild(el("span", "type", `retrieved ${s.fetched || s.retrieved}`));
      if (s.region) li.appendChild(el("span", "type", s.region));
      ul.appendChild(li);
    }
    sec.appendChild(ul);
    card.appendChild(sec);
  }

  const related = findRelated(rec);
  if (related.length) {
    const sec = el("section", "detail-section");
    sec.appendChild(el("h3", null, "Related codes"));
    const wrap = el("div", "related");
    for (const r of related) {
      const chip = el("button", "chip", r.displayCode);
      chip.type = "button";
      chip.addEventListener("click", () => openDetail(r.displayCode, true));
      wrap.appendChild(chip);
    }
    sec.appendChild(wrap);
    card.appendChild(sec);
  }

  const issue = el("p", "detail-facility");
  const a = el("a", null, "Suggest a correction on GitHub");
  a.href = "https://github.com/pearlxcore/ps4errorcode/issues/new";
  a.rel = "noopener";
  issue.appendChild(a);
  card.appendChild(issue);

  els.detail.textContent = "";
  els.detail.setAttribute("aria-labelledby", "detail-code-title");
  els.detail.appendChild(card);
}

function findRelated(rec) {
  const prefix = rec.displayCode.split("-", 1)[0];
  const same = INDEX.filter((ix) => ix.rec !== rec && ix.norm.startsWith(prefix));
  const others = INDEX.filter((ix) => ix.rec !== rec && !same.includes(ix)
    && ix.rec.facility === rec.facility
    && (ix.rec.topics || []).some((t) => (rec.topics || []).includes(t)));
  return [...same, ...others].slice(0, 8).map((ix) => ix.rec);
}

/* ---------------------------------------------------------------- events */

const onSearch = debounce(() => {
  state.query = els.search.value;
  els.clearSearch.hidden = !state.query;
  closeDetailSilently();
  refresh();
}, 100);

function closeDetailSilently() {
  state.code = null;
  els.detail.hidden = true;
  els.detail.textContent = "";
}

els.search.addEventListener("input", onSearch);

els.clearSearch.addEventListener("click", () => {
  els.search.value = "";
  state.query = "";
  els.clearSearch.hidden = true;
  els.search.focus();
  refresh();
});

els.facility.addEventListener("change", () => { state.facility = els.facility.value; refresh(); });
els.topic.addEventListener("change", () => { state.topic = els.topic.value; refresh(); });
els.status.addEventListener("change", () => { state.status = els.status.value; refresh(); });
els.trouble.addEventListener("change", () => { state.trouble = els.trouble.checked; refresh(); });
els.sort.addEventListener("change", () => { state.sort = els.sort.value; refresh(); });

els.clearFilters.addEventListener("click", () => {
  state.facility = ""; state.topic = ""; state.status = ""; state.trouble = false;
  els.facility.value = ""; els.topic.value = ""; els.status.value = ""; els.trouble.checked = false;
  refresh();
});

els.loadMore.addEventListener("click", () => renderBatch(applyFilters()));

document.addEventListener("keydown", (e) => {
  const typing = /^(input|textarea|select)$/i.test(e.target.tagName) || e.target.isContentEditable;
  if (e.key === "/" && !typing) {
    e.preventDefault();
    els.search.focus();
    els.search.select();
  } else if (e.key === "Escape") {
    if (!els.detail.hidden) { closeDetail(); }
    else if (els.search.value) {
      els.search.value = "";
      state.query = "";
      els.clearSearch.hidden = true;
      refresh();
    }
  }
});

window.addEventListener("popstate", () => {
  readUrlState();
  refresh({ pushUrl: false });
  if (state.code) openDetail(state.code);
});

/* ---------------------------------------------------------------- boot */

function fillFilterOptions() {
  const facilities = [...new Set(DB.errors.map((r) => r.facility))].sort();
  for (const f of facilities) els.facility.appendChild(new Option(f, f));
  const topics = [...new Set(DB.errors.flatMap((r) => r.topics || []))].sort();
  for (const t of topics) els.topic.appendChild(new Option(t, t));
}

function renderChips() {
  for (const code of POPULAR) {
    if (!BY_CODE.has(normCode(code))) continue;
    const chip = el("button", "chip", code);
    chip.type = "button";
    chip.addEventListener("click", () => {
      els.search.value = code;
      state.query = code;
      els.clearSearch.hidden = false;
      refresh();
      openDetail(code);
    });
    els.chips.appendChild(chip);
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
    renderChips();
    readUrlState();
    refresh({ pushUrl: false });
    if (state.code) openDetail(state.code);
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
