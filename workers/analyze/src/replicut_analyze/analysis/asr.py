"""Speech recognition behind an interface (PRD 6.1: Chirp in the cloud, faster-whisper locally)."""

from __future__ import annotations

import base64
import json
import os
import re
import urllib.error
import urllib.request
import wave
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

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


OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions"
OPENROUTER_PROMPT = (
    "Transcribe this speech exactly as spoken. It may be Tamil, English or a mix (Tanglish). "
    "Write Tamil words in {script}. Give every word with its start and end time in seconds. "
    'Reply with JSON only: {{"words":[{{"w":"word","s":0.0,"e":0.4}}]}}'
)
Opener = Callable[[urllib.request.Request], Any]


def _urlopen(request: urllib.request.Request) -> Any:
    return urllib.request.urlopen(request, timeout=180)  # noqa: S310 (fixed https URL)


def parse_openrouter_words(content: str) -> list[Word]:
    """Words from a model reply: {"words": [...]}, a bare list, or either inside a code fence."""
    fenced = re.search(r"```(?:json)?\s*(.*?)```", content, re.S)
    data: Any = json.loads(fenced.group(1) if fenced else content)
    items = data if isinstance(data, list) else data.get("words", [])
    out: list[Word] = []
    for item in items:
        try:
            s, e = float(item["s"]), float(item["e"])
            text = str(item["w"]).strip()
        except (KeyError, TypeError, ValueError):
            continue
        if text:
            out.append(Word(text, round(s, 3), round(max(e, s), 3)))
    return out


def openrouter_words(
    wav: Path,
    model: str,
    api_key: str,
    script: str = "Tamil script",
    opener: Opener = _urlopen,
) -> tuple[list[Word], float | None]:
    """One OpenRouter audio-model call: the words with the model's own (rough) times, and cost."""
    body: dict[str, Any] = {
        "model": model,
        "temperature": 0,
        "max_tokens": 8192,  # about 5 minutes of speech; a looping model must not run up the bill
        "usage": {"include": True},
        "provider": {"data_collection": "deny"},
        "response_format": {"type": "json_object"},
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": OPENROUTER_PROMPT.format(script=script)},
                    {
                        "type": "input_audio",
                        "input_audio": {
                            "data": base64.b64encode(wav.read_bytes()).decode(),
                            "format": "wav",
                        },
                    },
                ],
            }
        ],
    }

    def send(payload: dict[str, Any]) -> Any:
        request = urllib.request.Request(
            OPENROUTER_URL,
            data=json.dumps(payload).encode(),
            headers={
                "authorization": f"Bearer {api_key}",
                "content-type": "application/json",
                "http-referer": "https://replicut.ai",
                "x-title": "Replicut",
            },
            method="POST",
        )
        with opener(request) as response:
            return json.loads(response.read())

    try:
        reply = send(body)
    except urllib.error.HTTPError as err:
        if err.code != 400:
            raise
        # Some audio models reject response_format; ask for JSON in the prompt only.
        reply = send({k: v for k, v in body.items() if k != "response_format"})
    content = reply["choices"][0]["message"]["content"] or ""
    cost = reply.get("usage", {}).get("cost")
    return parse_openrouter_words(content), float(cost) if cost is not None else None


class OpenRouterAsr:
    """An audio-capable model on OpenRouter. On Tamil and Tanglish it was far more accurate than
    Whisper (docs/evaluation); its word times are rough, so align_words snaps them to the audio."""

    name = "openrouter"

    def __init__(self, model: str, api_key: str, opener: Opener = _urlopen) -> None:
        self.model = model
        self.api_key = api_key
        self.opener = opener

    def transcribe(self, wav: Path) -> list[Word]:
        try:
            words, _ = openrouter_words(
                wav,
                self.model,
                self.api_key,
                "Tamil script, and English words in Latin letters",
                self.opener,
            )
        except (OSError, ValueError, KeyError, IndexError, TypeError) as err:
            # HTTP and network errors are OSError; a malformed reply is one of the others.
            raise AsrUnavailable(f"{self.model} failed: {type(err).__name__}") from err
        return sorted(words, key=lambda w: w.s)


class FallbackAsr:
    """Tries providers in order; the next one runs when a provider is unavailable."""

    def __init__(self, providers: list[AsrProvider]) -> None:
        self.providers = providers
        self.name = "+".join(p.name for p in providers)

    def transcribe(self, wav: Path) -> list[Word]:
        errors: list[str] = []
        for provider in self.providers:
            try:
                return provider.transcribe(wav)
            except AsrUnavailable as err:
                errors.append(str(err))
        raise AsrUnavailable("; ".join(errors) or "no speech provider")


def provider_from_env() -> AsrProvider:
    """ASR_PROVIDER = openrouter | faster-whisper (default) | none.

    openrouter: ASR_OPENROUTER_MODELS (comma-separated, tried in order) with OPENROUTER_API_KEY,
    then faster-whisper as the fallback. faster-whisper: ASR_MODEL (default large-v3, PRD 6.1)."""
    kind = os.environ.get("ASR_PROVIDER", "faster-whisper")
    if kind == "none":
        return NoAsr()
    language = os.environ.get("ASR_LANGUAGE", "ta") or None
    whisper = FasterWhisperAsr(os.environ.get("ASR_MODEL", "large-v3"), language)
    if kind == "faster-whisper":
        return whisper
    if kind == "openrouter":
        key = os.environ.get("OPENROUTER_API_KEY", "")
        if not key:
            return whisper
        models = os.environ.get(
            "ASR_OPENROUTER_MODELS", "google/gemini-3.8-flash,google/gemini-3.5-flash-lite"
        )
        return FallbackAsr(
            [OpenRouterAsr(m.strip(), key) for m in models.split(",") if m.strip()] + [whisper]
        )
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
