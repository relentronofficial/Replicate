import json
import os
from pathlib import Path

import numpy as np
import pytest
from conftest import ffmpeg

from replicut_analyze.analysis import asr, speech
from replicut_analyze.analysis.source import analyze_source
from replicut_analyze.schemas import ContentDNA

FIXTURES = Path(__file__).parent / "fixtures"
RATE = 16000
# (seconds, is_tone): silences of 0.8 s and 0.6 s count; 0.3 s is too short.
PATTERN = [
    (1.0, True),
    (0.8, False),
    (1.0, True),
    (0.6, False),
    (0.5, True),
    (0.3, False),
    (0.6, True),
]
EXPECTED_SILENCES = [(1.0, 1.8), (2.8, 3.4)]


class FakeAsr:
    """Returns a fixed transcript, so tests need no speech model."""

    name = "fake"

    def __init__(self, words: list[asr.Word]) -> None:
        self.words = words
        self.calls = 0

    def transcribe(self, wav: Path) -> list[asr.Word]:
        self.calls += 1
        return self.words


def tone_pattern() -> np.ndarray:
    parts = []
    for seconds, tone in PATTERN:
        t = np.arange(int(seconds * RATE)) / RATE
        parts.append(
            (0.5 * np.sin(2 * np.pi * 220 * t) if tone else np.zeros_like(t)).astype(np.float32)
        )
    return np.concatenate(parts)


def test_detects_silences_of_half_a_second_within_100_ms() -> None:
    found = speech.silences(tone_pattern(), RATE)
    assert len(found) == len(EXPECTED_SILENCES)
    for (s, e), (es, ee) in zip(found, EXPECTED_SILENCES, strict=True):
        assert abs(s - es) <= 0.1 and abs(e - ee) <= 0.1


@pytest.fixture(scope="module")
def speech_clip(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """Video with the tone/silence pattern as its audio."""
    d = tmp_path_factory.mktemp("src")
    wav = d / "pattern.wav"
    import wave

    with wave.open(str(wav), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(RATE)
        out.writeframes((tone_pattern() * 32767).astype(np.int16).tobytes())
    clip = d / "source.mp4"
    ffmpeg(
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=180x320:r=30:d=4.8",
        "-i",
        str(wav),
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-shortest",
        str(clip),
    )
    return clip


def test_content_dna_from_a_fake_transcript(speech_clip: Path) -> None:
    words = [
        asr.Word("vanakkam", 0.1, 0.6),
        asr.Word("um", 0.7, 0.9),
        asr.Word("friends", 2.0, 2.5),
    ]
    fake = FakeAsr(words)
    result = analyze_source(speech_clip, fake)
    dna = ContentDNA.model_validate(
        result.content_dna.model_dump(mode="json", by_alias=True, exclude_none=True)
    )
    out = dna.model_dump(mode="json", exclude_none=True)
    assert fake.calls == 1
    assert [w["w"] for w in out["transcript"]] == ["vanakkam", "um", "friends"]
    assert [w["w"] for w in out["fillers"]] == ["um"]
    assert out["beats"] == [] and out["keyPhrases"] == []  # labelled later by the model pass
    assert len(out["silences"]) == 2
    assert out["loudnessLufs"] < 0
    assert out["durationSec"] == pytest.approx(4.8, abs=0.1)
    assert out["faceTrack"] == []  # no face in a test pattern
    assert 1 <= len(result.frames) <= 12


def test_read_wav_returns_normalised_samples() -> None:
    samples = asr.read_wav(FIXTURES / "labelled_speech.wav")
    assert samples.dtype == np.float32
    assert len(samples) / RATE == pytest.approx(
        json.loads((FIXTURES / "labelled_speech.json").read_text())[-1]["e"] + 0.35, abs=0.01
    )
    assert 0 < float(np.abs(samples).max()) <= 1


# What faster-whisper (base.en) returned for labelled_speech.wav in CI: right words, times early
# by 0.4-0.7 s and stretched over the pauses.
RECORDED_WHISPER = [
    ("Please", 0.14, 0.96),
    ("upload", 0.96, 1.62),
    ("your", 1.62, 2.4),
    ("reference", 2.4, 3.46),
    ("video", 3.46, 4.34),
    ("and", 4.34, 5.18),
    ("and", 5.18, 5.8),
    ("press", 5.8, 6.64),
    ("create", 6.64, 7.42),
    ("today", 7.42, 8.28),
]


def test_align_words_snaps_recorded_whisper_times_onto_speech() -> None:
    labels = json.loads((FIXTURES / "labelled_speech.json").read_text())
    words = [asr.Word(w, s, e) for w, s, e in RECORDED_WHISPER]
    aligned = asr.align_words(words, asr.read_wav(FIXTURES / "labelled_speech.wav"), RATE)
    hits = sum(
        abs(w.s - lab["s"]) <= 0.12 and abs(w.e - lab["e"]) <= 0.12
        for w, lab in zip(aligned, labels, strict=True)
    )
    assert hits / len(labels) >= 0.9, [(w.s, w.e) for w in aligned]


def test_align_words_keeps_words_that_share_a_region() -> None:
    t = np.arange(RATE) / RATE
    samples = (0.5 * np.sin(2 * np.pi * 220 * t)).astype(np.float32)  # 1 s of continuous sound
    words = [asr.Word("vanakkam", 0.0, 0.5), asr.Word("friends", 0.5, 1.2)]
    aligned = asr.align_words(words, samples, RATE)
    assert [(w.s, w.e) for w in aligned] == [(0.0, 0.5), (0.5, 1.0)]


def test_provider_is_chosen_by_config(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ASR_PROVIDER", "none")
    assert isinstance(asr.provider_from_env(), asr.NoAsr)
    monkeypatch.setenv("ASR_PROVIDER", "faster-whisper")
    monkeypatch.setenv("ASR_MODEL", "small")
    provider = asr.provider_from_env()
    assert isinstance(provider, asr.FasterWhisperAsr) and provider.model_name == "small"
    monkeypatch.setenv("ASR_PROVIDER", "chirp-someday")
    with pytest.raises(ValueError):
        asr.provider_from_env()


@pytest.mark.asr
@pytest.mark.skipif(
    not os.environ.get("ASR_TEST_MODEL"), reason="set ASR_TEST_MODEL to run (downloads a model)"
)
def test_word_timestamps_within_120_ms_of_labels() -> None:
    labels = json.loads((FIXTURES / "labelled_speech.json").read_text())
    provider = asr.FasterWhisperAsr(os.environ["ASR_TEST_MODEL"], language="en")
    wav = FIXTURES / "labelled_speech.wav"
    words = asr.align_words(provider.transcribe(wav), asr.read_wav(wav), RATE)
    norm = [(w.w.lower().strip(".,!?"), w) for w in words]
    hits = 0
    for label in labels:
        match = next((w for text, w in norm if text == label["w"]), None)
        if match and abs(match.s - label["s"]) <= 0.12 and abs(match.e - label["e"]) <= 0.12:
            hits += 1
    heard = [(w.w, w.s, w.e) for w in words]
    assert hits / len(labels) >= 0.9, f"{hits}/{len(labels)} words within 120 ms; heard {heard}"


def test_a_model_that_cannot_load_raises_asr_unavailable(tmp_path: Path) -> None:
    provider = asr.FasterWhisperAsr("no-such-model-name", "en")
    provider.model_name = str(tmp_path / "missing-model-dir")  # a local path that does not exist
    with pytest.raises(asr.AsrUnavailable):
        provider.transcribe(FIXTURES / "labelled_speech.wav")
