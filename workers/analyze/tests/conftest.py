"""Synthetic media fixtures generated with ffmpeg, so no binaries live in git."""

from __future__ import annotations

import subprocess
from collections.abc import Iterator
from pathlib import Path

import pytest

FPS = 30
# Hard cuts between differently coloured segments, at known times.
CUT_SEGMENTS = [("red", 1.0), ("blue", 1.5), ("green", 0.7), ("white", 0.8), ("purple", 1.0)]
CUT_TIMES = [1.0, 2.5, 3.2, 4.0]
SOLID = "#3366cc"


def ffmpeg(*args: str) -> None:
    subprocess.run(["ffmpeg", "-v", "error", "-y", *args], check=True)


def click_track(seconds: float, bpm: float = 120.0) -> str:
    period = 60.0 / bpm
    return f"aevalsrc='if(lt(mod(t,{period}),0.02),0.8*sin(2*PI*1000*t),0)':s=22050:d={seconds}"


@pytest.fixture(scope="session")
def media_dir(tmp_path_factory: pytest.TempPathFactory) -> Iterator[Path]:
    yield tmp_path_factory.mktemp("media")


@pytest.fixture(scope="session")
def cuts_clip(media_dir: Path) -> Path:
    out = media_dir / "cuts.mp4"
    inputs: list[str] = []
    for colour, seconds in CUT_SEGMENTS:
        inputs += ["-f", "lavfi", "-i", f"color=c={colour}:s=320x568:r={FPS}:d={seconds}"]
    n = len(CUT_SEGMENTS)
    total = sum(s for _, s in CUT_SEGMENTS)
    inputs += ["-f", "lavfi", "-i", click_track(total)]
    graph = "".join(f"[{i}:v]" for i in range(n)) + f"concat=n={n}:v=1:a=0[v]"
    ffmpeg(
        *inputs,
        "-filter_complex",
        graph,
        "-map",
        "[v]",
        "-map",
        f"{n}:a",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-shortest",
        str(out),
    )
    return out


@pytest.fixture(scope="session")
def solid_clip(media_dir: Path) -> Path:
    out = media_dir / "solid.mp4"
    ffmpeg(
        "-f",
        "lavfi",
        "-i",
        f"color=c={SOLID}:s=320x568:r={FPS}:d=2",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        str(out),
    )
    return out


@pytest.fixture(scope="session")
def click_clip(media_dir: Path) -> Path:
    """20 s of video with a 120 BPM click track."""
    out = media_dir / "click.mp4"
    ffmpeg(
        "-f",
        "lavfi",
        "-i",
        f"testsrc2=s=160x284:r={FPS}:d=20",
        "-f",
        "lavfi",
        "-i",
        click_track(20),
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-shortest",
        str(out),
    )
    return out
