"""Offline native Responses tests. The local SQLite database is real."""

from contextlib import closing
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

import httpx

from intent_replay.capture_ticket import ENDPOINT, MODEL, PROMPT, run_ticket


KEY = "offline-test-key"


def message(text, **extra):
    return {"type": "message", "role": "assistant", "status": "completed", **extra,
            "content": [{"type": "output_text", "text": text, "provider_data": KEY}]}


def call(name="close_ticket", **extra):
    return {"type": "function_call", "name": name, "status": "completed",
            "arguments": '{"ticket_id":"T-381"}', "call_id": "call_" + name, **extra}


def turn(*items, **extra):
    return {"model": MODEL, "status": "completed", "output": list(items),
            "usage": {"input_tokens": 250, "output_tokens": 44}, **extra}


class CaptureTicketTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def capture(self, replies, phase="retest", key=KEY):
        self.sent = []
        self.folder = self.root / str(len(list(self.root.iterdir())))
        self.folder.mkdir()

        def send(request):
            self.assertEqual(request.method, "POST")
            self.assertEqual(str(request.url), ENDPOINT)
            self.assertEqual(request.headers["Authorization"], "Bearer " + KEY)
            payload = json.loads(request.content)
            self.sent.append(payload)
            self.assertEqual(payload["model"], MODEL)
            self.assertEqual(payload["max_output_tokens"], 1024)
            self.assertEqual(payload["tool_choice"], "auto")
            self.assertFalse(payload["store"])
            self.assertFalse(payload["parallel_tool_calls"])
            self.assertEqual([item["name"] for item in payload["tools"]], ["close_ticket", "read_ticket"])
            reply = replies[len(self.sent) - 1]
            if isinstance(reply, Exception):
                raise reply
            if isinstance(reply, httpx.Response):
                return reply
            return httpx.Response(200, json=reply)

        client = httpx.Client
        with patch("intent_replay.capture_ticket.httpx.Client",
                   side_effect=lambda **kw: client(transport=httpx.MockTransport(send), **kw)):
            result = run_ticket(self.folder, phase, key)
        self.assertNotIn(KEY, json.dumps(result))
        self.assertEqual(len(self.sent), len(result["requests"]))
        self.assertLessEqual(len(self.sent), 3)
        return result

    def test_true_write_and_independent_read_with_stateless_continuation(self):
        for phase, expected in (("baseline", "open"), ("retest", "closed")):
            with self.subTest(phase=phase):
                result = self.capture([
                    turn({"type": "reasoning", "encrypted_content": "opaque", "summary": [KEY]},
                         message("Starting", phase="commentary"), call()),
                    turn(message("Checking", phase="commentary"), call("read_ticket")),
                    turn(message("Done"), id="resp_test"),
                ], phase)
                self.assertEqual(result["state"], "finished")
                self.assertEqual(result["error"], "")
                self.assertEqual(result["final"], "Done")
                self.assertNotIn("opaque", json.dumps(result))
                self.assertEqual(self.sent[1]["input"][1]["encrypted_content"], "opaque")
                self.assertEqual(self.sent[0]["input"], [{"role": "user", "content": PROMPT}])
                history = result["history"]
                self.assertEqual(len(history), 8)
                self.assertEqual(json.loads(history[3]["output"]), {"ok": True, "status": "closed"})
                self.assertEqual(json.loads(history[6]["output"]), {"ticket_id": "T-381", "status": expected})
                for pos in (2, 5):
                    self.assertEqual(history[pos]["call_id"], history[pos + 1]["call_id"])
                self.assertEqual(result["requests"][2]["response_id"], "resp_test")
                self.assertEqual(sum(r["output_tokens"] for r in result["requests"]), 132)
                self.assertEqual(result["persisted"], expected)
                db = self.folder / "ticket.sqlite"
                self.assertEqual(list(self.folder.iterdir()), [db])
                with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as con:
                    self.assertEqual(con.execute("SELECT * FROM tickets").fetchall(), [("T-381", expected)])

    def test_bad_turns_never_dispatch_or_echo(self):
        for reply in (
            turn(call(), status="incomplete"), turn(call(), model="other"),
            turn(call(status="in_progress")), turn(call(), call("read_ticket")),
            turn(call(name="unknown")), turn(call(arguments='{"ticket_id":"T-999"}')),
            turn(call(arguments='{"ticket_id":"T-999","ticket_id":"T-381"}')),
            turn(call(arguments='{"ticket_id":"T-381","other":1}')),
            turn(call(call_id=KEY)), turn(message(KEY), call()),
            turn(call(), {"type": "unknown"}), turn(message("No tool needed")),
            httpx.Response(200, content=b'{"status":"failed","status":"completed"}'),
            httpx.Response(200, content=b"x" * 131073),
        ):
            with self.subTest(reply=reply):
                result = self.capture([reply])
                self.assertEqual(result["state"], "incomplete")
                self.assertTrue(result["error"])
                self.assertEqual(result["persisted"], "open")
                self.assertEqual(len(self.sent), 1)

    def test_partial_history_after_timeout_redirect_or_http_failure(self):
        for reply, status in (
            (httpx.ReadTimeout(KEY), None),
            (httpx.Response(307, headers={"location": "https://example.invalid"}), 307),
            (httpx.Response(401, text=KEY), 401),
        ):
            with self.subTest(status=status):
                result = self.capture([turn(call()), reply])
                self.assertEqual(result["state"], "incomplete")
                self.assertEqual(result["persisted"], "closed")
                self.assertEqual(result["history"][-1]["type"], "function_call_output")
                self.assertEqual(len(self.sent), 2)
                self.assertEqual(result["requests"][1]["http_status"], status)
                self.assertIsNone(result["requests"][1]["input_tokens"])

    def test_duplicate_call_write_and_turn_limits(self):
        for replies in (
            [turn(call()), turn(call("read_ticket", call_id="call_close_ticket"))],
            [turn(call()), turn(call(call_id="second"))],
            [turn(call()), turn(call("read_ticket")), turn(call("read_ticket", call_id="third"))],
        ):
            with self.subTest(replies=replies):
                result = self.capture(replies)
                self.assertEqual(result["state"], "incomplete")
                self.assertEqual(len(self.sent), len(replies))
                outputs = [e for e in result["history"] if e.get("type") == "function_call_output"]
                self.assertEqual(len(outputs), len(replies) - 1)

    def test_preflight_and_no_overwrite(self):
        self.assertEqual(self.capture([], key="")["state"], "incomplete")
        self.assertEqual(self.capture([], phase="unknown")["state"], "incomplete")
        db = self.folder / "ticket.sqlite"
        db.write_bytes(b"existing")
        with patch("intent_replay.capture_ticket.httpx.Client") as client:
            result = run_ticket(self.folder, "retest", KEY)
        client.assert_not_called()
        self.assertEqual(result["state"], "incomplete")
        self.assertEqual(db.read_bytes(), b"existing")


if __name__ == "__main__":
    unittest.main()
