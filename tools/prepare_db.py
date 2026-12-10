"""prepare_db.py: deterministic merge/coverage helper for the PS4 error-code DB.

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

# ---------------------------------------------------------------- classification
#
# Deterministic, evidence-driven classification. Every rule keys off data that
# actually exists in a record (code prefix, macro names, recorded prose,
# troubleshooting steps). Unsupported associations stay empty rather than being
# forced into a catch-all value.

MIGRATION_DATE = "2026-12-10"  # date the merge-added codes entered this database

FAMILY_LABELS = {
    "CE": "System & application",
    "CD": "Content download",
    "E": "Web API (hex)",
    "NP": "Network / PSN services",
    "NW": "Network stack",
    "SU": "System software update",
    "WC": "Wallet & commerce",
    "WS": "Web services (PSN)",
    "WV": "Web video / media",
}

TYPE_VOCAB = ["Hardware", "Software", "Network", "System", "Application",
              "Storage", "Security", "Service", "Other"]

SYMPTOM_VOCAB = ["Application crash", "Console freezing", "System update failure",
                 "Download failure", "Installation failure", "Connection failure",
                 "Startup failure", "Corrupted data", "Storage not detected",
                 "Disc reading failure", "Authentication failure", "Payment failure",
                 "License and activation issues", "Controller and accessory issues",
                 "Audio and video issues"]

COMPONENT_VOCAB = ["Internal HDD", "External storage", "Blu-ray drive", "USB",
                   "Bluetooth", "Wi-Fi", "Ethernet", "HDMI", "Memory", "CPU", "GPU",
                   "System software", "Controller and accessories"]

METHOD_VOCAB = ["Restart application", "Restart console", "Power cycle",
                "Check network connection", "Change network settings",
                "Application update", "System software update", "Safe Mode",
                "Restore licenses", "Reinstall application", "Rebuild database",
                "Initialize PS4", "Reinstall system software", "Hardware inspection"]

RISK_VOCAB = ["Standard", "Caution", "Potential data loss"]
RISK_BY_STEP = {"normal": "Standard", "caution": "Caution", "destructive": "Potential data loss"}

TECH_FLAG_VOCAB = ["hasHex", "hasMacro", "multipleMappings", "multipleAliases", "hasExplanation"]

DESCRIPTION_VOCAB = ["hasDescription", "hasTechnicalExplanation", "hasTroubleshooting", "hasBothExplanations"]

RECENT_VOCAB = ["added-7", "added-30", "added-90", "updated-7", "updated-30", "updated-90"]

# Macro subsystem -> error type evidence (macro names are documented identifiers).
TYPE_MACRO_HINTS = {
    "KERNEL": ["System"], "SBL": ["System"], "LNC": ["System"],
    "NET": ["Network"], "HTTP": ["Network"], "HTTPS": ["Network"],
    "HTTP2": ["Network"], "RUDP": ["Network"],
    "NP": ["Network", "Service"], "WEBVIEW": ["Application"],
    "LOGIN": ["Security"], "CAMERA": ["Hardware"], "IME": ["Application"],
    "APP": ["Application"],
}

# Recorded prose -> error type evidence.
TYPE_TEXT_RULES = [
    (r"storage|hard disk|hdd|usb (drive|storage)|external storage|blu-ray|optical", "Storage"),
    (r"sign ?in|sign-in|login|password|account|license|activation|session expired", "Security"),
    (r"payment|purchase|wallet|voucher|credit card|checkout", "Service"),
    (r"crash|crashed|force close|quit|terminated|application error", "Application"),
    (r"network|internet|connection|wi-fi|wireless|lan|server|psn", "Network"),
    (r"system software|firmware|\bPUP\b|update the system|rebuild database|initialize", "Software"),
    (r"hardware (error|issue|fault|failure|inspection|check)|service cent|repair (shop|centre)|hardware failure", "Hardware"),
]

SYMPTOM_RULES = [
    (r"crash|crashed|force close|application error|terminated unexpectedly", "Application crash"),
    (r"freez|frozen|hang|locked up|unresponsive|stuck", "Console freezing"),
    (r"system software update|software update|\bPUP\b|update failed|update the system", "System update failure"),
    (r"download (failed|paused|stalled|error)|download stopped|paused download", "Download failure"),
    (r"install(ation)? (failed|error|stopped)|install failed|cannot install|can't install", "Installation failure"),
    (r"connection (lost|failed|error)|internet connection|offline|no connection|signal lost", "Connection failure"),
    (r"startup|boot|power (on|button)|won't turn on|will not turn on|no picture at power", "Startup failure"),
    (r"corrupt|damaged data|invalid data|bad data|save data (damaged|corrupt)", "Corrupted data"),
    (r"storage (not detected|not recognised|missing)|hard disk (not|missing)|external storage not", "Storage not detected"),
    (r"disc|blu-ray|optical drive|read (error|failure)|disk read", "Disc reading failure"),
    (r"sign ?in|sign-in|login|authentication|session expired|password|token", "Authentication failure"),
    (r"payment|purchase|wallet|credit card|transaction failed", "Payment failure"),
    (r"license|activation|activate|primary ps4|restore licenses", "License and activation issues"),
    (r"controller|accessory|pairing|headset|usb device|peripheral", "Controller and accessory issues"),
    (r"audio|sound|video|hdmi|display|resolution|no picture", "Audio and video issues"),
]

COMPONENT_RULES = [
    (r"internal (hard )?disk|internal storage|\bhdd\b|internal hard disk", "Internal HDD"),
    (r"external storage|usb (drive|storage)|extended storage|usb device.*storage", "External storage"),
    (r"blu-ray|optical drive|disc drive|lens", "Blu-ray drive"),
    (r"\busb\b", "USB"),
    (r"bluetooth|pair(ing|ed)? controller|wireless controller", "Bluetooth"),
    (r"wi-?fi|wireless network|ssid", "Wi-Fi"),
    (r"ethernet|wired connection|lan cable| Wired", "Ethernet"),
    (r"\bhdmi\b", "HDMI"),
    (r"\bmemory\b|\bram\b", "Memory"),
    (r"\bcpu\b", "CPU"),
    (r"\bgpu\b|graphics", "GPU"),
    (r"system software|firmware|\bPUP\b", "System software"),
    (r"controller|accessory|headset|camera|peripheral|duaal|dualshock", "Controller and accessories"),
]

METHOD_RULES = [
    (r"(close|restart|quit|reopen) the (application|game|app)", "Restart application"),
    (r"restart the (ps4|console|system)|restart your (console|ps4)|power (off|cycle) and (on )?restart", "Restart console"),
    (r"power cycle|turn (the )?(console|ps4) off.*unplug|hold the power (button|for)|unplug.*for .*minutes", "Power cycle"),
    (r"test (your |the )?(internet )?connection|check the (internet )?connection|connection test", "Check network connection"),
    (r"\bdns\b|proxy|ip (settings|address)|set up (an?|your)? ?(internet )?connection|manual setup|custom setup", "Change network settings"),
    (r"(update|up-to-date) the (application|game|app)|application update", "Application update"),
    (r"system software (update|is up to date|version)|update the system software|software update", "System software update"),
    (r"safe mode", "Safe Mode"),
    (r"restore licenses|restore your licenses", "Restore licenses"),
    (r"reinstall the (application|game|app)|re-?install (the )?(application|game)", "Reinstall application"),
    (r"rebuild (the )?database", "Rebuild database"),
    (r"initiali[sz]e (the )?(ps4|console|system)", "Initialize PS4"),
    (r"reinstall(ation)? of (the )?system software|reinstall the system software|system software reinstallation", "Reinstall system software"),
    (r"hardware (issue|inspection|check)|service cent|repair (shop|centre)|contact (support|sony)|professional", "Hardware inspection"),
]

TOPIC_MACRO_HINTS = {
    "KERNEL": ["system"], "SBL": ["system"], "LNC": ["system"],
    "NET": ["network"], "HTTP": ["network"], "HTTPS": ["network"],
    "HTTP2": ["network"], "RUDP": ["network"],
    "NP": ["psn-services"], "WEBVIEW": ["applications"],
    "LOGIN": ["accounts"], "CAMERA": ["peripherals"], "IME": ["applications"],
}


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

def content_fingerprint(rec):
    """Fingerprint of the *source* content of a record (not its derived
    classification), so updatedOn only fires on genuine data changes."""
    core = {
        "displayCode": rec.get("displayCode"),
        "aliases": sorted(rec.get("aliases") or []),
        "mappings": sorted(
            (m.get("macro") or "", m.get("hex") or "") for m in rec.get("mappings") or []
        ),
        "consumerSummary": rec.get("consumerSummary"),
        "technicalSummary": rec.get("technicalSummary"),
        "troubleshooting": [(s.get("text"), s.get("risk")) for s in rec.get("troubleshooting") or []],
        "notes": sorted(rec.get("notes") or []),
        "sourceIds": sorted(rec.get("sourceIds") or []),
    }
    return hashlib.sha256(json.dumps(core, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()


def classify_topic(text: str) -> str:
    t = normalize_key(text)
    for pattern, topic in TOPIC_RULES:
        if re.search(pattern, t, re.I):
            return topic
    return ""


def add_topic(rec, text):
    topic = classify_topic(text)
    if topic and topic not in rec["topics"]:
        rec["topics"].append(topic)


def macro_subsystem(macro: str):
    """'SCE_KERNEL_ERROR_X' -> 'KERNEL' (documented subsystem identifier)."""
    if not macro:
        return None
    parts = macro.split("_")
    if parts[0] == "SCE" and len(parts) > 1:
        return parts[1]
    return parts[0] if parts else None


def evidence_text(rec) -> str:
    """Normalised, searchable evidence pool for a record."""
    parts = [rec.get("consumerSummary") or "", rec.get("technicalSummary") or ""]
    parts += [m.get("macro") or "" for m in rec.get("mappings") or []]
    parts += [s.get("text") or "" for s in rec.get("troubleshooting") or []]
    return normalize_key(" ".join(p for p in parts if p))


def match_rule(rules, text):
    """All labels whose regex matches the evidence text (OR within a group)."""
    return sorted({label for pattern, label in rules if re.search(pattern, text, re.I)})


def add_topic(rec, text):
    topic = classify_topic(text)
    if topic and topic not in rec["topics"]:
        rec["topics"].append(topic)


def classify_types(rec, prefix, macros, text):
    types = set()
    for m in macros:
        for label in TYPE_MACRO_HINTS.get(macro_subsystem(m) or "", []):
            types.add(label)
    for pattern, label in TYPE_TEXT_RULES:
        if re.search(pattern, text, re.I):
            types.add(label)
    # Prefix-level semantics are documented by the source family naming.
    for label in PREFIX_TYPE_DEFAULTS.get(prefix, []):
        types.add(label)
    return sorted(types)


PREFIX_TYPE_DEFAULTS = {
    "CD": ["Application"],
    "E": ["Service"],
    "NP": ["Network", "Service"],
    "NW": ["Network"],
    "SU": ["Software"],
    "WC": ["Service"],
    "WS": ["Service"],
    "WV": ["Service"],
}


def classify_record(rec, legacy_codes, today):
    """Attach deterministic classifications. Never invents an association:
    every value must be supported by prefix, macro name, recorded prose or a
    troubleshooting step. Unsupported groups stay empty."""
    code = rec["displayCode"]
    norm = normalize_code(code)
    prefix = norm.split("-", 1)[0]
    macros = [m["macro"] for m in rec.get("mappings") or [] if m.get("macro")]
    text = evidence_text(rec)
    step_text = normalize_key(" ".join(s.get("text") or "" for s in rec.get("troubleshooting") or []))

    families = [prefix] if prefix in FAMILY_LABELS else []
    rec["families"] = families
    rec["types"] = classify_types(rec, prefix, macros, text)
    rec["symptoms"] = match_rule(SYMPTOM_RULES, text)
    # Components are only claimed where documentation names the hardware or the
    # software stack explicitly.
    rec["components"] = match_rule(COMPONENT_RULES, text)
    rec["methods"] = match_rule(METHOD_RULES, step_text)

    risks = []
    for s in rec.get("troubleshooting") or []:
        label = RISK_BY_STEP.get(s.get("risk") or "normal")
        if label and label not in risks:
            risks.append(label)
    rec["risks"] = sorted(risks)

    mappings = rec.get("mappings") or []
    aliases = rec.get("aliases") or []
    rec["techFlags"] = [
        "hasHex" if any(m.get("hex") for m in mappings) else None,
        "hasMacro" if mappings and any(m.get("macro") for m in mappings) else None,
        "multipleMappings" if len(mappings) > 1 else None,
        "multipleAliases" if len(aliases) > 1 else None,
        "hasExplanation" if rec.get("technicalSummary") else None,
    ]
    rec["techFlags"] = [f for f in rec["techFlags"] if f]

    has_desc = bool(rec.get("consumerSummary"))
    has_tech = bool(rec.get("technicalSummary"))
    has_steps = bool(rec.get("troubleshooting"))
    rec["descriptionFlags"] = [f for f in (
        "hasDescription" if has_desc else None,
        "hasTechnicalExplanation" if has_tech else None,
        "hasTroubleshooting" if has_steps else None,
        "hasBothExplanations" if has_desc and has_tech else None,
    ) if f]

    # Genuine dates only: legacy rows pre-date this database and carry none;
    # merge-added codes carry the migration date they actually entered on.
    rec["addedOn"] = None if norm in legacy_codes else MIGRATION_DATE
    rec["updatedOn"] = None

    # Topics: text rules plus documented macro subsystems; empty when unevidenced.
    topics = set()
    for pattern, topic in TOPIC_RULES:
        if re.search(pattern, text):
            topics.add(topic)
    for m in macros:
        for topic in TOPIC_MACRO_HINTS.get(macro_subsystem(m) or "", []):
            topics.add(topic)
    rec["topics"] = sorted(topics)
    return rec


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
                "namespace": "software",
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
        add_topic(e, rec["remark"] or rec["name"] or "")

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
        add_topic(e, s.get("summary") or "")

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
            add_topic(e, summary or "")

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
            note = ("Destructive step listed. Back up your data first. Sony Safe Mode guide: "
                    "https://www.playstation.com/en-my/support/hardware/safe-mode-playstation/")
            if note not in e["notes"]:
                e["notes"].append(note)
        add_topic(e, det.get("summary") or "")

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
    ap.add_argument("--seed", default=str(Path(__file__).resolve().parent.parent / "research" / "seed" / "PS4_Verified_Error_Code_Seed.json"))
    ap.add_argument("--no-seed", action="store_true", help="build without the verified seed (explicit only)")
    ap.add_argument("--previous", default=None,
                    help="previously published errors.json, used to derive genuine updatedOn dates")
    ap.add_argument("--today", default=None, help="override the build date (YYYY-MM-DD)")
    args = ap.parse_args()

    csv_path = Path(args.csv_path)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    legacy, diags = parse_legacy(csv_path)

    # Required inputs must never be silently ignored: a missing seed or a
    # missing scan directory is a hard error, not a smaller database.
    seed_path = Path(args.seed)
    if args.no_seed:
        seed = []
    elif seed_path.exists():
        seed = json.loads(seed_path.read_text(encoding="utf-8"))
    else:
        print(f"MISSING SEED: {seed_path} (pass --seed or --no-seed explicitly)", file=sys.stderr)
        return 2

    official_by_region = {}
    wiki_by_file = {}
    wiki_stats = {}
    scan = Path(args.scan_dir) if args.scan_dir else None
    if scan and not scan.exists():
        print(f"MISSING SCAN DIR: {scan}", file=sys.stderr)
        return 2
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

    # Classification pass (deterministic, evidence-driven).
    legacy_codes = {normalize_code(r["code"]) for r in legacy}
    today = args.today or date.today().isoformat()
    previous_content = {}
    if args.previous and Path(args.previous).exists():
        prev = json.loads(Path(args.previous).read_text(encoding="utf-8"))
        for rec in prev.get("errors", []):
            previous_content[normalize_code(rec["displayCode"])] = content_fingerprint(rec)
    for rec in canonical:
        classify_record(rec, legacy_codes, today)
        norm = normalize_code(rec["displayCode"])
        if norm in previous_content and previous_content[norm] != content_fingerprint(rec):
            rec["updatedOn"] = today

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
                        "url": None, "retrieved": today,
                        "note": f"Research-pack verified seed ({len(seed)} codes)."})

    data = {
        "meta": {
            "generatedBy": "tools/prepare_db.py",
            "generatedOn": today,
            "platform": "ps4",
            "namespace": "software",
            "schemaVersion": 2,
            "datasetVersion": 1,
            "legacySha256": diags["sha256"],
            "vocabularies": {
                "families": [{"id": p, "label": label} for p, label in sorted(FAMILY_LABELS.items())],
                "types": TYPE_VOCAB,
                "symptoms": SYMPTOM_VOCAB,
                "components": COMPONENT_VOCAB,
                "methods": METHOD_VOCAB,
                "risks": RISK_VOCAB,
                "techFlags": TECH_FLAG_VOCAB,
                "descriptionFlags": DESCRIPTION_VOCAB,
                "recentFlags": RECENT_VOCAB,
            },
            "counts": {
                "records": len(canonical),
                "official": sum(1 for e in canonical if e["status"] == "official"),
                "communityDocumented": sum(1 for e in canonical if e["status"] == "community-documented"),
                "legacyUnverified": sum(1 for e in canonical if e["status"] == "legacy-unverified"),
                "classified": sum(1 for e in canonical if e["types"] or e["symptoms"] or e["components"]),
                "dated": sum(1 for e in canonical if e["addedOn"]),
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
                  "withTroubleshooting": sum(1 for e in canonical if e["troubleshooting"]),
                  "officialCoverage": data["meta"]["counts"]["official"],
                  "classifiedRecords": data["meta"]["counts"]["classified"],
                  "byFamily": dict(sorted(Counter(f for e in canonical for f in e["families"]).items())),
                  "byType": dict(sorted(Counter(t for e in canonical for t in e["types"]).items())),
                  "bySymptom": dict(sorted(Counter(s for e in canonical for s in e["symptoms"]).items())),
                  "byComponent": dict(sorted(Counter(c for e in canonical for c in e["components"]).items())),
                  "byMethod": dict(sorted(Counter(m for e in canonical for m in e["methods"]).items())),
                  "byRisk": dict(sorted(Counter(r for e in canonical for r in e["risks"]).items())),
                  "byTopic": dict(sorted(Counter(t for e in canonical for t in e["topics"]).items())),
                  "uncategorised": sum(1 for e in canonical if not e["topics"])},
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
