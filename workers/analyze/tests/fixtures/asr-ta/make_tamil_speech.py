"""Builds labelled Tamil and code-mixed (Tanglish) clips with exact word times.

Each word is synthesised on its own with espeak-ng (Tamil words with the `ta` voice, English words
with `en-us`), trimmed and joined with fixed gaps. Labels use Tamil script for Tamil words and Latin
letters for English words. Synthetic voices: a smoke test for Tamil script and code-switching, not a
substitute for real labelled recordings. Needs espeak-ng and ffmpeg:
    python tests/fixtures/asr-ta/make_tamil_speech.py
"""

from __future__ import annotations

import json
import subprocess
import tempfile
import wave
from pathlib import Path

import numpy as np

RATE = 16000
GAP_SEC = 0.35
LEAD_SEC = 0.5
HERE = Path(__file__).resolve().parent

CLIPS = {
    # "Hello friends, today I will tell you one tip."
    "tamil_speech": [
        ("வணக்கம்", "ta"),
        ("நண்பர்களே", "ta"),
        ("இன்று", "ta"),
        ("ஒரு", "ta"),
        ("டிப்ஸ்", "ta"),
        ("சொல்கிறேன்", "ta"),
    ],
    # "Are you going to start a business? Avoid these three mistakes."
    "tanglish_mixed": [
        ("business", "en-us"),
        ("start", "en-us"),
        ("பண்ண", "ta"),
        ("போறீங்களா", "ta"),
        ("இந்த", "ta"),
        ("மூணு", "ta"),
        ("mistakes", "en-us"),
        ("avoid", "en-us"),
        ("பண்ணுங்க", "ta"),
    ],
}


def synth(word: str, voice: str, tmp: Path) -> np.ndarray:
    raw = tmp / "w.wav"
    subprocess.run(["espeak-ng", "-v", voice, "-s", "140", "-w", str(raw), word], check=True)
    pcm = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(raw), "-ac", "1", "-ar", str(RATE), "-f", "s16le", "-"],
        check=True,
        capture_output=True,
    ).stdout
    audio = np.frombuffer(pcm, dtype=np.int16)
    loud = np.flatnonzero(np.abs(audio) > 300)
    return audio[loud[0] : loud[-1] + 1]


def build(name: str, words: list[tuple[str, str]]) -> None:
    labels, parts = [], [np.zeros(int(LEAD_SEC * RATE), dtype=np.int16)]
    t = LEAD_SEC
    with tempfile.TemporaryDirectory() as d:
        for word, voice in words:
            audio = synth(word, voice, Path(d))
            labels.append({"w": word, "s": round(t, 3), "e": round(t + len(audio) / RATE, 3)})
            parts += [audio, np.zeros(int(GAP_SEC * RATE), dtype=np.int16)]
            t += len(audio) / RATE + GAP_SEC
    with wave.open(str(HERE / f"{name}.wav"), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(RATE)
        out.writeframes(np.concatenate(parts).tobytes())
    (HERE / f"{name}.json").write_text(json.dumps(labels, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    for clip, clip_words in CLIPS.items():
        build(clip, clip_words)
