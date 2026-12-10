"""Verify the published datasets and exports after a build.

  python tools/verify_outputs.py

Checks record counts, spot codes, record identity, source references, the
combined export and that no navigation labels were published as steps.
Exits non-zero on the first failed check.
"""
import csv
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PS4_SPOT = ["CE-34878-0", "CE-30035-1", "NP-36006-5", "WS-38495-9", "E-8222D405", "WC-40360-3", "CD-30774-1"]
PS5_SPOT = ["CE-108255-1", "CE-100002-3", "E2-8223B400", "WS-116332-6", "NW-102216-2", "CE-112515-5"]
JUNK = {
    "Account & Security", "Connectivity", "Games", "Hardware & Repairs", "Online Safety", "PC",
    "PS Store & Refunds", "PlayStation Status", "Subscriptions",
    "Need help? Contact our support specialists",
}
problems = []


def check(condition, message):
    if not condition:
        problems.append(message)


def load(rel):
    return json.loads((ROOT / rel).read_text(encoding="utf-8"))


def check_db(rel, platform, spot):
    db = load(rel)
    records = db["errors"]
    by_code = {e["displayCode"]: e for e in records}
    check(len(records) == db["meta"]["counts"]["records"],
          f"{platform}: meta count {db['meta']['counts']['records']} != {len(records)} records")
    check(len(by_code) == len(records), f"{platform}: duplicate display codes")
    for code in spot:
        check(code in by_code, f"{platform}: missing spot code {code}")
    sources = {s["id"] for s in db.get("sources", [])}
    referenced = set()
    for rec in records:
        check(rec.get("platform") == platform.upper(), f"{platform}: bad platform on {rec['displayCode']}")
        check(rec.get("namespace") == "software", f"{platform}: bad namespace on {rec['displayCode']}")
        referenced.update(rec.get("sourceIds") or [])
        for m in rec.get("mappings") or []:
            referenced.update(m.get("sourceIds") or [])
        for s in rec.get("troubleshooting") or []:
            referenced.update(s.get("sourceIds") or [])
            check(s["text"] not in JUNK, f"{platform}: navigation text published as a step on {rec['displayCode']}")
    missing = sorted(referenced - sources)
    check(not missing, f"{platform}: source ids without an entry: {missing[:5]}")
    print(f"{platform}: {len(records)} records, {len(sources)} sources, {len(referenced)} referenced")
    return db


def main():
    manifest = load("data/manifest.json")
    ids = [p["platform"] for p in manifest["platforms"]]
    check(ids == ["ps4", "ps5"], f"manifest platforms: {ids}")
    check(manifest["combinedRecordCount"] == sum(p["recordCount"] for p in manifest["platforms"]),
          "manifest combinedRecordCount does not match the platform counts")

    ps4 = check_db("data/errors.json", "ps4", PS4_SPOT)
    ps5 = check_db("data/ps5/errors.json", "ps5", PS5_SPOT)

    check(len(ps4["errors"]) == 4139, f"PS4 record count changed: {len(ps4['errors'])}")
    check(len(ps5["errors"]) == 21176, f"PS5 record count changed: {len(ps5['errors'])}")
    five_digit = [e["displayCode"] for e in ps5["errors"] if len(e["displayCode"].split("-")[1]) != 6
                  and not e["displayCode"].startswith("E")]
    check(not five_digit, f"PS5: non six-digit codes: {five_digit[:5]}")

    # Compat CSV: three columns, PS4 only, every legacy row preserved verbatim
    # (four duplicate legacy rows are kept, so rows > unique codes).
    with (ROOT / "Error_Code.csv").open(encoding="utf-8", newline="") as fh:
        rows = list(csv.reader(fh))
    check(rows[0] == ["Error code", "Name", "Remarks"], f"compat CSV header changed: {rows[0]}")
    compat_codes = {r[0].upper() for r in rows[1:] if r}
    check(len(compat_codes) == 4139, f"compat CSV unique codes: {len(compat_codes)}")
    check(all(len(c.split("-")[1]) == 5 or c.startswith("E-") for c in compat_codes),
          "compat CSV contains a non-PS4 code")
    print(f"compat CSV: {len(rows) - 1} rows, {len(compat_codes)} unique PS4 codes")

    combined = ROOT / manifest["combinedExportPath"]
    check(combined.exists(), "combined CSV missing")
    if combined.exists():
        with combined.open(encoding="utf-8", newline="") as fh:
            crow = list(csv.reader(fh))
        check(crow[0] == ["Platform", "Error code", "Name", "Hex values", "Summary", "Troubleshooting steps"],
              f"combined CSV header changed: {crow[0]}")
        check(len(crow) - 1 == len(ps4["errors"]) + len(ps5["errors"]),
              f"combined CSV rows: {len(crow) - 1}")
        print(f"combined CSV: {len(crow) - 1} rows")

    if problems:
        print("\nVERIFICATION FAILED", file=sys.stderr)
        for p in problems:
            print("  -", p, file=sys.stderr)
        return 1
    print("verification OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
