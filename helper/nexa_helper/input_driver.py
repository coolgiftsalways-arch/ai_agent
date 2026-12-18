"""Keyboard and mouse. Windows only; imported lazily.

Typing uses pywinauto (handles any language, including Devanagari).
Hotkeys, clicks and scrolling use pyautogui, with its fail-safe on: moving
the mouse into a screen corner stops it.
"""
from __future__ import annotations

from typing import Sequence

import pyautogui
from pywinauto import keyboard

from .safety import escape_send_keys

pyautogui.FAILSAFE = True
pyautogui.PAUSE = 0.05


# Seconds between typed characters. Faster than this, Windows 11 Notepad and
# other modern apps sometimes drop a key ("hello rom NEXA").
TYPE_PAUSE = 0.04


class RealInput:
    def type_text(self, text: str) -> None:
        keyboard.send_keys(escape_send_keys(text), pause=TYPE_PAUSE, with_spaces=True, with_tabs=True, with_newlines=True)

    def hotkey(self, keys: Sequence[str]) -> None:
        pyautogui.hotkey(*keys)

    def click(self, x: int, y: int, button: str, clicks: int) -> None:
        pyautogui.click(x=x, y=y, button=button, clicks=clicks, interval=0.1)

    def scroll(self, amount: int, x: int, y: int) -> None:
        pyautogui.scroll(amount * 120, x=x, y=y)
