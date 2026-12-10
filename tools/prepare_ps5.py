"""prepare_ps5.py: deterministic PS5 database build.

Usage:
  python tools/prepare_ps5.py --out data/ps5 [--scan-dir research/snapshots]
                              [--previous data/ps5/errors.json] [--today YYYY-MM-DD]

Inputs (all committed under research/snapshots):
  ps5-default.csv                     apewalkers PS5 Software ErrorLookup (MIT; from psdevwiki, Zecoxao)
  official-ps5-<region>.html          PlayStation Support regional PS5 indexes (7 regions)
  official-ps5-detail-<code>.html     PlayStation Support PS5 detail pages (156)
  official-ps5-<doc>.html             PS5 Safe Mode / system software / launch docs
  ps5-fetch-manifest.json             retrieval metadata for the HTTP-fetched files
  ps5-captured-sources.json           retrieval metadata for browser-captured files
  wiki-ps5-tables.json                psdevwiki PS5 Error_Codes tables
  wiki-ps5-deobfuscation-9-60.json    psdevwiki Talk:Error_Codes deobfuscation table (firmware 9.60)
  community-pcguide-ps5.html          PC Guide PS5 error-code guide
  community-gamingintel-ps5.txt       GamingIntel PS5 error codes (archived)

Output: canonical errors.json, platform CSV, provenance.json, audit.json.

Policies (documented so the data can be audited):
  * Display codes are never derived from hex values. E2-xxxxxxxx codes are only
    accepted when a source documents them as display codes.
  * Symptoms and components come from recorded prose only (summaries and step
    text), never from identifier substrings: a macro name such as
    SCE_..._CANNOT_READ_DISC is not a user-visible symptom by itself.
  * Types and topics may use an exact macro subsystem token from a curated map
    (NP -> network service, UPDATER -> software, KERNEL -> system, ...).
    Unmapped tokens contribute nothing; unknown associations stay empty.
  * Steps: Sony's ordered lists are used verbatim. Pages without a list
    contribute only paragraphs that contain an actual instruction. Community
    (wiki) guidance is added only when the official page lists no steps, and
    only when the text reads as an instruction.
  * Risk: only documented data-loss operations are marked destructive; a
    negated sentence ("this option does not erase data") is not destructive.
  * The CSV line count is reported as CSV lines, never as a unique-code count.
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(Path(__file__).resolve().parent))

import prepare_db as pdb  # shared helpers and vocabularies  # noqa: E402

normalize_code = pdb.normalize_code
normalize_key = pdb.normalize_key
sha256_bytes = pdb.sha256_bytes
clean_html_fragments = pdb.clean_html_fragments
merge_mappings = pdb.merge_mappings
macro_subsystem = pdb.macro_subsystem
match_rule = pdb.match_rule
MACRO_RE = pdb.MACRO_RE
BACKUP_RE = pdb.BACKUP_RE

PLACEHOLDER = "Description not found in error description file."

# Two-letter prefix, six-digit serial, check digit. E2-xxxxxxxx codes are
# hexadecimal-format display codes documented by the wiki and PlayStation Support.
PS5_CODE_RE = re.compile(r"^[A-Z]{2}-\d{6}-\d$")
PS5_HEX_CODE_RE = re.compile(r"^E\d-[0-9A-F]{8}$")


def is_valid_ps5_code(code: str) -> bool:
    c = normalize_code(code)
    return bool(PS5_CODE_RE.match(c) or PS5_HEX_CODE_RE.match(c))


def norm_hex(hexv):
    """Canonical hexadecimal form: 0x plus eight upper-case digits."""
    if not hexv:
        return None
    h = hexv.strip().lower()
    if h.startswith("0x"):
        h = h[2:]
    if not re.match(r"^[0-9a-f]{8}$", h):
        return None
    return "0x" + h.upper()


# --------------------------------------------------------------- PS5 vocabularies
#
# Shared prefixes reuse the established site wording so a filter means the same
# thing on every platform; PS5-only prefixes use the names documented by the
# PS5 Developer Wiki (E2 - External 2, WV - Web View).

FAMILY_LABELS = {
    "CE": "System & application",
    "E2": "Web API (hex)",
    "NP": "Network / PSN services",
    "NW": "Network stack",
    "SU": "System software update",
    "WS": "Web services (PSN)",
    "WV": "Web view",
}

FACILITY_BY_PREFIX = {
    "CE": "System / application (kernel+SDK errors)",
    "E2": "Web API (hex codes)",
    "NP": "Network / web API",
    "NW": "Network stack",
    "SU": "System software update",
    "WS": "Web service (PSN)",
    "WV": "Web view",
}

COMPONENT_VOCAB = ["Internal SSD", "External storage", "Blu-ray drive", "USB", "Bluetooth",
                   "Wi-Fi", "Ethernet", "HDMI", "Memory", "CPU", "GPU", "System software",
                   "Controller and accessories", "PS VR2"]

METHOD_VOCAB = ["Restart application", "Restart console", "Power cycle",
                "Check network connection", "Change network settings", "Application update",
                "System software update", "Safe Mode", "Restore licenses", "Reinstall application",
                "Rebuild database", "Clear system software cache", "Repair console storage",
                "Reset PS5", "Reinstall system software", "Hardware inspection"]

# Curated macro subsystem token -> (types, topics). Only tokens whose meaning is
# unambiguous are listed; everything else contributes nothing.
SUBSYSTEM_MAP = {
    "KERNEL": (["System"], ["system"]),
    "SHELL": (["System"], ["system"]),
    "PROCESS": (["System"], ["system"]),
    "SETTINGS": (["System"], ["system"]),
    "SYSTEM": (["System"], ["system"]),
    "VSH": (["System"], ["system"]),
    "VSHCTL": (["System"], ["system"]),
    "SAFEMODE": (["System"], ["system"]),
    "LNC": (["System"], ["system"]),
    "NET": (["Network"], ["network"]),
    "NETEV": (["Network"], ["network"]),
    "INETSTAT": (["Network"], ["network"]),
    "NAT": (["Network"], ["network"]),
    "HTTP": (["Network"], ["network"]),
    "HTTPS": (["Network"], ["network"]),
    "HTTP2": (["Network"], ["network"]),
    "SSL": (["Network"], ["network"]),
    "RUDP": (["Network"], ["network"]),
    "CURL": (["Network"], ["network"]),
    "AESOCKET": (["Network"], ["network"]),
    "NP": (["Network", "Service"], ["psn-services", "network"]),
    "GLS": (["Service"], ["psn-services"]),
    "MESSAGES": (["Service"], ["psn-services"]),
    "REMOTEPLAY": (["Service"], ["psn-services"]),
    "SHARE": (["Service"], ["psn-services"]),
    "SOCIAL": (["Service"], ["psn-services"]),
    "FRIEND": (["Service"], ["psn-services"]),
    "PARTY": (["Service"], ["psn-services"]),
    "NOTIFICATION": (["Service"], ["psn-services"]),
    "STICKER": (["Service"], ["psn-services"]),
    "UGC": (["Service"], ["psn-services"]),
    "COMPANION": (["Service"], ["psn-services"]),
    "PREORDER": (["Service"], ["psn-services"]),
    "CATALOG": (["Service"], ["psn-services"]),
    "TROPHY": (["Service"], ["psn-services"]),
    "VOICE": (["Service"], ["psn-services"]),
    "VNA": (["Service"], ["psn-services"]),
    "LOGIN": (["Security"], ["accounts"]),
    "SIGNIN": (["Security"], ["accounts"]),
    "SIGNUP": (["Security"], ["accounts"]),
    "ACCOUNT": (["Security"], ["accounts"]),
    "ENTITLEMENTMGR": (["Security"], ["accounts"]),
    "RIFMGR": (["Security"], ["accounts"]),
    "ABSTRACTSTORAGE": (["Storage"], ["storage"]),
    "SAVE": (["Storage"], ["storage"]),
    "DBRECOVERY": (["Storage"], ["storage"]),
    "BACKUP": (["Storage"], ["storage"]),
    "UPDATER": (["Software"], ["updates"]),
    "UPSRV": (["Software"], ["updates"]),
    "UPDATE": (["Software"], ["updates"]),
    "PATCH": (["Software"], ["updates"]),
    "GAME": (["Application"], ["applications"]),
    "APP": (["Application"], ["applications"]),
    "BGFT": (["Application"], ["applications"]),
    "PLAYGO": (["Application"], ["applications"]),
    "IME": (["Application"], ["applications"]),
    "WEBVIEW": (["Application"], ["applications"]),
}

PREFIX_TYPE_DEFAULTS = {
    "NP": ["Network", "Service"],
    "NW": ["Network"],
    "SU": ["Software"],
    "WS": ["Service"],
    "WV": ["Service"],
    "E2": ["Service"],
}

# Recorded prose -> component evidence (prose only; identifiers never match).
COMPONENT_RULES = [
    (r"console storage|internal storage|\bssd\b|\bm\.2\b|internal drive", "Internal SSD"),
    (r"external storage|extended storage|usb (drive|storage)|usb storage device|external drive", "External storage"),
    (r"blu-ray|optical drive|disc drive|disc read|reading (a )?disc|read discs?|lens", "Blu-ray drive"),
    (r"\busb\b", "USB"),
    (r"bluetooth", "Bluetooth"),
    (r"wi-?fi|wireless connection|wireless network|ssid|access point", "Wi-Fi"),
    (r"ethernet|wired connection|lan cable", "Ethernet"),
    (r"\bhdmi\b", "HDMI"),
    (r"\bmemory\b|\bram\b", "Memory"),
    (r"\bcpu\b", "CPU"),
    (r"\bgpu\b|graphics", "GPU"),
    (r"system software|firmware", "System software"),
    (r"controller|accessory|headset|dualsense|ps link|peripheral", "Controller and accessories"),
    (r"ps ?vr2|playstation vr", "PS VR2"),
]

# Additional PS5 phrasings on top of the shared symptom vocabulary.
SYMPTOM_RULES = pdb.SYMPTOM_RULES + [
    (r"(external|extended|usb) storage[^.]{0,40}(cannot|can't|not) (be )?(recogni[sz]ed|detected)",
     "Storage not detected"),
    (r"not have started properly|doesn't start|does not start|cannot be started|won't start",
     "Startup failure"),
    (r"updat(e|ing) (the |your )?(console|system) software|error (occurred )?while updating",
     "System update failure"),
    (r"(issue|problem|error) (when|while) downloading|downloading and installing", "Download failure"),
]

# Step text -> method evidence. Names match the official PS5 Safe Mode wording.
METHOD_RULES = [
    (r"(close|restart|quit|reopen) the (application|game|app)|close application", "Restart application"),
    (r"restart (your |the )?[a-z0-9\u00ae\u2122 ]{0,30}console|restart your ps5|reboot the console"
     r"|restart the (ps5|console|system)|restart your (console|ps5)", "Restart console"),
    (r"power cycle|unplug (it|the console|your console)|turn (the )?(console|ps5) off and unplug"
     r"|plug (it|your console|the console) back in|hold the power (button|for)", "Power cycle"),
    (r"test (your |the )?(internet )?connection|connection test|test internet connection"
     r"|check (the |your )?(internet )?connection", "Check network connection"),
    (r"\bdns\b|proxy|ip (address|settings)|static ip|open(ing)? (these |the following )?ports"
     r"|re-?configure (your )?network|configure (your )?network|network settings (again|and reset)"
     r"|reset (the )?(internet |network )?connection settings|reset the network settings"
     r"|change (the )?network settings", "Change network settings"),
    (r"(update|up-to-date) the (application|game|app)|application update|game update"
     r"|check for update|game/app (are|is) (both )?updated", "Application update"),
    (r"system software (update|is up to date|up-to-date|version)|update (the |your )?system software"
     r"|update (the )?console (software|system software)|console (system )?software is (not )?up to date"
     r"|software update|update it to the latest version", "System software update"),
    (r"safe mode", "Safe Mode"),
    (r"restore (your )?licen[cs]es", "Restore licenses"),
    (r"reinstall the (application|game|app)|re-?install (the )?(application|game)"
     r"|delete (the )?(application|game|app).{0,80}reinstall|reinstall (it|them)|redownload|re-?download",
     "Reinstall application"),
    (r"rebuild (the )?database", "Rebuild database"),
    (r"clear system software cache|clear (the )?(system software )?cache", "Clear system software cache"),
    (r"repair (the )?console storage", "Repair console storage"),
    (r"reset ps5|reset (your |the )?(ps5 )?console", "Reset PS5"),
    (r"reinstall(ation)? of (the )?system software|reinstall the system software"
     r"|reset ps5 \(reinstall system software\)", "Reinstall system software"),
    (r"hardware (issue|inspection|check|failure|fault)|service cent|repair (shop|centre)"
     r"|may need to be repaired|needs? (to be )?repair", "Hardware inspection"),
]

# Documented data-loss operations (PS5 Safe Mode wording). Negated sentences are
# removed before matching, so "does not erase data" is never destructive.
DESTRUCTIVE_RE = re.compile(
    r"reset ps5|reset (your |the )?(ps5 )?console|deletes? all (user )?data"
    r"|erase[sd]? (all )?(your )?(saved )?data|erases all data|format (the )?(console|storage|drive)"
    r"|initiali[sz]e|reinstall(ation)? of (the )?system software|removes? (the )?system software",
    re.I)
NEGATION_RE = re.compile(
    r"\b(does not|doesn't|will not|won't|do not|don't|cannot|can't) (erase|delete|remove|affect)[^.]*",
    re.I)
CAUTION_RE = re.compile(r"back ?up|rebuild (the )?database", re.I)

# Imperative verbs used to tell an instruction from a description.
IMPERATIVE_VERBS = {
    "please", "try", "make", "ensure", "check", "update", "wait", "restart", "reboot", "connect",
    "disconnect", "delete", "reinstall", "redownload", "select", "turn", "sign", "go", "visit",
    "contact", "power", "perform", "reset", "use", "install", "download", "clean", "unplug", "plug",
    "replace", "change", "configure", "reconfigure", "re-configure", "review", "test", "run", "open",
    "close", "back", "do", "avoid", "confirm", "verify", "set", "enable", "disable", "restore",
    "remove", "insert", "eject", "pair", "follow", "press", "highlight", "double-check", "speak",
    "cancel", "enter", "register", "choose", "start", "stop", "launch", "keep", "leave", "allow",
    "see", "refer", "hold", "switch", "adjust", "move", "bring", "create", "add", "apply", "accept",
    "agree", "activate", "deactivate", "sync", "copy", "transfer", "save", "upload", "purchase",
    "pay", "subscribe", "renew", "quit", "exit", "resume", "pause", "retry", "attempt", "repeat",
    "continue", "complete", "finish", "consult", "ask", "request", "call", "find", "read", "note",
    "remember", "double", "reconnect", "relink", "re-enter", "reselect",
}
ENUM_RE = re.compile(r"^\s*(?:\d+\)|\d+\.|[-•*])\s*")
IF_RE = re.compile(r"^if\b[^,]*,\s*(.+)$", re.I)
POLITE_RE = re.compile(r"^(?:please|kindly|then|also|first|next|finally)\b[,:]?\s+", re.I)


def is_instruction(text: str) -> bool:
    """True when at least one sentence is an imperative instruction.

    Descriptions ("This code appears when the software is up to date") and notes
    ("Unknown error occurred") return False, so they are never published as
    troubleshooting steps.
    """
    for sentence in re.split(r"(?<=[.!?])\s+", text.strip()):
        s = ENUM_RE.sub("", sentence.strip())
        if not s:
            continue
        m = IF_RE.match(s)
        if m:
            s = m.group(1).strip()
        s = POLITE_RE.sub("", s)
        first = s.split(" ", 1)[0].lower().strip(",.:;")
        if first in IMPERATIVE_VERBS:
            return True
    return False


def prose_text(rec) -> str:
    """Recorded human-readable prose. Macro identifiers are excluded so that a
    substring of an identifier can never be classified as a symptom."""
    parts = [rec.get("consumerSummary") or ""]
    tech = rec.get("technicalSummary") or ""
    if tech and not MACRO_RE.match(tech):
        parts.append(tech)
    parts += [s.get("text") or "" for s in rec.get("troubleshooting") or []]
    return normalize_key(" ".join(p for p in parts if p))


def step_text(rec) -> str:
    return normalize_key(" ".join(s.get("text") or "" for s in rec.get("troubleshooting") or []))


def strip_negations(text: str) -> str:
    return NEGATION_RE.sub(" ", text)


def step_risk(text: str) -> str:
    clean = strip_negations(text)
    if DESTRUCTIVE_RE.search(clean):
        return "destructive"
    if CAUTION_RE.search(clean):
        return "caution"
    return "normal"


# --------------------------------------------------------------- source parsing

def parse_ps5_csv(path: Path):
    """Return (rows, diagnostics). rows: code/hex/description triples."""
    raw = path.read_bytes()
    text = raw.decode("utf-8-sig")
    rows = list(csv.reader(io.StringIO(text)))
    diags = {
        "physical_lines": text.count("\n") + (0 if text.endswith("\n") else 1),
        "sha256": sha256_bytes(raw),
        "header": rows[0] if rows else [],
        "parsed_records": 0,
        "quarantined": [],
    }
    out = []
    for idx, row in enumerate(rows[1:] if rows else []):
        if not any(cell.strip() for cell in row):
            continue
        if len(row) != 3:
            diags["quarantined"].append({"row": idx + 2, "reason": "column count", "cells": row})
            continue
        code, hexv, desc = row[0].strip(), row[1].strip(), row[2].strip()
        if not is_valid_ps5_code(code):
            diags["quarantined"].append({"row": idx + 2, "reason": "malformed code", "code": code})
            continue
        if hexv and not norm_hex(hexv):
            diags["quarantined"].append({"row": idx + 2, "reason": "malformed hex", "hex": hexv})
            continue
        diags["parsed_records"] += 1
        out.append({"code": code, "hex": norm_hex(hexv), "description": desc})
    return out, diags


OFFICIAL_ANCHOR_RE = re.compile(
    r'<a href="/(?:[a-z]{2}-[a-z]{2})/support/error-codes/ps5/([a-z0-9-]+)/?"[^>]*>\s*([^<]+?)\s*</a>')


def parse_official_index(path: Path):
    """Return {displayCode: slug} documented by one regional PS5 index."""
    text = path.read_text(encoding="utf-8", errors="replace")
    found = {}
    for m in OFFICIAL_ANCHOR_RE.finditer(text):
        slug, label = m.group(1), m.group(2)
        code = normalize_code(label)
        if is_valid_ps5_code(code):
            found[code] = slug
    return found


def text_block_slices(region: str):
    """Split the article region into its AEM text blocks.

    Navigation carousels and footer lists live outside text blocks, so their
    list items can never be mistaken for article instructions. Slices start at
    the opening tag so attribute text is never mistaken for content.
    """
    starts = [m.start() for m in re.finditer(r'<div[^>]*class="text-block[ "]', region)]
    if not starts:
        return []
    stops = starts[1:] + [len(region)]
    return [region[a:b] for a, b in zip(starts, stops)]


def parse_official_detail(path: Path):
    """Extract {code, summary, steps[{text,risk}]} from a PS5 detail page."""
    text = path.read_text(encoding="utf-8", errors="replace")
    slug = path.stem.replace("official-ps5-detail-", "")
    code = normalize_code(slug)
    if not is_valid_ps5_code(code):
        return None
    body = re.sub(r"<(script|style)[^>]*>[\s\S]*?</\1>", " ", text)
    body = re.sub(r"<head[^>]*>[\s\S]*?</head>", " ", body)

    # The article runs from its heading to the feedback widget.
    h1 = re.search(r"<h1[^>]*>", body)
    start = h1.start() if h1 else 0
    end = body.find("Was this article helpful")
    region = body[start:end] if end > start else body[start:]

    summary_m = re.search(
        r'<p class="txt-style-base txt-block-title__paragraph[^>]*>([\s\S]*?)</p>', region)
    summary = clean_html_fragments(summary_m.group(1)) if summary_m else ""
    if not summary:
        meta = re.search(r'<meta name="description" content="([^"]*)"', text)
        summary = clean_html_fragments(meta.group(1)) if meta else ""

    steps = []
    for block in text_block_slices(region):
        for m in re.finditer(r"<li[^>]*>([\s\S]*?)</li>", block):
            txt = clean_html_fragments(m.group(1))
            if txt and txt not in steps:
                steps.append(txt)
    for m in re.finditer(r'<li class="txt-style-(?:ordered|unordered)-list-item">([\s\S]*?)</li>', region):
        txt = clean_html_fragments(m.group(1))
        if txt and txt not in steps:
            steps.append(txt)

    if not steps:
        # No list: keep only article text that actually instructs the user.
        # Scanning block-level elements (not link labels) covers both page
        # templates: <p class="txt-style-base"> and plain <p>/<h5> blocks.
        for m in re.finditer(r"<(p|h[1-6]|li)\b[^>]*>([\s\S]*?)</\1>", region):
            txt = clean_html_fragments(m.group(2))
            if not txt or txt == summary or txt in steps:
                continue
            if is_instruction(txt):
                steps.append(txt)

    return {
        "code": code,
        "summary": summary,
        "steps": [{"text": t, "risk": step_risk(t)} for t in steps],
    }


def parse_wiki_tables(path: Path):
    """wiki-ps5-tables.json: [{section, rows[[name,hex,code,cause,remarks]]}]."""
    data = json.loads(path.read_text(encoding="utf-8"))
    out, quarantined = [], []
    for table_idx, table in enumerate(data):
        for row in table.get("rows", []):
            if len(row) < 3:
                quarantined.append({"table": table_idx, "reason": "short row", "cells": row})
                continue
            name, hexv, code = row[0].strip(), row[1].strip(), row[2].strip()
            cause = row[3].strip() if len(row) > 3 else ""
            if not is_valid_ps5_code(code):
                quarantined.append({"table": table_idx, "reason": "malformed code", "code": code})
                continue
            out.append({"macro": name or None, "hex": norm_hex(hexv), "code": code, "cause": cause})
    return out, quarantined


def parse_deobfuscation(path: Path):
    data = json.loads(path.read_text(encoding="utf-8"))
    out, quarantined = [], []
    for hexv, code in data:
        if not is_valid_ps5_code(code):
            quarantined.append({"hex": hexv, "code": code})
            continue
        out.append({"hex": norm_hex(hexv), "code": code})
    return out, quarantined


def scan_community(text: str):
    """Community mentions: six-digit codes and hex-format display codes only.

    Anything else (for example the 5-digit 'CE-10028-1' typo in a guide) is
    quarantined, never guessed into a valid code.
    """
    upper = text.upper()
    found = re.findall(r"\b(?:CE|NP|NW|SU|WS|WV|E2|WB)-\d{6}-\d\b|\bE\d-[0-9A-F]{8}\b", upper)
    odd = re.findall(r"\b(?:CE|NP|NW|SU|WS|WV|E2|WB)-\d{1,5}-\d\b", upper)
    return sorted(set(found)), sorted(set(odd))


def wiki_cause_parts(cause: str):
    """Split a wiki Cause cell into (description, candidate instructions)."""
    parts = [p.strip() for p in cause.split("//") if p.strip()]
    if not parts:
        return None, []
    desc_idx = next((i for i, p in enumerate(parts) if not MACRO_RE.match(p)), 0)
    desc = parts[desc_idx]
    candidates = [p for i, p in enumerate(parts) if i != desc_idx]
    return desc, candidates


# --------------------------------------------------------------- retrieval metadata

def load_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def source_entry(base: dict, scan: Path, file_name: str):
    """Attach hash/size of a committed snapshot to a source entry.

    The hash is a content hash: line endings are normalised to LF so a checkout
    with different autocrlf settings cannot change the published provenance.
    """
    p = scan / file_name
    if not p.exists():
        return None
    raw = p.read_bytes().replace(b"\r\n", b"\n")
    entry = dict(base)
    entry["file"] = file_name
    entry["bytes"] = len(raw)
    entry["sha256"] = sha256_bytes(raw)
    return entry


def build_sources(scan: Path, fetch_manifest: dict, captured: dict, today: str):
    """Complete provenance list: every source id used by a record has an entry."""
    sources = []
    fetched = {s["id"]: s for s in fetch_manifest.get("sources", [])}

    sources.append({
        "id": "ps5-errorlookup-csv",
        "type": "community_csv",
        "url": "https://github.com/apewalkers/PS5-Software-ErrorLookup",
        "rawUrl": "https://raw.githubusercontent.com/apewalkers/PS5-Software-ErrorLookup/main/Default.csv",
        "license": "MIT",
        "attribution": "apewalkers; dataset originally published on the PS5 Developer Wiki by Zecoxao",
        "retrieved": fetched.get("ps5-default.csv", {}).get("retrieved", today),
        "note": "PS5 Software ErrorLookup Default.csv. The file has 12,237 lines; that is a line count, not a unique-code count.",
    })
    entry = source_entry(sources[-1], scan, "ps5-default.csv")
    if entry:
        sources[-1] = entry

    for item in captured.get("sources", []):
        entry = source_entry({
            "id": item["id"], "type": item["type"], "url": item["url"],
            "retrieved": item.get("retrieved", captured.get("capturedOn", today)),
            "method": item.get("method"), "license": item.get("license"),
            "note": item.get("note"),
        }, scan, item["file"])
        if entry:
            sources.append({k: v for k, v in entry.items() if v is not None})

    for item in captured.get("indexes", []):
        entry = source_entry({
            "id": item["id"], "type": "official_index", "url": item["url"],
            "region": item["region"],
            "retrieved": item.get("retrieved", captured.get("capturedOn", today)),
            "method": item.get("method"),
        }, scan, item["file"])
        if entry:
            sources.append({k: v for k, v in entry.items() if v is not None})

    # One entry per official detail page, with the retrieval metadata recorded at
    # fetch time and the hash of the committed snapshot.
    for file_name in sorted(p.name for p in scan.glob("official-ps5-detail-*.html")):
        sid = file_name[:-5]
        meta = fetched.get(sid, {})
        code = sid.replace("official-ps5-detail-", "")
        entry = source_entry({
            "id": sid, "type": "official_detail",
            "url": meta.get("url") or f"https://www.playstation.com/en-us/support/error-codes/ps5/{code}/",
            "status": meta.get("status", 200),
            "retrieved": meta.get("retrieved", today),
            "note": "Official PlayStation Support page for this error code.",
        }, scan, file_name)
        if entry:
            sources.append(entry)

    return sources


def last_verified_by_code(fetch_manifest: dict):
    out = {}
    for s in fetch_manifest.get("sources", []):
        if s.get("type") == "official_detail" and s.get("ok"):
            out[s["id"].replace("official-ps5-detail-", "")] = s.get("retrieved")
    return out


# --------------------------------------------------------------- classification

def classify_record(rec, today: str):
    """Attach deterministic PS5 classification. Unsupported groups stay empty."""
    code = rec["displayCode"]
    prefix = code.split("-", 1)[0]
    macros = [m["macro"] for m in rec.get("mappings") or [] if m.get("macro")]
    prose = prose_text(rec)
    steps = step_text(rec)

    types = set(PREFIX_TYPE_DEFAULTS.get(prefix, []))
    topics = set()
    for token in {macro_subsystem(m) for m in macros} - {None}:
        token_types, token_topics = SUBSYSTEM_MAP.get(token, ([], []))
        types.update(token_types)
        topics.update(token_topics)
    for pattern, label in pdb.TYPE_TEXT_RULES:
        if re.search(pattern, prose, re.I):
            types.add(label)
    for pattern, topic in pdb.TOPIC_RULES:
        if re.search(pattern, prose, re.I):
            topics.add(topic)

    rec["families"] = [prefix] if prefix in FAMILY_LABELS else []
    rec["facility"] = FACILITY_BY_PREFIX.get(prefix)
    rec["types"] = sorted(types)
    rec["symptoms"] = match_rule(SYMPTOM_RULES, prose)
    rec["components"] = match_rule(COMPONENT_RULES, prose)
    rec["methods"] = match_rule(METHOD_RULES, steps)
    rec["topics"] = sorted(topics)

    risks = []
    for s in rec.get("troubleshooting") or []:
        label = pdb.RISK_BY_STEP.get(s.get("risk") or "normal")
        if label and label not in risks:
            risks.append(label)
    rec["risks"] = sorted(risks)

    mappings = rec.get("mappings") or []
    aliases = rec.get("aliases") or []
    rec["techFlags"] = [f for f in (
        "hasHex" if any(m.get("hex") for m in mappings) else None,
        "hasMacro" if any(m.get("macro") for m in mappings) else None,
        "multipleMappings" if len(mappings) > 1 else None,
        "multipleAliases" if len(aliases) > 1 else None,
        "hasExplanation" if rec.get("technicalSummary") else None,
    ) if f]
    has_desc = bool(rec.get("consumerSummary"))
    has_tech = bool(rec.get("technicalSummary"))
    rec["descriptionFlags"] = [f for f in (
        "hasDescription" if has_desc else None,
        "hasTechnicalExplanation" if has_tech else None,
        "hasTroubleshooting" if rec.get("troubleshooting") else None,
        "hasBothExplanations" if has_desc and has_tech else None,
    ) if f]
    return rec


# --------------------------------------------------------------- merge

def build_ps5(scan: Path, today: str, previous=None):
    errors = {}
    order = []
    stats = Counter()
    quarantined = []

    def ensure(code):
        c = normalize_code(code)
        if c not in errors:
            errors[c] = {
                "platform": "PS5",
                "namespace": "software",
                "displayCode": code.strip(),
                "facility": None,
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

    def add_step(rec, text, risk, sid):
        if any(s["text"] == text for s in rec["troubleshooting"]):
            return
        rec["troubleshooting"].append({"text": text, "risk": risk, "sourceIds": [sid]})

    # 1. apewalkers / psdevwiki CSV (primary technical dataset)
    csv_rows, csv_diag = parse_ps5_csv(scan / "ps5-default.csv")
    stats["csv_lines"] = csv_diag["physical_lines"]
    stats["csv_parsed_records"] = csv_diag["parsed_records"]
    quarantined.extend(csv_diag["quarantined"])
    seen_rows = Counter()
    for row in csv_rows:
        e = ensure(row["code"])
        add_source(e, "ps5-errorlookup-csv")
        seen_rows[normalize_code(row["code"])] += 1
        desc = row["description"]
        if desc and desc != PLACEHOLDER:
            if MACRO_RE.match(desc):
                add_mapping(e, desc, row["hex"], "ps5-errorlookup-csv")
                if desc not in e["aliases"]:
                    e["aliases"].append(desc)
                if not e["technicalSummary"]:
                    e["technicalSummary"] = desc
            else:
                add_mapping(e, None, row["hex"], "ps5-errorlookup-csv")
                if not e["technicalSummary"]:
                    e["technicalSummary"] = desc
        else:
            add_mapping(e, None, row["hex"], "ps5-errorlookup-csv")
            stats["csv_placeholder_descriptions"] += 1
    stats["csv_duplicate_rows"] = sum(v - 1 for v in seen_rows.values() if v > 1)
    multi = defaultdict(set)
    for row in csv_rows:
        if row["hex"]:
            multi[normalize_code(row["code"])].add(row["hex"].lower())
    stats["csv_codes_with_multiple_hex"] = sum(1 for v in multi.values() if len(v) > 1)

    # 2. official regional indexes
    index_codes = set()
    for region_path in sorted(scan.glob("official-ps5-[a-z][a-z]-[a-z][a-z].html")):
        region = region_path.stem.replace("official-ps5-", "")
        sid = f"official-ps5-{region}"
        codes = parse_official_index(region_path)
        stats[f"official_index_{region}"] = len(codes)
        for code in sorted(codes):
            e = ensure(code)
            add_source(e, sid)
            if e["status"] != "official":
                e["status"] = "official"
            index_codes.add(code)

    # 3. official detail pages (descriptions + troubleshooting)
    verified = last_verified_by_code(load_json(scan / "ps5-fetch-manifest.json"))
    for det_path in sorted(scan.glob("official-ps5-detail-*.html")):
        det = parse_official_detail(det_path)
        if not det:
            quarantined.append({"file": det_path.name, "reason": "unparseable detail page"})
            continue
        code = det["code"]
        sid = f"official-ps5-detail-{code.lower()}"
        e = ensure(code)
        add_source(e, sid)
        if det["summary"] and not e["consumerSummary"]:
            e["consumerSummary"] = det["summary"]
        e["status"] = "official"
        if verified.get(code.lower()):
            e["lastVerified"] = verified[code.lower()]
        for step in det["steps"]:
            add_step(e, step["text"], step["risk"], sid)
        if any(s["risk"] == "destructive" for s in e["troubleshooting"]):
            note = ("Destructive step listed. Back up your data first. PS5 Safe Mode guide: "
                    "https://www.playstation.com/en-us/support/hardware/safe-mode-playstation/")
            if note not in e["notes"]:
                e["notes"].append(note)

    # 4. psdevwiki PS5 Error_Codes tables
    wiki_rows, wiki_quarantined = parse_wiki_tables(scan / "wiki-ps5-tables.json")
    quarantined.extend(wiki_quarantined)
    sid = "wiki-ps5-error-codes"
    for row in wiki_rows:
        e = ensure(row["code"])
        add_source(e, sid)
        if row["macro"]:
            add_mapping(e, row["macro"], row["hex"], sid)
            if row["macro"] not in e["aliases"]:
                e["aliases"].append(row["macro"])
            if not e["technicalSummary"]:
                e["technicalSummary"] = row["macro"]
        elif row["hex"]:
            add_mapping(e, None, row["hex"], sid)
        desc, candidates = wiki_cause_parts(row["cause"])
        if desc and not e["consumerSummary"]:
            e["consumerSummary"] = desc
        if e["status"] is None:
            e["status"] = "community-documented"
        # Community guidance is used only where Sony lists no steps, and only
        # when the text is an instruction rather than a note or description.
        if not e["troubleshooting"]:
            for part in candidates:
                if is_instruction(part):
                    add_step(e, part, step_risk(part), sid)
                    stats["wiki_steps_used"] += 1
                else:
                    stats["wiki_parts_not_steps"] += 1
        else:
            stats["wiki_steps_superseded"] += len(candidates)

    # 5. deobfuscation table (firmware 9.60): hex mappings for documented codes
    deob_rows, deob_quarantined = parse_deobfuscation(scan / "wiki-ps5-deobfuscation-9-60.json")
    quarantined.extend(deob_quarantined)
    sid = "wiki-ps5-deobfuscation-9-60"
    deob_hexes = set()
    for row in deob_rows:
        e = ensure(row["code"])
        add_source(e, sid)
        add_mapping(e, None, row["hex"], sid)
        if row["hex"]:
            deob_hexes.add(row["hex"].lower())
        if e["status"] is None:
            e["status"] = "community-documented"
    stats["deobf_rows"] = len(deob_rows)
    stats["deobf_unique_hex"] = len(deob_hexes)

    # 6. community guides: source attribution only (no prose copying)
    for name, sid, key in [
        ("community-pcguide-ps5.html", "community-pcguide", "pcguide_codes"),
        ("community-gamingintel-ps5.txt", "community-gamingintel", "gamingintel_codes"),
    ]:
        path = scan / name
        if not path.exists():
            continue
        valid, odd = scan_community(path.read_text(encoding="utf-8", errors="replace"))
        for code in valid:
            e = ensure(code)
            add_source(e, sid)
            if e["status"] is None:
                e["status"] = "community-documented"
        for code in odd:
            quarantined.append({"source": sid, "code": code, "reason": "malformed display code"})
        stats[key] = len(valid)

    # Many-to-many hex mappings are expected ("hex is a hint, never a key").
    # Split them into consistent many-to-many pairs and genuine disagreements,
    # where no single source attests both display codes.
    by_hex = defaultdict(lambda: defaultdict(set))
    for code, e in errors.items():
        for m in e["mappings"]:
            if m.get("hex"):
                by_hex[m["hex"].lower()][code].update(m["sourceIds"])
    conflicts = []
    many_to_many = []
    for hexv, codes in sorted(by_hex.items()):
        if len(codes) < 2:
            continue
        hex_format = {c for c in codes if re.match(r"^E\d-[0-9A-F]{8}$", c) and c.replace("-", "")[2:] == hexv[2:].upper()}
        remaining = {c: codes[c] for c in codes if c not in hex_format}
        if len(remaining) < 2:
            continue
        entry = {"hex": "0x" + hexv[2:].upper(),
                 "codes": {c: sorted(remaining[c]) for c in sorted(remaining)}}
        common = set.intersection(*(set(v) for v in remaining.values()))
        if common:
            many_to_many.append(entry)
        else:
            conflicts.append(entry)
    stats["hex_conflicts"] = len(conflicts)
    stats["hex_many_to_many"] = len(many_to_many)
    stats["hex_mapped_to_multiple_codes"] = sum(1 for v in by_hex.values() if len(v) > 1)

    # genuine updatedOn from the previous database
    prev = {}
    if previous:
        for e in previous.get("errors", []):
            prev[normalize_code(e["displayCode"])] = e

    out = []
    for c in order:
        e = errors[c]
        e["displayCode"] = e["displayCode"] or c
        e["sourceIds"].sort()
        e["mappings"] = merge_mappings(e["mappings"])
        classify_record(e, today)
        e["addedOn"] = prev[c].get("addedOn") if c in prev else today
        e["updatedOn"] = None
        old = prev.get(c)
        if old and pdb.content_fingerprint(old) != pdb.content_fingerprint(e):
            e["updatedOn"] = today
        out.append(e)

    stats["records"] = len(out)
    stats["unique_hex_mappings"] = len({m["hex"].lower() for e in out for m in e["mappings"] if m.get("hex")})
    stats["unique_macro_names"] = len({m["macro"] for e in out for m in e["mappings"] if m.get("macro")})
    stats["records_with_description"] = sum(1 for e in out if e["consumerSummary"])
    stats["records_with_technical"] = sum(1 for e in out if e["technicalSummary"])
    stats["records_with_steps"] = sum(1 for e in out if e["troubleshooting"])
    stats["total_steps"] = sum(len(e["troubleshooting"]) for e in out)
    stats["records_classified"] = sum(1 for e in out if e["types"] or e["symptoms"] or e["components"])
    stats["records_with_family"] = sum(1 for e in out if e["families"])
    return out, dict(stats), quarantined, conflicts, many_to_many


# --------------------------------------------------------------- output

def slim(rec: dict) -> dict:
    """Omit empty values; a missing key means empty in the published schema."""
    out = {}
    for key, value in rec.items():
        if value in (None, "", [], {}):
            continue
        if key == "mappings":
            value = [{k: v for k, v in m.items() if v not in (None, "", [], {})} for m in value]
        out[key] = value
    return out


def write_csv(path: Path, rows):
    buf = io.StringIO()
    w = csv.writer(buf, quoting=csv.QUOTE_ALL, lineterminator="\n")
    w.writerows(rows)
    path.write_bytes(buf.getvalue().encode("utf-8"))


def csv_rows(records):
    rows = [["Error code", "Name", "Hex values", "Summary", "Troubleshooting steps"]]
    for e in records:
        names = "; ".join(m["macro"] for m in e["mappings"] if m.get("macro"))
        hexes = "; ".join(m["hex"] for m in e["mappings"] if m.get("hex"))
        steps = " // ".join(s["text"] for s in e["troubleshooting"])
        rows.append([e["displayCode"], names, hexes, e["consumerSummary"] or "", steps])
    return rows


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--scan-dir", default=str(ROOT / "research" / "snapshots"))
    ap.add_argument("--previous", default=None)
    ap.add_argument("--today", default=None)
    args = ap.parse_args()

    scan = Path(args.scan_dir)
    out = Path(args.out)
    required = ["ps5-default.csv", "wiki-ps5-tables.json", "wiki-ps5-deobfuscation-9-60.json",
                "ps5-fetch-manifest.json", "ps5-captured-sources.json"]
    missing = [name for name in required if not (scan / name).exists()]
    indexes = sorted(scan.glob("official-ps5-[a-z][a-z]-[a-z][a-z].html"))
    if not indexes:
        missing.append("official-ps5-<region>.html")
    if not scan.exists() or missing:
        print(f"MISSING PS5 INPUTS: {scan} ({', '.join(missing) or 'directory'})", file=sys.stderr)
        return 2

    # Every code documented by a regional index must have its detail page.
    documented = set()
    for p in indexes:
        documented.update(parse_official_index(p))
    absent = sorted(c for c in documented
                    if not (scan / f"official-ps5-detail-{c.lower()}.html").exists())
    if absent:
        print(f"MISSING PS5 DETAIL PAGES: {absent}", file=sys.stderr)
        return 2

    today = args.today
    if today is None:
        from datetime import date
        today = date.today().isoformat()

    previous = None
    if args.previous and Path(args.previous).exists():
        previous = load_json(Path(args.previous))

    fetch_manifest = load_json(scan / "ps5-fetch-manifest.json")
    captured = load_json(scan / "ps5-captured-sources.json")
    records, stats, quarantined, conflicts, many_to_many = build_ps5(scan, today, previous)
    sources = build_sources(scan, fetch_manifest, captured, today)

    out.mkdir(parents=True, exist_ok=True)
    db = {
        "meta": {
            "generatedBy": "tools/prepare_ps5.py",
            "generatedOn": today,
            "platform": "ps5",
            "namespace": "software",
            "schemaVersion": 2,
            "datasetVersion": 1,
            "vocabularies": {
                "families": [{"id": p, "label": FAMILY_LABELS[p]} for p in sorted(FAMILY_LABELS)],
                "types": pdb.TYPE_VOCAB,
                "symptoms": pdb.SYMPTOM_VOCAB,
                "components": COMPONENT_VOCAB,
                "methods": METHOD_VOCAB,
                "risks": pdb.RISK_VOCAB,
                "techFlags": pdb.TECH_FLAG_VOCAB,
                "descriptionFlags": pdb.DESCRIPTION_VOCAB,
                "recentFlags": pdb.RECENT_VOCAB,
            },
            "counts": {
                "records": stats["records"],
                "official": sum(1 for e in records if e["status"] == "official"),
                "communityDocumented": sum(1 for e in records if e["status"] == "community-documented"),
                "classified": stats["records_classified"],
                "withDescription": stats["records_with_description"],
                "withTechnical": stats["records_with_technical"],
                "withTroubleshooting": stats["records_with_steps"],
            },
            "csvLines": stats["csv_lines"],
        },
        "sources": sources,
        "errors": [slim(e) for e in records],
    }
    (out / "errors.json").write_text(
        json.dumps(db, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    write_csv(out / "Error_Code.csv", csv_rows(records))

    provenance = {
        "platform": "ps5",
        "generatedOn": today,
        "stats": stats,
        "quarantined": quarantined,
        "mappingConflicts": conflicts,
        "manyToManyHexes": many_to_many,
        "recordProvenance": {e["displayCode"]: e["sourceIds"] for e in records},
    }
    (out / "provenance.json").write_text(
        json.dumps(provenance, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")

    audit = {
        "platform": "ps5",
        "generatedOn": today,
        "stats": stats,
        "quarantinedCount": len(quarantined),
        "sampleQuarantined": quarantined[:20],
        "mappingConflicts": conflicts,
        "manyToManyHexes": many_to_many,
        "sourceCount": len(sources),
    }
    (out / "audit.json").write_text(
        json.dumps(audit, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")

    print(json.dumps(stats, indent=2, sort_keys=True))
    print("quarantined:", len(quarantined), "| source disagreements:", len(conflicts),
          "| many-to-many hexes:", len(many_to_many), "| sources:", len(sources))
    print("ps5 build OK ->", out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
