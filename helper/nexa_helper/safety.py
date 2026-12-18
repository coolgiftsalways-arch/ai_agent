"""Safety rules for every action that changes something on screen.

Checked here in the helper, and again in the TypeScript agent, so a bug in
one place is not enough to let the model act outside what you allowed.
"""
from __future__ import annotations

import threading
import time
from typing import Callable, Iterable, List, Optional, Sequence, Tuple

from .errors import HelperError
from .screen import Node, Rect

MAX_TYPED_CHARS = 2000

# Key names the agent may press. No Windows key: Win+R and friends would let
# it open other programs, outside the apps you allowed.
ALLOWED_KEYS = (
    {chr(c) for c in range(ord("a"), ord("z") + 1)}
    | {str(d) for d in range(10)}
    | {f"f{n}" for n in range(1, 13)}
    | {
        "enter", "tab", "esc", "escape", "backspace", "delete", "insert", "space",
        "home", "end", "pageup", "pagedown", "up", "down", "left", "right",
        "ctrl", "shift", "alt",
        "-", "=", "[", "]", ";", "'", ",", ".", "/", "\\", "`",
    }
)
MODIFIERS = {"ctrl", "shift", "alt"}
BLOCKED_COMBOS = [{"ctrl", "alt", "delete"}, {"ctrl", "shift", "esc"}]


def normalize_app(name: str) -> str:
    name = name.strip().casefold()
    return name[:-4] if name.endswith(".exe") else name


class AppAllowlist:
    def __init__(self, apps: Iterable[str]):
        self.apps = {normalize_app(a) for a in apps if a and a.strip()}

    def check(self, window: Node) -> None:
        if not self.apps:
            raise HelperError(
                "Screen control is off. List the apps it may control in screen.allowedApps in nexa.config.json.",
                "not_allowed",
            )
        app = normalize_app(window.app or "")
        if app not in self.apps:
            allowed = ", ".join(sorted(self.apps))
            raise HelperError(
                f'"{window.name}" belongs to {app or "an unknown app"}, which is not in screen.allowedApps ({allowed}).',
                "not_allowed",
            )


def parse_keys(keys: str) -> List[str]:
    """'ctrl+shift+s' -> ['ctrl', 'shift', 's'], refusing anything not allowed."""
    parts = [p.strip().casefold() for p in keys.split("+")]
    if not parts or any(not p for p in parts) or len(parts) > 4:
        raise HelperError(f'"{keys}" is not a key combination like "ctrl+s" or "enter".', "bad_request")
    for part in parts:
        if part not in ALLOWED_KEYS:
            raise HelperError(f'The key "{part}" is not allowed.', "not_allowed")
    if len(set(parts)) != len(parts):
        raise HelperError(f'"{keys}" repeats a key.', "bad_request")
    if all(p in MODIFIERS for p in parts) and len(parts) > 1:
        raise HelperError(f'"{keys}" has no key to press with the modifiers.', "bad_request")
    if any(set(parts) >= combo for combo in BLOCKED_COMBOS):
        raise HelperError(f'"{keys}" is blocked.', "not_allowed")
    return ["esc" if p == "escape" else p for p in parts]


def check_text(text: str) -> str:
    if not isinstance(text, str) or not text:
        raise HelperError("Say what to type.", "bad_request")
    if len(text) > MAX_TYPED_CHARS:
        raise HelperError(f"That is too much text to type at once (over {MAX_TYPED_CHARS} characters).", "bad_request")
    if any(ord(c) < 32 and c not in "\n\t" for c in text):
        raise HelperError("The text contains control characters.", "bad_request")
    return text


def point_in_window(rect: Optional[Rect], x: int, y: int) -> Tuple[int, int]:
    """Turn a point relative to the window into screen coordinates, if it is inside."""
    if rect is None:
        raise HelperError("That window has no position on screen (is it minimized?).", "failed")
    left, top, right, bottom = rect
    if x < 0 or y < 0 or left + x >= right or top + y >= bottom:
        raise HelperError(
            f"Point ({x}, {y}) is outside the window, which is {right - left}x{bottom - top}.", "bad_request"
        )
    return left + x, top + y


class StopSwitch:
    """Press Esc twice within a second to stop screen actions.

    Once stopped, every action is refused until the next request you send
    (the agent calls reset() then). Reading the screen still works.
    """

    def __init__(self, clock: Callable[[], float] = time.monotonic, window: float = 1.0):
        self._clock = clock
        self._window = window
        self._last_esc: Optional[float] = None
        self._stopped = threading.Event()

    def key_pressed(self, key_name: str) -> None:
        if key_name != "esc":
            return
        now = self._clock()
        if self._last_esc is not None and now - self._last_esc <= self._window:
            self._stopped.set()
            self._last_esc = None
        else:
            self._last_esc = now

    def stop(self) -> None:
        self._stopped.set()

    @property
    def stopped(self) -> bool:
        return self._stopped.is_set()

    def reset(self) -> None:
        self._stopped.clear()
        self._last_esc = None

    def check(self) -> None:
        if self.stopped:
            raise HelperError("Stopped: you pressed Esc twice. Send a new request to continue.", "stopped")


def escape_send_keys(text: str) -> str:
    """Escape text for pywinauto's send_keys so it types literally."""
    special = set("{}+^%~()[]")
    return "".join("{" + c + "}" if c in special else c for c in text)


def describe(keys: Sequence[str]) -> str:
    return "+".join(keys)
