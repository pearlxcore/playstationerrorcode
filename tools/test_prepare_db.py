"""Unit tests for prepare_db.py: fixtures plus real-snapshot checks.

Run: python -m unittest -v tools.test_prepare_db   (from repo root)
   or: python -m unittest -v test_prepare_db      (from tools/)
"""
import csv
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
ROOT = TOOLS.parent
sys.path.insert(0, str(TOOLS))

import prepare_db as pdb  # noqa: E402

LEGACY_HEADER = '"Error code","Name","Remarks"\n'


def write_csv(tmp: Path, text: str) -> Path:
    p = tmp / "Error_Code.csv"
    p.write_bytes(text.encode("utf-8"))
    return p

class TestLegacyParsing(unittest.TestCase):
    def test_quoted_commas_quotes_newlines_and_bom(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            text = ("\ufeff" + LEGACY_HEADER
                    + '"CE-30005-8","SCE_KERNEL_ERROR_EIO","Input/output error, disk // ""quoted"" text // multi\nline remark"\n'
                    + '"NP-36006-5",,"Trophy data may be corrupted"\n')
            recs, diags = pdb.parse_legacy(write_csv(tmp, text))
            self.assertEqual(len(recs), 2)
            self.assertEqual(recs[0]["remark"], 'Input/output error, disk // "quoted" text // multi\nline remark')
            self.assertEqual(diags["header"], ["Error code", "Name", "Remarks"])
            self.assertEqual(diags["quarantined"], [])

    def test_tail_repair_only_on_exact_context(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            text = LEGACY_HEADER + '"SU-30746-0","SCE_UPDATE_ERROR","Connect the controller cable and press the PS button.\nNP-36006-5;;"\n'
            recs, diags = pdb.parse_legacy(write_csv(tmp, text))
            self.assertEqual(len(diags["repairs"]), 1)
            codes = [r["code"] for r in recs]
            self.assertEqual(codes, ["SU-30746-0", "NP-36006-5"])
            self.assertNotIn("NP-36006-5;;", recs[0]["remark"])
            self.assertEqual(recs[1].get("origin"), "malformed_tail")

    def test_tail_not_repaired_when_context_differs(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            text = LEGACY_HEADER + '"SU-30746-0","SCE_UPDATE_ERROR","Some remark.\nNP-36006-5;; extra text"\n'
            recs, diags = pdb.parse_legacy(write_csv(tmp, text))
            self.assertEqual(len(diags["repairs"]), 0)
            self.assertEqual(len(recs), 1)

    def test_malformed_code_quarantined(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            text = LEGACY_HEADER + '"XYZ-1","FOO","bar"\n"CE-34878-0","SCE_APP","ok"\n'
            recs, diags = pdb.parse_legacy(write_csv(tmp, text))
            self.assertEqual(len(recs), 1)
            self.assertEqual(len(diags["quarantined"]), 1)

    def test_short_row_quarantined(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            text = LEGACY_HEADER + '"CE-34878-0","SCE_APP"\n'
            recs, diags = pdb.parse_legacy(write_csv(tmp, text))
            self.assertEqual(len(recs), 0)
            self.assertEqual(len(diags["quarantined"]), 1)


class TestNormalization(unittest.TestCase):
    def test_case_spaces_unicode_dashes(self):
        self.assertEqual(pdb.normalize_code("  ce-34878‐0 "), "CE-34878-0")
        self.assertEqual(pdb.normalize_code("ce‐34878‑0"), "CE-34878-0")  # U+2010, U+2011
        self.assertEqual(pdb.normalize_code("ce–34878–0"), "CE-34878-0")  # en dashes
        self.assertTrue(pdb.is_valid_code("E-8222D405"))
        self.assertTrue(pdb.is_valid_code("CE-34878-0"))
        self.assertFalse(pdb.is_valid_code("CE-348780"))
        self.assertFalse(pdb.is_valid_code("5-digit"))


class TestOfficialScan(unittest.TestCase):
    def test_anchor_extraction_with_titles(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            html = ('<div class="textblock"><p><a href="/en-us/support/error-codes/ps4/ce-34878-0/" '
                    'dtm-position="1">CE-34878-0</a>&nbsp;An error occurred with the game/application.&nbsp;</p></div>')
            p = tmp / "official-en-us.html"
            p.write_text(html, encoding="utf-8")
            found = pdb.scan_official(p)
            self.assertEqual(found, {"CE-34878-0": "An error occurred with the game/application."})

    def test_real_en_us_snapshot(self):
        snap = ROOT / "research" / "snapshots" / "official-en-us.html"
        if not snap.exists():
            self.skipTest("snapshot not fetched yet")
        found = pdb.scan_official(snap)
        self.assertGreater(len(found), 200)
        self.assertIn("CE-34878-0", found)
        self.assertIn("NP-36006-5", found)
        self.assertTrue(found["CE-34878-0"])

    def test_malformed_snapshot_no_crash(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "official-en-us.html"
            p.write_text("<a href='/x'>broken", encoding="utf-8")
            self.assertEqual(pdb.scan_official(p), {})


class TestWikiScan(unittest.TestCase):
    def test_table_rowspans_and_hex_only(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            html = ("<table><tr><td>CE-35306-7</td><td>SCE_APP_CONTENT_ERROR_DOWNLOAD_ENTRY_FULL "
                    "0x80D9000B</td></tr><tr><td>WS-36619-5</td><td>rate limit 0x8220020B</td></tr></table>")
            p = tmp / "wiki-Error_Codes.html"
            p.write_text(html, encoding="utf-8")
            res = pdb.scan_wiki(p)
            macros = [m["macro"] for m in res["CE-35306-7"]]
            self.assertIn("SCE_APP_CONTENT_ERROR_DOWNLOAD_ENTRY_FULL", macros)
            hexes = [m["hex"] for m in res["CE-35306-7"]]
            self.assertIn("0x80D9000B", hexes)

    def test_real_wiki_snapshot(self):
        snap = ROOT / "research" / "snapshots" / "wiki-Error_Codes.html"
        if not snap.exists():
            self.skipTest("wiki snapshot not fetched yet")
        res = pdb.scan_wiki(snap)
        self.assertGreater(len(res), 0)


class TestMerge(unittest.TestCase):
    def build(self, legacy_rows, seed=None, official=None, wiki=None):
        legacy = [{"code": c, "name": n, "remark": r, "row": i + 2}
                  for i, (c, n, r) in enumerate(legacy_rows)]
        official_by_region = official if official and all(isinstance(v, dict) and v and next(iter(v.values())) is not str or not v for v in official.values()) else {}
        # official arg here is {region: {code: summary}}; wrap flat dicts for convenience
        if official and any(isinstance(v, str) for v in official.values()):
            official_by_region = {"test": official}
        return pdb.build_canonical(legacy, seed or {}, official_by_region, wiki or {})

    def test_seed_codes_added_and_status(self):
        out = self.build([("CE-34878-0", "SCE_APP", "err")],
                         seed=[{"code": "WS-38495-9", "macro": None, "hex": None,
                                "summary": "Sony Pictures Core sign-in failure",
                                "source_type": "official_index", "checked": "2026-12-10"}])
        by = {e["displayCode"]: e for e in out}
        self.assertIn("WS-38495-9", by)
        self.assertEqual(by["WS-38495-9"]["status"], "official")
        self.assertEqual(by["CE-34878-0"]["status"], "legacy-unverified")

    def test_duplicate_alias_retention(self):
        out = self.build([("CE-30035-1", "SCE_KERNEL_ERROR_EAGAIN", "Resource temporarily unavailable"),
                          ("CE-30035-1", "SCE_KERNEL_ERROR_EWOULDBLOCK", "Resource temporarily unavailable")])
        rec = next(e for e in out if e["displayCode"] == "CE-30035-1")
        macros = {m["macro"] for m in rec["mappings"]}
        self.assertEqual(macros, {"SCE_KERNEL_ERROR_EAGAIN", "SCE_KERNEL_ERROR_EWOULDBLOCK"})
        self.assertEqual(len(out), 1)

    def test_hex_collision_kept_per_code(self):
        out = self.build([], official={"CE-11111-1": "a", "NP-22222-2": "b"},
                         wiki={"wiki-x.html": {"CE-11111-1": [{"macro": None, "hex": "0xDEADBEEF"}],
                                              "NP-22222-2": [{"macro": None, "hex": "0xDEADBEEF"}]}})
        by = {e["displayCode"]: e for e in out}
        for code in ("CE-11111-1", "NP-22222-2"):
            self.assertEqual([m["hex"] for m in by[code]["mappings"]], ["0xDEADBEEF"])

    def test_no_cross_console_entries(self):
        out = self.build([("CE-34878-0", "SCE_APP", "x")])
        for e in out:
            self.assertEqual(e["platform"], "PS4")
            self.assertTrue(pdb.is_valid_code(e["displayCode"]))

    def test_nulls_and_source_refs(self):
        out = self.build([("CE-34878-0", "SCE_APP", "x")],
                         seed=[{"code": "CD-30774-1", "summary": "Update data not located",
                                "source_type": "community_reference"}])
        by = {e["displayCode"]: e for e in out}
        self.assertIsNone(by["CD-30774-1"]["consumerSummary"] and None)  # summary present
        self.assertEqual(by["CD-30774-1"]["consumerSummary"], "Update data not located")
        self.assertIn("verified-seed", by["CD-30774-1"]["sourceIds"])
        self.assertEqual(by["CE-34878-0"]["lastVerified"], None)

    def test_conflict_flagged_not_silently_merged(self):
        out = self.build([("CE-34878-0", "SCE_APP_OLD", "x")],
                         seed=[{"code": "CE-34878-0", "macro": "SCE_APP_NEW", "summary": "s",
                                "source_type": "official_index"}])
        rec = next(e for e in out if e["displayCode"] == "CE-34878-0")
        self.assertGreaterEqual(len(rec["mappings"]), 2)


class TestOutputs(unittest.TestCase):
    def run_full(self, tmp: Path):
        text = (LEGACY_HEADER
                + '"CE-34878-0","SCE_APP_ERROR","Game error // An error occurred with the game/application."\n'
                + '"SU-30746-0","SCE_UPDATE","Connect cable.\nNP-36006-5;;"')
        csvp = write_csv(tmp, text)
        seedp = tmp / "seed.json"
        seedp.write_text(json.dumps([{"code": "NP-36006-5", "macro": None, "hex": None,
                                     "summary": "Possible trophy data corruption",
                                     "source_type": "official_detail", "checked": "2026-12-10"}]), encoding="utf-8")
        out = tmp / "out"
        # invoke main-equivalent pieces directly
        legacy, diags = pdb.parse_legacy(csvp)
        seed = json.loads(seedp.read_text(encoding="utf-8"))
        canonical = pdb.build_canonical(legacy, seed, {}, {})
        rows = pdb.compat_csv_rows(canonical, legacy)
        return legacy, canonical, rows

    def test_compat_csv_preserves_legacy_verbatim_and_appends(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            legacy, canonical, rows = self.run_full(tmp)
            self.assertEqual(rows[0], ["Error code", "Name", "Remarks"])
            codes = [r[0] for r in rows[1:]]
            self.assertIn("CE-34878-0", codes)
            self.assertIn("NP-36006-5", codes)
            # legacy row preserved verbatim incl. repaired remark without dangling text
            su = next(r for r in rows[1:] if r[0] == "SU-30746-0")
            self.assertEqual(su[2], "Connect cable.")

    def test_idempotent_regeneration(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            legacy, canonical, rows = self.run_full(tmp)
            a = json.dumps(canonical, sort_keys=True)
            legacy2, canonical2, rows2 = self.run_full(tmp)
            self.assertEqual(a, json.dumps(canonical2, sort_keys=True))
            self.assertEqual(rows, rows2)

    def test_generated_json_and_csv_consistent(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            legacy, canonical, rows = self.run_full(tmp)
            csv_codes = {pdb.normalize_code(r[0]) for r in rows[1:]}
            json_codes = {pdb.normalize_code(e["displayCode"]) for e in canonical}
            self.assertEqual(csv_codes, json_codes)
            # no verified code lost
            legacy_codes = {pdb.normalize_code(r["code"]) for r in legacy}
            self.assertTrue(legacy_codes <= json_codes)


class TestRealCsvEndToEnd(unittest.TestCase):
    def test_repo_csv_end_to_end(self):
        original = ROOT / "archive" / "Error_Code.original.csv"
        csvp = original if original.exists() else ROOT / "Error_Code.csv"
        if not csvp.exists():
            self.skipTest("repo CSV not present")
        legacy, diags = pdb.parse_legacy(csvp)
        if original.exists():
            self.assertEqual(diags["physical_lines"], 1603)
            self.assertGreaterEqual(len(diags["repairs"]), 1)
        self.assertEqual(diags["quarantined"], [])
        seed_path = ROOT / "research" / "seed" / "PS4_Verified_Error_Code_Seed.json"
        self.assertTrue(seed_path.exists(), "in-repo seed missing")
        seed = json.loads(seed_path.read_text(encoding="utf-8"))
        canonical = pdb.build_canonical(legacy, seed, {}, {})
        codes = {pdb.normalize_code(e["displayCode"]) for e in canonical}
        for s in seed:
            self.assertIn(pdb.normalize_code(s["code"]), codes)
        self.assertIn("CE-30035-1", codes)
        legacy_codes = {pdb.normalize_code(r["code"]) for r in legacy}
        self.assertTrue(legacy_codes <= codes)


class TestClassification(unittest.TestCase):
    def classify(self, rec, legacy_codes=()):
        pdb.classify_record(rec, set(legacy_codes), "2026-12-10")
        return rec

    def test_family_from_prefix(self):
        rec = self.classify({"displayCode": "NW-31980-2", "mappings": [], "aliases": [],
                             "troubleshooting": [], "topics": []})
        self.assertEqual(rec["families"], ["NW"])
        self.assertIn("Network", rec["types"])

    def test_macro_subsystem_drives_type(self):
        rec = self.classify({"displayCode": "CE-30035-1",
                             "mappings": [{"macro": "SCE_KERNEL_ERROR_EAGAIN", "hex": None, "sourceIds": ["x"]}],
                             "aliases": ["SCE_KERNEL_ERROR_EAGAIN"], "troubleshooting": [], "topics": []})
        self.assertIn("System", rec["types"])
        self.assertIn("system", rec["topics"])

    def test_no_invented_classifications(self):
        rec = self.classify({"displayCode": "CE-32834-0", "mappings": [], "aliases": [],
                             "troubleshooting": [], "topics": []})
        self.assertEqual(rec["types"], [])
        self.assertEqual(rec["symptoms"], [])
        self.assertEqual(rec["components"], [])
        self.assertEqual(rec["methods"], [])
        self.assertEqual(rec["risks"], [])

    def test_risk_derived_from_steps_not_code(self):
        rec = self.classify({"displayCode": "CE-34878-0", "mappings": [], "aliases": [],
                             "consumerSummary": "Application has crashed.",
                             "troubleshooting": [{"text": "Rebuild the database. Erases all data.", "risk": "destructive"},
                                                 {"text": "Restart the application.", "risk": "normal"}],
                             "topics": []})
        self.assertEqual(rec["risks"], ["Potential data loss", "Standard"])
        self.assertIn("Rebuild database", rec["methods"])
        self.assertIn("Restart application", rec["methods"])

    def test_components_require_documented_evidence(self):
        rec = self.classify({"displayCode": "CE-36291-7", "mappings": [], "aliases": [],
                             "consumerSummary": "Connect the controller with a USB cable.",
                             "troubleshooting": [], "topics": []})
        self.assertIn("USB", rec["components"])
        self.assertIn("Controller and accessories", rec["components"])
        bare = self.classify({"displayCode": "CE-30001-4", "mappings": [], "aliases": [],
                              "consumerSummary": "Operation not permitted.", "troubleshooting": [], "topics": []})
        self.assertNotIn("HDMI", bare["components"])

    def test_availability_flags(self):
        rec = self.classify({"displayCode": "NP-36006-5", "mappings": [], "aliases": [],
                             "consumerSummary": "Possible trophy data corruption",
                             "technicalSummary": "SCE_NP_ERROR_TROPHY",
                             "troubleshooting": [{"text": "Restore licenses.", "risk": "normal"}],
                             "topics": []})
        self.assertEqual(sorted(rec["descriptionFlags"]),
                         sorted(["hasDescription", "hasTechnicalExplanation", "hasTroubleshooting", "hasBothExplanations"]))
        self.assertIn("Restore licenses", rec["methods"])

    def test_dates_are_genuine_only(self):
        legacy_rec = self.classify({"displayCode": "CE-34878-0", "mappings": [], "aliases": [],
                                    "troubleshooting": [], "topics": []}, legacy_codes={"CE-34878-0"})
        self.assertIsNone(legacy_rec["addedOn"])
        self.assertIsNone(legacy_rec["updatedOn"])
        new_rec = self.classify({"displayCode": "WC-40360-3", "mappings": [], "aliases": [],
                                 "troubleshooting": [], "topics": []}, legacy_codes=set())
        self.assertEqual(new_rec["addedOn"], pdb.MIGRATION_DATE)

    def test_updated_on_only_on_real_change(self):
        rec = {"displayCode": "CE-30001-4", "consumerSummary": "Operation not permitted",
               "mappings": [], "aliases": [], "troubleshooting": [], "notes": [], "sourceIds": ["x"]}
        before = pdb.content_fingerprint(rec)
        after = dict(rec, consumerSummary="Operation not permitted (retested)")
        self.assertNotEqual(before, pdb.content_fingerprint(after))
        # derived classification does not count as content change
        classified = dict(rec)
        pdb.classify_record(classified, set(), "2026-12-10")
        self.assertEqual(before, pdb.content_fingerprint(classified))


class TestBuildIntegrity(unittest.TestCase):
    """build.py validation must catch removals, not just spot codes."""

    def rec(self, code, **kw):
        base = {"displayCode": code, "mappings": [], "aliases": [], "consumerSummary": None,
                "technicalSummary": None, "troubleshooting": [], "sourceIds": ["x"],
                "types": [], "symptoms": [], "components": [], "methods": [], "risks": [],
                "techFlags": [], "descriptionFlags": [], "topics": []}
        base.update(kw)
        return base

    def test_validate_catches_removed_codes(self):
        import build as bld
        staged = {"errors": [self.rec("CE-34878-0")]}
        previous = {"errors": [self.rec("CE-34878-0"), self.rec("CD-30774-1")]}
        problems = bld.validate(staged, previous)
        self.assertTrue(any("removed codes" in p for p in problems))

    def test_validate_catches_lost_fields(self):
        import build as bld
        staged = {"errors": [self.rec("CE-34878-0",
                                      mappings=[{"macro": "M", "hex": "0x1"}],
                                      aliases=["A"], consumerSummary="desc",
                                      troubleshooting=[{"text": "step"}])]}
        previous = {"errors": [self.rec("CE-34878-0",
                                        mappings=[{"macro": "M", "hex": "0x1"}, {"macro": "M2", "hex": None}],
                                        aliases=["A", "B"], consumerSummary="desc",
                                        troubleshooting=[{"text": "step"}, {"text": "step 2"}])]}
        problems = bld.validate(staged, previous)
        joined = " | ".join(problems)
        self.assertIn("lost mappings", joined)
        self.assertIn("lost aliases", joined)
        self.assertIn("lost steps", joined)

    def test_validate_accepts_identical_inputs(self):
        import build as bld
        errors = [self.rec(c) for c in bld.SPOT_CODES]
        db = {"errors": errors}
        self.assertEqual(bld.validate(db, db), [])

    def test_missing_seed_is_hard_error(self):
        """A rebuild must never silently ignore a required input."""
        import build as bld
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            csvp = write_csv(tmp, LEGACY_HEADER + '"CE-34878-0","SCE_APP","Crash."\n')
            out = tmp / "out"
            cmd = [sys.executable, str(TOOLS / "prepare_db.py"), str(csvp), "--out", str(out),
                   "--seed", str(tmp / "absent-seed.json")]
            r = subprocess_run(cmd)
            self.assertEqual(r.returncode, 2)
            self.assertFalse((out / "errors.json").exists())

    def test_explicit_no_seed_is_allowed(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            csvp = write_csv(tmp, LEGACY_HEADER + '"CE-34878-0","SCE_APP","Crash."\n')
            out = tmp / "out"
            cmd = [sys.executable, str(TOOLS / "prepare_db.py"), str(csvp), "--out", str(out),
                   "--no-seed"]
            r = subprocess_run(cmd)
            self.assertEqual(r.returncode, 0)
            self.assertTrue((out / "errors.json").exists())


def subprocess_run(cmd):
    import subprocess
    return subprocess.run(cmd, capture_output=True, text=True)


if __name__ == "__main__":
    unittest.main()
