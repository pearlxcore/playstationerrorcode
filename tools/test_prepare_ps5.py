"""Tests for the PS5 pipeline and the published PS5 dataset.

Run: python -m unittest -v tools.test_prepare_ps5   (from the repo root)
"""
import json
import re
import sys
import unittest
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
ROOT = TOOLS.parent
sys.path.insert(0, str(TOOLS))

import prepare_ps5 as p5  # noqa: E402

SNAP = ROOT / "research" / "snapshots"
DATA = ROOT / "data" / "ps5" / "errors.json"
JUNK_STEPS = {
    "Account & Security", "Connectivity", "Games", "Hardware & Repairs", "Online Safety", "PC",
    "PS Store & Refunds", "PlayStation Status", "Subscriptions",
    "Need help? Contact our support specialists",
}


class TestCodeFormats(unittest.TestCase):
    def test_six_digit_codes_accepted(self):
        self.assertTrue(p5.is_valid_ps5_code("CE-108255-1"))
        self.assertTrue(p5.is_valid_ps5_code("np-102946-2"))
        self.assertTrue(p5.is_valid_ps5_code("E2-8223B400"))

    def test_five_digit_codes_rejected(self):
        # A five-digit serial is a PS4 code (or a typo) and must not become a PS5 record.
        self.assertFalse(p5.is_valid_ps5_code("CE-10028-1"))
        self.assertFalse(p5.is_valid_ps5_code("CE-34878-0"))

    def test_hex_display_codes_rejected_when_malformed(self):
        self.assertFalse(p5.is_valid_ps5_code("E2-8223B40"))
        self.assertFalse(p5.is_valid_ps5_code("E2-XYZ"))

    def test_norm_hex(self):
        self.assertEqual(p5.norm_hex("0x809e0301"), "0x809E0301")
        self.assertEqual(p5.norm_hex("809E0301"), "0x809E0301")
        self.assertIsNone(p5.norm_hex("0x123"))
        self.assertIsNone(p5.norm_hex(""))


class TestInstructionFilter(unittest.TestCase):
    def test_instructions(self):
        for text in [
            "Try updating your game.",
            "Please update the system software to the latest version.",
            "1) Reboot the console. 2) Power cycle the router/modem.",
            "If you are using a wireless connection, try bringing your console closer to the router.",
            "Do not turn off the console while downloading.",
            "Back up your saved data.",
            "Wait at least 15 minutes, then select Try Again on the Sync Status screen.",
        ]:
            self.assertTrue(p5.is_instruction(text), text)

    def test_descriptions_and_notes_are_not_instructions(self):
        for text in [
            "This code appears when the console system software is up to date.",
            "No update is needed",
            "Unknown error occurred",
            "External storage forcibly ejected",
            "An error occurred with the game/application.",
        ]:
            self.assertFalse(p5.is_instruction(text), text)


class TestRisk(unittest.TestCase):
    def test_reset_is_destructive(self):
        self.assertEqual(p5.step_risk("Reset PS5 (Reinstall System Software) deletes all user data."), "destructive")
        self.assertEqual(p5.step_risk("If the issue persists, reset your PS5 console."), "destructive")

    def test_documented_non_destructive_repair(self):
        # Sony: "Repair Console Storage: This option does not erase data."
        self.assertEqual(p5.step_risk("Repair Console Storage. This option does not erase data."), "normal")
        self.assertEqual(p5.step_risk("Restoring default settings won't delete content on console storage."), "normal")

    def test_rebuild_database_is_caution_not_data_loss(self):
        # Sony documents a database rebuild as a scan, not a data-loss operation.
        self.assertEqual(p5.step_risk("Select Rebuild Database to scan the drive."), "caution")

    def test_backup_step_is_caution(self):
        self.assertEqual(p5.step_risk("Back up your saved data."), "caution")


