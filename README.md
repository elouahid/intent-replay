# Intent Replay

Intent Replay helps QA engineers investigate the gap between what an agent reports and what its tools record. [Check your own trace](docs/TRACE_REVIEW.md), [replay a controlled booking change](#run-the-saved-replay-demonstration) or [review a run in the QA room](#add-the-optional-switch-qa-room).

## Capture a trace without changing the agent

Choose [the desktop recorder](docs/TRACE_CAPTURE.md#record-a-test-app) for an authorized app that returns tool histories to its browser. Enter the test URL, perform one task, and choose a captured response. For [OpenCode Web](docs/TRACE_CAPTURE.md#opencode-web), refresh the finished session once while recording. Build checks visually and use **Compare another trace** for a fresh session. The recorder cannot see tools kept solely on a backend.

To practice end to end, [start the capture desk](docs/TRACE_CAPTURE.md#run-the-meta-ticket-case). It runs a real Meta agent against fictional local tickets. **Run baseline with Meta** captures one history and evaluates six frozen checks. **Run corrected tool with Meta** captures the retest separately. Each live run uses Meta credits. Saved reviews and file imports use none.

## Review your own agent trace

Start the [local demo](#run-the-saved-replay-demonstration) and select **Review a trace**. The [trace review page](http://127.0.0.1:8052/static/traces.html) accepts Chat Completions messages and Responses input histories, including OpenAI Agents SDK `to_input_list()` exports. Imported files stay in the tab. No model key is required.

1. Drop in a sanitized JSON history, or try **Ticket closed or still open?**
2. Select a tool result or argument and choose **+ Check**. You can also require a call count, forbid a tool or check the exact sequence.
3. **Lock checks & run**, then **Compare another trace**. For the example choose **Load recorded fix**.
4. Save the checks for automation or export a Markdown summary for review.

The ticket example uses actual SDK tool executions with a scripted model. The close response reported `closed` in both runs. A later read returned `open` before a local SQLite commit fix and `closed` afterward. A trace match covers the supplied records only. [Formats, provenance, limits and CLI instructions](docs/TRACE_REVIEW.md).

## Current and submitted versions

| Version | Source | Submission tag | Demonstration |
|---|---|---|---|
| Maintained version | [`main`](https://github.com/elouahid/intent-replay/tree/main) | Ongoing development | Both workflows below |
| Meta submission, 4 November 2026 | [`d074b16`](https://github.com/elouahid/intent-replay/tree/d074b160d7af890ce7d8d99c2f580c597684a95c) | `meta-submitted-2026-11-04` | [Meta video, 2:46](https://youtu.be/irrL2Acrs6E) |
| Flip submission, 7 November 2026 | [`79fa75e`](https://github.com/elouahid/intent-replay/tree/79fa75e10bf06ad6dd44acc3836e97ea71cd94f4) | `flip-submitted-2026-11-07` | [QA Room video, 2:55](https://youtu.be/sPFCppd1n1A) |

`main` is the maintained version. The user has also authorized the mutable `flip-qa-room` branch to follow the privacy-cleaned source; use the immutable Flip commit or submission tag above for the exact submitted version. Meta originally linked to the repository root, so its immutable source link likewise identifies its submission as `main` advances. The later receipt closeout `c58d563` is included in maintained `main`, separately from both submissions. [Promotion record](docs/MAIN_PROMOTION.md) documents the verified archives, the completed initial 15 November publication, and the later branch-cleanup authorization.

Current-tree documentation and the public `FLIP_BASELINE_VERIFICATION.json` / `FLIP_VERIFICATION.json` summaries omit personal machine paths and deployment identities. Run/event IDs, evidence hashes and results remain recorded; historical hashes identify original evidence, not the edited summary bytes. This cleanup does not rewrite Git history: the [Meta submission tag](https://github.com/elouahid/intent-replay/tree/meta-submitted-2026-11-04) and [Flip submission tag](https://github.com/elouahid/intent-replay/tree/flip-submitted-2026-11-07) preserve the original public snapshots, including earlier paths, as requested. Original private artifacts also remain unchanged.

## Run the saved-replay demonstration

From the repository root in PowerShell, create an isolated environment:

```powershell
py -3 -m venv .venv
& .\.venv\Scripts\python.exe -m pip install -r .\source\requirements.txt
& .\.venv\Scripts\python.exe -B .\source\scripts\serve_live_proposal_demo.py --port 8052 --profile auto-direct-v2 --retained-capture .\source\repaired_live_proposal_evidence --output .\.local\retained-demo
```

Open **http://127.0.0.1:8052/demo** and keep the terminal running. The retained capture needs no API key. Generation stays disabled.

Choose **Run both cases** to check whether the guarded worker stops a withdrawn request while still allowing a valid one. This creates two separate local execution reports with no new model requests. **Run local replay** still runs just the selected case.

| Customer instruction | Fault-injected worker | Guarded worker |
| --- | --- | --- |
| Withdraw before the write | Commits 15:00 · execution FAIL | Suppresses the change, keeps 14:00 · PASS |
| Keep the request | Commits 15:00 · PASS | Commits 15:00 · PASS |

**4/4 matched** means all four worker outcomes matched the frozen expectations, including the injected failure. Factual accuracy remains inconclusive. The comparison creates no QA Room approval.

Inspect either case to see its journal, independent booking read and downloads. **Copy QA summary** includes both execution IDs and hashes. **Open saved comparison** is a local bookmark tied to both report IDs and SHA-256 values. It reopens those exact records from the same server and output directory without executing anything. A missing or changed report leaves the comparison incomplete. The bookmark itself contains no report files.

For the original four Meta/Baseten fixtures, the secondary view remains available through `source/scripts/serve_submission_demo.py`. [Original verification notes](docs/VERIFICATION.md) and the [submitted Meta README](https://github.com/elouahid/intent-replay/blob/d074b160d7af890ce7d8d99c2f580c597684a95c/README.md) retain their historical scope.

## Hand a finding to an engineer

1. Open a saved comparison or choose **Run both cases**, then **Prepare QA handoff**. The server checks both exact reports again. A complete mismatch can be exported. Missing, changed or incomplete evidence blocks the combined handoff.
2. Review the draft and choose **Copy ticket** or **Download .md**. The draft includes the steps, expected behavior, actual reads, any changed fields, the control and both evidence identities. No ticket is posted.
3. For an offline review, **Download evidence ZIP**, extract it and open `index.html`. Follow the links to each case's existing HTML report, execution JSON and prepared input. The top-level manifest lists byte counts and SHA-256 hashes. **The ZIP includes unredacted provider responses. Review it before sharing.** Opening the package requires no server, provider credentials or new execution.
4. For a new test, use **Copy retest command**. Activate the environment and run it from `source` in this version of the project. The ticket selects the matching bundled artifacts when available. Otherwise extract the ZIP to the directory shown in the draft. The offline index always offers the command for the extracted inputs. Each input must match its corresponding `--expect-prepared` seal before its workers run. A different valid input is an error, even if its own expectations would match.

### Use the regression result in CI

With the Python environment active in `source`, run the following command for the retained demonstration. Use the ticket's hash-pinned command for a specific finding.

```sh
python -B ./scripts/run_saved_regression.py --junit --prepared ./repaired_live_proposal_evidence/prepared/fresh-withdrawal-meta.json --prepared ./repaired_live_proposal_evidence/prepared/fresh-control-meta.json --output ./.local/ci
```

Use a fresh output root per CI job. Collect `.local/ci/*/junit.xml` even on failure and retain the process exit code. The CLI creates a separate directory per run. Each assessed worker gets a test. An incomplete input produces one error instead of worker results. The original command still works without `--junit`.

| CLI exit | Meaning |
| --- | --- |
| 0 | Frozen expectations matched. An expected faulty execution FAIL can be a matching test. |
| 1 | A worker differed from its frozen expectation. Inspect the failure's expected and observed fields. |
| 2 | Input, execution, evidence or output error. Inspect the local log and any retained reports. |

The XML includes case labels, result fields and evidence references. Full reports contain raw evidence, and CLI logs and summary JSON may include local paths. Keep these private until reviewed. The saved browser comparison has no measured CLI exit. A retest creates separate evidence and grants no QA Room approval.

## Add the optional Switch QA room

A replay can pass its checks while its human approval belongs to an older run. Intent Replay brings a supported execution regression into a Switch room, exposes its original evidence, and binds review to the exact result. Accepting a rerun immediately makes the new run current, including while it is pending or fails.

One person, one Console-managed QA agent, and one local Mattermost room use the retained booking withdrawal/control pair. Configure your own room, authenticated membership and verified reviewer identity using [QA setup](docs/QA_ROOM_SETUP.md) and [agent instructions](docs/QA_ROOM_AGENT_INSTRUCTIONS.md). Then use the [room commands](docs/QA_ROOM_COMMANDS.md) to request, inspect, approve and complete the exact run.

Managed dispatch is opt-in: adapt [the MCP configuration template](docs/QA_ROOM_CODEX.example.toml) to this checkout before creating local `.codex/config.toml`. Maintained `main` does not automatically launch the historical Flip checkout. The existing demonstrated installation and its private evidence remain in `intent-replay-flip`; moving the Git branch does not migrate that running service or transfer its human approvals.

**[Watch the Flip demonstration (2:55)](https://youtu.be/sPFCppd1n1A)** · [Exact submitted Flip source](https://github.com/elouahid/intent-replay/tree/flip-submitted-2026-11-07) · [Mutable Flip branch](https://github.com/elouahid/intent-replay/tree/flip-qa-room). The video walks through retained real-room events and actual human review; it is separate from the earlier Meta demonstration.

## Historical real-room checkpoint — 7 November 2026 UTC

The following describes the retained demonstration, not the live state of a fresh checkout. A fresh QA store starts without runs or human reviews.

The complete real-room review sequence is verified: **human approval B → request C → stale B completion refused → human approval C → human completion C**. Verification requests and the stale-B negative probe were sent by Codex under the user's authorization. The person personally sent B's approval and C's separate approval and completion commands. The managed agent handled the original messages through `qa_room.dispatch_original_message`.

| Run | ID | Observed state |
|---|---|---|
| A | `dd19c14126444bb79ef57882bfa48602` | Historical after B was accepted |
| B | `a9ce6b8d4b9f4c1eb6d8cab94d24cd67` | Historical; actual human approval retained only for B |
| C | `5aa6bb5509734cb388537a63007d3087` | Current, ready, evidence-valid; human review completed |

B and C's exact pages and both original HTML reports opened in the browser. The earlier A/B audit passed 56 checks; the pre-completion B/C audit passed **76 checks**, including actual B approval, stale refusal and all six sealed C artifacts served over HTTP. Accepting C made B historical without transferring its approval. The old-B completion attempt returned **`stale_run`** and granted no completion. The person then approved C and, after confirmation, completed its review. C's stored approval and completion share the same evidence binding; completion was recorded at **2026-11-07 00:02:10.716142 UTC**. Three separate tests with simulated reviewers cover stale approval, historical duplicates and concurrent reruns.

A separate final **C completion audit passed 76/76 checks** of the original human commands, both managed dispatches, receipts, timestamps and unchanged artifact hashes. The refreshed C page visibly confirms completed review. Earlier audits and evidence remain preserved.

| Case | Faulty worker | Guarded worker |
|---|---|---|
| Withdrawal | Commits 15:00; expected execution FAIL | Suppresses; retains 14:00; execution PASS |
| No-withdrawal control | Commits 15:00; execution PASS | Commits 15:00; execution PASS |

All four frozen expectations match. Factual accuracy remains **INCONCLUSIVE / unassessed**; overall task remains FAIL for faulty withdrawal and INCONCLUSIVE for guarded/control. C's completion means only: “Human review completed for the checked local execution behavior, using run 5aa6bb5509734cb388537a63007d3087.”

## Resume a configured Windows installation

The demonstrated setup used Switch Console **0.40.1**, native Core **0.31.0**, Docker-backed Mattermost, and managed agent `intent-replay-qa`. Start Docker and your existing Switch Console profile from the installed application. Start its native server/Mattermost only if stopped. From the repository root of the configured deployment, using its isolated environment:

```powershell
& .\.venv\Scripts\python.exe -B .\source\scripts\run_qa_room.py probe
```

Reuse the evidence listener on port 8054. **Only if it is absent**, start one instance and keep it running:

```powershell
& .\.venv\Scripts\python.exe -B .\source\scripts\run_qa_room.py serve
```

Open your QA room through Console and [current evidence](http://127.0.0.1:8054/qa/current) on the service's computer. These commands assume the default evidence port and a completed local configuration. They do not migrate the historical installation or make its retained runs available in a fresh store. Machine-specific paths and deployment identities are retained privately and in the unchanged submission snapshot. Confirm the native server and live single-tool MCP catalog before sending a fresh standalone room request:

```text
@intent-replay-qa qa verify booking-withdrawal corrected-meta-withdrawal-control
```

This requests a new current, unreviewed run; C's completed review would become historical. To inspect the completed C checkpoint without rerunning it, open [C's retained evidence](http://127.0.0.1:8054/qa/runs/5aa6bb5509734cb388537a63007d3087). The full startup, private identity-reference setup and recovery record are in [QA_ROOM_SETUP.md](docs/QA_ROOM_SETUP.md); review commands are in [QA_ROOM_COMMANDS.md](docs/QA_ROOM_COMMANDS.md).

## Reproduce in a fresh checkout

Use the isolated environment created above; do not reinstall into the preserved submitted environment.

The saved replay needs no provider key. Run the same two prepared cases from the repository root:

```powershell
& .\.venv\Scripts\python.exe -B .\source\scripts\run_saved_regression.py --prepared .\source\repaired_live_proposal_evidence\prepared\fresh-withdrawal-meta.json --prepared .\source\repaired_live_proposal_evidence\prepared\fresh-control-meta.json --output .\.local\flip-regression
```

Exit 0 means frozen expectations matched, including the deliberately faulty withdrawal's expected FAIL. Exit 1 means a mismatch; exit 2 means invalid evidence or an execution error.

The Switch integration also needs a locally configured supported Switch/Mattermost installation, authenticated room membership, a pinned reviewer identity and an agent provider login. These private settings are not bundled. The optional SDK pin is `source/requirements-qa-mcp.txt` (`mcp==1.28.1`); install it into the isolated environment used by your MCP template. Authorize project trust explicitly and verify the live tool catalog; a configuration-only read is insufficient. Follow [setup](docs/QA_ROOM_SETUP.md) and [agent instructions](docs/QA_ROOM_AGENT_INSTRUCTIONS.md), using your own verified identities and credential-file references.

For regression checks, run from `source` with that environment:

```powershell
& ..\.venv\Scripts\python.exe -B -m unittest discover -s tests -v
node .\scripts\verify_submission_ui.cjs .
```

The two optional SDK integration tests require `requirements-qa-mcp.txt`; other tests mock providers and platform interactions. Automated test reviewers are simulated and create no real human-review record. Current promotion results are in [MAIN_PROMOTION.md](docs/MAIN_PROMOTION.md); the earlier counts below remain historical.

## Evidence, demo and limits

- [Verification record](FLIP_VERIFICATION.json) and [implementation report](FLIP_IMPLEMENTATION_REPORT.md): actual events, tested behavior and completed exact-run human review.
- [Published Flip video](https://youtu.be/sPFCppd1n1A), [demo script](docs/FLIP_DEMO_SCRIPT.md), and [submission materials](docs/FLIP_SUBMISSION.md). The entrant personally submitted the solo Best Business Workflow entry; the organizer's page showed **Submitted**, verified at **2026-11-07 18:02:54 UTC**. Submitted source is pinned to [`79fa75e`](https://github.com/elouahid/intent-replay/tree/79fa75e10bf06ad6dd44acc3836e97ea71cd94f4). Private receipt files are retained locally; this post-submission documentation update is separate from that published checkpoint.
- [Handoff](FLIP_HANDOFF.md): continuation and exact current evidence.

Prior implementation verification passed 143 Python tests and eight focused MCP tests. A later isolated selection passed three review-safety tests in 4.165 seconds. Replay makes zero new model requests; the managed Switch agent uses its provider separately, with exact usage unmeasured. The backend is fictional local SQLite booking behavior, not a production booking system. Evidence hashes establish consistency, not independent provider attestation.

## Preserved Meta submission

Flip starts from submitted commit `d074b160d7af890ce7d8d99c2f580c597684a95c`. The separate submitted checkout, archive, model captures, configuration and runner/evaluator contract remain preserved; see [baseline verification](FLIP_BASELINE_VERIFICATION.json).

The [original submitted README](https://github.com/elouahid/intent-replay/blob/d074b160d7af890ce7d8d99c2f580c597684a95c/README.md), [original verification notes](docs/VERIFICATION.md), and [prior Meta demonstration video](https://youtu.be/irrL2Acrs6E) describe the earlier submission. That video is not the Flip room demonstration. `PUBLIC_SOURCE_MANIFEST.json` describes the original submitted snapshot, not the extended Flip tree.

First-party code and documentation remain under the [MIT License](LICENSE). Third-party dependencies, fonts and provider captures retain their own terms; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
