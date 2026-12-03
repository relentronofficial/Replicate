"""Subject matte (engine 3)."""

from __future__ import annotations

import subprocess
from pathlib import Path

import numpy as np

from replicut_analyze.analysis import matte, media


def _clip(path: Path, size: str, seconds: float) -> Path:
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"testsrc2=s={size}:r=30:d={seconds}"]
        + ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", str(path)],
        check=True,
    )
    return path


def test_matte_size_keeps_aspect_with_a_640_long_side() -> None:
    portrait = media.MediaInfo(10, 1080, 1920, 30, True)
    landscape = media.MediaInfo(10, 1920, 1080, 30, True)
    assert matte.matte_size(portrait) == (360, 640)
    assert matte.matte_size(landscape) == (640, 360)


def test_person_share_bounds() -> None:
    empty = np.zeros((64, 36), np.float32)
    half = empty.copy()
    half[:32] = 1
    assert not matte._is_person(empty)
    assert matte._is_person(half)
    assert not matte._is_person(np.ones((64, 36), np.float32))


def test_matte_follows_the_source_timeline_and_reports_no_person(tmp_path: Path) -> None:
    clip = _clip(tmp_path / "src.mp4", "180x320", 2.0)
    out = tmp_path / "matte.mp4"
    assert matte.subject_matte(clip, media.probe(clip), out) is False  # a test pattern
    info = media.probe(out)
    assert (info.width, info.height) == (360, 640)
    assert abs(info.duration_sec - 2.0) < 0.15
    assert info.fps == matte.MATTE_FPS
