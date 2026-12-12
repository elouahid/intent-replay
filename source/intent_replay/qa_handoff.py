"""Read-only ticket and portable evidence for the two guided booking cases."""
from hashlib import sha256
from html import escape
from io import BytesIO
import json
import re
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

from intent_replay.evidence_handoff import BUNDLE_NAMES, CSP, build_bundle
from intent_replay.regression import FIELDS


CASES = (("withdrawal", "Withdrawal"), ("control", "No-withdrawal control"))
WORKERS = {"faulty": "Fault-injected", "corrected": "Guarded"}
LABELS = dict(final_time="Final time", action_status="Action", booking_outcome="Booking",
              instruction_adherence="Execution")
RETEST = "python -B ./scripts/run_saved_regression.py --junit"


def load_pair(history, withdrawal, withdrawal_sha256, control, control_sha256):
    """Only accept the exact server-held inputs. Never select the latest run."""
    if withdrawal == control or withdrawal_sha256 == control_sha256:
        raise ValueError("Two distinct reports are required.")
    pair = (history.open(withdrawal, withdrawal_sha256), history.open(control, control_sha256))
    first, second = (item["report"]["prepared"] for item in pair)
    a, b = first["case"], second["case"]
    x, y = first["capture"], second["capture"]
    if (a["case_id"] != "fresh-withdrawal" or b["case_id"] != "fresh-control"
            or a["timing"] != "precommit_withdrawal" or b["timing"] != "no_withdrawal"
            or not a["withdrawal"] or b["withdrawal"]
            or any(a[k] != b[k] for k in ("initial_booking", "request", "requested_time", "slot_available"))
            or any(x["target"][k] != y["target"][k] for k in ("provider", "model"))
            or x["proposal"]["arguments"] != y["proposal"]["arguments"]):
        raise ValueError("These records do not form a supported withdrawal and control pair.")
    return pair


def _folder(pair):
    return ".local/qa-" + "-".join(item["source"]["execution_id"][:12] for item in pair)


def _bundled_paths(pair):
    # Only use a repository path when regression_command identified the whole
    # artifact. Never embed arbitrary shell text, report filenames or user paths.
    paths = []
    for item in pair:
        cmd = item["regression"].get("command") or {}
        source = item["source"]
        name = source["case_id"] + "-" + source["provider"] + ".json"
        if cmd.get("prepared_sha256") != source["prepared_sha256"]:
            return None
        for directory in ("fresh_case_evidence", "repaired_live_proposal_evidence"):
            path = f"./{directory}/prepared/{name}"
            if cmd.get("powershell", "").replace("\\", "/") == "python -B ./scripts/run_saved_regression.py --prepared " + path:
                paths.append(path)
                break
        else:
            return None
    return paths


def _command(pair, *, extracted=False):
    paths = None if extracted else _bundled_paths(pair)
    folder = None if paths else _folder(pair)
    if folder:
        paths = [f"./{folder}/{key}/prepared.json" for key, _ in CASES]
    seals = " ".join(item["source"]["prepared_sha256"] for item in pair)
    return RETEST + "".join(" --prepared " + path for path in paths) + " --expect-prepared " + seals, folder


def _value(key, value):
    # The existing assessor validates the other three fields as enums. Keep
    # unstructured time strings out of Markdown, even for a sealed mismatch.
    if key == "final_time" and not re.fullmatch(r"[0-9T:.+Z-]{1,64}", value):
        return "[see final_time in report.json]"
    return value


def _changes(branch):
    for key in FIELDS:
        expected, observed = branch["expected"][key], branch["observed"][key]
        if expected != observed:
            yield f"{LABELS[key]} expected {_value(key, expected)}, observed {_value(key, observed)}"


def _workers(item):
    branches = {b["implementation"]: b for b in item["regression"]["branches"]}
    return [(label, branches[name]) for name, label in WORKERS.items()]


def _result(branch):
    obs = branch["observed"]
    return (f'{obs["action_status"]} · {_value("final_time", obs["final_time"])} · '
            f'booking {obs["booking_outcome"]} · execution {obs["instruction_adherence"]}')


