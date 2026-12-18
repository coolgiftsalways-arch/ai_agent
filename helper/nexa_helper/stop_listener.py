"""Listens for Esc anywhere on the PC and feeds the StopSwitch."""
from __future__ import annotations

import sys

from .safety import StopSwitch


def start(stop: StopSwitch) -> bool:
    try:
        from pynput import keyboard
    except Exception:  # noqa: BLE001
        print("[helper] pynput is missing: the Esc stop key is off.", file=sys.stderr)
        return False

    def on_press(key):  # noqa: ANN001
        if key == keyboard.Key.esc:
            stop.key_pressed("esc")
            if stop.stopped:
                print("[helper] Stopped by Esc Esc.", file=sys.stderr, flush=True)

    listener = keyboard.Listener(on_press=on_press)
    listener.daemon = True
    listener.start()
    return True
