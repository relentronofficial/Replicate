"""Engine 7: music under the voice is measured with the voice separated out."""

from __future__ import annotations

import numpy as np
import numpy.typing as npt
import pytest

from replicut_analyze.analysis import music

SR = 22050


def _tone(freq: float, seconds: float, amp: float) -> npt.NDArray[np.float32]:
    t = np.arange(int(seconds * SR)) / SR
    return (amp * np.sin(2 * np.pi * freq * t)).astype(np.float32)


def _loop(seconds: float) -> npt.NDArray[np.float32]:
    """120 BPM: a kick on each beat over an A minor chord (A, C, E)."""
    n = int(seconds * SR)
    out = np.zeros(n, np.float32)
    for f in (220.0, 261.63, 329.63, 440.0):
        out += _tone(f, seconds, 0.05)
    kick = np.exp(-np.arange(int(0.12 * SR)) / (0.02 * SR)) * np.sin(
        2 * np.pi * 60 * np.arange(int(0.12 * SR)) / SR
    )
    for b in np.arange(0, seconds, 0.5):
        a = int(b * SR)
        seg = kick[: max(0, min(len(kick), n - a))]
        out[a : a + len(seg)] += 0.6 * seg.astype(np.float32)
    return out


def _speech(seconds: float, seed: int = 1) -> npt.NDArray[np.float32]:
    """Non-repeating "syllables": harmonic bursts at random pitches with short gaps."""
    rng = np.random.default_rng(seed)
    out = np.zeros(int(seconds * SR), np.float32)
    t = 0.0
    while t < seconds - 0.4:
        dur = float(rng.uniform(0.12, 0.3))
        f0 = float(rng.uniform(110, 240))
        a = int(t * SR)
        syl = sum(_tone(f0 * h, dur, 0.25 / h) for h in (1, 2, 3, 4))
        syl = syl * np.hanning(len(syl)).astype(np.float32)
        out[a : a + len(syl)] += syl
        t += dur + float(rng.uniform(0.03, 0.15))
    return out


@pytest.fixture(scope="module")
def mix() -> npt.NDArray[np.float32]:
    seconds = 20.0
    bed = _loop(seconds)
    bed[: 4 * SR] = 0  # music comes in at 4 s
    return (_speech(seconds) + 0.4 * bed).astype(np.float32)


def test_measures_tempo_key_and_where_music_plays(mix: npt.NDArray[np.float32]) -> None:
    m = music.measure(mix, SR)
    assert m is not None
    assert abs(m.rhythm.bpm - 120) < 3
    assert m.key == "A minor"
    assert m.start_sec is not None and 3 <= m.start_sec <= 5
    assert m.end_sec == 20
    assert 0.7 <= m.presence <= 0.9


def test_music_sits_under_the_voice(mix: npt.NDArray[np.float32]) -> None:
    m = music.measure(mix, SR)
    assert m is not None and m.level_db is not None
    assert -30 < m.level_db < 0


def test_no_music_under_plain_speech() -> None:
    assert music.measure(_speech(10.0, seed=3), SR) is None


def test_identify_names_the_song_from_the_fingerprint_service(
    mix: npt.NDArray[np.float32],
) -> None:
    sent: list[bytes] = []

    def post(body: bytes, ctype: str) -> object:
        sent.append(body)
        assert ctype.startswith("multipart/form-data")
        return {
            "status": "success",
            "result": {
                "title": "Song",
                "artist": "Band",
                "timecode": "01:05",
                "song_link": "https://lis.tn/abc",
            },
        }

    match = music.identify(mix, SR, 4.0, token="t", post=post)
    assert match == {
        "title": "Song",
        "artist": "Band",
        "offsetSec": 65.0,
        "link": "https://lis.tn/abc",
    }
    assert b'name="api_token"' in sent[0] and b"RIFF" in sent[0]


def test_identify_without_a_token_or_match(
    mix: npt.NDArray[np.float32], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("AUDD_API_TOKEN", raising=False)
    assert music.identify(mix, SR, 4.0) is None
    calls = []

    def nothing(body: bytes, ctype: str) -> object:
        calls.append(1)
        return {"status": "success", "result": None}

    assert music.identify(mix, SR, 4.0, token="t", post=nothing) is None
    assert len(calls) == 2  # separated music, then the full mix