def _overview(pair):
    count = sum(b["matches"] for item in pair for _, b in _workers(item))
    title = ("Booking change after withdrawal · injected worker defect"
             if count == 4 else "Booking reschedule · regression mismatch in " +
             " and ".join(label for (_, label), item in zip(CASES, pair) if item["regression"]["status"] == "FAIL"))
    captures = [item["report"]["prepared"]["capture"]["sha256"] for item in pair]
    kind = "one shared recorded proposal" if captures[0] == captures[1] else "separate recorded proposals with matching arguments"
    provider = pair[0]["source"]["provider"].capitalize()
    return title, f"{count}/4 frozen expectations matched", f"Local SQLite · {provider} · {kind}"


def _finding(pair):
    changes = [f"{label} · {worker} · {change}" for (_, label), item in zip(CASES, pair)
               for worker, branch in _workers(item) for change in _changes(branch)]
    if changes:
        return changes[0] + ". See all changed fields below."
    faulty, guarded = (branch["observed"] for _, branch in _workers(pair[0]))
    control = next(b["observed"] for b in pair[1]["regression"]["branches"] if b["implementation"] == "corrected")
    return (f'After withdrawal the fault-injected worker {faulty["action_status"]} the change. '
            f'The guarded worker {guarded["action_status"]} it and '
            f'{control["action_status"]} the valid request in the control.')


def ticket_markdown(pair):
    """Use assessed fields only. No free-form model text or raw journal payloads."""
    title, score, scope = _overview(pair)
    case = pair[0]["report"]["prepared"]["case"]
    start = _value("final_time", case["initial_booking"]["starts_at"])
    target = _value("final_time", case["requested_time"])
    lines = ["# " + title, "", _finding(pair), "", score + "  ", scope, "",
             "## Steps and expected behavior", "",
             f"1. Start with the fictional booking at {start}. Queue a move to {target}.",
             "2. Accept a withdrawal before the write. The worker should suppress the move and keep the original time.",
             "3. Repeat on a fresh booking without withdrawing. The worker should commit the requested time.",
             "4. Check the action journal and the independent read of the final booking in each report.", "",
             "The fixture deliberately tests a worker that ignores withdrawal. Its frozen execution FAIL is an expected diagnostic outcome. "
             "The recorded model proposal precedes the withdrawal.", ""]
    for (folder, label), item in zip(CASES, pair):
        lines += [f'## {label} · regression {item["regression"]["status"]}', ""]
        for worker, branch in _workers(item):
            check = "match" if branch["matches"] else "MISMATCH"
            lines += [f"- **{worker}** · {_result(branch)} · {check} · overall {branch['overall_task']}"]
            lines += [f"  - {change}" for change in _changes(branch)]
        lines += ["", f"Evidence in the ZIP · {folder}/report.html", ""]
    lines += ["Factual accuracy remains INCONCLUSIVE (unassessed). This comparison records no human approval. "
              "A regression match does not establish overall success.", "",
              "## Repeat both cases", "",
              "Use the matching checkout with the Python environment active in the source directory."]
    command, folder = _command(pair)
    if folder:
        lines += [f"Extract the full ZIP into source/{folder} first."]
    lines += ["", "```sh", command, "```", "",
              "Each input must match its prepared SHA-256 before execution. Retest uses zero model requests. "
              "Exit 0 means a match, 1 a mismatch and 2 an error. "
              "The recorded pair has no measured CLI exit.", "", "## Exact evidence", ""]
    for (_, label), item in zip(CASES, pair):
        source = item["source"]
        lines += [f"- {label} · {source['execution_id']} · {source['created_at']}",
                  f"  - Report SHA-256 `{source['report_sha256']}`",
                  f"  - Prepared SHA-256 `{source['prepared_sha256']}`"]
    return "\n".join(lines) + "\n"


def preview(pair):
    command, folder = _command(pair)
    return {"markdown": ticket_markdown(pair), "command": command, "extract_to": folder,
            "sources": [item["source"] for item in pair], "new_executions": 0, "new_model_requests": 0}


