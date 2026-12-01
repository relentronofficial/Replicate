import time
from pathlib import Path

import numpy as np
import pytest
from conftest import CUT_TIMES, FPS, SOLID, click_track, ffmpeg

from replicut_analyze.analysis import audio, faces, media, motion, shots
from replicut_analyze.analysis.color import palette
from replicut_analyze.analysis.lut import look_lut
from replicut_analyze.analysis.reference import analyze_reference
from replicut_analyze.schemas import StyleDNA


def test_detects_each_hard_cut_within_one_frame(cuts_clip: Path) -> None:
    info = media.probe(cuts_clip)
    found = shots.cut_times(shots.detect_shots(cuts_clip, info.duration_sec))
    assert len(found) == len(CUT_TIMES)
    for expected, actual in zip(CUT_TIMES, found, strict=True):
        assert abs(actual - expected) <= 1 / FPS + 1e-6


def test_solid_colour_is_the_dominant_palette_entry(solid_clip: Path) -> None:
    info = media.probe(solid_clip)
    frames, _ = media.frames(solid_clip, info, fps=2, width=64)
    dominant = palette(frames)[0]
    expected = [int(SOLID[i : i + 2], 16) for i in (1, 3, 5)]
    actual = [int(dominant[i : i + 2], 16) for i in (1, 3, 5)]
    # H.264 4:2:0 shifts colours slightly.
    assert max(abs(a - e) for a, e in zip(actual, expected, strict=True)) <= 8, dominant


def test_click_track_at_120_bpm(click_clip: Path) -> None:
    rhythm = audio.rhythm(media.audio(click_clip), 22050)
    assert rhythm is not None
    assert abs(rhythm.bpm - 120) <= 2


def test_full_reference_analysis_validates_against_style_dna(cuts_clip: Path) -> None:
    result = analyze_reference(cuts_clip)
    style = StyleDNA.model_validate(result.style_dna.model_dump(mode="json", by_alias=True))
    dump = style.model_dump(mode="json")
    assert dump["editing"]["cutsPerMin"] == pytest.approx(4 / (5.0 / 60), rel=0.05)
    assert dump["captions"] == "unknown"  # judgement fields wait for the vision pass
    assert dump["structure"] == "unknown"
    assert dump["composition"] == "unknown"  # no faces in a colour test clip
    assert 1 <= len(result.frames) <= 24
    assert result.lut_cube is not None and "LUT_3D_SIZE 17" in result.lut_cube


def test_steady_tone_has_no_tempo() -> None:
    t = np.arange(22050 * 5) / 22050
    tone = (0.5 * np.sin(2 * np.pi * 880 * t)).astype(np.float32)
    assert audio.rhythm(tone, 22050) is None


def test_beat_synced_when_cuts_land_on_beats() -> None:
    beats = [i * 0.5 for i in range(20)]
    assert audio.beat_synced([1.0, 2.0, 3.5, 5.0], beats)
    assert not audio.beat_synced([1.23, 2.31, 3.77, 5.12], beats)


def test_flash_times_finds_short_luma_spikes() -> None:
    luma = [50.0] * 30
    luma[10] = luma[11] = 200.0
    luma[20] = 200.0  # stays up: a cut to a bright shot, not a flash
    luma[21:] = [200.0] * 9
    assert motion.flash_times(luma, 30) == [round(10 / 30, 3)]


def test_composition_labels_from_face_track() -> None:
    boxes = [faces.FaceBox(t=i / 5, x=0.35, y=0.05, w=0.3, h=0.5) for i in range(10)]
    assert faces.composition(boxes, 10) == {
        "subjectPosition": "center",
        "faceCrop": "close-up",
        "headroom": "low",
        "dynamicReframing": False,
    }
    assert faces.composition(boxes[:1], 10) is None  # faces too rare to judge


@pytest.mark.parametrize(
    ("avg", "label"),
    [(0.5, "very-fast"), (1.2, "fast"), (2, "medium"), (4, "slow"), (9, "very-slow")],
)
def test_pace_buckets(avg: float, label: str) -> None:
    assert shots.pace(avg) == label


def test_neutral_look_lut_is_close_to_identity() -> None:
    cube = look_lut(
        {k: 0.5 for k in ("brightness", "contrast", "saturation", "temperature", "tint")}, size=3
    )
    rows = [list(map(float, line.split())) for line in cube.splitlines()[4:]]
    grid = np.linspace(0, 1, 3)
    expected = [[r, g, b] for b in grid for g in grid for r in grid]
    assert np.allclose(rows, expected, atol=1e-6)


@pytest.mark.slow
def test_90_second_reference_analyses_in_under_2_minutes(media_dir: Path) -> None:
    clip = media_dir / "long.mp4"
    ffmpeg(
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=720x1280:r=30:d=90",
        "-f",
        "lavfi",
        "-i",
        click_track(90),
        "-vf",
        "hue=h=t*40",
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
    start = time.monotonic()
    analyze_reference(clip)
    elapsed = time.monotonic() - start
    print(f"90 s reference analysed in {elapsed:.1f} s")
    assert elapsed < 120
