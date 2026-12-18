from __future__ import annotations

from typing import List, Optional, Sequence, Tuple


class FakeNode:
    def __init__(self, name: str, control_type: str = "Window", app: str = "notepad", children: Sequence["FakeNode"] = (),
                 value: Optional[str] = None, password: bool = False, enabled: bool = True,
                 rect: Optional[Tuple[int, int, int, int]] = (100, 100, 500, 400), automation_id: str = "",
                 log: Optional[List[str]] = None, foreground_after_focus: bool = True, broken: bool = False):
        self._name = name
        self.control_type = control_type
        self.app = app
        self._children = list(children)
        self._value = value
        self.is_password = password
        self.enabled = enabled
        self._rect = rect
        self.automation_id = automation_id
        self.log = log if log is not None else []
        self._foreground_after_focus = foreground_after_focus
        self._front = False
        self.broken = broken
        self.on_focus = None

    @property
    def name(self) -> str:
        if self.broken:
            raise RuntimeError("element went away")
        return self._name

    def rect(self):
        return self._rect

    def value(self):
        if self._value is None:
            raise RuntimeError("no value pattern")
        return self._value

    def children(self):
        if self.broken:
            raise RuntimeError("element went away")
        return self._children

    def focus(self):
        self.log.append(f"focus:{self._name}")
        self._front = self._foreground_after_focus
        if self.on_focus:
            self.on_focus()

    def click(self):
        self.log.append(f"click:{self._name}")

    def is_foreground(self):
        return self._front


class FakeBackend:
    def __init__(self, windows: Sequence[FakeNode]):
        self.windows = list(windows)

    def top_windows(self):
        return self.windows


class FakeDriver:
    def __init__(self, log: List[str]):
        self.log = log

    def type_text(self, text):
        self.log.append(f"type:{text}")

    def hotkey(self, keys):
        self.log.append("hotkey:" + "+".join(keys))

    def click(self, x, y, button, clicks):
        self.log.append(f"mouse:{x},{y},{button},{clicks}")

    def scroll(self, amount, x, y):
        self.log.append(f"scroll:{amount},{x},{y}")


def notepad(log: Optional[List[str]] = None, **window_options) -> FakeNode:
    log = log if log is not None else []
    menu = FakeNode("", "MenuBar", log=log, children=[
        FakeNode("File", "MenuItem", log=log),
        FakeNode("Edit", "MenuItem", log=log),
    ])
    body = FakeNode("", "Pane", log=log, children=[
        FakeNode("Text editor", "Edit", value="hello world", log=log),
        FakeNode("Password", "Edit", value="SECRET", password=True, log=log),
    ])
    return FakeNode("Notes.txt - Notepad", "Window", log=log, children=[
        menu, body,
        FakeNode("Save", "Button", log=log),
        FakeNode("Save as", "Button", log=log),
        FakeNode("Close", "Button", log=log, enabled=False),
    ], **window_options)
