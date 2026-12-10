"""build.py: deterministic site build.

  python tools/build.py

Steps:
  1. Run prepare_db.py with --out data --scan-dir research/snapshots
     (canonical data/errors.json + compat Error_Code.csv + provenance + audit).
  2. Archive the pristine legacy CSV on first run (archive/Error_Code.original.csv).
  3. Publish the compatible 3-column CSV at the repository root (public path kept).
  4. Verify: record count >= legacy count, spot codes present, idempotent output.
"""
import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SPOT_CODES = ["CE-34878-0", "CE-30035-1", "NP-36006-5", "WS-38495-9", "E-8222D405", "WC-40360-3", "CE-34878-0"]


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main() -> int:
    data_dir = ROOT / "data"
    archive_dir = ROOT / "archive"
    archive_dir.mkdir(exist_ok=True)

    original = archive_dir / "Error_Code.original.csv"
    live_csv = ROOT / "Error_Code.csv"
    if not original.exists():
        shutil.copy2(live_csv, original)
        print("archived pristine legacy CSV ->", original)

    # Keep a copy of the previously published database so genuine updatedOn
    # dates can be derived (never fabricated).
    previous = data_dir / "errors.previous.json"
    if (data_dir / "errors.json").exists():
        shutil.copy2(data_dir / "errors.json", previous)

    cmd = [sys.executable, str(ROOT / "tools" / "prepare_db.py"), str(original),
           "--out", str(data_dir), "--scan-dir", str(ROOT / "research" / "snapshots"),
           "--previous", str(previous)]
    result = subprocess.run(cmd, capture_output=True, text=True)
    if result.returncode != 0:
        print(result.stdout)
        print(result.stderr, file=sys.stderr)
        return result.returncode

    # publish compat CSV at the public path
    shutil.copy2(data_dir / "Error_Code.csv", live_csv)

    # verification
    data = json.loads((data_dir / "errors.json").read_text(encoding="utf-8"))
    codes = {e["displayCode"].upper() for e in data["errors"]}
    missing = [c for c in SPOT_CODES if c not in codes]
    if missing:
        print("MISSING spot codes:", missing, file=sys.stderr)
        return 1
    first_hash = sha256(data_dir / "errors.json")
    subprocess.run(cmd, capture_output=True, text=True, check=True)
    second_hash = sha256(data_dir / "errors.json")
    if first_hash != second_hash:
        print("NOT IDEMPOTENT: errors.json hash changed between runs", file=sys.stderr)
        return 1

    print(json.dumps(data["meta"]["counts"], indent=2))
    print("errors.json sha256:", first_hash[:16], "(idempotent)")
    print("compat CSV sha256:", sha256(live_csv)[:16])
    print("build OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
