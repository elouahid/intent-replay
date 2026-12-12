"""Loopback-only, opt-in live capture. Saved review never dispatches an agent."""
from datetime import datetime, timezone
import hashlib
import io
import json
from pathlib import Path
import re
import secrets
import threading
import zipfile

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field
from starlette.middleware.trustedhost import TrustedHostMiddleware

from intent_replay import capture_ticket as ticket

STATIC = Path(__file__).resolve().parent / "static"
RUN_ID = r"^[a-f0-9]{32}$"
SEAL = r"^[a-f0-9]{64}$"
CHECKS = STATIC / "trace-examples/ticket-checks.json"


def _hash(data):
    return hashlib.sha256(data).hexdigest()


def _encode(value):
    return (json.dumps(value, indent=2, ensure_ascii=False, allow_nan=False) + "\n").encode()


def _store(path, data):
    with path.open("xb") as file:
        file.write(data)
    return _hash(data)


def _now():
    return datetime.now(timezone.utc).isoformat()


def _read(path, digest):
    if path.is_symlink() or path.stat().st_size > 2_097_152:
        raise ValueError
    data = path.read_bytes()
    if _hash(data) != digest:
        raise ValueError
    return data


class CaptureRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    baseline: str | None = Field(default=None, pattern=RUN_ID)
    seal: str | None = Field(default=None, pattern=SEAL)


