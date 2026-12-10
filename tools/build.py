"""build.py: deterministic site build with integrity validation.

  python tools/build.py

Steps:
  1. Archive the pristine legacy CSV on first run.
  2. Run prepare_db.py into a staging directory (data/.staging) with the
     in-repo verified seed and the research snapshots.
  3. Validate the staged database against the previously published one:
     identities, removed codes, lost mappings/aliases/descriptions/
     troubleshooting steps/source references, classification deltas.
     A failed validation publishes nothing.
  4. Promote: copy staged outputs into data/ and the root CSV, keep a
     copy of the previous database for genuine updatedOn derivation.
  5. Re-run into a second staging directory and confirm byte-identical
     output (idempotent by design).
"""
import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SPOT_CODES = ["CE-34878-0", "CE-30035-1", "NP-36006-5", "WS-38495-9", "E-8222D405", "WC-40360-3", "CD-30774-1"]
STAGING = ROOT / "data" / ".staging"


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def norm(code: str) -> str:
    return code.strip().upper()


def mapping_keys(rec):
    return sorted((m.get("macro") or "", m.get("hex") or "") for m in rec.get("mappings") or [])


def step_texts(rec):
    return sorted(s.get("text") for s in rec.get("troubleshooting") or [])


def validate(staged: dict, previous: dict) -> list:
    """Record-level comparison. Returns a list of problem strings (empty = OK)."""
    problems = []
    new = {norm(e["displayCode"]): e for e in staged["errors"]}
    old = {norm(e["displayCode"]): e for e in previous["errors"]} if previous else {}

    # identities: valid + unique (dict build above already collapses duplicates)
    if len(new) != len(staged["errors"]):
        problems.append("duplicate display codes in staged output")
    for c in new:
        if not (len(c.split("-")) >= 2):
            problems.append(f"invalid identity: {c}")

    removed = sorted(set(old) - set(new))
    if removed:
        problems.append(f"removed codes: {removed[:10]}{'...' if len(removed) > 10 else ''}")

    added = sorted(set(new) - set(old))

    lost = {"mappings": [], "aliases": [], "descriptions": [], "technical": [], "steps": [], "sources": []}
    for c, old_rec in old.items():
        new_rec = new.get(c)
        if not new_rec:
            continue
        old_maps = set(mapping_keys(old_rec))
        if not old_maps <= set(mapping_keys(new_rec)):
            lost["mappings"].append(c)
        old_aliases = set(old_rec.get("aliases") or [])
        if not old_aliases <= set(new_rec.get("aliases") or []):
            lost["aliases"].append(c)
        if old_rec.get("consumerSummary") and not new_rec.get("consumerSummary"):
            lost["descriptions"].append(c)
        if old_rec.get("technicalSummary") and not new_rec.get("technicalSummary"):
            lost["technical"].append(c)
        if not set(step_texts(old_rec)) <= set(step_texts(new_rec)):
            lost["steps"].append(c)
        old_sources = set(old_rec.get("sourceIds") or [])
        if not old_sources <= set(new_rec.get("sourceIds") or []):
            lost["sources"].append(c)

    for kind, codes in lost.items():
        if codes:
            problems.append(f"lost {kind} in {len(codes)} records: {codes[:6]}{'...' if len(codes) > 6 else ''}")

    # classification deltas: reported, not fatal (rules may legitimately change)
    if previous:
        changed = sum(
            1 for c, old_rec in old.items()
            if c in new and any(
                sorted(old_rec.get(f) or []) != sorted(new[c].get(f) or [])
                for f in ("types", "symptoms", "components", "methods", "risks", "techFlags", "descriptionFlags", "topics")
            )
        )
        print(f"classification changed on {changed} records (informational)")

    missing = [c for c in SPOT_CODES if norm(c) not in new]
    if missing:
        problems.append(f"missing spot codes: {missing}")

    print(f"validation: {len(new)} records, {len(added)} new, "
          f"{len(lost['mappings']) + len(lost['aliases']) + len(lost['descriptions']) + len(lost['technical']) + len(lost['steps']) + len(lost['sources'])} losses")
    return problems


def run_prepare(out_dir: Path, previous: Path | None) -> int:
    cmd = [sys.executable, str(ROOT / "tools" / "prepare_db.py"), str(ROOT / "archive" / "Error_Code.original.csv"),
           "--out", str(out_dir), "--scan-dir", str(ROOT / "research" / "snapshots"),
           "--seed", str(ROOT / "research" / "seed" / "PS4_Verified_Error_Code_Seed.json")]
    if previous and previous.exists():
        cmd += ["--previous", str(previous)]
    result = subprocess.run(cmd, capture_output=True, text=True)
    if result.returncode != 0:
        print(result.stdout)
        print(result.stderr, file=sys.stderr)
    return result.returncode


def main() -> int:
    data_dir = ROOT / "data"
    archive_dir = ROOT / "archive"
    archive_dir.mkdir(exist_ok=True)

    original = archive_dir / "Error_Code.original.csv"
    live_csv = ROOT / "Error_Code.csv"
    if not original.exists():
        shutil.copy2(live_csv, original)
        print("archived pristine legacy CSV ->", original)

    previous_path = data_dir / "errors.json"
    previous = json.loads(previous_path.read_text(encoding="utf-8")) if previous_path.exists() else None

    # 1. staged build
    if STAGING.exists():
        shutil.rmtree(STAGING)
    rc = run_prepare(STAGING, previous_path)
    if rc != 0:
        return rc

    staged = json.loads((STAGING / "errors.json").read_text(encoding="utf-8"))

    # 2. integrity validation against the previously published database
    problems = validate(staged, previous)
    if problems:
        print("VALIDATION FAILED:", file=sys.stderr)
        for p in problems:
            print("  -", p, file=sys.stderr)
        return 1

    # 3. promote (only after validation succeeded)
    for name in ("errors.json", "Error_Code.csv", "provenance.json", "audit.json"):
        shutil.copy2(STAGING / name, data_dir / name)
    shutil.copy2(data_dir / "Error_Code.csv", live_csv)
    if previous:
        shutil.copy2(previous_path, data_dir / "errors.previous.json")

    # 4. idempotency: second staged build must be byte-identical
    second = ROOT / "data" / ".staging2"
    if second.exists():
        shutil.rmtree(second)
    rc = run_prepare(second, previous_path)
    if rc != 0:
        return rc
    if sha256(STAGING / "errors.json") != sha256(second / "errors.json"):
        print("NOT IDEMPOTENT: errors.json hash changed between runs", file=sys.stderr)
        return 1
    shutil.rmtree(second)

    print(json.dumps(staged["meta"]["counts"], indent=2))
    print("errors.json sha256:", sha256(data_dir / "errors.json")[:16], "(idempotent)")
    print("compat CSV sha256:", sha256(live_csv)[:16])
    print("build OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())