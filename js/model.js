/* Shared data model for the error-code database.
   Imported by js/app.js (labels and state) and js/db-worker.js (queries), so
   the filter vocabulary and matching rules exist in exactly one place.
   Pure data only: no DOM, no network. */

export const DASHES = /[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g;

/* Filter groups. `primary` groups sit in the main bar; the rest live in the
   advanced panel. `field` reads a record array, `flags` reads a flag list,
   `recent` is derived from genuine addedOn/updatedOn dates. */
export const FILTER_GROUPS = [
  { key: "family", label: "Error Family", short: "Family", primary: true, field: "families", vocab: "families" },
  { key: "type", label: "Error Type", short: "Type", primary: true, field: "types", vocab: "types" },
  { key: "symptom", label: "Symptom", short: "Symptom", primary: true, field: "symptoms", vocab: "symptoms" },
  { key: "component", label: "Component", field: "components", vocab: "components" },
  { key: "method", label: "Troubleshooting method", field: "methods", vocab: "methods" },
  { key: "risk", label: "Troubleshooting risk", field: "risks", vocab: "risks" },
  { key: "tech", label: "Technical information", flags: "techFlags" },
  { key: "description", label: "Description availability", flags: "descriptionFlags" },
  { key: "topic", label: "Topic", field: "topics" },
  { key: "recent", label: "Recency", recent: true },
];

export const GROUP_BY_KEY = Object.fromEntries(FILTER_GROUPS.map((g) => [g.key, g]));

export const RECENT_DAYS = {
  "added-7": 7, "added-30": 30, "added-90": 90,
  "updated-7": 7, "updated-30": 30, "updated-90": 90,
};

export function normCode(code) {
  return String(code).trim().toUpperCase().replace(DASHES, "-");
}

export function stripSep(text) {
  return text.replace(DASHES, "-").replace(/[-\s]/g, "");
}

export function recKey(rec) {
  return `${String(rec.platform || "").toLowerCase()}|${normCode(rec.displayCode)}`;
}

export function hasSteps(rec) {
  return (rec.troubleshooting || []).length > 0;
}

/* Per-record tags for a filter group (recent uses genuine dates only). */
export function recordTags(rec, key, snapshot) {
  const g = GROUP_BY_KEY[key];
  if (!g) return [];
  if (g.recent) {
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

export function tagsFor(rec, snapshot) {
  const cached = TAG_CACHE.get(rec);
  if (cached && cached.snapshot === snapshot) return cached.tags;
  const tags = {};
  for (const g of FILTER_GROUPS) tags[g.key] = recordTags(rec, g.key, snapshot);
  TAG_CACHE.set(rec, { snapshot, tags });
  return tags;
}

/* OR inside a group, AND across groups. `except` skips one group (cascading
   counts and relax suggestions). */
export function matchesSelection(rec, sel, except, snapshot) {
  const tags = tagsFor(rec, snapshot);
  for (const g of FILTER_GROUPS) {
    if (g.key === except) continue;
    const chosen = sel?.[g.key];
    if (!chosen || !chosen.length) continue;
    if (!chosen.some((v) => tags[g.key].includes(v))) return false;
  }
  return true;
}

export function hasSelection(sel) {
  return FILTER_GROUPS.some((g) => (sel?.[g.key] || []).length > 0);
}

export function scoreEntry(ix, q, qLower, qNoSep, qNoSepLower) {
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

export function buildIndexFor(db, platformId) {
  return db.errors.map((rec) => {
    const norm = normCode(rec.displayCode);
    const names = [
      ...(rec.mappings || []).map((m) => m.macro).filter(Boolean),
      ...(rec.aliases || []),
    ];
    const uniqueNames = [...new Set(names)];
    const hexes = (rec.mappings || []).map((m) => m.hex).filter(Boolean);
    return {
      rec,
      platform: platformId,
      norm,
      key: `${platformId}|${norm}`,
      noSep: stripSep(norm),
      macrosLower: uniqueNames.map((m) => m.toLowerCase()),
      hexNorm: hexes.map((h) => h.toLowerCase()),
      hexNo0x: hexes.map((h) => h.toLowerCase().replace(/^0x/, "")),
      text: [rec.consumerSummary, rec.technicalSummary, ...uniqueNames].filter(Boolean).join(" ").toLowerCase(),
      words: [rec.consumerSummary, rec.technicalSummary].filter(Boolean).join(" ").toLowerCase(),
    };
  });
}

export function buildEntry(platformId, db) {
  const index = buildIndexFor(db, platformId);
  const byCode = new Map(index.map((ix) => [ix.key, ix.rec]));
  return { platform: platformId, db, index, byCode };
}

function mergeVocabularies(entries, key) {
  const out = [];
  for (const entry of entries) {
    for (const value of entry.db.meta?.vocabularies?.[key] || []) {
      if (!out.includes(value)) out.push(value);
    }
  }
  return out;
}

function mergeFamilies(entries) {
  const byId = new Map();
  for (const entry of entries) {
    for (const fam of entry.db.meta?.vocabularies?.families || []) {
      const seen = byId.get(fam.id);
      if (!seen) byId.set(fam.id, { id: fam.id, labels: [fam.label] });
      else if (!seen.labels.includes(fam.label)) seen.labels.push(fam.label);
    }
  }
  return [...byId.values()].map((f) => ({ id: f.id, label: f.labels.join(" / ") }));
}

/* Merge loaded platforms into one queryable entry for the "Both" view. */
export function buildMergedEntry(entries) {
  const vocabularies = { families: mergeFamilies(entries) };
  for (const key of ["types", "symptoms", "components", "methods", "risks", "techFlags",
    "descriptionFlags", "recentFlags"]) {
    vocabularies[key] = mergeVocabularies(entries, key);
  }
  const sources = [];
  const seen = new Set();
  for (const entry of entries) {
    for (const s of entry.db.sources || []) {
      if (!seen.has(s.id)) { seen.add(s.id); sources.push(s); }
    }
  }
  const index = entries.flatMap((e) => e.index);
  const byCode = new Map();
  for (const entry of entries) for (const [key, rec] of entry.byCode) byCode.set(key, rec);
  return {
    platform: "all",
    entries,
    db: {
      meta: {
        generatedOn: entries.map((e) => e.db.meta?.generatedOn).filter(Boolean).sort().pop(),
        platform: "all",
        namespace: "software",
        vocabularies,
        counts: { records: entries.reduce((n, e) => n + e.db.errors.length, 0) },
      },
      sources,
      errors: entries.flatMap((e) => e.db.errors),
    },
    index,
    byCode,
  };
}

export function findRecord(entry, code, platform) {
  const norm = normCode(code);
  if (platform) return entry.byCode.get(`${platform}|${norm}`) || null;
  if (entry.platform !== "all") return entry.byCode.get(`${entry.platform}|${norm}`) || null;
  for (const p of ["ps4", "ps5"]) {
    const rec = entry.byCode.get(`${p}|${norm}`);
    if (rec) return rec;
  }
  return null;
}

function searchMatches(entry, query) {
  const raw = String(query || "").trim();
  if (!raw) return entry.db.errors;
  const q = normCode(raw.replace(DASHES, "-"));
  const qLower = q.toLowerCase();
  const qNoSep = stripSep(q);
  const qNoSepLower = qNoSep.toLowerCase();
  const scored = [];
  for (const ix of entry.index) {
    const s = scoreEntry(ix, q, qLower, qNoSep, qNoSepLower);
    if (s > 0) scored.push({ rec: ix.rec, s });
  }
  scored.sort((a, b) => b.s - a.s || a.rec.displayCode.localeCompare(b.rec.displayCode));
  return scored.map((x) => x.rec);
}

function sortRecords(list, sort) {
  if (sort === "code") {
    return [...list].sort((a, b) => a.displayCode.localeCompare(b.displayCode)
      || recKey(a).localeCompare(recKey(b)));
  }
  if (sort === "facility") {
    return [...list].sort((a, b) => (a.facility || "~").localeCompare(b.facility || "~")
      || a.displayCode.localeCompare(b.displayCode));
  }
  return list;
}

/* Query: search + filters + sort, then a page of records. A pinned code that
   the filters exclude is returned separately so the page can show its detail
   without dropping the filters. */
export function selectRecords(entry, opts) {
  const snapshot = entry.db.meta?.generatedOn;
  const matches = searchMatches(entry, opts.query);
  let list = matches;
  if (hasSelection(opts.sel) || opts.trouble) {
    list = list.filter((r) => matchesSelection(r, opts.sel, null, snapshot)
      && (!opts.trouble || hasSteps(r)));
  }
  list = sortRecords(list, opts.sort);
  let pinned = null;
  if (opts.pinned) {
    const rec = findRecord(entry, opts.pinned, opts.pinnedPlatform);
    if (rec && !list.some((r) => recKey(r) === recKey(rec))) pinned = rec;
  }
  const offset = Math.max(0, opts.offset || 0);
  const limit = Math.max(1, opts.limit || 40);
  return { total: list.length, records: list.slice(offset, offset + limit), pinned };
}

/* Facet options with cascading counts: the current search and every other
   group apply; the group's own selection does not (each option shows what it
   would add). Selected values stay listed even when their count is zero. */
export function facetOptions(entry, opts) {
  const g = GROUP_BY_KEY[opts.group];
  if (!g) return { options: [] };
  const snapshot = entry.db.meta?.generatedOn;
  const matches = searchMatches(entry, opts.query);
  const counts = new Map();
  for (const rec of matches) {
    if (!matchesSelection(rec, opts.sel, g.key, snapshot)) continue;
    if (opts.trouble && !hasSteps(rec)) continue;
    for (const v of recordTags(rec, g.key, snapshot)) counts.set(v, (counts.get(v) || 0) + 1);
  }
  let values;
  if (g.recent) values = Object.keys(RECENT_DAYS);
  else if (g.flags) values = entry.db.meta?.vocabularies?.[g.flags] || [];
  else if (g.vocab === "families") {
    values = (entry.db.meta?.vocabularies?.families || []).map((f) => f.id);
  } else {
    values = (entry.db.meta?.vocabularies?.[g.vocab] || []).slice();
    for (const v of counts.keys()) if (!values.includes(v)) values.push(v);
  }
  const selected = opts.sel?.[g.key] || [];
  return {
    options: values
      .filter((v) => counts.has(v) || selected.includes(v))
      .map((v) => ({ value: v, count: counts.get(v) || 0 })),
  };
}

/* Values that exist in the dataset, used to drop stale selections after a
   platform switch. */
export function possibleValues(entry) {
  const snapshot = entry.db.meta?.generatedOn;
  const out = {};
  for (const g of FILTER_GROUPS) {
    if (g.recent) {
      out[g.key] = Object.keys(RECENT_DAYS);
      continue;
    }
    const set = new Set();
    for (const rec of entry.db.errors) {
      for (const v of recordTags(rec, g.key, snapshot)) set.add(v);
    }
    out[g.key] = [...set];
  }
  return out;
}

/* Counts for "try relaxing a filter" when nothing matches. */
export function relaxCounts(entry, opts) {
  const snapshot = entry.db.meta?.generatedOn;
  const matches = searchMatches(entry, opts.query);
  const out = [];
  for (const g of FILTER_GROUPS) {
    if (!(opts.sel?.[g.key] || []).length) continue;
    const count = matches.filter((r) => matchesSelection(r, opts.sel, g.key, snapshot)
      && (!opts.trouble || hasSteps(r))).length;
    if (count > 0) out.push({ key: g.key, count });
  }
  if (opts.trouble) {
    const count = matches.filter((r) => matchesSelection(r, opts.sel, null, snapshot)).length;
    if (count > 0) out.push({ key: "trouble", count });
  }
  return { groups: out };
}

/* Related codes stay on the same platform: the same display code on another
   platform is a different record. */
export function relatedRecords(entry, code, platform, limit = 8) {
  const rec = findRecord(entry, code, platform);
  if (!rec) return { records: [] };
  const plat = String(rec.platform).toLowerCase();
  const prefix = rec.displayCode.split("-", 1)[0];
  const same = [];
  for (const ix of entry.index) {
    if (ix.platform !== plat || ix.rec === rec) continue;
    if (ix.norm.startsWith(prefix)) {
      same.push(ix.rec);
      if (same.length >= 6) break;
    }
  }
  const sameSet = new Set(same);
  const topics = new Set(rec.topics || []);
  const others = [];
  if (rec.facility && topics.size) {
    for (const ix of entry.index) {
      if (ix.platform !== plat || ix.rec === rec || sameSet.has(ix.rec)) continue;
      if (ix.norm.startsWith(prefix)) continue;
      if (ix.rec.facility === rec.facility && (ix.rec.topics || []).some((t) => topics.has(t))) {
        others.push(ix.rec);
        if (others.length >= 4) break;
      }
    }
  }
  return { records: [...same, ...others].slice(0, limit) };
}
