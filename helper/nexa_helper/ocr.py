"""Read text from a window's pixels with EasyOCR (optional).

Useful for apps whose text UI Automation cannot see (games, images,
canvas-drawn pages). Install with: pip install -r requirements-ocr.txt
"""
from __future__ import annotations

from typing import Any, Callable, Dict, List, Optional, Sequence

from .errors import HelperError
from .screen import Backend, find_window

MAX_LINES = 200


class Ocr:
    def __init__(self, languages: Sequence[str], screenshot: Optional[Callable] = None, reader_factory: Optional[Callable] = None):
        self.languages = list(languages) or ["en"]
        self._screenshot = screenshot
        self._reader_factory = reader_factory
        self._reader = None

    def _reader_instance(self):
        if self._reader is None:
            factory = self._reader_factory
            if factory is None:
                try:
                    import easyocr  # noqa: WPS433 - heavy, load on first use
                except ImportError as error:
                    raise HelperError(
                        "OCR is not installed. Run: helper\\.venv\\Scripts\\pip install -r helper\\requirements-ocr.txt",
                        "not_installed",
                    ) from error
                factory = lambda langs: easyocr.Reader(langs, gpu=False, verbose=False)  # noqa: E731
            self._reader = factory(self.languages)
        return self._reader

    def _grab(self, region):
        if self._screenshot is not None:
            return self._screenshot(region)
        import numpy as np
        import pyautogui

        return np.array(pyautogui.screenshot(region=region))

    def read_window(self, backend: Backend, title: str) -> Dict[str, Any]:
        window = find_window(backend, title)
        rect = window.rect()
        if rect is None:
            raise HelperError("That window has no position on screen (is it minimized?).", "failed")
        left, top, right, bottom = rect
        # Read-only: the window is not brought to the front, so anything
        # covering it is what gets read.
        image = self._grab((left, top, right - left, bottom - top))
        lines: List[Dict[str, Any]] = []
        for box, text, confidence in self._reader_instance().readtext(image):
            xs = [int(p[0]) for p in box]
            ys = [int(p[1]) for p in box]
            lines.append({
                "text": str(text),
                "confidence": round(float(confidence), 2),
                "rect": [min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys)],
            })
        lines.sort(key=lambda line: (line["rect"][1] // 10, line["rect"][0]))
        return {
            "window": {"title": window.name, "app": window.app},
            "lines": lines[:MAX_LINES],
            "truncated": len(lines) > MAX_LINES,
        }