def create_app(output: Path, api_key: str, *, max_runs=2, runner=ticket.run_ticket):
    if type(max_runs) is not int or not 0 <= max_runs <= 10:
        raise ValueError("Use a limit between zero and ten captures per server launch.")
    root = Path(output).resolve()
    if root.is_relative_to(STATIC):
        raise ValueError("Keep private evidence outside the static site.")
    root.mkdir(parents=True, exist_ok=True)
    checks = CHECKS.read_bytes()
    worker = _hash(Path(ticket.__file__).read_bytes())
    key = (api_key or "").strip()
    lock = threading.Lock()
    nonce = secrets.token_hex(24)
    remaining = max_runs
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])
    app.mount("/static", StaticFiles(directory=STATIC), name="static")

    @app.middleware("http")
    async def local(request: Request, call_next):
        if request.method == "POST" and (
            request.headers.get("origin") != "http://" + request.headers.get("host", "")
            or request.headers.get("content-type", "").split(";")[0] != "application/json"
        ):
            return JSONResponse({"detail": "Use the local capture page."}, status_code=403)
        response = await call_next(request)
        response.headers.update({
            "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer", "Cross-Origin-Resource-Policy": "same-origin",
            "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
        })
        return response

    @app.get("/")
    def index():
        return RedirectResponse("/static/capture.html")

    def load(run_id, seal):
        if not re.fullmatch(RUN_ID, run_id) or not re.fullmatch(SEAL, seal):
            raise HTTPException(404, "Unknown capture.")
        folder = root / run_id
        try:
            if folder.resolve().parent != root or folder.is_symlink():
                raise ValueError
            item = json.loads(_read(folder / "receipt.json", seal))
            if item["id"] != run_id:
                raise ValueError
            frozen = _read(folder / "checks.json", item["checks_sha256"])
            trace = _read(folder / "history.json", item["history_sha256"])
            if item["db_sha256"] is not None:
                _read(folder / "ticket.sqlite", item["db_sha256"])
            return dict(item, seal=seal, history=trace.decode()), frozen
        except (OSError, ValueError, TypeError, KeyError, RecursionError):
            raise HTTPException(409, "Evidence missing or changed. No new request was sent.") from None

    def evidence(run_id, seal):
        latest, frozen = load(run_id, seal)
        runs = [latest]
        if latest["phase"] == "retest":
            base, original = load(latest["baseline"], latest["baseline_seal"])
            if (base["phase"] != "baseline" or base["state"] != "finished"
                    or frozen != original or base["worker_sha256"] != latest["worker_sha256"]):
                raise HTTPException(409, "The recorded retest no longer matches its baseline.")
            runs.insert(0, base)
        return {"runs": runs, "checks": frozen.decode()}

    def brief(item):
        return {name: item[name] for name in ("id", "seal", "phase", "state", "started", "baseline")}

    @app.get("/api/captures")
    def status():
        records = []
        for folder in root.iterdir():
            if not re.fullmatch(RUN_ID, folder.name) or folder.resolve().parent != root:
                continue
            try:
                seal = (folder / "receipt.sha256").read_text(encoding="ascii").strip()
                records.append(brief(evidence(folder.name, seal)["runs"][-1]))
            except (OSError, HTTPException, ValueError):
                records.append({"id": folder.name, "state": "unavailable", "started": ""})
        return {
            "ready": bool(key), "remaining": remaining, "busy": lock.locked(), "nonce": nonce,
            "model": ticket.MODEL, "prompt": ticket.PROMPT, "max_requests": ticket.MAX_REQUESTS,
            "max_output_tokens": ticket.MAX_OUTPUT_TOKENS, "checks_sha256": _hash(checks),
            "records": sorted(records, key=lambda row: row["started"], reverse=True),
        }

    @app.get("/api/captures/{run_id}/{seal}")
    def review(run_id: str, seal: str, metadata: bool = False):
        pair = evidence(run_id, seal)
        # A finished review can load each HTTP history independently. Incomplete
        # attempts only expose their partial evidence in the receipt.
        if metadata and pair["runs"][-1]["state"] == "finished":
            for run in pair["runs"]:
                del run["history"]
        return pair

    @app.get("/api/captures/{run_id}/{seal}/history.json")
    def history(run_id: str, seal: str):
        run = evidence(run_id, seal)["runs"][-1]
        if run["state"] != "finished":
            raise HTTPException(409, "Incomplete capture. Review its receipt instead.")
        return Response(run["history"], media_type="application/json",
                        headers={"Content-Disposition": f'attachment; filename="{run["phase"]}.json"'})

    @app.get("/api/captures/{run_id}/{seal}/files")
    def files(run_id: str, seal: str):
        pair = evidence(run_id, seal)
        if any(item["state"] != "finished" for item in pair["runs"]):
            raise HTTPException(409, "Incomplete capture. Review its receipt instead.")
        output = io.BytesIO()
        with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("checks.json", pair["checks"])
            for item in pair["runs"]:
                archive.writestr(item["phase"] + ".json", item["history"])
        return Response(output.getvalue(), media_type="application/zip",
                        headers={"Content-Disposition": f'attachment; filename="ticket-{run_id[:10]}.zip"'})

    @app.post("/api/captures")
    def start(body: CaptureRequest, request: Request):
        nonlocal nonce, remaining
        if not lock.acquire(blocking=False):
            raise HTTPException(409, "Another capture is running. Open saved captures to check progress.")
        try:
            if not key or not remaining:
                raise HTTPException(403, "Live capture is disabled or the session limit was reached.")
            if request.headers.get("x-capture-nonce") != nonce:
                raise HTTPException(409, "This page is out of date. Reopen saved captures before starting a run.")
            if (body.baseline is None) != (body.seal is None):
                raise HTTPException(400, "A retest requires the baseline ID and its fingerprint.")
            phase = "baseline" if body.baseline is None else "retest"
            if body.baseline:
                base, original = load(body.baseline, body.seal)
                if (base["phase"] != "baseline" or base["state"] != "finished"
                        or original != checks or base["worker_sha256"] != worker):
                    raise HTTPException(409, "A completed baseline with the same agent and checks is required.")
            nonce = secrets.token_hex(24)
            run_id = secrets.token_hex(16)
            folder = root / run_id
            folder.mkdir()
            record = dict(id=run_id, phase=phase, baseline=body.baseline, baseline_seal=body.seal,
                          started=_now(), model=ticket.MODEL, prompt=ticket.PROMPT,
                          worker_sha256=worker, checks_sha256=_store(folder / "checks.json", checks))
            _store(folder / "started.json", _encode(record))
            remaining -= 1
            try:
                outcome = runner(folder, phase, key)
                if key in json.dumps(outcome, ensure_ascii=False) or any(
                        event.get("type") == "reasoning" for event in outcome["history"]):
                    raise ValueError
            except Exception:
                outcome = dict(state="incomplete", history=[], final="", requests=[], persisted="",
                               error="Capture interrupted. Request usage is unknown. No retry was sent.")
            db = folder / "ticket.sqlite"
            if outcome["state"] == "finished" and not db.is_file():
                outcome.update(state="incomplete", error="The independent database is missing.")
            record.update({name: outcome[name] for name in ("state", "error", "final", "persisted", "requests")})
            record.update(finished=_now(), db_sha256=_hash(db.read_bytes()) if db.is_file() else None,
                          history_sha256=_store(folder / "history.json", _encode(outcome["history"])))
            seal = _store(folder / "receipt.json", _encode(record))
            _store(folder / "receipt.sha256", seal.encode("ascii"))
            return brief(dict(record, seal=seal))
        except OSError:
            raise HTTPException(500, "Local storage failed. Check saved captures before starting another run.") from None
        finally:
            lock.release()

    return app
