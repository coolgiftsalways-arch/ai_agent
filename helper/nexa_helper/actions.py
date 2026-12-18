"""Screen actions: click, type, press keys, click a point, scroll.

Every action:
  1. refuses if you pressed Esc twice (StopSwitch),
  2. finds the window and refuses unless its app is in screen.allowedApps,
  3. brings the window to the front and refuses if it is not in front,
  4. checks the stop switch once more, then acts.
The agent also asks for your approval before calling any of these.
"""
from __future__ import annotations

from typing import Any, Dict, Optional, Protocol, Sequence

from .errors import HelperError
from .safety import AppAllowlist, StopSwitch, check_text, describe, parse_keys, point_in_window
from .screen import Backend, Node, find_element, find_window


class ActionNode(Node, Protocol):
    def focus(self) -> None: ...
    def click(self) -> None: ...
    def is_foreground(self) -> bool: ...


class InputDriver(Protocol):
    def type_text(self, text: str) -> None: ...
    def hotkey(self, keys: Sequence[str]) -> None: ...
    def click(self, x: int, y: int, button: str, clicks: int) -> None: ...
    def scroll(self, amount: int, x: int, y: int) -> None: ...


def _str(params: Dict[str, Any], key: str, required: bool = True) -> Optional[str]:
    value = params.get(key)
    if value is None and not required:
        return None
    if not isinstance(value, str) or not value.strip():
        raise HelperError(f"{key} must be a non-empty string.", "bad_request")
    return value.strip() if key != "text" else value


def _int(params: Dict[str, Any], key: str, low: int, high: int, default: Optional[int] = None) -> int:
    value = params.get(key, default)
    if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
        raise HelperError(f"{key} must be a whole number from {low} to {high}.", "bad_request")
    return value


class Actions:
    def __init__(self, backend: Backend, driver: InputDriver, allowlist: AppAllowlist, stop: StopSwitch):
        self.backend = backend
        self.driver = driver
        self.allowlist = allowlist
        self.stop = stop

    def _window(self, params: Dict[str, Any]) -> ActionNode:
        self.stop.check()
        window = find_window(self.backend, _str(params, "title"))  # type: ignore[arg-type]
        self.allowlist.check(window)
        return window  # type: ignore[return-value]

    def _bring_to_front(self, window: ActionNode) -> None:
        window.focus()
        if not window.is_foreground():
            raise HelperError(f'Could not bring "{window.name}" to the front, so nothing was done.', "failed")
        self.stop.check()

    def click(self, params: Dict[str, Any]) -> Dict[str, Any]:
        window = self._window(params)
        node = find_element(
            window,
            _str(params, "element"),  # type: ignore[arg-type]
            _str(params, "controlType", required=False),
            _int(params, "index", 1, 50, default=1),
        )
        if not node.enabled:
            raise HelperError(f'"{node.name}" is disabled right now.', "failed")
        self._bring_to_front(window)
        node.click()  # type: ignore[attr-defined]
        return {"message": f'Clicked "{node.name}" ({node.control_type}) in "{window.name}".'}

    def type_text(self, params: Dict[str, Any]) -> Dict[str, Any]:
        text = check_text(params.get("text"))  # type: ignore[arg-type]
        window = self._window(params)
        element = _str(params, "element", required=False)
        target = None
        if element:
            target = find_element(window, element, _str(params, "controlType", required=False),
                                  _int(params, "index", 1, 50, default=1))
            if target.is_password:
                raise HelperError("NEXA does not type into password boxes.", "not_allowed")
        self._bring_to_front(window)
        if target is not None:
            target.focus()  # type: ignore[attr-defined]
        self.stop.check()
        self.driver.type_text(text)
        where = f'"{target.name}" in ' if target is not None else ""
        return {"message": f'Typed {len(text)} characters into {where}"{window.name}".'}

    def press_keys(self, params: Dict[str, Any]) -> Dict[str, Any]:
        keys = parse_keys(_str(params, "keys"))  # type: ignore[arg-type]
        window = self._window(params)
        self._bring_to_front(window)
        self.driver.hotkey(keys)
        return {"message": f'Pressed {describe(keys)} in "{window.name}".'}

    def mouse_click(self, params: Dict[str, Any]) -> Dict[str, Any]:
        x = _int(params, "x", 0, 20000)
        y = _int(params, "y", 0, 20000)
        button = params.get("button", "left")
        if button not in ("left", "right"):
            raise HelperError("button must be left or right.", "bad_request")
        double = params.get("double", False)
        if not isinstance(double, bool):
            raise HelperError("double must be true or false.", "bad_request")
        window = self._window(params)
        sx, sy = point_in_window(window.rect(), x, y)
        self._bring_to_front(window)
        self.driver.click(sx, sy, button, 2 if double else 1)
        kind = "Double-clicked" if double else ("Right-clicked" if button == "right" else "Clicked")
        return {"message": f'{kind} at ({x}, {y}) in "{window.name}".'}

    def scroll(self, params: Dict[str, Any]) -> Dict[str, Any]:
        amount = _int(params, "amount", -20, 20)
        if amount == 0:
            raise HelperError("amount must not be 0.", "bad_request")
        window = self._window(params)
        rect = window.rect()
        if rect is None:
            raise HelperError("That window has no position on screen (is it minimized?).", "failed")
        left, top, right, bottom = rect
        self._bring_to_front(window)
        self.driver.scroll(amount, (left + right) // 2, (top + bottom) // 2)
        return {"message": f'Scrolled {"up" if amount > 0 else "down"} {abs(amount)} in "{window.name}".'}
