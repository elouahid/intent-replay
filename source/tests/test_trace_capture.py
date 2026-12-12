"""Offline capture API tests. Only the public ticket examples and a fake runner are used."""

from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
import json
from pathlib import Path
import tempfile
from threading import Barrier
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from fastapi.testclient import TestClient

from intent_replay.trace_capture import create_app


ORIGIN = "http://127.0.0.1:8063"
API = "/api/captures"
KEY = "offline-capture-key"
EXAMPLES = Path(__file__).resolve().parents[1] / "intent_replay/static/trace-examples"


def link(record):
    return f"{API}/{record['id']}/{record['seal']}"


def retest(record):
    return {"baseline": record["id"], "seal": record["seal"]}


class TraceCaptureTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.calls = []
        for target in ("httpx.HTTPTransport.handle_request", "httpx.AsyncHTTPTransport.handle_async_request"):
            blocker = patch(target, side_effect=AssertionError("External requests forbidden"))
            blocker.start()
            self.addCleanup(blocker.stop)

    def client(self, key=KEY, runner=None, limit=2):
        app = create_app(self.root, key, max_runs=limit, runner=runner or self.run_offline)
        client = TestClient(app, base_url=ORIGIN)
        self.addCleanup(client.close)
        return client

    def run_offline(self, folder, phase, api_key):
        self.calls.append(phase)
        self.assertEqual(api_key, KEY)
        example, status = ("before", "open") if phase == "baseline" else ("after", "closed")
        history = json.loads((EXAMPLES / f"ticket-{example}.json").read_bytes())
        (folder / "ticket.sqlite").write_bytes(b"offline test database " + status.encode())
        return dict(state="finished", history=history, persisted=status, error="",
                    final=history[-1]["content"][0]["text"], requests=[])

    def index(self, client):
        response = client.get(API)
        self.assertEqual(response.status_code, 200)
        self.assertNotIn(KEY, response.text)
        return response.json()

    def post(self, client, payload=None, *, nonce=None, origin=ORIGIN):
        if nonce is None:
            nonce = self.index(client)["nonce"]
        headers = {"Origin": origin, "X-Capture-Nonce": nonce}
        response = client.post(API, headers=headers, json={} if payload is None else payload)
        self.assertNotIn(KEY, response.text)
        return response

    def capture(self, client, payload=None):
        response = self.post(client, payload)
        self.assertTrue(response.is_success, response.text)
        return response.json()

    def denied(self, response):
        self.assertTrue(response.is_client_error, response.status_code)

    def test_saved_pair_and_download_reopen_without_credentials_or_execution(self):
        client = self.client()
        self.assertTrue(self.index(client)["ready"])
        first = self.capture(client)
        second = self.capture(client, retest(first))
        self.assertNotEqual(first["id"], second["id"])
        self.assertEqual(self.index(client)["remaining"], 0)
        self.denied(self.post(client))
        reader = self.client(key="")
        listing = self.index(reader)
        self.assertFalse(listing["ready"])
        self.assertCountEqual([r["id"] for r in listing["records"]], [first["id"], second["id"]])
        self.denied(self.post(reader))
        files = {"checks.json": (self.root / first["id"] / "checks.json").read_bytes()}
        expected_ids = []
        for record, phase, status in ((first, "baseline", "open"), (second, "retest", "closed")):
            response = reader.get(link(record))
            self.assertEqual(response.status_code, 200)
            self.assertNotIn(KEY, response.text)
            saved = response.json()
            self.assertEqual(saved["checks"].encode(), files["checks.json"])
            expected_ids.append(record["id"])
            self.assertEqual([r["id"] for r in saved["runs"]], expected_ids)
            run = saved["runs"][-1]
            self.assertEqual((run["phase"], run["persisted"], run["state"]), (phase, status, "finished"))
            self.assertEqual(run["final"], f"The ticket readback reports {status}.")
            files[phase + ".json"] = (self.root / record["id"] / "history.json").read_bytes()
            self.assertEqual(run["history"].encode(), files[phase + ".json"])
            metadata = reader.get(link(record) + "?metadata=true").json()
            self.assertTrue(all("history" not in row for row in metadata["runs"]))
            self.assertEqual(reader.get(link(record) + "/history.json").content, files[phase + ".json"])
            archive = reader.get(link(record) + "/files")
            self.assertEqual(archive.status_code, 200)
            with ZipFile(BytesIO(archive.content)) as zipped:
                self.assertCountEqual(zipped.namelist(), files)
                for name, data in files.items():
                    self.assertEqual(zipped.read(name), data)
        self.assertEqual(self.calls, ["baseline", "retest"])

    def test_only_same_origin_single_use_requests_start_work(self):
        client = self.client()
        self.denied(self.post(client, origin="http://127.0.0.1:8064"))
        self.denied(client.post(API, headers={"Origin": ORIGIN}, json={}))
        self.denied(self.post(client, nonce="wrong"))
        self.denied(self.post(client, {"baseline": "a" * 32, "seal": "b" * 64}))
        self.assertEqual(self.index(client)["remaining"], 2)
        nonce = self.index(client)["nonce"]
        self.assertTrue(self.post(client, nonce=nonce).is_success)
        self.denied(self.post(client, nonce=nonce))
        self.assertEqual(self.calls, ["baseline"])
        self.assertEqual(self.index(client)["remaining"], 1)

    def test_concurrent_submit_spends_once(self):
        client = self.client()
        nonce = self.index(client)["nonce"]
        start = Barrier(2, timeout=5)

        def submit():
            start.wait()
            return self.post(client, nonce=nonce)

        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = [pool.submit(submit) for _ in range(2)]
            results = [job.result(timeout=10) for job in responses]
        self.assertEqual(sum(r.is_success for r in results), 1)
        self.assertEqual(sum(r.is_client_error for r in results), 1)
        self.assertEqual(self.calls, ["baseline"])
        self.assertEqual(self.index(client)["remaining"], 1)

    def test_changed_evidence_cannot_be_served_or_used_as_a_baseline(self):
        client = self.client()
        record = self.capture(client)
        wrong = retest(record)
        wrong["seal"] = ("0" if wrong["seal"][0] != "0" else "1") + wrong["seal"][1:]
        self.denied(self.post(client, wrong))
        for name in ("history.json", "checks.json", "receipt.json", "ticket.sqlite"):
            with self.subTest(name=name):
                path = self.root / record["id"] / name
                original = path.read_bytes()
                path.write_bytes(original + b" ")
                try:
                    self.denied(client.get(link(record)))
                    self.denied(client.get(link(record) + "/files"))
                    self.denied(self.post(client, retest(record)))
                finally:
                    path.write_bytes(original)
        self.assertEqual(self.calls, ["baseline"])
        self.assertEqual(self.index(client)["remaining"], 1)

    def test_new_checks_do_not_change_the_saved_baseline_or_allow_an_unmatched_retest(self):
        record = self.capture(self.client())
        original = (self.root / record["id"] / "checks.json").read_bytes()
        updated = json.loads(original)
        updated["checks"].pop()
        new_plan = self.root / "updated.json"
        new_plan.write_text(json.dumps(updated), encoding="utf-8")
        with patch("intent_replay.trace_capture.CHECKS", new_plan):
            client = self.client()
        self.denied(self.post(client, retest(record)))
        self.assertEqual(client.get(link(record)).json()["checks"].encode(), original)
        self.assertEqual(self.index(client)["remaining"], 2)
        self.assertEqual(self.calls, ["baseline"])

    def test_unfinished_attempt_is_saved_but_cannot_be_retested_or_exported(self):
        def offline_failure(folder, phase, api_key):
            self.calls.append(phase)
            return dict(state="incomplete", history=[], final="", persisted="", requests=[],
                        error="The test provider was unavailable.")

        client = self.client(runner=offline_failure)
        record = self.capture(client)
        self.assertEqual(record["state"], "incomplete")
        self.assertEqual(self.index(client)["records"][0]["state"], "incomplete")
        self.assertEqual(client.get(link(record) + "/files").status_code, 409)
        self.assertEqual(client.get(link(record) + "/history.json").status_code, 409)
        self.denied(self.post(client, retest(record)))
        self.assertEqual(self.calls, ["baseline"])
        self.assertEqual(self.index(client)["remaining"], 1)

    def test_private_runner_errors_and_unsafe_history_are_withheld_and_count_toward_limit(self):
        def broken(folder, phase, api_key):
            if not self.calls:
                self.calls.append(phase)
                raise RuntimeError(f"private failure {api_key}")
            result = self.run_offline(folder, phase, api_key)
            result["history"].append({"type": "reasoning", "encrypted_content": "opaque-private-content"})
            return result

        client = self.client(runner=broken)
        for _ in range(2):
            record = self.capture(client)
            self.assertEqual(record["state"], "incomplete")
            item = client.get(link(record)).json()["runs"][0]
            self.assertEqual(json.loads(item["history"]), [])
            self.assertNotIn("private failure", item["error"])
        self.assertEqual(self.index(client)["remaining"], 0)
        self.denied(self.post(client))
        self.assertEqual(self.calls, ["baseline", "baseline"])
        for path in self.root.glob("*/*.json"):
            self.assertNotIn(KEY.encode(), path.read_bytes())
            self.assertNotIn(b"opaque-private-content", path.read_bytes())


if __name__ == "__main__":
    unittest.main()
