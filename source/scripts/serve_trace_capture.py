"""Serve Intent Replay's live ticket fixture and saved traces on loopback."""
import argparse
import os
from pathlib import Path
import sys
import webbrowser

import uvicorn
from dotenv import dotenv_values

SOURCE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SOURCE))
from intent_replay.trace_capture import create_app


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8063)
    parser.add_argument("--output", type=Path, default=SOURCE.parent / ".local" / "captures")
    parser.add_argument("--env-file", type=Path, help="Read MODEL_API_KEY in place. Never sent to the browser.")
    parser.add_argument("--max-runs", type=int, choices=range(11), default=2, help="0 for read-only review")
    parser.add_argument("--open", action="store_true", help="Open the local capture page")
    args = parser.parse_args()
    key = ""
    if args.max_runs:
        if args.env_file:
            if not args.env_file.is_file():
                parser.error("Choose an existing private environment file.")
            key = dotenv_values(args.env_file, interpolate=False).get("MODEL_API_KEY") or ""
        else:
            key = os.environ.get("MODEL_API_KEY", "")
    config = uvicorn.Config(create_app(args.output, key, max_runs=args.max_runs), host="127.0.0.1",
                            port=args.port, access_log=False, log_level="warning")
    # Bind before opening so an occupied port cannot send the user to an unrelated service.
    sock = config.bind_socket()
    url = f"http://127.0.0.1:{sock.getsockname()[1]}/"
    print(f"Intent Replay capture · {url} · up to {args.max_runs if key else 0} live runs", flush=True)
    if args.open:
        sock.listen()
        webbrowser.open(url)
    uvicorn.Server(config).run(sockets=[sock])


if __name__ == "__main__":
    main()
