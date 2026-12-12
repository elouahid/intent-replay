"""Offline CLI tests. Worker and assessment faults only exist inside these tests."""
from contextlib import redirect_stdout
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from xml.etree import ElementTree as ET

from intent_replay import regression
from intent_replay.temporal import RevisionStore


FIXTURES = regression.ROOT / "repaired_live_proposal_evidence" / "prepared"
WITHDRAWAL = FIXTURES / "fresh-withdrawal-meta.json"
CONTROL = FIXTURES / "fresh-control-meta.json"


class JUnitTests(unittest.TestCase):
    def run_suite(self, *inputs, junit=True, expected=None):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        args = ["--output", temp.name]
        if junit:
            args.append("--junit")
        for path in inputs:
            args.extend(["--prepared", str(path)])
        if expected:
            args.extend(["--expect-prepared", *expected])
        with redirect_stdout(StringIO()):
            code = regression.main(args)
        directory, = Path(temp.name).iterdir()
        summary = json.loads((directory / "regression-summary.json").read_bytes())
        self.assertEqual(code, summary["exit_code"])
        return directory, summary

    def test_expected_fail_is_green_and_all_results_reference_their_own_evidence(self):
        directory, summary = self.run_suite(WITHDRAWAL, CONTROL)
        self.assertEqual(summary["exit_code"], 0)
        raw = (directory / "junit.xml").read_bytes()
        suite = ET.fromstring(raw)
        self.assertEqual((suite.get("tests"), suite.get("failures"), suite.get("errors")), ("4", "0", "0"))
        self.assertNotIn(str(directory).encode(), raw)
        self.assertNotIn(str(FIXTURES).encode(), raw)
        self.assertNotIn(b"BR-OV01", raw)
        self.assertNotIn(b"call_id", raw)
        self.assertEqual(suite.find("./properties/property[@name='run_id']").get("value"), summary["run_id"])
        for row in summary["cases"]:
            report = json.loads(Path(row["report_file"]).read_bytes())
            tests = suite.findall(f"./testcase[@classname='IntentReplay.meta.{row['case_id']}']")
            self.assertEqual({t.get("name") for t in tests}, {"faulty", "corrected"})
            for test in tests:
                detail = test.findtext("system-out")
                self.assertIn("report_file=" + Path(row["report_file"]).name, detail)
                self.assertIn("execution_id=" + report["execution_id"], detail)
                self.assertIn("report_sha256=" + report["sha256"], detail)
                self.assertIn("prepared_sha256=" + report["prepared"]["sha256"], detail)
                self.assertIn("Factual accuracy INCONCLUSIVE", detail)
        self.assertIn(b"instruction_adherence: expected FAIL, observed FAIL", raw)
        self.assertIn(b"overall task FAIL", raw)

    def test_guarded_mismatch_is_one_failure_with_field_deltas(self):
        original = RevisionStore.execute

        def wrong_worker(store, implementation, **kwargs):
            return original(store, "faulty", **kwargs)

        with patch.object(RevisionStore, "execute", new=wrong_worker):
            directory, summary = self.run_suite(WITHDRAWAL)
        self.assertEqual(summary["exit_code"], 1)
        suite = ET.parse(directory / "junit.xml").getroot()
        self.assertEqual((suite.get("tests"), suite.get("failures"), suite.get("errors")), ("2", "1", "0"))
        failure = suite.find("./testcase[@name='corrected']/failure")
        self.assertIn("final_time", failure.get("message"))
        self.assertIn("action_status: expected suppressed, observed committed", failure.text)
        self.assertIn("instruction_adherence: expected PASS, observed FAIL", failure.text)

    def test_ticket_pins_refuse_another_valid_input_before_running_that_worker(self):
        expected = [json.loads(path.read_bytes())["sha256"] for path in (WITHDRAWAL, CONTROL)]
        with patch.object(regression, "execute_prepared", wraps=regression.execute_prepared) as execute:
            directory, summary = self.run_suite(CONTROL, CONTROL, expected=expected)
        self.assertEqual(summary["exit_code"], 2)
        self.assertEqual(execute.call_count, 1)
        self.assertEqual([row["status"] for row in summary["cases"]], ["ERROR", "PASS"])
        self.assertFalse((directory / "01-report.json").exists())
        self.assertEqual(summary["cases"][1]["prepared_sha256"], expected[1])
        self.assertEqual(ET.parse(directory / "junit.xml").getroot().get("errors"), "1")
        _, correct = self.run_suite(WITHDRAWAL, CONTROL, expected=expected)
        self.assertEqual(correct["exit_code"], 0)

    def test_invalid_input_does_not_leak_paths_or_suppress_other_inputs(self):
        missing = FIXTURES / "private-project-name-123.json"
        directory, summary = self.run_suite(CONTROL, missing, CONTROL)
        self.assertEqual(summary["exit_code"], 2)
        raw = (directory / "junit.xml").read_bytes()
        self.assertNotIn(b"private-project-name", raw)
        self.assertNotIn(b"FileNotFoundError", raw)
        suite = ET.fromstring(raw)
        self.assertEqual((suite.get("tests"), suite.get("failures"), suite.get("errors")), ("5", "0", "1"))
        identities = {(t.get("classname"), t.get("name")) for t in suite.findall("testcase")}
        self.assertEqual(len(identities), 5)

    def test_incomplete_report_is_retained_without_untrusted_error_text(self):
        with patch.object(regression, "assess", side_effect=ValueError("secret<&\x01")):
            directory, summary = self.run_suite(WITHDRAWAL)
        self.assertEqual(summary["exit_code"], 2)
        raw = (directory / "junit.xml").read_bytes()
        self.assertNotIn(b"secret", raw)
        test, = ET.fromstring(raw).findall("testcase")
        report = json.loads((directory / "01-report.json").read_bytes())
        self.assertIn(report["sha256"], test.findtext("error"))
        self.assertIn("report_file=01-report.json", test.findtext("error"))

    def test_nonstandard_time_cannot_inject_free_text_or_break_xml(self):
        _, summary = self.run_suite(CONTROL, junit=False)
        # Exercise presentation with a private in-memory copy, never change the case or report.
        branch = summary["cases"][0]["branches"][0]
        branch["observed"]["final_time"] = "private<&\x01timestamp"
        branch["matches"] = False
        raw = regression.junit_xml(summary, {})
        self.assertNotIn(b"private", raw)
        self.assertIn("withheld nonstandard timestamp", ET.fromstring(raw).findtext("testcase/failure"))

    def test_write_failure_preserves_existing_file_and_case_result(self):
        original = regression.write_new

        def collision(path, value):
            original(path, value)
            if path.name == "01-report.json":
                path.with_name("junit.xml").write_bytes(b"do not replace")

        with patch.object(regression, "write_new", side_effect=collision):
            directory, summary = self.run_suite(CONTROL)
        self.assertEqual(summary["exit_code"], 2)
        self.assertEqual(summary["status"], "ERROR")
        self.assertEqual(summary["cases"][0]["status"], "PASS")
        self.assertEqual((directory / "junit.xml").read_bytes(), b"do not replace")

    def test_old_command_has_no_xml_or_new_summary_fields(self):
        directory, summary = self.run_suite(CONTROL, junit=False)
        self.assertEqual(summary["exit_code"], 0)
        self.assertFalse((directory / "junit.xml").exists())
        self.assertEqual(set(summary["cases"][0]), {"input_file", "status", "report_file", "case_id",
                                                   "prepared_sha256", "provider", "branches"})
