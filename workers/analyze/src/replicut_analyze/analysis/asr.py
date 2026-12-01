"""Speech recognition behind an interface (PRD 6.1: Chirp in the cloud, faster-whisper locally)."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol


@dataclass(frozen=True)
class Word:
    w: str
    s: float
    e: float


class AsrProvider(Protocol):
    """Transcribes a 16 kHz mono WAV into words with start/end seconds."""

    name: str

    def transcribe(self, wav: Path) -> list[Word]: ...


class NoAsr:
    """No speech recognition: an empty transcript. For machines without a speech model."""

    name = "none"

    def transcribe(self, wav: Path) -> list[Word]:
        return []


class FasterWhisperAsr:
    """faster-whisper with word timestamps. The model downloads from Hugging Face on first use."""

    name = "faster-whisper"

    def __init__(self, model: str, language: str | None, compute_type: str = "int8") -> None:
        self.model_name = model
        self.language = language
        self.compute_type = compute_type
        self._model: object | None = None

    def _load(self) -> object:
        if self._model is None:
            from faster_whisper import WhisperModel

            self._model = WhisperModel(
                self.model_name, device="cpu", compute_type=self.compute_type
            )
        return self._model

    def transcribe(self, wav: Path) -> list[Word]:
        from faster_whisper import WhisperModel

        model = self._load()
        assert isinstance(model, WhisperModel)
        segments, _ = model.transcribe(
            str(wav), language=self.language, word_timestamps=True, vad_filter=True
        )
        words: list[Word] = []
        for segment in segments:
            for w in segment.words or []:
                text = w.word.strip()
                if text:
                    words.append(Word(w=text, s=round(float(w.start), 3), e=round(float(w.end), 3)))
        return words


def provider_from_env() -> AsrProvider:
    """ASR_PROVIDER = faster-whisper (default) | none; ASR_MODEL (default large-v3, PRD 6.1)."""
    kind = os.environ.get("ASR_PROVIDER", "faster-whisper")
    if kind == "none":
        return NoAsr()
    if kind == "faster-whisper":
        language = os.environ.get("ASR_LANGUAGE", "ta") or None
        return FasterWhisperAsr(os.environ.get("ASR_MODEL", "large-v3"), language)
    raise ValueError(f"unknown ASR_PROVIDER {kind!r}")


# Non-lexical fillers in English and Tamil speech ("enna", "adhu" are only fillers when alone).
FILLERS = {
    "um",
    "umm",
    "uh",
    "uhh",
    "uhm",
    "er",
    "erm",
    "ah",
    "aah",
    "ahh",
    "hmm",
    "mm",
    "mmm",
    "aa",
    "enna",
    "ennaa",
}


def fillers(words: list[Word]) -> list[Word]:
    return [w for w in words if w.w.lower().strip(".,!?…") in FILLERS]
