"""Baseline audit of the legacy Error_Code.csv (before any migration).

Usage: python tools/baseline_audit.py <csv-path> [--json out.json] [--md out.md]
Deterministic; no network. Reports physical lines vs logical records, distinct
codes, families, blanks, malformed labels, duplicate mappings, and tail checks.
"""
import argparse
import csv
import hashlib
import io
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

CODE_RE = re.compile(r"^[A-Z]{2}-\d{5}-\d$")
HEX8_RE = re.compile(r"^E-[0-9A-Fa-f]{8}$")


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest().upper()


def physical_lines(path: Path) -> int:
    with path.open("rb") as f:
        return sum(1 for _ in f)


def parse_rows(path: Path):
    text = path.read_text(encoding="utf-8-sig", newline="")
    rows = list(csv.reader(io.StringIO(text)))
    return text, rows


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("csv_path")
    ap.add_argument("--json", default=None)
    ap.add_argument("--md", default=None)
    args = ap.parse_args()

    path = Path(args.csv_path)
    text, rows = parse_rows(path)

    header = rows[0] if rows else []
    body = rows[1:] if len(rows) > 1 else []
    records = [r for r in body if any(cell.strip() for cell in r)]

    code_col = 0
    codes = [r[code_col].strip() for r in records if len(r) > code_col]
    normalized = [c.upper().replace("\u2010", "-").replace("\u2011", "-").replace("\u2013", "-").replace("\u2212", "-") for c in codes]

    distinct = sorted(set(normalized))
    fam = Counter(c.split("-", 1)[0] for c in normalized if "-" in c)

    blanks = sum(1 for r in records if len(r) < 3 or not r[2].strip())
    malformed_labels = [c for c in normalized if not CODE_RE.match(c) and not HEX8_RE.match(c)]
    dup_codes = {c: n for c, n in Counter(normalized).items() if n > 1}

    # duplicate mapping check: same (code) appearing with differing names
    name_by_code = defaultdict(set)
    for r in records:
        if len(r) >= 2:
            name_by_code[normalize_code(r[0])].add(r[1].strip())
    multi_name = {c: sorted(s) for c, s in name_by_code.items() if len(s) > 1}

    # tail inspection
    tail_lines = text.splitlines()[-3:]

    report = {
        "csv_path": str(path),
        "sha256": sha256(path),
        "size_bytes": path.stat().st_size,
        "header": header,
        "physical_lines": physical_lines(path),
        "logical_records": len(records),
        "distinct_codes": len(distinct),
        "families": dict(sorted(fam.items())),
        "blank_remarks": blanks,
        "malformed_labels": malformed_labels,
        "duplicate_code_occurrences": dup_codes,
        "codes_with_multiple_names": multi_name,
        "tail_last_3_lines": tail_lines,
    }

    if args.json:
        Path(args.json).write_text(json.dumps(report, indent=2), encoding="utf-8")
    if args.md:
        lines = ["# Baseline CSV audit", ""]
        for k, v in report.items():
            if k in ("families", "duplicate_code_occurrences", "codes_with_multiple_names", "tail_last_3_lines"):
                lines.append(f"## {k}")
                if isinstance(v, dict):
                    for kk, vv in v.items():
                        lines.append(f"- `{kk}`: {vv}")
                else:
                    for vv in v:
                        lines.append(f"```\n{vv}\n```")
                lines.append("")
            elif k == "malformed_labels":
                lines.append(f"## malformed_labels ({len(v)})")
                for vv in v:
                    lines.append(f"- `{vv}`")
                lines.append("")
            else:
                lines.append(f"- **{k}**: {v}")
        Path(args.md).write_text("\n".join(lines) + "\n", encoding="utf-8")

    print(json.dumps({k: v for k, v in report.items() if k not in ("tail_last_3_lines",)}, indent=2))
    print("TAIL:", tail_lines)
    return 0


def normalize_code(c: str) -> str:
    return c.strip().upper().replace("\u2010", "-").replace("\u2011", "-").replace("\u2013", "-").replace("\u2212", "-")


if __name__ == "__main__":
    sys.exit(main())
