"""prepare_db.py — deterministic merge/coverage helper for the PS4 error-code DB.

Usage:
  python tools/prepare_db.py <Error_Code.csv> --out <dir> [--scan-dir <snapshots>] [--seed <seed.json>]

Pipeline:
  1. Parse the legacy CSV (robust csv parsing, verified tail repair).
  2. Merge the verified seed (PS4_Verified_Error_Code_Seed.json).
  3. If --scan-dir given, extract identifiers from official index snapshots and
     psdevwiki snapshots (tables via BeautifulSoup when available, regex fallback).
  4. Emit canonical JSON, backwards-compatible 3-column CSV, provenance JSON and
     a before/after audit report. Deterministic: same inputs -> same outputs.

Never blindly appends or overwrites original data: legacy rows are preserved
verbatim (order included) in the compat CSV; new codes are appended; repairs are
only applied when the exact expected context matches.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import html
import io
import json
import re
import sys
import unicodedata
from collections import Counter, defaultdict
from datetime import date
from pathlib import Path

CODE_RE = re.compile(r"^[A-Z]{1,2}-\d{5}-\d$")
HEX8_RE = re.compile(r"^E-[0-9A-Fa-f]{8}$")
MACRO_RE = re.compile(r"^SCE_[A-Z0-9_]+$")

FACILITY_BY_PREFIX = {
    "CE": "System / application (kernel+SDK errors)",
    "CD": "Content download / update data",
    "E": "Web API (hex codes)",
    "NP": "Network / web API",
    "NW": "Network stack",
    "SU": "System software update",
    "WC": "Wallet / commerce",
    "WS": "Web service (PSN)",
    "WV": "Web video / media",
}

TOPIC_RULES = [  # (keyword regex on consumer summary/name, topic)
    (r"update|software|PUP|firmware", "updates"),
    (r"storage|HDD|USB|hard disk|disk drive|Blu-ray|disc", "storage"),
    (r"network|internet|connection|Wi-Fi|LAN|server|PSN|maintenance", "network"),
    (r"account|sign in|sign-in|login|trophy|friend|profile|linking|activation", "accounts"),
    (r"payment|purchase|wallet|voucher|card|store|price", "payments"),
    (r"download|upload|application|game|app|install", "applications"),
]


def normalize_code(code: str) -> str:
    c = code.strip().upper()
    for ch in ("\u2010", "\u2011", "\u2013", "\u2212", "\u2015"):
        c = c.replace(ch, "-")
    return c


def normalize_key(text: str) -> str:
    return unicodedata.normalize("NFKC", text).casefold()


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest().upper()


def is_valid_code(code: str) -> bool:
    return bool(CODE_RE.match(code) or HEX8_RE.match(code))


# ---------------------------------------------------------------- legacy CSV

def parse_legacy(csv_path: Path):
    """Return (records, diagnostics). records: list of dicts code/name/remark/raw_row."""
    raw = csv_path.read_bytes()
    text = raw.decode("utf-8-sig")
    rows = list(csv.reader(io.StringIO(text)))
    diags = {"physical_lines": text.count("\n") + (0 if text.endswith("\n") else 1),
             "sha256": sha256_bytes(raw), "header": rows[0] if rows else [],
             "repairs": [], "quarantined": []}
    records = []
    for idx, row in enumerate(rows[1:] if rows else []):
        if not any(cell.strip() for cell in row):
            continue
        if len(row) < 3:
            diags["quarantined"].append({"row": idx + 2, "reason": "short row", "cells": row})
            continue
        code, name, remark = row[0].strip(), row[1].strip(), row[2]
        # Verified tail repair: the final record SU-30746-0 carries a dangling
        # "NP-36006-5;;" inside its quoted remark (a truncated future record).
        # Repair ONLY on exact context match.
        if code == "SU-30746-0" and remark.endswith("\nNP-36006-5;;"):
            remark = remark[: -len("\nNP-36006-5;;")].rstrip()
            diags["repairs"].append({
                "row": idx + 2, "code": "SU-30746-0",
                "action": "stripped dangling '\\nNP-36006-5;;' from quoted remark",
                "newRecord": {"code": "NP-36006-5", "name": "", "remark": ""},
            })
            records.append({"code": "SU-30746-0", "name": name, "remark": remark, "row": idx + 2})
            records.append({"code": "NP-36006-5", "name": "", "remark": "", "row": idx + 2,
                            "origin": "malformed_tail"})
            continue
        if not is_valid_code(normalize_code(code)):
            diags["quarantined"].append({"row": idx + 2, "reason": "malformed code", "code": code})
            continue
        records.append({"code": code, "name": name, "remark": remark, "row": idx + 2})
    return records, diags


# ---------------------------------------------------------------- snapshots

OFFICIAL_ANCHOR_RE = re.compile(
    r"<a href=\"/(?:[a-z]{2}-[a-z]{2})/support/error-codes/ps4/([a-z0-9-]+)/?\"[^>]*>\s*([^<]+?)\s*</a>([^<]{0,300})")


def scan_official(path: Path):
    """Extract (code, summary) pairs from an official PS4 error-code index."""
    text = path.read_text(encoding="utf-8", errors="replace")
    found = {}
    for m in OFFICIAL_ANCHOR_RE.finditer(text):
        slug, label, tail = m.group(1), m.group(2), m.group(3)
        code = normalize_code(label)
        if not is_valid_code(code):
            continue
        summary = html.unescape(tail).replace("\xa0", " ").strip()
        summary = re.sub(r"\s+", " ", summary)
        if code not in found or (not found[code] and summary):
            found[code] = summary
    return found


def scan_wiki(path: Path):
    """Extract (code -> macro/hex) identifiers from a psdevwiki snapshot.

    Uses tables when BeautifulSoup is available, otherwise a bounded regex
    fallback over the raw HTML text. Returns dict code -> list of
    {"macro": str|None, "hex": str|None}. Never bulk-copies prose.
    """
    text = path.read_text(encoding="utf-8", errors="replace")
    result = defaultdict(list)
    try:
        from bs4 import BeautifulSoup  # type: ignore

        soup = BeautifulSoup(text, "html.parser")
        for table in soup.find_all("table"):
            for tr in table.find_all("tr"):
                cells = [td.get_text(" ", strip=True) for td in tr.find_all(["td", "th"])]
                if not cells:
                    continue
                code_cell = next((c for c in cells if c.split() and is_valid_code(normalize_code(c.split()[0]))), None)
                if not code_cell:
                    continue
                toks = code_cell.split()
                code = normalize_code(toks[0])
                rest = " ".join(toks[1:]) + " " + " ".join(cells[1:])
                for macro in re.findall(r"SCE_[A-Z0-9_]+", rest):
                    if MACRO_RE.match(macro):
                        result[code].append({"macro": macro, "hex": None})
                for hx in re.findall(r"0[xX][0-9A-Fa-f]{4,10}", rest):
                    result[code].append({"macro": None, "hex": hx.upper().replace("0X", "0x")})
    except ImportError:
        # Regex fallback: find code tokens with nearby SCE_ macros / 0x hex values.
        for m in re.finditer(r"\b((?:CE|NP|NW|SU|WC|WS|WV|CD)-\d{5}-\d|E-[0-9A-F]{8})\b", text):
            code = normalize_code(m.group(1))
            window = text[m.end(): m.end() + 400]
            for macro in re.findall(r"SCE_[A-Z0-9_]+", window)[:2]:
                result[code].append({"macro": macro, "hex": None})
            for hx in re.findall(r"0[xX][0-9A-Fa-f]{4,10}", window)[:2]:
                result[code].append({"macro": None, "hex": hx.upper().replace("0X", "0x")})
    # de-duplicate mappings per code
    for code in result:
        seen, out = set(), []
        for m in result[code]:
            key = (m["macro"], m["hex"])
            if key not in seen:
                seen.add(key)
                out.append(m)
        result[code] = out
    return dict(result)


# ---------------------------------------------------------------- merge

def classify_topic(text: str) -> str:
    t = normalize_key(text)
    for pattern, topic in TOPIC_RULES:
        if re.search(pattern, t):
            return topic
    return "other"


def infer_facility(code: str) -> str:
    return FACILITY_BY_PREFIX.get(code.split("-", 1)[0], "Unknown")


def build_canonical(legacy_records, seed, official_by_region, wiki_by_file, official_details=None):
    errors = {}          # normalized code -> record
    order = []           # stable ordering

    def ensure(code):
        c = normalize_code(code)
        if c not in errors:
            errors[c] = {
                "platform": "PS4",
                "displayCode": code.strip(),
                "facility": infer_facility(c),
                "aliases": [],
                "mappings": [],
                "consumerSummary": None,
                "technicalSummary": None,
                "troubleshooting": [],
                "sourceIds": [],
                "status": None,
                "lastVerified": None,
                "notes": [],
                "topics": [],
            }
            order.append(c)
        return errors[c]

    def add_source(rec, sid):
        if sid not in rec["sourceIds"]:
            rec["sourceIds"].append(sid)

    def add_mapping(rec, macro, hexv, sid):
        for m in rec["mappings"]:
            if (m.get("macro"), m.get("hex")) == (macro, hexv):
                if sid not in m["sourceIds"]:
                    m["sourceIds"].append(sid)
                return
        rec["mappings"].append({"macro": macro, "hex": hexv, "sourceIds": [sid]})

    # 1. legacy (preserves order and every original row)
    for rec in legacy_records:
        code = normalize_code(rec["code"])
        e = ensure(code)
        add_source(e, "legacy-csv")
        if rec["name"]:
            add_mapping(e, rec["name"], None, "legacy-csv")
            if not e["technicalSummary"]:
                e["technicalSummary"] = rec["name"]
            if rec["name"] not in e["aliases"]:
                e["aliases"].append(rec["name"])
        if rec["remark"]:
            # legacy remarks: 'macro description // consumer sentence // steps'
            parts = [p.strip() for p in rec["remark"].split("//")]
            desc = next((p for p in parts if p and not MACRO_RE.match(p)), None)
            if desc and not e["consumerSummary"]:
                e["consumerSummary"] = desc
            e.setdefault("legacyRemark", rec["remark"])
        if rec.get("origin") == "malformed_tail":
            e["notes"].append("Recovered from malformed CSV tail (truncated record); "
                              "content supplied from verified seed/official source.")
        e["status"] = e["status"] or "legacy-unverified"
        e["topics"] = sorted(set(e["topics"] + [classify_topic(rec["remark"] or rec["name"] or "")]))

    # 2. verified seed
    for s in seed:
        e = ensure(s["code"])
        sid = "verified-seed"
        add_source(e, sid)
        if s.get("macro"):
            add_mapping(e, s["macro"], s.get("hex"), sid)
            if s["macro"] not in e["aliases"]:
                e["aliases"].append(s["macro"])
        if s.get("summary") and not e["consumerSummary"]:
            e["consumerSummary"] = s["summary"]
        stype = s.get("source_type", "")
        if stype.startswith("official"):
            e["status"] = "official"
        else:
            e["status"] = e["status"] if e["status"] == "official" else "community-documented"
        e["lastVerified"] = s.get("checked")
        e["topics"] = sorted(set(e["topics"] + [classify_topic(s.get("summary") or "")]))

    # 3. official index snapshots
    for region, codes in sorted(official_by_region.items()):
        sid = f"official-{region}"
        for code, summary in sorted(codes.items()):
            e = ensure(code)
            add_source(e, sid)
            if summary and not e["consumerSummary"]:
                e["consumerSummary"] = summary
            if e["status"] != "official":
                e["status"] = "official"
            e["topics"] = sorted(set(e["topics"] + [classify_topic(summary or "")]))

    # 3b. official detail pages (troubleshooting with risk levels)
    for code, det in sorted((official_details or {}).items()):
        if str(code).startswith("_"):
            continue
        e = ensure(code)
        slug = e["displayCode"].lower()
        sid = f"official-detail-{slug}"
        add_source(e, sid)
        if det.get("summary") and not e["consumerSummary"]:
            e["consumerSummary"] = det["summary"]
        if e["status"] != "official":
            e["status"] = "official"
        if det.get("fetched"):
            e["lastVerified"] = det["fetched"][:10]
        existing = {t["text"] for t in e["troubleshooting"]}
        for step in det.get("steps", []):
            if step["text"] in existing:
                continue
            existing.add(step["text"])
            e["troubleshooting"].append({"text": step["text"], "risk": step["risk"], "sourceIds": [sid]})
        if det.get("note"):
            note = det["note"]
            if note not in e["notes"]:
                e["notes"].append(note)
        if any(s["risk"] == "destructive" for s in e["troubleshooting"]):
            note = ("Destructive step listed — back up your data first. Sony Safe Mode guide: "
                    "https://www.playstation.com/en-my/support/hardware/safe-mode-playstation/")
            if note not in e["notes"]:
                e["notes"].append(note)
        e["topics"] = sorted(set(e["topics"] + [classify_topic(det.get("summary") or "")]))

    # 4. wiki snapshots
    for fname, by_code in sorted(wiki_by_file.items()):
        sid = fname.replace(".html", "")
        for code, mappings in sorted(by_code.items()):
            e = ensure(code)
            add_source(e, sid)
            for m in mappings:
                add_mapping(e, m.get("macro"), m.get("hex"), sid)
                if m.get("macro") and m["macro"] not in e["aliases"]:
                    e["aliases"].append(m["macro"])
            if e["status"] in (None, "legacy-unverified"):
                e["status"] = "community-documented"

    # final housekeeping
    out = []
    for c in order:
        e = errors[c]
        if not e["topics"]:
            e["topics"] = [classify_topic(e["consumerSummary"] or e["technicalSummary"] or "")]
        e["displayCode"] = e["displayCode"] or c
        e["sourceIds"].sort()
        e["mappings"] = merge_mappings(e["mappings"])
        out.append(e)
    return out


def merge_mappings(mappings):
    """Collapse redundant mapping rows: identical (macro, hex) pairs merge their
    source lists; a hex-only row merges into a macro+hex row with the same hex;
    a macro-only row pairs with a same-source hex-only row when available."""
    result = []
    by_key = {}
    hex_only = {}
    for m in sorted(mappings, key=lambda m: (m.get("macro") or "", m.get("hex") or "")):
        macro, hexv = m.get("macro"), m.get("hex")
        sids = set(m["sourceIds"])
        if macro and not hexv:
            partner = next((r for r in result if r.get("hex") and not r.get("macro")
                            and set(r["sourceIds"]) <= sids), None)
            if partner:
                partner["macro"] = macro
                partner["sourceIds"] = sorted(set(partner["sourceIds"]) | sids)
                continue
        if macro and hexv:
            key = (macro, hexv)
            if key in by_key:
                by_key[key]["sourceIds"] = sorted(set(by_key[key]["sourceIds"]) | sids)
                continue
            entry = {"macro": macro, "hex": hexv, "sourceIds": sorted(sids)}
            by_key[key] = entry
            result.append(entry)
            continue
        if hexv and not macro:
            target = next((r for r in result if r["hex"] == hexv and r["macro"]), None)
            if target:
                target["sourceIds"] = sorted(set(target["sourceIds"]) | sids)
                continue
            if hexv in hex_only:
                hex_only[hexv]["sourceIds"] = sorted(set(hex_only[hexv]["sourceIds"]) | sids)
                continue
            entry = {"macro": None, "hex": hexv, "sourceIds": sorted(sids)}
            hex_only[hexv] = entry
            result.append(entry)
            continue
        # macro-only with no partner: keep as its own row
        key = (macro, None)
        if key in by_key:
            by_key[key]["sourceIds"] = sorted(set(by_key[key]["sourceIds"]) | sids)
            continue
        entry = {"macro": macro, "hex": None, "sourceIds": sorted(sids)}
        by_key[key] = entry
        result.append(entry)
    # cleanup pass: fold leftover hex-only rows into macro+hex rows with the same hex
    final = []
    for r in result:
        if r["hex"] and not r["macro"]:
            target = next((f for f in result if f["hex"] == r["hex"] and f["macro"] and f is not r), None)
            if target:
                target["sourceIds"] = sorted(set(target["sourceIds"]) | set(r["sourceIds"]))
                continue
        final.append(r)
    return final


def compat_csv_rows(canonical, legacy_records):
    """Backwards-compatible 3-column CSV: legacy rows verbatim (order kept),
    then appended rows for codes that had no legacy row."""
    rows = [["Error code", "Name", "Remarks"]]
    legacy_codes = {normalize_code(r["code"]) for r in legacy_records}
    # verbatim legacy rows first (already parsed; re-serialize preserving data)
    for rec in legacy_records:
        name = rec["name"] or ""
        remark = rec.get("legacyRemark") or rec["remark"] or ""
        rows.append([rec["code"], name, remark])
    for e in canonical:
        if normalize_code(e["displayCode"]) in legacy_codes:
            continue
        macro = next((m["macro"] for m in e["mappings"] if m.get("macro")), "")
        remark = e["consumerSummary"] or ""
        rows.append([e["displayCode"], macro, remark])
    return rows


def write_csv(path: Path, rows):
    buf = io.StringIO()
    w = csv.writer(buf, quoting=csv.QUOTE_ALL, lineterminator="\n")
    w.writerows(rows)
    path.write_bytes(buf.getvalue().encode("utf-8"))


def clean_html_fragments(fragment: str) -> str:
    text = re.sub(r"<[^>]+>", " ", fragment)
    text = html.unescape(text).replace("\xa0", " ")
    return re.sub(r"\s+", " ", text).strip()


DESTRUCTIVE_RE = re.compile(r"initiali[sz]|rebuild database|re-build database|format|erases all data|erase", re.I)
BACKUP_RE = re.compile(r"back ?up", re.I)


def scan_official_detail(path: Path):
    """Extract {code, summary, steps[{text,risk}], note} from an official detail page."""
    text = path.read_text(encoding="utf-8", errors="replace")
    h1 = re.search(r"<h1[^>]*>(?:\s*<span[^>]*>)?\s*How to fix\s+([A-Z]{1,2}-\d{5}-\d|E-[0-9A-F]{8})", text)
    if not h1:
        return None
    code = normalize_code(h1.group(1))
    summary_m = re.search(r"<p class=\"txt-style-base txt-block-title__paragraph[^>]*>([\s\S]*?)</p>", text)
    summary = clean_html_fragments(summary_m.group(1)) if summary_m else ""
    steps = []
    for m in re.finditer(r"<li class=\"txt-style-ordered-list-item\">([\s\S]*?)</li>", text):
        body = clean_html_fragments(m.group(1))
        if not body:
            continue
        risk = "destructive" if DESTRUCTIVE_RE.search(body) else ("caution" if BACKUP_RE.search(body) else "normal")
        steps.append({"text": body, "risk": risk})
    note = ""
    note_m = re.search(r"<p class=\"txt-style-base[^>]*>([^<]*erases all data[^<]*)</p>", text)
    if note_m:
        note = clean_html_fragments(note_m.group(1))
    return {"code": code, "summary": summary, "steps": steps, "note": note}


def wiki_table_stats(path: Path):
    """Count wiki table rows: those yielding a code vs code-less/ambiguous rows."""
    text = path.read_text(encoding="utf-8", errors="replace")
    stats = {"tables": len(re.findall(r"<table", text)), "rowsWithCode": 0, "rowsWithoutCode": 0}
    try:
        from bs4 import BeautifulSoup  # type: ignore

        soup = BeautifulSoup(text, "html.parser")
        for table in soup.find_all("table"):
            for tr in table.find_all("tr"):
                cells = [td.get_text(" ", strip=True) for td in tr.find_all(["td", "th"])]
                if not cells:
                    continue
                if any(c.split() and is_valid_code(normalize_code(c.split()[0])) for c in cells):
                    stats["rowsWithCode"] += 1
                else:
                    stats["rowsWithoutCode"] += 1
    except ImportError:
        pass
    return stats


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("csv_path")
    ap.add_argument("--out", required=True)
    ap.add_argument("--scan-dir", default=None)
    ap.add_argument("--seed", default=str(Path(__file__).resolve().parent.parent.parent / "PS4_Verified_Error_Code_Seed.json"))
    args = ap.parse_args()

    csv_path = Path(args.csv_path)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    legacy, diags = parse_legacy(csv_path)
    seed = json.loads(Path(args.seed).read_text(encoding="utf-8")) if Path(args.seed).exists() else []

    official_by_region = {}
    wiki_by_file = {}
    wiki_stats = {}
    scan = Path(args.scan_dir) if args.scan_dir else None
    if scan and scan.exists():
        for p in sorted(scan.glob("official-*.html")):
            region = p.stem.replace("official-", "")
            official_by_region[region] = scan_official(p)
        for p in sorted(scan.glob("wiki-*.html")):
            wiki_by_file[p.name] = scan_wiki(p)
            wiki_stats[p.name] = wiki_table_stats(p)

    official_details = {}
    detail_dates = {}
    details_manifest = scan / "details-manifest.json" if scan else None
    if details_manifest and details_manifest.exists():
        for entry in json.loads(details_manifest.read_text(encoding="utf-8")):
            if entry.get("status") == 200 and entry.get("fetched"):
                detail_dates[entry["file"]] = entry["fetched"]
    if scan and scan.exists():
        for p in sorted(scan.glob("official-detail-*.html")):
            det = scan_official_detail(p)
            if det:
                det["fetched"] = detail_dates.get(p.name)
                official_details[det["code"]] = det

    # coverage diagnostics: zero-match sources and region differences
    zero_match = []
    if scan and scan.exists():
        man = scan / "manifest.json"
        if man.exists():
            for entry in json.loads(man.read_text(encoding="utf-8")):
                if entry.get("status") != 200:
                    zero_match.append({"source": entry["file"], "reason": entry.get("error") or f"HTTP {entry.get('status')}"})
                elif entry["file"].startswith("official-"):
                    if not official_by_region.get(entry["file"][9:-5]):
                        zero_match.append({"source": entry["file"], "reason": "no PS4 codes extracted"})
                elif entry["file"].startswith("wiki-"):
                    if not wiki_by_file.get(entry["file"]):
                        zero_match.append({"source": entry["file"], "reason": "no code rows extracted"})
    region_union = set().union(*[set(c) for c in official_by_region.values()]) if official_by_region else set()
    region_gaps = {code: sorted(r for r, c in official_by_region.items() if code in c)
                   for code in sorted(region_union)
                   if any(code not in c for c in official_by_region.values())}

    canonical = build_canonical(legacy, seed, official_by_region, wiki_by_file, official_details)

    # outputs
    manifest_path = scan / "manifest.json" if scan else None
    sources = []
    if manifest_path and manifest_path.exists():
        sources = json.loads(manifest_path.read_text(encoding="utf-8"))
        for s in sources:
            s["id"] = s.get("file", "").rsplit(".html", 1)[0] or s.get("url", "")
    details_path = scan / "details-manifest.json" if scan else None
    if details_path and details_path.exists():
        for entry in json.loads(details_path.read_text(encoding="utf-8")):
            if entry.get("status") != 200:
                continue
            sid = entry["file"].rsplit(".html", 1)[0]
            sources.append({"id": sid, "type": "official_detail", "url": entry.get("url"),
                            "retrieved": entry.get("fetched", "")[:10],
                            "sha256": entry.get("sha256")})
    sources.append({"id": "legacy-csv", "type": "legacy", "url": None,
                    "retrieved": None, "sha256": diags["sha256"],
                    "note": "Original repository CSV (psdevwiki-derived)."})
    if seed:
        sources.append({"id": "verified-seed", "type": "verified-seed",
                        "url": None, "retrieved": date.today().isoformat(),
                        "note": "Research-pack verified seed (30 codes)."})

    data = {
        "meta": {
            "generatedBy": "tools/prepare_db.py",
            "generatedOn": date.today().isoformat(),
            "legacySha256": diags["sha256"],
            "counts": {
                "records": len(canonical),
                "official": sum(1 for e in canonical if e["status"] == "official"),
                "communityDocumented": sum(1 for e in canonical if e["status"] == "community-documented"),
                "legacyUnverified": sum(1 for e in canonical if e["status"] == "legacy-unverified"),
            },
        },
        "sources": sources,
        "errors": canonical,
    }
    (out / "errors.json").write_text(json.dumps(data, indent=2, ensure_ascii=False, sort_keys=False) + "\n", encoding="utf-8")
    write_csv(out / "Error_Code.csv", compat_csv_rows(canonical, legacy))
    (out / "provenance.json").write_text(
        json.dumps({
            "legacyDiagnostics": diags,
            "seedCount": len(seed),
            "officialScanned": {r: len(c) for r, c in sorted(official_by_region.items())},
            "wikiScanned": {f: len(c) for f, c in sorted(wiki_by_file.items())},
            "wikiTableStats": wiki_stats,
            "zeroMatchSources": zero_match,
            "regionGaps": region_gaps,
            "recordProvenance": {e["displayCode"]: e["sourceIds"] for e in canonical},
        }, indent=2) + "\n", encoding="utf-8")

    # before/after audit
    before_codes = {normalize_code(r["code"]) for r in legacy}
    after_codes = {normalize_code(e["displayCode"]) for e in canonical}
    audit = {
        "before": {"physicalLines": diags["physical_lines"], "legacyRows": len(legacy),
                   "distinctCodes": len(before_codes), "sha256": diags["sha256"]},
        "after": {"records": len(canonical), "distinctCodes": len(after_codes),
                  "newCodes": sorted(after_codes - before_codes),
                  "statusCounts": dict(sorted(Counter(e["status"] or "unknown" for e in canonical).items())),
                  "byFacility": dict(sorted(Counter(e["facility"] for e in canonical).items())),
                  "byTopic": dict(sorted(Counter(t for e in canonical for t in e["topics"]).items())),
                  "withTroubleshooting": sum(1 for e in canonical if e["troubleshooting"]),
                  "officialCoverage": data["meta"]["counts"]["official"]},
        "repairs": diags["repairs"],
        "quarantined": diags["quarantined"],
        "conflicts": [
            {"code": e["displayCode"], "note": n} for e in canonical for n in e["notes"] if "conflict" in n.lower()
        ],
    }
    (out / "audit.json").write_text(json.dumps(audit, indent=2) + "\n", encoding="utf-8")

    md = ["# Database audit", "",
          f"- Legacy rows: **{audit['before']['legacyRows']}** (distinct codes {audit['before']['distinctCodes']}, SHA-256 `{audit['before']['sha256'][:16]}…`)",
          f"- After merge: **{audit['after']['records']}** records (distinct codes {audit['after']['distinctCodes']})",
          f"- New codes added: **{len(audit['after']['newCodes'])}**",
          f"- Status counts: {audit['after']['statusCounts']}",
          f"- Repairs applied: {len(audit['repairs'])}",
          f"- Quarantined rows: {len(audit['quarantined'])}", ""]
    for c in audit["after"]["newCodes"]:
        md.append(f"- new: `{c}`")
    (out / "audit.md").write_text("\n".join(md) + "\n", encoding="utf-8")

    print(json.dumps(audit["before"], indent=2))
    print(json.dumps({k: v for k, v in audit["after"].items() if k != "newCodes"}, indent=2))
    print("new codes:", len(audit["after"]["newCodes"]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
