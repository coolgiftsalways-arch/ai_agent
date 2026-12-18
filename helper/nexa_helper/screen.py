"""Reading windows: works on any backend that provides the Node interface.

The real backend (uia_backend.py) wraps pywinauto. Tests use fakes, so all
of the logic here runs on any OS.
"""
from __future__ import annotations

from collections import deque
from typing import Any, Dict, List, Optional, Protocol, Sequence, Tuple

from .errors import HelperError

Rect = Tuple[int, int, int, int]  # left, top, right, bottom (screen pixels)

MAX_DEPTH = 15
MAX_ELEMENTS = 400
VALUE_TYPES = {"Edit", "ComboBox"}
CONTAINER_TYPES = {"Pane", "Group", "Custom"}
# The desktop and the taskbar: never targets for reading or clicking.
IGNORED_WINDOWS = {"Program Manager", "Taskbar"}


class Node(Protocol):
    name: str
    control_type: str
    automation_id: str
    enabled: bool
    is_password: bool
    app: str

    def rect(self) -> Optional[Rect]: ...
    def value(self) -> Optional[str]: ...
    def children(self) -> Sequence["Node"]: ...


class Backend(Protocol):
    def top_windows(self) -> Sequence[Node]: ...


def window_info(window: Node) -> Dict[str, str]:
    return {"title": window.name, "app": window.app}


def visible_windows(backend: Backend) -> List[Node]:
    windows = []
    for window in backend.top_windows():
        try:
            name = (window.name or "").strip()
        except Exception:  # noqa: BLE001 - a window may close while we look
            continue
        if name and name not in IGNORED_WINDOWS:
            windows.append(window)
    return windows


def list_windows(backend: Backend) -> Dict[str, Any]:
    return {"windows": [window_info(w) for w in visible_windows(backend)]}


def find_window(backend: Backend, title: str) -> Node:
    """Exact title first (any case), then a unique partial match."""
    wanted = title.strip().casefold()
    if not wanted:
        raise HelperError("Say which window.", "bad_request")
    windows = visible_windows(backend)
    exact = [w for w in windows if w.name.casefold() == wanted]
    if exact:
        return exact[0]
    partial = [w for w in windows if wanted in w.name.casefold()]
    if len(partial) == 1:
        return partial[0]
    if not partial:
        raise HelperError(f'No open window matches "{title}".', "not_found", {"candidates": []})
    names = ", ".join(f'"{w.name}"' for w in partial)
    raise HelperError(
        f'More than one window matches "{title}": {names}. Which one?',
        "ambiguous",
        {"candidates": [window_info(w) for w in partial]},
    )


def _element(node: Node, depth: int) -> Optional[Dict[str, Any]]:
    value = None
    if node.control_type in VALUE_TYPES and not node.is_password:
        try:
            value = node.value()
        except Exception:  # noqa: BLE001
            value = None
    name = node.name or ""
    if not name.strip() and not value and node.control_type in CONTAINER_TYPES:
        return None  # unnamed layout container: skip it, but still read inside it
    item: Dict[str, Any] = {"type": node.control_type, "name": name, "depth": depth, "enabled": bool(node.enabled)}
    if node.automation_id:
        item["id"] = node.automation_id
    if value:
        item["value"] = value[:300]
    rect = node.rect()
    if rect:
        left, top, right, bottom = rect
        item["rect"] = [left, top, right - left, bottom - top]
    return item


def walk(window: Node, max_elements: int):
    """Breadth-first walk. Yields (node, depth, element-dict-or-None)."""
    queue = deque([(window, 0)])
    while queue:
        node, depth = queue.popleft()
        if depth > 0:
            try:
                yield node, depth, _element(node, depth)
            except Exception:  # noqa: BLE001 - element vanished
                continue
        if depth < MAX_DEPTH:
            try:
                children = node.children()
            except Exception:  # noqa: BLE001
                children = []
            for child in children:
                queue.append((child, depth + 1))


def read_window(backend: Backend, title: str, max_elements: int = 150) -> Dict[str, Any]:
    max_elements = max(1, min(MAX_ELEMENTS, int(max_elements)))
    try:
        window = find_window(backend, title)
    except HelperError as error:
        if error.code in ("not_found", "ambiguous"):
            data = error.data if isinstance(error.data, dict) else {}
            return {"error": "none" if error.code == "not_found" else "ambiguous", "candidates": data.get("candidates", [])}
        raise
    elements: List[Dict[str, Any]] = []
    truncated = False
    for _node, _depth, item in walk(window, max_elements):
        if item is None:
            continue
        if len(elements) >= max_elements:
            truncated = True
            break
        elements.append(item)
    return {"window": window_info(window), "elements": elements, "truncated": truncated}


def find_element(window: Node, name: str, control_type: Optional[str] = None, index: int = 1) -> Node:
    """Find an element by its name (any case) and optional type.

    Exact names win over partial ones. With several matches, `index` picks
    one (1 = first in reading order); otherwise the caller is asked to choose.
    """
    wanted = name.strip().casefold()
    if not wanted:
        raise HelperError("Say which element.", "bad_request")
    kind = (control_type or "").strip().casefold()
    exact: List[Node] = []
    partial: List[Node] = []
    for node, _depth, _item in walk(window, MAX_ELEMENTS * 5):
        try:
            if kind and node.control_type.casefold() != kind:
                continue
            label = (node.name or "").casefold()
        except Exception:  # noqa: BLE001
            continue
        if label == wanted:
            exact.append(node)
        elif wanted in label:
            partial.append(node)
    matches = exact or partial
    described = f'"{name}"' + (f" ({control_type})" if control_type else "")
    if not matches:
        raise HelperError(f"No element named {described} in that window.", "not_found")
    if len(matches) > 1 and index == 1 and not exact:
        options = ", ".join(f'"{m.name}" ({m.control_type})' for m in matches[:10])
        raise HelperError(f"Several elements match {described}: {options}. Which one?", "ambiguous")
    if index < 1 or index > len(matches):
        raise HelperError(f"There are only {len(matches)} elements matching {described}.", "bad_request")
    return matches[index - 1]
