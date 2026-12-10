/* Database worker: fetches, parses and indexes the datasets, then answers
   queries. Keeping this work off the main thread keeps the page responsive
   while a multi-megabyte JSON file is parsed. */
import * as model from "./model.js";

const platforms = new Map(); // id -> entry
let merged = null;

function viewEntry(platform) {
  if (platform === "all") {
    const entries = ["ps4", "ps5"].map((p) => platforms.get(p)).filter(Boolean);
    if (!entries.length) return null;
    if (!merged || merged.entries.length !== entries.length) merged = model.buildMergedEntry(entries);
    return merged;
  }
  return platforms.get(platform) || null;
}

function viewInfo(entry) {
  return {
    meta: entry.db.meta,
    sources: entry.db.sources,
    possible: model.possibleValues(entry),
  };
}

self.addEventListener("message", async (event) => {
  const msg = event.data || {};
  const reply = (payload, error) => {
    self.postMessage({ id: msg.id, error: error || null, ...payload });
  };
  try {
    if (msg.type === "load") {
      let entry = platforms.get(msg.platform);
      if (!entry) {
        const res = await fetch(msg.url, { cache: "default" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const db = await res.json();
        if (!db || !Array.isArray(db.errors) || !db.errors.length) {
          throw new Error("Malformed data file");
        }
        entry = model.buildEntry(msg.platform, db);
        platforms.set(msg.platform, entry);
        merged = null;
      }
      reply(viewInfo(entry));
      return;
    }

    const entry = viewEntry(msg.platform);
    if (!entry) throw new Error(`Platform not loaded: ${msg.platform}`);

    if (msg.type === "meta") reply(viewInfo(entry));
    else if (msg.type === "query") reply(model.selectRecords(entry, msg));
    else if (msg.type === "facets") reply(model.facetOptions(entry, msg));
    else if (msg.type === "relax") reply(model.relaxCounts(entry, msg));
    else if (msg.type === "related") reply(model.relatedRecords(entry, msg.code, msg.recordPlatform, msg.limit));
    else if (msg.type === "record") reply({ record: model.findRecord(entry, msg.code, msg.recordPlatform) });
    else throw new Error(`Unknown request: ${msg.type}`);
  } catch (err) {
    reply({}, String(err && err.message ? err.message : err));
  }
});
