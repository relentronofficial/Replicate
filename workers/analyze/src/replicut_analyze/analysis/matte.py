"""Subject matte of the source (engine 3): where the person is, frame by frame.

MediaPipe's selfie segmenter (vendored, Apache-2.0) runs on a small copy of the video at 15 fps.
The matte is written as a greyscale H.264 MP4 aligned with the source's timeline, so the renderer
can cut the speaker out and place them over a new background with the same trims and crops it
applies to the video.
"""

from __future__ import annotations

import subprocess
from pathlib import Path

import mediapipe as mp
import numpy as np
import numpy.typing as npt
from mediapipe.tasks.python import BaseOptions, vision

from replicut_analyze.analysis.media import MediaInfo, scaled_size

MODEL = Path(__file__).resolve().parent.parent / "models" / "selfie_segmenter.tflite"
MATTE_FPS = 15
#: Long side of the matte in pixels: enough for clean hair edges once blurred and scaled up.
LONG_SIDE = 640
#: Weight of the new frame in the temporal smoothing (the rest is the previous matte).
SMOOTHING = 0.6
#: Share of frames that must show a person of a usable size for the matte to be kept.
MIN_PERSON_FRAMES = 0.5


def matte_size(info: MediaInfo) -> tuple[int, int]:
    """Matte width and height: the source's aspect with the long side at LONG_SIDE, both even."""
    if info.width >= info.height:
        return scaled_size(info, LONG_SIDE)
    width = round(LONG_SIDE * info.width / info.height)
    return scaled_size(info, width)


def _is_person(mask: npt.NDArray[np.float32]) -> bool:
    """A person of usable size: between 3% and 90% of the frame is subject."""
    share = float((mask > 0.5).mean())
    return 0.03 <= share <= 0.9


def subject_matte(path: Path, info: MediaInfo, output: Path) -> bool:
    """Writes the matte MP4 to `output`; False when no person is on screen often enough."""
    w, h = matte_size(info)
    frame_bytes = w * h * 3
    decoder = subprocess.Popen(
        [
            "ffmpeg",
            "-v",
            "error",
            "-i",
            str(path),
            "-an",
            "-vf",
            f"fps={MATTE_FPS},scale={w}:{h}:flags=area",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "-",
        ],
        stdout=subprocess.PIPE,
    )
    encoder = subprocess.Popen(
        [
            "ffmpeg",
            "-v",
            "error",
            "-y",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "gray",
            "-s",
            f"{w}x{h}",
            "-r",
            str(MATTE_FPS),
            "-i",
            "-",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "24",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            str(output),
        ],
        stdin=subprocess.PIPE,
    )
    assert decoder.stdout is not None and encoder.stdin is not None
    options = vision.ImageSegmenterOptions(
        base_options=BaseOptions(model_asset_path=str(MODEL)),
        output_confidence_masks=True,
        running_mode=vision.RunningMode.VIDEO,
    )
    frames = 0
    person = 0
    previous: npt.NDArray[np.float32] | None = None
    try:
        with vision.ImageSegmenter.create_from_options(options) as segmenter:
            while True:
                raw = decoder.stdout.read(frame_bytes)
                if len(raw) < frame_bytes:
                    break
                rgb = np.frombuffer(raw, dtype=np.uint8).reshape(h, w, 3)
                result = segmenter.segment_for_video(
                    mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(rgb)),
                    round(frames * 1000 / MATTE_FPS),
                )
                masks = result.confidence_masks or []
                mask = (
                    masks[0].numpy_view().astype(np.float32).reshape(h, w)
                    if masks
                    else np.zeros((h, w), np.float32)
                )
                if previous is not None:
                    mask = SMOOTHING * mask + (1 - SMOOTHING) * previous
                previous = mask
                person += _is_person(mask)
                frames += 1
                encoder.stdin.write((np.clip(mask, 0, 1) * 255).astype(np.uint8).tobytes())
    finally:
        encoder.stdin.close()
        decoder.stdout.close()
        decoder.wait()
        encoder.wait()
    if encoder.returncode != 0:
        raise RuntimeError("matte encode failed")
    return frames > 0 and person / frames >= MIN_PERSON_FRAMES