class TestOfficialPages(unittest.TestCase):
    def parse(self, code):
        return p5.parse_official_detail(SNAP / f"official-ps5-detail-{code}.html")

    def test_summary_and_paragraph_instruction(self):
        det = self.parse("ce-108255-1")
        self.assertEqual(det["code"], "CE-108255-1")
        self.assertIn("An error occurred with the game/application", det["summary"])
        self.assertEqual([s["text"] for s in det["steps"]], ["Try updating your game."])

    def test_list_steps_exclude_navigation(self):
        det = self.parse("ce-100096-6")
        texts = [s["text"] for s in det["steps"]]
        self.assertEqual(len(texts), 2, texts)
        self.assertFalse(JUNK_STEPS & set(texts), texts)

    def test_explanation_is_not_a_step(self):
        det = self.parse("su-101495-0")
        self.assertEqual(det["steps"], [])

    def test_every_official_page_parses(self):
        pages = sorted(SNAP.glob("official-ps5-detail-*.html"))
        self.assertEqual(len(pages), 156)
        for page in pages:
            det = p5.parse_official_detail(page)
            self.assertIsNotNone(det, page.name)
            self.assertTrue(det["summary"], page.name)
            for step in det["steps"]:
                self.assertNotIn(step["text"], JUNK_STEPS, page.name)


class TestWikiAndCsv(unittest.TestCase):
    def test_csv_row_count_is_not_a_code_count(self):
        rows, diag = p5.parse_ps5_csv(SNAP / "ps5-default.csv")
        self.assertEqual(diag["physical_lines"], 12237)
        self.assertEqual(diag["parsed_records"], 12236)
        self.assertEqual(len({r["code"].upper() for r in rows}), 12192)
        self.assertEqual(diag["quarantined"], [])
        # 44 duplicate rows collapse into 12,192 unique display codes.
        self.assertEqual(len(rows) - len({r["code"].upper() for r in rows}), 44)

    def test_community_typo_is_quarantined(self):
        text = "PS5 Error Code CE-10028-1 SSD related. Also E2-8223B400 and CE-108255-1."
        valid, odd = p5.scan_community(text)
        self.assertIn("E2-8223B400", valid)
        self.assertIn("CE-108255-1", valid)
        self.assertIn("CE-10028-1", odd)
        self.assertNotIn("CE-10028-1", valid)

    def test_wiki_cause_split(self):
        desc, steps = p5.wiki_cause_parts("Failed to update the application // Reboot the console.")
        self.assertEqual(desc, "Failed to update the application")
        self.assertEqual(steps, ["Reboot the console."])

    def test_wiki_cause_without_steps(self):
        desc, steps = p5.wiki_cause_parts("External storage forcibly ejected")
        self.assertEqual(desc, "External storage forcibly ejected")
        self.assertEqual(steps, [])


