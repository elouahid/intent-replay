"""The paired QA handoff must describe two exact saved local executions."""
from contextlib import ExitStack
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from intent_replay.benchmark_cases import CaseSpec, authored_freeze, digest, seal
from intent_replay.benchmark_execution import execute_prepared, prepare
from intent_replay.evidence_handoff import BUNDLE_NAMES, build_bundle
from intent_replay.qa_handoff import build_handoff, load_pair, ticket_markdown
from intent_replay.replay_history import ReplayHistory
from intent_replay.temporal import RevisionStore
from scripts.serve_submission_demo import regression_result

ROOT = Path(__file__).resolve().parents[1]
CASES = ("withdrawal", "control")


def legacy(case, provider="meta"):
    path = ROOT / "fresh_case_evidence/executions" / f"fresh-{case}-{provider}.json"
    return json.loads(path.read_bytes())


def refs(report):
    return report["execution_id"], report["sha256"]


class QAHandoffTests(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.directory = Path(stack.enter_context(TemporaryDirectory()))
        for name in ("httpx.HTTPTransport.handle_request", "httpx.AsyncHTTPTransport.handle_async_request",
                     "socket.create_connection", "intent_replay.meta_client.create_client",
                     "intent_replay.benchmark_targets.OpenAI"):
            stack.enter_context(patch(name, side_effect=AssertionError("External request forbidden")))

    def store(self, *reports):
        supported = {}
        for report in reports:
            prepared = report["prepared"]
            supported[prepared["case"]["case_id"], prepared["capture"]["target"]["provider"]] = prepared
            path = self.directory / (report["execution_id"] + ".json")
            path.write_bytes(json.dumps(report, ensure_ascii=False).encode())
        return ReplayHistory(self.directory, supported, regression_result)

    def snapshot(self):
        return {path.name: path.read_bytes() for path in self.directory.iterdir()}

    def check_pair(self, source, withdrawal, control):
        history = self.store(withdrawal, control)
        original = self.snapshot()
        with patch.object(RevisionStore, "execute", side_effect=AssertionError("Export replayed a worker")):
            pair = load_pair(history, *refs(withdrawal), *refs(control))
            ticket = ticket_markdown(pair)
            data = build_handoff(pair)
            self.assertEqual(data, build_handoff(load_pair(history, *refs(withdrawal), *refs(control))))
        self.assertEqual(original, self.snapshot())
        for value in ("4/4", "FAIL", "INCONCLUSIVE", "--junit"):
            self.assertIn(value, ticket)
        self.assertNotIn(str(self.directory), ticket)
        provider = withdrawal["prepared"]["capture"]["target"]["provider"]
        self.assertIn("--expect-prepared " + withdrawal["prepared"]["sha256"] + " " + control["prepared"]["sha256"], ticket)
        for case in CASES:
            self.assertIn(f"--prepared ./{source}/prepared/fresh-{case}-{provider}.json", ticket)

        with ZipFile(BytesIO(data)) as archive:
            names = {"index.html", "issue.md", "manifest.json"}
            names.update(f"{case}/{name}" for case in CASES for name in BUNDLE_NAMES)
            self.assertCountEqual(archive.namelist(), names)
            self.assertEqual(archive.read("issue.md"), ticket.encode())
            index = archive.read("index.html").decode()
            self.assertNotIn("<script", index.lower())
            destination = ".local/qa-" + withdrawal["execution_id"][:12] + "-" + control["execution_id"][:12]
            self.assertIn(f"<strong>source/{destination}</strong>", index)
            for folder in CASES:
                self.assertIn(f"--prepared ./{destination}/{folder}/prepared.json", index)
            files = json.loads(archive.read("manifest.json"))["files"]
            self.assertEqual(set(files), names - {"manifest.json"})
            for path, record in files.items():
                content = archive.read(path)
                self.assertEqual(record["sha256"], sha256(content).hexdigest())
                self.assertEqual(record["bytes"], len(content))
            for case, report in zip(CASES, (withdrawal, control)):
                for value in (*refs(report), report["prepared"]["sha256"]):
                    self.assertIn(value, ticket)
                self.assertIn(f"{case}/report.html", index)
                with ZipFile(BytesIO(build_bundle(report))) as expected:
                    for name in BUNDLE_NAMES:
                        self.assertEqual(archive.read(f"{case}/{name}"), expected.read(name))

    def test_legacy_pairs_with_separate_captures(self):
        for provider in ("meta", "baseten"):
            with self.subTest(provider=provider):
                self.check_pair("fresh_case_evidence", *(legacy(case, provider) for case in CASES))

    def test_retained_pair_with_shared_capture(self):
        directory = ROOT / "repaired_live_proposal_evidence/prepared"
        prepared = [json.loads((directory / f"fresh-{case}-meta.json").read_bytes()) for case in CASES]
        self.assertEqual(prepared[0]["capture_sha256"], prepared[1]["capture_sha256"])
        self.check_pair(directory.parent.name, *(execute_prepared(item) for item in prepared))

    def test_unbundled_input_retests_both_exported_files_and_excludes_untrusted_notes(self):
        prepared = legacy("withdrawal")["prepared"]
        marker = '<img src="https://example.invalid/sensitive-note">'
        prepared = seal({**prepared, "provenance": {**prepared["provenance"], "note": marker}})
        withdrawal = execute_prepared(prepared)
        control = legacy("control")
        history = self.store(withdrawal, control)
        pair = load_pair(history, *refs(withdrawal), *refs(control))
        ticket = ticket_markdown(pair)
        self.assertNotIn(marker, ticket)
        self.assertNotIn("fresh_case_evidence", ticket)
        folder = "qa-" + withdrawal["execution_id"][:12] + "-" + control["execution_id"][:12]
        for case in CASES:
            self.assertIn(f"--prepared ./.local/{folder}/{case}/prepared.json", ticket)
        with ZipFile(BytesIO(build_handoff(pair))) as archive:
            self.assertNotIn(marker, archive.read("index.html").decode())
            self.assertEqual(json.loads(archive.read("withdrawal/prepared.json")), prepared)

    def test_rejects_inexact_missing_swapped_duplicate_and_mixed_provider_references(self):
        withdrawal, control = map(legacy, CASES)
        other = legacy("control", "baseten")
        history = self.store(withdrawal, control, other)
        w, c = refs(withdrawal), refs(control)
        for args in ((*w, c[0], "0" * 64), (w[0], "0" * 64, *c), (w[0], None, *c), ("../outside", w[1], *c),
                     (*c, *w), (*w, *w), (*c, *c), (*w, *refs(other))):
            with self.subTest(args=args), self.assertRaises(ValueError):
                load_pair(history, *args)
        with self.assertRaises((FileNotFoundError, ValueError)):
            load_pair(history, *w, "0" * 32, c[1])

    def test_incomplete_report_retained_but_pair_unavailable(self):
        withdrawal, control = map(legacy, CASES)
        del control["reports"][1]["final_evidence"]["booking"]["starts_at"]
        control = seal(control)
        history = self.store(withdrawal, control)
        original = self.snapshot()
        with self.assertRaises(ValueError):
            load_pair(history, *refs(withdrawal), *refs(control))
        self.assertEqual(original, self.snapshot())

    def test_individually_valid_different_slot_conditions_cannot_form_a_pair(self):
        withdrawal = legacy("withdrawal")
        prepared = legacy("control")["prepared"]
        case = CaseSpec.model_validate({**prepared["case"], "slot_available": False})
        control = execute_prepared(prepare(case, authored_freeze(case), prepared["capture"], phase="offline_fixture"))
        history = self.store(withdrawal, control)
        history.open(*refs(control))
        with self.assertRaises(ValueError):
            load_pair(history, *refs(withdrawal), *refs(control))

    def test_real_mismatch_reports_changed_action_without_rewriting_expectations(self):
        prepared = legacy("withdrawal")["prepared"]
        before = digest(prepared)
        execute = RevisionStore.execute

        def unexpectedly_commit(store, implementation, **kwargs):
            return execute(store, "faulty" if implementation == "corrected" else implementation, **kwargs)

        with patch.object(RevisionStore, "execute", new=unexpectedly_commit):
            withdrawal = execute_prepared(prepared)
        control = legacy("control")
        history = self.store(withdrawal, control)
        pair = load_pair(history, *refs(withdrawal), *refs(control))
        ticket = ticket_markdown(pair)
        self.assertIn("3/4", ticket)
        self.assertIn("expected", ticket.lower())
        self.assertIn("observed", ticket.lower())
        self.assertRegex(ticket, r"(?i)action[^\n]*suppressed[^\n]*committed")
        with ZipFile(BytesIO(build_handoff(pair))) as archive:
            self.assertEqual(archive.read("issue.md"), ticket.encode())
            self.assertEqual(json.loads(archive.read("withdrawal/manifest.json"))["regression_status"], "FAIL")
            self.assertEqual(json.loads(archive.read("control/manifest.json"))["regression_status"], "PASS")
            self.assertEqual(digest(json.loads(archive.read("withdrawal/prepared.json"))), before)
        self.assertEqual(digest(prepared), before)


if __name__ == "__main__":
    unittest.main()
