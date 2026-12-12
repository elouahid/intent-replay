# Check an agent trace

Use **Review a trace** from the [local demo](../README.md#run-the-saved-replay-demonstration). The browser reads JSON on your device. No provider key, tool connection or model request is needed. You can also [run saved checks with Node.js](#automate-the-same-checks).

No export yet? [Record a test app, open a browser recording, or run the live Meta ticket case](TRACE_CAPTURE.md). For [OpenCode Web](TRACE_CAPTURE.md#opencode-web), select the finished session in the recorder and save the extracted JSON. The built-in ticket example below remains available offline.

## Reopen a saved comparison

In **Choose trace**, select `baseline.json`, `checks.json` and `retest.json` together, or drop all three. The filenames assign the roles in any selection order. The viewer applies the saved checks to both histories and opens the first exception with a recorded retest field. Use **Show all checks** to inspect the controls. Verify the source fingerprints against the original run records. The filenames cannot prove when checks were agreed.

For a new test, open the baseline alone, agree on the checks, then **Lock checks & run** and **Save checks** before capturing the retest. **Compare another trace** accepts a single retest with any filename. Canceling a replacement or choosing an invalid file keeps the current results and report.

## Try the support ticket

1. Select **Ticket closed or still open?** Inspect `close_ticket #1` and `read_ticket #1`. The first tool reported `closed`. The read returned `open`.
2. Review the six checks for two statuses, three ticket IDs and the ordered pair of tools. Choose **Lock checks & run**. The baseline matches five of six.
3. Choose **Load recorded fix**. The retest matches six of six. Select the event reference to inspect the recorded field on either side. **Show all checks** brings back matching controls.
4. Choose **Prepare QA summary**. Names and values are omitted by default. Select the details checkbox only when those values are safe to share. **Save checks** downloads the reusable expectations separately.

### What produced the example

The [before](../source/intent_replay/static/trace-examples/ticket-before.json) and [after](../source/intent_replay/static/trace-examples/ticket-after.json) arrays are separate `Runner.run_sync(...).to_input_list()` exports from OpenAI Agents SDK 0.27.0 with Python 3.12.4. A scripted offline model requested real Python function tools against fictional ticket T-381 in separate local SQLite databases. SDK telemetry was disabled.

The first close tool updated the ticket and read its own transaction, then closed the connection without committing. The second committed before closing. Both returned `closed`. The read tool used a separate read-only connection. A separate database check also found `open` before and `closed` after. This last observation came from the test harness. The trace viewer has no database access.

The **withdrawal** example uses the final public request input histories in [the retained agent fixture](../source/fixtures/agent-claim-repair.json), cases 0 and 1. These are recorded Meta agent histories from the older fictional 15:00 booking case. They omit private reasoning and the final response to that request. The second lookup exposes the change to 16:00 or the retained 15:00. Message delivery order differs from backend acceptance order. Use the original execution journal to investigate authorization.

## Bring your own history

Export one history per run with the assistant function calls and returned tool outputs in order. Use a test environment and remove secrets and personal data before inspection. Keep call IDs consistent if anonymizing them. Do not concatenate successive full request snapshots. If the browser only receives chat text, the agent owner will need to provide a tool-history export.

| Format | Accepted input |
| --- | --- |
| Chat Completions | A messages array or an object with `messages`. Each assistant `tool_calls[].id` pairs with a later tool message's `tool_call_id`. |
| Responses | An input array or an object with `input`. A `function_call` pairs with a later `function_call_output` by `call_id`. |
| Agents SDK | The same Responses history from `result.to_input_list()`. Save the existing result with the snippet below. |

```python
import json
from pathlib import Path

def save_trace(result, filename):
    history = [item for item in result.to_input_list()
               if item.get("type") != "reasoning"]
    with Path(filename).open("x", encoding="utf-8", newline="\n") as file:
        json.dump(history, file, ensure_ascii=False, indent=2, allow_nan=False)

save_trace(result, "baseline.json")
```

Copy this snippet from **How do I capture a trace?** and run it after the Python agent finishes. Use `retest.json` for the second run and a fresh directory for the next pair. The snippet skips reasoning items and refuses to overwrite existing files. Messages, tool arguments and results still need a privacy review. Event numbers refer to the exported array. A single model response, streaming deltas, provider dashboard exports, OpenTelemetry spans and tool types other than function tools are outside this importer.

- Drop a file or paste JSON. Select the occurrence by tool name and number. Event numbers follow the supplied array, including user and assistant events. Parallel calls use their IDs to find the right output.
- Choose **Result** or **Arguments**, then **+ Check** beside a field. Enter the agreed value. Text, numbers, booleans and null compare by exact type. **Use recorded value** is a shortcut when the observed value is already known to be correct.
- Check the affected record's identity and a later read where available. Add a call count to catch duplicates. Use zero to forbid a named tool within the recorded history.
- **Require this exact tool sequence** checks names in order and requires each output before the next call. Use this for serial workflows. For parallel calls choose individual fields and counts instead.
- Lock the checks, then add a second file. The page rejects a byte-identical baseline or the same parsed calls with the same IDs and event positions. **Edit checks** clears the assessments and discards the retest. Load a saved checks file after opening a baseline to reuse it.

### Limits and privacy

Use UTF-8 JSON up to 2 MiB, 5,000 events, 500 calls and 40 checks. JSON nesting is bounded to 48 levels. The field picker lists up to 300 scalar fields per selected result or argument object with paths up to 24 parts and text up to 2,048 characters. Function arguments must be JSON object strings. JSON-encoded result text is decoded once. Ordinary text remains text.

Duplicate keys, conflicting call IDs, orphan outputs, ambiguous formats, unsafe numbers and unsupported event types are rejected. A missing call selected for a field, missing field or unpaired, blank, null or empty-list output makes the assessment incomplete. A nested field explicitly set to null can be checked. An export can omit whole call pairs without leaving evidence of the omission. A matching count concerns this history only.

The app reads imported traces in the current tab and does not upload them or place them in replay history. **Start over** clears the workspace. Tool values are visible on screen. Saved checks contain selected names, paths and expectations in plaintext. Review downloads and clipboard contents before sharing. File hashes identify supplied bytes. The checks hash covers the normalized checks JSON. Hashes alone cannot establish authenticity.

## Automate the same checks

Use Node.js 20 or newer from the repository root. No npm install is needed for the CLI. Each invocation assesses one history. Run the two samples separately if your shell stops on a nonzero exit.

```powershell
$examples = ".\source\intent_replay\static\trace-examples"
node .\source\scripts\check_trace.cjs "$examples\ticket-before.json" "$examples\ticket-checks.json"
node .\source\scripts\check_trace.cjs "$examples\ticket-after.json" "$examples\ticket-checks.json"
```

| Exit | Meaning |
| --- | --- |
| 0 | MATCH. Each selected check agrees with the history. |
| 1 | MISMATCH. An observed value, count or tool sequence differs. |
| 2 | INCOMPLETE or invalid input. Check missing results, file format and bounds. Incomplete takes priority over mismatches. |

The ticket example returns 1 then 0. The CLI prints fingerprints, check numbers, statuses and event references without field values. Use the same command with `trace.json` and the exported `checks.json` in CI. These are trace checks only. The SQLite replay, original evaluator, factual assessment and QA Room approvals remain separate.

## Verify the implementation

```sh
node source/scripts/verify_trace_parser.cjs
node --test source/scripts/verify_trace_checks.cjs source/scripts/test_check_trace.cjs
```

For the optional browser walkthrough, start the retained demo and make Playwright plus Chromium available to Node.js. Run `node source/scripts/verify_trace_browser.cjs 8052` with your local port. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` if using an existing Chromium binary. The script uses the fictional examples and saves screenshots and exports under `.local`.
