"""JSON lines over stdin/stdout.

Request:  {"id": 1, "method": "list_windows", "params": {}}
Reply:    {"id": 1, "result": ...}  or  {"id": 1, "error": {"message": "...", "code": "..."}}

Only methods in the handler table can be called. Unexpected exceptions are
logged to stderr and reported with a generic message, so internal details
(paths, tracebacks) do not reach the model.
"""
from __future__ import annotations

import json
import sys
import traceback
from typing import Any, Callable, Dict, IO

from .errors import HelperError

Handler = Callable[[Dict[str, Any]], Any]
MAX_LINE = 1_000_000


def handle_line(line: str, handlers: Dict[str, Handler]) -> Dict[str, Any] | None:
    line = line.strip()
    if not line:
        return None
    if len(line) > MAX_LINE:
        return {"id": None, "error": {"message": "Request too large.", "code": "bad_request"}}
    try:
        request = json.loads(line)
    except json.JSONDecodeError:
        return {"id": None, "error": {"message": "Request is not JSON.", "code": "bad_request"}}
    if not isinstance(request, dict):
        return {"id": None, "error": {"message": "Request must be an object.", "code": "bad_request"}}

    request_id = request.get("id")
    method = request.get("method")
    params = request.get("params", {})
    if not isinstance(method, str) or method not in handlers:
        return {"id": request_id, "error": {"message": f"Unknown method: {method}", "code": "unknown_method"}}
    if not isinstance(params, dict):
        return {"id": request_id, "error": {"message": "params must be an object.", "code": "bad_request"}}

    try:
        return {"id": request_id, "result": handlers[method](params)}
    except HelperError as error:
        reply: Dict[str, Any] = {"message": error.message, "code": error.code}
        if error.data is not None:
            reply["data"] = error.data
        return {"id": request_id, "error": reply}
    except Exception:  # noqa: BLE001 - report safely, log details locally
        traceback.print_exc(file=sys.stderr)
        return {"id": request_id, "error": {"message": f"The helper failed while running {method}.", "code": "failed"}}


def serve(handlers: Dict[str, Handler], stdin: IO[str], stdout: IO[str], ready: Dict[str, Any]) -> None:
    write(stdout, {"ready": True, **ready})
    for line in stdin:
        reply = handle_line(line, handlers)
        if reply is not None:
            write(stdout, reply)


def write(stdout: IO[str], message: Dict[str, Any]) -> None:
    stdout.write(json.dumps(message, ensure_ascii=False) + "\n")
    stdout.flush()
