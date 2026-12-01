"""Builds labelled_speech.wav + labelled_speech.json: synthetic speech with exact word times.

Each word is synthesised on its own with espeak-ng, trimmed of silence, and joined with fixed
gaps, so every word's start and end is known exactly. Needs espeak-ng and ffmpeg. Run:
    python tests/fixtures/make_labelled_speech.py
"""

from __future__ import annotations

import json
import subprocess
import tempfile
import wave
from pathlib import Path

import numpy as np

WORDS = [
    "please",
    "upload",
    "your",
    "reference",
    "video",
    "and",
    "then",
    "press",
    "create",
    "today",
]
RATE = 16000
GAP_SEC = 0.35
LEAD_SEC = 0.5
HERE = Path(__file__).resolve().parent


def synth(word: str, tmp: Path) -> np.ndarray:
    raw = tmp / f"{word}.wav"
    subprocess.run(["espeak-ng", "-v", "en-us", "-s", "150", "-w", str(raw), word], check=True)
    pcm = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(raw), "-ac", "1", "-ar", str(RATE), "-f", "s16le", "-"],
        check=True,
        capture_output=True,
    ).stdout
    audio = np.frombuffer(pcm, dtype=np.int16)
    loud = np.flatnonzero(np.abs(audio) > 300)
    return audio[loud[0] : loud[-1] + 1]


def main() -> None:
    labels, parts = [], [np.zeros(int(LEAD_SEC * RATE), dtype=np.int16)]
    t = LEAD_SEC
    with tempfile.TemporaryDirectory() as d:
        for word in WORDS:
            audio = synth(word, Path(d))
            labels.append({"w": word, "s": round(t, 3), "e": round(t + len(audio) / RATE, 3)})
            parts += [audio, np.zeros(int(GAP_SEC * RATE), dtype=np.int16)]
            t += len(audio) / RATE + GAP_SEC
    pcm = np.concatenate(parts)
    with wave.open(str(HERE / "labelled_speech.wav"), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(RATE)
        out.writeframes(pcm.tobytes())
    (HERE / "labelled_speech.json").write_text(json.dumps(labels, indent=2) + "\n")


if __name__ == "__main__":
    main()
