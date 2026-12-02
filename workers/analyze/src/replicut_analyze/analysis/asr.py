"""Speech recognition behind an interface (PRD 6.1: Chirp in the cloud, faster-whisper locally)."""

from __future__ import annotations

import os
import wave
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

import numpy as np
import numpy.typing as npt


@dataclass(frozen=True)
class Word:
    w: str
    s: float
    e: float


class AsrProvider(Protocol):
    """Transcribes a 16 kHz mono WAV into words with start/end seconds."""

    name: str

    def transcribe(self, wav: Path) -> list[Word]: ...


class AsrUnavailable(RuntimeError):
    """The speech model could not be loaded (download blocked, cache not writable, ...)."""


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

            try:
                self._model = WhisperModel(
                    self.model_name, device="cpu", compute_type=self.compute_type
                )
            except Exception as err:
                raise AsrUnavailable(
                    f"speech model {self.model_name} could not be loaded: {err}"
                ) from err
        return self._model

    def transcribe(self, wav: Path) -> list[Word]:
        from faster_whisper import WhisperModel

        model = self._load()
        assert isinstance(model, WhisperModel)
        # Pass samples, not a path: faster-whisper's own decoder (PyAV) breaks across av versions.
        segments, _ = model.transcribe(
            read_wav(wav), language=self.language, word_timestamps=True, vad_filter=True
        )
        words: list[Word] = []
        for segment in segments:
            for w in segment.words or []:
                text = w.word.strip()
                if text:
                    words.append(Word(w=text, s=round(float(w.start), 3), e=round(float(w.end), 3)))
        return words


def read_wav(path: Path) -> npt.NDArray[np.float32]:
    """16-bit PCM mono WAV as float32 samples in [-1, 1]."""
    with wave.open(str(path), "rb") as f:
        if f.getsampwidth() != 2 or f.getnchannels() != 1:
            raise ValueError("expected 16-bit mono WAV")
        pcm = np.frombuffer(f.readframes(f.getnframes()), dtype=np.int16)
    return (pcm.astype(np.float32) / 32768.0).copy()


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


def voiced_regions(
    samples: npt.NDArray[np.float32],
    rate: int,
    *,
    window_sec: float = 0.01,
    bridge_sec: float = 0.15,
) -> list[tuple[float, float]]:
    """Stretches of sound from 10 ms RMS energy. Gaps under `bridge_sec` (stop consonants,
    breaths inside a phrase) are joined."""
    hop = max(1, int(rate * window_sec))
    n = len(samples) // hop
    if n == 0:
        return []
    frames = samples[: n * hop].astype(np.float64).reshape(n, hop)
    db = 20 * np.log10(np.sqrt((frames**2).mean(axis=1)) + 1e-10)
    threshold = max(-45.0, float(np.percentile(db, 95)) - 35.0)
    loud = db > threshold
    regions: list[list[float]] = []
    for i, on in enumerate(loud):
        if not on:
            continue
        t = i * window_sec
        if regions and t - regions[-1][1] <= bridge_sec:
            regions[-1][1] = t + window_sec
        else:
            regions.append([t, t + window_sec])
    return [(round(s, 3), round(e, 3)) for s, e in regions if e - s >= 0.06]


def _warp(words: list[Word], regions: list[tuple[float, float]]) -> list[Word]:
    """Fits t' = a*t + b (a in 0.9-1.1, b in -1.5..1.5 s) maximising word/speech overlap. ASR
    word times are often shifted as a whole (e.g. after voice-activity filtering)."""
    ws = np.array([w.s for w in words])
    we = np.array([w.e for w in words])
    rs = np.array([r[0] for r in regions])
    re_ = np.array([r[1] for r in regions])

    def score(a: float, b: float) -> float:
        s = (a * ws + b)[:, None]
        e = (a * we + b)[:, None]
        return float(
            np.clip(np.minimum(e, re_[None, :]) - np.maximum(s, rs[None, :]), 0, None).sum()
        )

    best = (score(1.0, 0.0), 1.0, 0.0)
    for a in np.arange(0.9, 1.1001, 0.01):
        for b in np.arange(-1.5, 1.5001, 0.02):
            value = score(float(a), float(b))
            if value > best[0] + 1e-9:
                best = (value, float(a), float(b))
    _, a, b = best
    return [
        Word(w.w, round(max(0.0, a * w.s + b), 3), round(max(0.0, a * w.e + b), 3)) for w in words
    ]


def align_words(
    words: list[Word], samples: npt.NDArray[np.float32], rate: int, share_penalty: float = 0.1
) -> list[Word]:
    """Snaps ASR word times onto the audio (measure with code). Words are assigned to voiced
    regions in order, maximising total overlap, with a small penalty when two words share a
    region (dynamic programming over regions within 1.5 s of each word). A word alone in its
    region takes the region's bounds; words sharing one keep their split, clipped to it.
    Whisper's own word times absorb pauses and drift by hundreds of milliseconds."""
    regions = voiced_regions(samples, rate)
    if not regions or not words:
        return words
    words = _warp(words, regions)

    def overlap(w: Word, k: int) -> float:
        s, e = regions[k]
        return max(0.0, min(e, w.e) - max(s, w.s))

    def candidates(w: Word) -> list[int]:
        near = [k for k, (s, e) in enumerate(regions) if s <= w.e + 1.5 and e >= w.s - 1.5]
        if near:
            return near
        centre = (w.s + w.e) / 2
        return [min(range(len(regions)), key=lambda k: abs(sum(regions[k]) / 2 - centre))]

    cands = [candidates(w) for w in words]
    # best[i][k] = (score, previous region) for word i ending in region k.
    best: list[dict[int, tuple[float, int]]] = [{k: (overlap(words[0], k), -1) for k in cands[0]}]
    for i in range(1, len(words)):
        row: dict[int, tuple[float, int]] = {}
        for k in cands[i]:
            options = [
                (score - (share_penalty if kp == k else 0.0), kp)
                for kp, (score, _) in best[i - 1].items()
                if kp <= k
            ]
            if not options:  # nothing earlier fits: start fresh at the lowest score
                options = [(min(s for s, _ in best[i - 1].values()) - 1.0, min(best[i - 1]))]
            score, kp = max(options)
            row[k] = (score + overlap(words[i], k), kp)
        best.append(row)

    assigned = [max(best[-1], key=lambda k: best[-1][k][0])]
    for i in range(len(words) - 1, 0, -1):
        assigned.append(best[i][assigned[-1]][1])
    assigned.reverse()

    out: list[Word] = []
    for w, k in zip(words, assigned, strict=True):
        s, e = regions[k]
        if assigned.count(k) == 1:
            out.append(Word(w.w, s, e))
        else:
            ws, we = max(s, w.s), min(e, w.e)
            out.append(Word(w.w, round(ws, 3), round(max(we, ws), 3)))
    return out
