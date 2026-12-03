"""Media I/O through ffmpeg/ffprobe pipes: probing, frame sampling, audio extraction."""

from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
import urllib.request
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np
import numpy.typing as npt

Frame = npt.NDArray[np.uint8]


@dataclass(frozen=True)
class MediaInfo:
    duration_sec: float
    width: int
    height: int
    fps: float
    has_audio: bool


def download(url: str, directory: Path) -> Path:
    """Copies a (storage) URL to a local file; analysis reads files, not streams."""
    target = directory / "media"
    with urllib.request.urlopen(url, timeout=120) as response, target.open("wb") as out:  # noqa: S310
        shutil.copyfileobj(response, out)
    return target


def probe(path: Path) -> MediaInfo:
    out = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            str(path),
        ],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    data = json.loads(out)
    video = next(s for s in data["streams"] if s.get("codec_type") == "video")
    num, _, den = str(video.get("avg_frame_rate", "30/1")).partition("/")
    fps = float(num) / float(den or 1) if float(den or 1) else 30.0
    return MediaInfo(
        duration_sec=float(data["format"].get("duration") or video.get("duration")),
        width=int(video["width"]),
        height=int(video["height"]),
        fps=fps,
        has_audio=any(s.get("codec_type") == "audio" for s in data["streams"]),
    )


def scaled_size(info: MediaInfo, width: int) -> tuple[int, int]:
    """Size for a frame `width` px wide, keeping aspect, both sides even."""
    w = max(2, width - width % 2)
    h = max(2, round(info.height * w / info.width))
    return w, h - h % 2


def frames(
    path: Path, info: MediaInfo, *, fps: float | None, width: int, gray: bool = False
) -> tuple[list[Frame], list[float]]:
    """Decodes frames at `fps` (None = every frame), scaled to `width`. Returns frames and times."""
    w, h = scaled_size(info, width)
    filters = [f"scale={w}:{h}:flags=area"]
    if fps is not None:
        filters.insert(0, f"fps={fps}")
    pix_fmt, channels = ("gray", 1) if gray else ("bgr24", 3)
    proc = subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-i",
            str(path),
            "-vf",
            ",".join(filters),
            "-an",
            "-f",
            "rawvideo",
            "-pix_fmt",
            pix_fmt,
            "-",
        ],
        check=True,
        capture_output=True,
    )
    size = w * h * channels
    count = len(proc.stdout) // size
    buf = np.frombuffer(proc.stdout[: count * size], dtype=np.uint8)
    shape = (count, h, w) if gray else (count, h, w, 3)
    arr = buf.reshape(shape)
    step = 1.0 / (fps if fps is not None else info.fps)
    # fps filter emits a frame per interval; time its centre-ish start.
    return [arr[i] for i in range(count)], [i * step for i in range(count)]


def audio(path: Path, sample_rate: int = 22050) -> npt.NDArray[np.float32]:
    """Mono float32 PCM of the audio track (empty if there is none)."""
    proc = subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-i",
            str(path),
            "-vn",
            "-ac",
            "1",
            "-ar",
            str(sample_rate),
            "-f",
            "f32le",
            "-",
        ],
        check=False,
        capture_output=True,
    )
    return np.frombuffer(proc.stdout, dtype=np.float32).copy()


def jpeg_base64(frame: Frame, long_side: int) -> str:
    """JPEG (quality 85) of a BGR frame scaled to `long_side`, base64-encoded."""
    import base64

    h, w = frame.shape[:2]
    scale = long_side / max(h, w)
    resized = cv2.resize(
        frame, (max(1, round(w * scale)), max(1, round(h * scale))), interpolation=cv2.INTER_AREA
    )
    ok, buf = cv2.imencode(".jpg", resized, [cv2.IMWRITE_JPEG_QUALITY, 85])
    if not ok:
        raise RuntimeError("JPEG encode failed")
    return base64.b64encode(buf.tobytes()).decode()


def temp_dir() -> tempfile.TemporaryDirectory[str]:
    return tempfile.TemporaryDirectory(prefix="replicut-analyze-")
