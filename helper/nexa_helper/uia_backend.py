"""Windows UI Automation through pywinauto. Windows only; imported lazily."""
from __future__ import annotations

from typing import Dict, List, Optional

import psutil
import win32gui
import win32process
from pywinauto.controls.uiawrapper import UIAWrapper
from pywinauto.uia_defines import IUIA, get_elem_interface
from pywinauto.uia_element_info import UIAElementInfo

from .screen import Rect

_app_names: Dict[int, str] = {}


def _app_name(pid: int) -> str:
    if pid not in _app_names:
        try:
            _app_names[pid] = psutil.Process(pid).name().removesuffix(".exe")
        except (psutil.Error, OSError):
            _app_names[pid] = ""
    return _app_names[pid]


class UiaNode:
    """One element (window, button, text box...) seen through UI Automation."""

    def __init__(self, info: UIAElementInfo):
        self.info = info

    @property
    def name(self) -> str:
        return self.info.name or ""

    @property
    def control_type(self) -> str:
        return self.info.control_type or ""

    @property
    def automation_id(self) -> str:
        return self.info.automation_id or ""

    @property
    def enabled(self) -> bool:
        return bool(self.info.enabled)

    @property
    def is_password(self) -> bool:
        try:
            return bool(self.info.element.CurrentIsPassword)
        except Exception:  # noqa: BLE001
            return True  # if we cannot tell, treat it as a password box

    @property
    def app(self) -> str:
        return _app_name(self.info.process_id)

    def rect(self) -> Optional[Rect]:
        r = self.info.rectangle
        if r.right <= r.left or r.bottom <= r.top:
            return None
        return (r.left, r.top, r.right, r.bottom)

    def value(self) -> Optional[str]:
        return str(get_elem_interface(self.info.element, "Value").CurrentValue)

    def children(self) -> List["UiaNode"]:
        walker = IUIA().iuia.ControlViewWalker
        result: List[UiaNode] = []
        child = walker.GetFirstChildElement(self.info.element)
        while child:
            result.append(UiaNode(UIAElementInfo(child)))
            child = walker.GetNextSiblingElement(child)
        return result

    # Actions
    def focus(self) -> None:
        UIAWrapper(self.info).set_focus()

    def click(self) -> None:
        wrapper = UIAWrapper(self.info)
        try:
            wrapper.invoke()  # press it without moving the mouse, when the control allows
        except Exception:  # noqa: BLE001 - no Invoke pattern: click its centre instead
            wrapper.click_input()

    def is_foreground(self) -> bool:
        foreground = win32gui.GetForegroundWindow()
        if not foreground:
            return False
        handle = self.info.handle
        if handle:
            return foreground == handle or win32gui.GetAncestor(foreground, 2) == handle  # GA_ROOT
        _thread, pid = win32process.GetWindowThreadProcessId(foreground)
        return pid == self.info.process_id


class UiaBackend:
    def top_windows(self) -> List[UiaNode]:
        return [UiaNode(info) for info in UIAElementInfo().children()]
