"""Speech to text with faster-whisper (optional).

Records from the default microphone for a few seconds and transcribes on
the CPU, so the graphics card stays free for Ollama.
Install with: pip install -r requirements-voice.txt
"""
from __future__ import annotations

import sys
from typing import Any, Callable, Dict, Optional

from .errors import HelperError

SAMPLE_RATE = 16000


class Voice:
    def __init__(self, model_size: str = "base", language: Optional[str] = None,
                 recorder: Optional[Callable[[float], Any]] = None, model_factory: Optional[Callable] = None):
        self.model_size = model_size
        self.language = language or None
        self._recorder = recorder
        self._model_factory = model_factory
        self._model = None

    def _model_instance(self):
        if self._model is None:
            factory = self._model_factory
            if factory is None:
                try:
                    from faster_whisper import WhisperModel
                except ImportError as error:
                    raise HelperError(
                        "Voice is not installed. Run: helper\\.venv\\Scripts\\pip install -r helper\\requirements-voice.txt",
                        "not_installed",
                    ) from error
                factory = lambda size: WhisperModel(size, device="cpu", compute_type="int8")  # noqa: E731
            self._model = factory(self.model_size)
        return self._model

    def _record(self, seconds: float):
        if self._recorder is not None:
            return self._recorder(seconds)
        try:
            import sounddevice as sd
        except ImportError as error:
            raise HelperError(
                "Voice is not installed. Run: helper\\.venv\\Scripts\\pip install -r helper\\requirements-voice.txt",
                "not_installed",
            ) from error
        try:
            audio = sd.rec(int(seconds * SAMPLE_RATE), samplerate=SAMPLE_RATE, channels=1, dtype="float32")
            sd.wait()
        except Exception as error:  # noqa: BLE001
            raise HelperError("Could not record from the microphone. Is one connected and allowed?", "failed") from error
        return audio.reshape(-1)

    def listen(self, params: Dict[str, Any]) -> Dict[str, Any]:
        seconds = params.get("seconds", 6)
        if isinstance(seconds, bool) or not isinstance(seconds, (int, float)) or not 1 <= seconds <= 30:
            raise HelperError("seconds must be from 1 to 30.", "bad_request")
        model = self._model_instance()  # load before recording, so you are not cut off
        print(f"Listening for {seconds:g} seconds. Speak now.", file=sys.stderr, flush=True)
        audio = self._record(float(seconds))
        segments, info = model.transcribe(audio, language=self.language, vad_filter=True, beam_size=1)
        text = " ".join(segment.text.strip() for segment in segments).strip()
        return {"text": text, "language": getattr(info, "language", None)}