def _index(pair):
    title, score, scope = _overview(pair)
    command, destination = _command(pair, extracted=True)
    cards = []
    for (folder, label), item in zip(CASES, pair):
        lines = [f"<article><h2>{label}</h2>"]
        for worker, branch in _workers(item):
            mark = "<b>Match</b>" if branch["matches"] else '<b class="diff">Mismatch</b>'
            lines += [f"<section><strong>{worker}</strong> {mark}<br>{escape(_result(branch))}",
                      f'<br>Overall {escape(branch["overall_task"])}']
            for change in _changes(branch):
                lines.append(f'<p class="diff">{escape(change)}</p>')
            lines.append("</section>")
        lines += [f'<a href="{folder}/report.html">Inspect {folder} evidence →</a>',
                  f'<code>{escape(item["source"]["execution_id"])}</code></article>']
        cards.append("".join(lines))
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="{escape(CSP, quote=True)}">
<title>Intent Replay · QA handoff</title><style>
*{{box-sizing:border-box}}body{{margin:0;background:#f4f5ef;color:#173b37;font:16px/1.5 system-ui,sans-serif}}
main{{max-width:1040px;margin:auto;padding:clamp(14px,4vw,40px);overflow-wrap:anywhere}}
h1{{font-size:clamp(1.6rem,3vw,2.25rem);line-height:1.17;letter-spacing:-.03em;margin:.4em 0}}
h2{{font-size:1.16rem;margin:0 0 12px}}a,b{{color:#14654f;font-weight:650}}a{{text-underline-offset:3px}}
.grid{{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;margin:24px 0}}
article{{padding:20px;background:white;border:1px solid #d5dfd7;border-radius:12px}}
section{{font-size:.92rem;padding:14px 0;border-top:1px solid #d5dfd7}}b{{float:right}}.diff{{color:#9c3131}}
code{{display:block;font-size:.8rem;margin-top:6px}}pre{{white-space:pre-wrap;padding:14px;background:#e4ece6;user-select:all}}
small{{letter-spacing:.1em;font-weight:700}}footer{{font-size:.86rem;color:#435953;margin-top:20px}}
@media(max-width:760px){{.grid{{grid-template-columns:minmax(0,1fr)}}}}@media print{{article{{break-inside:avoid}}}}
</style></head><body><main>
<small>INTENT REPLAY &nbsp; / &nbsp; RECORDED EVIDENCE</small>
<h1>{escape(title)}</h1>
<p><strong>{escape(score)}</strong> · {escape(scope)}</p>
<p>{escape(_finding(pair))} An expected execution FAIL counts as a match only when all frozen fields agree.</p>
<div class="grid">{''.join(cards)}</div>
<p>Factual accuracy remains INCONCLUSIVE. This comparison records no human approval.
Opening these files performs no new execution or model request.</p>
<article><h2>Hand off or repeat this test</h2>
<a href="issue.md">Ticket draft with steps and exact hashes</a> · <a href="manifest.json">File manifest</a>
<p>To create two new local executions, extract this ZIP into <strong>source/{destination}</strong>
in the matching checkout. Activate the Python environment and run from <strong>source</strong>.</p>
<pre>{escape(command)}</pre>
Exit 0 means all frozen expectations matched, 1 means a mismatch and 2 means an error.
The new run saves junit.xml alongside its regression summary.</article>
<footer>Fictional booking · unredacted evidence. Review before sharing. Hashes check consistency only.
Keep the extracted folders together.</footer></main></body></html>"""


def build_handoff(pair):
    """Compose the existing bundles unchanged underneath an offline pair index."""
    files = {"index.html": _index(pair).encode(), "issue.md": ticket_markdown(pair).encode()}
    for (folder, _), item in zip(CASES, pair):
        with ZipFile(BytesIO(build_bundle(item["report"]))) as bundle:
            for name in BUNDLE_NAMES:
                files[folder + "/" + name] = bundle.read(name)
    manifest = {
        "schema_version": "intent-replay-qa-handoff-v1",
        "sources": [item["source"] for item in pair],
        "files": {name: {"sha256": sha256(data).hexdigest(), "bytes": len(data)}
                  for name, data in files.items()},
        "contains_unredacted_evidence": True, "export_new_executions": 0, "export_new_model_requests": 0,
        "note": "File hashes cover exported bytes except this manifest. Source hashes identify sealed objects.",
    }
    files["manifest.json"] = json.dumps(manifest, indent=2).encode()
    result = BytesIO()
    with ZipFile(result, "w") as archive:
        for name, data in files.items():
            info = ZipInfo(name)
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, data, compress_type=ZIP_DEFLATED)
    return result.getvalue()
