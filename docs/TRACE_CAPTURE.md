# Automatic trace capture

A QA engineer can [record a compatible app](#record-a-test-app), [open an existing recording](#open-a-browser-recording) or [run the live Meta case](#run-the-meta-ticket-case). No application instrumentation or editing JSON is required for these paths. Use an authorized test environment and fictional data.

## Record a test app

1. Open the desktop recorder. Enter an HTTPS test URL or a local HTTP URL such as `http://127.0.0.1:8063/`. Keep passwords, keys and signed links out of the URL.
2. Click **Start recording**. If the server requests HTTP Basic sign-in, verify the displayed origin and use dedicated test credentials. They apply to that origin in this recording window. The recorder clears the fields on submission or cancel. Perform one task in a new conversation. App actions can trigger normal operations and charges.
3. Return to Intent Replay. If you see only a stream or zero snapshots, choose **Return to test app** and reopen the finished conversation, or refresh once if safe. Select a snapshot by its tool names and order. Choosing one stops recording and closes the test window. **Stop recording** keeps choices available. **Cancel** discards them. Repeated baseline snapshots are disabled during retest.
4. Open a tool and choose **+ Check** on a field. Set the agreed value. Check the record ID and an independent read where possible. **Lock checks & run** before performing the retest. Use **Save checks** for later automation.
5. Choose **Compare another trace**, then **Start recording**. Enter the other build's address if needed. Repeat the task and select a fresh response. Review changed fields and **Show all checks** for controls.
6. Use **Save baseline JSON**, **Save retest JSON** and **Prepare QA summary** as needed. Downloads from the isolated test app are disabled. Explicit recorder saves go under `.local/exports/review-*/`. New saves avoid overwriting earlier files. Review tool data for sensitive details. The default Markdown omits tool names and values.

**Try it without spending credits.** With an existing capture desk history, enter its address in the recorder. Open a saved baseline. Save the selected tool history or add a check on the read status. On the next recording open the saved comparison. The app can return the old baseline and the retest separately. Choose the new response. No paid run is needed.

### OpenCode Web

With access to a running [OpenCode test server](https://opencode.ai/docs/web/) and a disposable project, start recording at its web address. Use a fictional file such as `ticket.txt`. Ask the agent to use its read tool once and report the ticket state. Wait for the reply, then **refresh the finished conversation once while still recording**. This asks OpenCode to display the saved conversation. It does not require a second prompt. Select **OpenCode (extracted)** and inspect **Result**, **Arguments** and **Check count**. Use a new conversation for every retest.

In a local check with OpenCode 1.19.6 and DeepSeek V4.1 Flash Free, live streaming produced no usable snapshot. Reopening each saved session exposed a completed read. The baseline and two independent retests matched the file path, exact returned text and one read. The final retest used the recorder's own HTTP sign-in. When OpenCode returned both histories, the original baseline was disabled. The file was checked separately. This exercised a read-only task in an isolated project. It gives no assurance about writes or other apps.

The extractor accepts a single user turn with linked, finished assistant messages and sequential completed tools in a single OpenCode Web response. It skips multiple turns, unknown parts, failed, overlapping, truncated or incomplete activity. A tool-only file carries the original call IDs, names, inputs and outputs in a Responses-compatible wrapper. Its OpenCode label describes the extraction format. It cannot authenticate the original server or establish that an entire session was returned. Tool output may contain file paths or file contents.

### Compatibility and limits

- The desktop recorder starts with a clean context, no personal browser profile, and no access to other tabs. It watches top-level page Fetch/XHR responses with HTTP 200 and a JSON media type. An origin change, including some external sign-ins, stops recording. Popups and separate API origins are outside this scope.
- In addition to the OpenCode response above, the recorder supports ordered Chat Completions `messages` or Responses `input` histories and the corresponding arrays. Calls and results pair by ID. Multiple responses stay separate. A response can be a partial snapshot. The tool history alone cannot establish backend state or prove that no earlier actions were omitted.
- The activity counts show how many JSON bodies were checked and how many event streams, unreadable bodies or repeat snapshots were skipped. Exact duplicate live extracts count once. The recorder lists new paired results first, then incomplete evidence and copies of the baseline. Stripping chat messages from a baseline does not make it a fresh retest. HAR entries remain separate.
- The recorder excludes prompts, commentary, reasoning, headers and cookies from snapshots. Function names, IDs, arguments and outputs remain visible. **Event numbers and hashes apply to the extracted tool-only file.** The complete agent history has different event numbers and bytes.
- A chat transcript alone, server-private tools, streaming deltas, WebSockets or a single model response cannot supply this evidence. If no compatible history appears, stop and request a sanitized history from the app owner. Missing evidence grants no pass.
- The recorder considers up to 2,000 responses, 2 MiB per supported JSON body, 64 usable snapshots and 8 MiB of extracted tool data. It keeps choices in memory. Closing the recorder discards unsaved work.

### Desktop setup

From the repository root with Node.js 20+ and Playwright available, run the last line. The first two commands are the one-time installation for a fresh checkout.

```powershell
npm install --no-save --no-package-lock playwright
npx playwright install chromium
node .\source\scripts\record_agent_session.cjs
```

The reviewer uses bundled local files inside its Chromium context. Its internal loopback address is not a separately running service. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to use a compatible installed Chromium binary. No provider credentials are needed by the desktop recorder.

## Open a browser recording

In [Trace Review](TRACE_REVIEW.md), select **Browser recording**. In Chrome or Edge, open Developer Tools → Network, clear the log, perform one test, then export a sanitized HAR with content. Select it with **Choose HAR**. Choose one request or response snapshot. The same workflow works during retest.

The viewer reads up to 16 MiB of HAR locally and never uploads it. Sanitized archives can still contain sensitive request and response bodies. Keep the original private. The viewer extracts supported JSON histories only. Some browser archives omit download bodies entirely. An empty list means there was no usable evidence in the recording.

## Run the Meta ticket case

With [the Python environment installed](../README.md#run-the-saved-replay-demonstration), run from the repository root. The private environment file must already contain `MODEL_API_KEY`. Omit `--env-file` to use the process environment. The key stays outside the browser.

```powershell
& .\.venv\Scripts\python.exe -B .\source\scripts\serve_trace_capture.py --env-file .\.env --open
```

Open [the capture desk](http://127.0.0.1:8063/). Each start allows two live attempts by default. Use `--max-runs 0` without a key for read-only access. The original saved demo is a separate service. Protect the local machine and the private `.local/captures` directory.

1. Review the fixed prompt and checks. **Run baseline with Meta** sends the fictional task to Muse Spark 1.3. The model decides which tools to call. Each run allows up to three requests with 1,024 output tokens per request and no automatic retries. The first close tool deliberately omits the SQLite commit.
2. Check the recorded status of `read_ticket`, the agent's statement and the independent database read. They are separate observations. A completed run may fail one or more checks.
3. **Run corrected tool with Meta** uses a new database, the same prompt and locked checks, and a tool that commits. The baseline ID, receipt hash, checks and worker version must agree before the retest. A fresh model decision can vary.
4. **All captures** reopens results without using credits. **Download review ZIP** contains the JSON histories and checks. Extract a completed pair and drop the three files into Trace Review together. The receipt separately records usage, timestamps, the final statement, evidence fingerprints and the independent database result. An incomplete attempt keeps its receipt and cannot serve as a finished baseline.

The desk executes only its built-in ticket case. It cannot modify a third-party ticket. No intent interpretation, historical benchmark, human approval or production system is updated.

## Verify without spending credits

From the repository root with Playwright and Chromium available, run `node source/scripts/verify_session_recorder.cjs` for an isolated local browser test. Use `node source/scripts/verify_capture_browser.cjs 8063 ID.SHA256` with the value after `?capture=` from a saved retest. The latter blocks non-GET requests and checks downloads, hashes, CLI agreement, reopening, and layout. The two Python capture test modules use offline responses.
