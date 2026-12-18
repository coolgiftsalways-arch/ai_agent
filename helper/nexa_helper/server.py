"""Builds the method table and runs the helper.

Settings arrive from the agent as environment variables:
  NEXA_ALLOWED_APPS     JSON list of app names screen actions may touch
  NEXA_OCR_LANGUAGES    JSON list of EasyOCR language codes (default ["en"])
  NEXA_VOICE_MODEL      faster-whisper model size (default "base")
  NEXA_VOICE_LANGUAGE   language code, or empty to detect
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys
import traceback
from typing import Any, Callable, Dict, List, Optional

from . import PROTOCOL_VERSION
from .actions import Actions
from .errors import HelperError
from .ocr import Ocr
from .protocol import Handler, serve
from .safety import AppAllowlist, StopSwitch
from .screen import list_windows, read_window
from .voice import Voice


def _json_list(name: str, default: List[str]) -> List[str]:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        value = json.loads(raw)
    except json.JSONDecodeError:
        return default
    return [str(v) for v in value] if isinstance(value, list) else default


def features() -> Dict[str, bool]:
    def has(module: str) -> bool:
        try:
            return importlib.util.find_spec(module) is not None
        except (ImportError, ValueError):
            return False

    windows = sys.platform == "win32"
    return {
        "screen": windows and has("pywinauto") and has("psutil"),
        "input": windows and has("pyautogui") and has("pywinauto"),
        "stopKey": has("pynput"),
        "ocr": windows and has("easyocr") and has("pyautogui"),
        "voice": has("faster_whisper") and has("sounddevice"),
    }


def _stopped_by_failsafe(error: Exception) -> bool:
    return type(error).__name__ == "FailSafeException"


def build_handlers(
    backend_factory: Callable[[], Any],
    driver_factory: Callable[[], Any],
    stop: StopSwitch,
    allowlist: AppAllowlist,
    ocr: Ocr,
    voice: Voice,
    feature_flags: Optional[Dict[str, bool]] = None,
) -> Dict[str, Handler]:
    cache: Dict[str, Any] = {}

    def backend():
        if "backend" not in cache:
            if sys.platform != "win32" and backend_factory is _real_backend:
                raise HelperError("Screen reading and control work on Windows only.", "unsupported")
            cache["backend"] = backend_factory()
        return cache["backend"]

    def actions() -> Actions:
        if "actions" not in cache:
            cache["actions"] = Actions(backend(), driver_factory(), allowlist, stop)
        return cache["actions"]

    def guarded(method: Callable[[Actions, Dict[str, Any]], Any]) -> Handler:
        def run(params: Dict[str, Any]) -> Any:
            try:
                return method(actions(), params)
            except HelperError:
                raise
            except Exception as error:  # noqa: BLE001
                if _stopped_by_failsafe(error):
                    stop.stop()
                    raise HelperError("Stopped: the mouse was moved into a screen corner.", "stopped") from error
                raise
        return run

    def max_elements(params: Dict[str, Any]) -> int:
        value = params.get("maxElements", 150)
        if isinstance(value, bool) or not isinstance(value, int):
            raise HelperError("maxElements must be a whole number.", "bad_request")
        return value

    def title(params: Dict[str, Any]) -> str:
        value = params.get("title")
        if not isinstance(value, str) or not value.strip():
            raise HelperError("title must be a non-empty string.", "bad_request")
        return value

    return {
        "ping": lambda params: {"ok": True},
        "status": lambda params: {
            "features": feature_flags if feature_flags is not None else features(),
            "stopped": stop.stopped,
            "allowedApps": sorted(allowlist.apps),
        },
        "list_windows": lambda params: list_windows(backend()),
        "read_window": lambda params: read_window(backend(), title(params), max_elements(params)),
        "ocr_window": lambda params: ocr.read_window(backend(), title(params)),
        "click": guarded(lambda a, p: a.click(p)),
        "type_text": guarded(lambda a, p: a.type_text(p)),
        "press_keys": guarded(lambda a, p: a.press_keys(p)),
        "mouse_click": guarded(lambda a, p: a.mouse_click(p)),
        "scroll": guarded(lambda a, p: a.scroll(p)),
        "reset_stop": lambda params: (stop.reset(), {"stopped": False})[1],
        "listen": voice.listen,
    }


_INSTALL_HINT = r"Install it with: helper\.venv\Scripts\pip install -r helper\requirements.txt"


def _import_failed(part: str, error: ImportError) -> HelperError:
    """Say what really failed: a missing package, or one that is installed but broken."""
    traceback.print_exc(file=sys.stderr)
    if isinstance(error, ModuleNotFoundError):
        return HelperError(f"A {part} package is missing ({error.name}). {_INSTALL_HINT}", "not_installed")
    return HelperError(f"A {part} package failed to load: {error}", "not_installed")


def _forget_modules(*prefixes: str) -> None:
    for name in [n for n in sys.modules if n.startswith(prefixes)]:
        del sys.modules[name]


def _real_backend():
    try:
        from .uia_backend import UiaBackend
    except ImportError:
        # The first use builds comtypes' UI Automation wrappers (comtypes.gen),
        # which can fail halfway once. Forget the half-loaded modules and retry.
        print("[helper] Loading UI Automation failed once; retrying.", file=sys.stderr, flush=True)
        _forget_modules("pywinauto", "comtypes", "nexa_helper.uia_backend")
        try:
            from .uia_backend import UiaBackend
        except ImportError as error:
            raise _import_failed("screen", error) from error
    return UiaBackend()


def _real_driver():
    try:
        from .input_driver import RealInput
    except ImportError as error:
        raise _import_failed("mouse/keyboard", error) from error
    return RealInput()


def main() -> None:
    try:
        sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
        sys.stdin.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    except AttributeError:
        pass
    stop = StopSwitch()
    flags = features()
    flags["stopKey"] = False
    if sys.platform == "win32":
        from .stop_listener import start

        flags["stopKey"] = start(stop)
    handlers = build_handlers(
        _real_backend,
        _real_driver,
        stop,
        AppAllowlist(_json_list("NEXA_ALLOWED_APPS", [])),
        Ocr(_json_list("NEXA_OCR_LANGUAGES", ["en"])),
        Voice(os.environ.get("NEXA_VOICE_MODEL", "base") or "base", os.environ.get("NEXA_VOICE_LANGUAGE") or None),
        feature_flags=flags,
    )
    serve(handlers, sys.stdin, sys.stdout, {"version": PROTOCOL_VERSION, "features": flags})