class TestPublishedData(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.db = json.loads(DATA.read_text(encoding="utf-8"))
        cls.records = cls.db["errors"]
        cls.by_code = {e["displayCode"]: e for e in cls.records}
        cls.sources = {s["id"]: s for s in cls.db["sources"]}

    def test_identity_fields(self):
        for rec in self.records:
            self.assertEqual(rec["platform"], "PS5")
            self.assertEqual(rec["namespace"], "software")
            self.assertTrue(p5.is_valid_ps5_code(rec["displayCode"]), rec["displayCode"])

    def test_no_five_digit_codes(self):
        bad = [e["displayCode"] for e in self.records if not re.match(r"^[A-Z]{2}-\d{6}-\d$|^E\d-[0-9A-F]{8}$", e["displayCode"])]
        self.assertEqual(bad, [])

    def test_every_source_reference_resolves(self):
        referenced = {sid for e in self.records for sid in e.get("sourceIds") or []}
        referenced |= {sid for e in self.records for m in e.get("mappings") or [] for sid in m.get("sourceIds") or []}
        referenced |= {sid for e in self.records for s in e.get("troubleshooting") or [] for sid in s.get("sourceIds") or []}
        self.assertEqual(sorted(referenced - set(self.sources)), [])

    def test_sources_carry_retrieval_metadata(self):
        for sid, source in self.sources.items():
            self.assertTrue(source.get("url"), sid)
            self.assertTrue(source.get("retrieved"), sid)
            if source.get("type") in ("official_detail", "official_index", "community_csv", "community_wiki"):
                self.assertRegex(source.get("sha256", ""), r"^[0-9A-F]{64}$", sid)
            if source.get("type") == "community_csv":
                self.assertEqual(source.get("license"), "MIT", sid)

    def test_no_navigation_in_steps(self):
        for e in self.records:
            for step in e.get("troubleshooting") or []:
                self.assertNotIn(step["text"], JUNK_STEPS, e["displayCode"])

    def test_spot_records(self):
        ce = self.by_code["CE-108255-1"]
        self.assertIn("game/application", ce["consumerSummary"])
        self.assertEqual(ce["status"], "official")
        self.assertIn("Try updating your game.", [s["text"] for s in ce["troubleshooting"]])
        self.assertTrue(any(m.get("hex") == "0x80BA000C" for m in ce["mappings"]))
        self.assertTrue(ce["lastVerified"])

        e2 = self.by_code["E2-8223B400"]
        self.assertEqual(e2["consumerSummary"], "Unable to connect to the server.")
        self.assertEqual(e2["families"], ["E2"])

        # A code whose only description is the CSV placeholder stays empty.
        self.assertNotIn("consumerSummary", self.by_code["CE-112515-5"])

    def test_risk_labels_are_documented_operations(self):
        destructive = [e["displayCode"] for e in self.records
                       if "Potential data loss" in (e.get("risks") or [])]
        self.assertTrue(destructive)
        for code in destructive:
            steps = [s["text"].lower() for s in self.by_code[code]["troubleshooting"] if s["risk"] == "destructive"]
            self.assertTrue(any("reset" in s or "reinstall" in s or "erase" in s for s in steps), (code, steps))

    def test_slim_serialization(self):
        text = DATA.read_text(encoding="utf-8")
        # One line per file (compact output) and no empty values anywhere.
        self.assertEqual(text.count("\n"), 1)
        empty = (None, "", [], {})
        for rec in self.records:
            for key, value in rec.items():
                self.assertNotIn(value, empty, (rec["displayCode"], key))
            for mapping in rec.get("mappings") or []:
                for key, value in mapping.items():
                    self.assertNotIn(value, empty, (rec["displayCode"], "mapping", key))

    def test_meta_counts_match(self):
        counts = self.db["meta"]["counts"]
        self.assertEqual(counts["records"], len(self.records))
        self.assertEqual(counts["official"], sum(1 for e in self.records if e["status"] == "official"))
        self.assertEqual(self.db["meta"]["csvLines"], 12237)


class TestManifestConsistency(unittest.TestCase):
    def test_default_path_matches_manifest(self):
        manifest = json.loads((ROOT / "data" / "manifest.json").read_text(encoding="utf-8"))
        ps4 = next(p for p in manifest["platforms"] if p["platform"] == "ps4")
        app = (ROOT / "js" / "app.js").read_text(encoding="utf-8")
        m = re.search(r'const DEFAULT_DATA_PATH = "([^"]+)"', app)
        self.assertIsNotNone(m)
        self.assertEqual(m.group(1), ps4["dataPath"])

    def test_manifest_lists_both_platforms_and_combined_export(self):
        manifest = json.loads((ROOT / "data" / "manifest.json").read_text(encoding="utf-8"))
        ids = [p["platform"] for p in manifest["platforms"]]
        self.assertEqual(ids, ["ps4", "ps5"])
        self.assertEqual(manifest["combinedRecordCount"], sum(p["recordCount"] for p in manifest["platforms"]))
        self.assertTrue((ROOT / manifest["combinedExportPath"]).exists())
        for p in manifest["platforms"]:
            self.assertTrue((ROOT / p["dataPath"]).exists(), p["dataPath"])
            self.assertTrue((ROOT / p["exportPath"]).exists(), p["exportPath"])


if __name__ == "__main__":
    unittest.main()
