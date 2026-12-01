"""Camera motion from optical flow (zoom, shake) and flashes from luma spikes."""

from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

from replicut_analyze.analysis.media import Frame


@dataclass(frozen=True)
class Motion:
    t: float
    scale: float
    dx: float
    dy: float


def _clamp(v: float) -> float:
    return float(min(1.0, max(0.0, v)))


def frame_motion(gray: list[Frame], times: list[float], cuts: list[float]) -> list[Motion]:
    """Similarity transform between consecutive frames, skipping pairs that straddle a cut."""
    out: list[Motion] = []
    for i in range(1, len(gray)):
        t0, t1 = times[i - 1], times[i]
        if any(t0 < c <= t1 + 1e-6 for c in cuts):
            continue
        pts = cv2.goodFeaturesToTrack(gray[i - 1], maxCorners=200, qualityLevel=0.01, minDistance=5)
        if pts is None or len(pts) < 8:
            continue
        nxt, status, _ = cv2.calcOpticalFlowPyrLK(gray[i - 1], gray[i], pts, None)
        good = status.reshape(-1) == 1
        if good.sum() < 8:
            continue
        m, _ = cv2.estimateAffinePartial2D(pts[good], nxt[good])
        if m is None:
            continue
        scale = float(np.hypot(m[0, 0], m[1, 0]))
        w = gray[i].shape[1]
        out.append(Motion(t=t1, scale=scale, dx=float(m[0, 2]) / w, dy=float(m[1, 2]) / w))
    return out


def effects(
    motion: list[Motion], luma: list[float], luma_fps: float, duration_sec: float
) -> list[dict[str, object]]:
    """Per-minute rates and intensities of punch zooms, slow zooms, shake and flashes."""
    minutes = max(duration_sec / 60.0, 1e-6)
    found: list[dict[str, object]] = []

    punches = [m.scale - 1.0 for m in motion if m.scale > 1.04]
    if punches:
        found.append(
            {
                "type": "punchZoom",
                "perMin": round(len(punches) / minutes, 2),
                "intensity": round(_clamp(float(np.mean(punches)) / 0.3), 3),
            }
        )

    drift_in = sum(1 for m in motion if 1.003 < m.scale <= 1.04)
    drift_out = sum(1 for m in motion if 0.96 <= m.scale < 0.997)
    for kind, count in (("zoomIn", drift_in), ("zoomOut", drift_out)):
        # A slow zoom is ~1 s of steady drift; count seconds of drift at the 10 fps motion rate.
        seconds = count / 10.0
        if seconds >= 1.0:
            found.append({"type": kind, "perMin": round(seconds / minutes, 2), "intensity": 0.3})

    if len(motion) >= 5:
        dx = np.array([m.dx for m in motion])
        jitter = np.abs(np.diff(dx, 2))
        shaky = jitter > 0.01
        if shaky.mean() > 0.1:
            found.append(
                {
                    "type": "shake",
                    "perMin": round(float(shaky.sum()) / 10.0 / minutes, 2),
                    "intensity": round(_clamp(float(jitter[shaky].mean()) / 0.05), 3),
                }
            )

    flashes = flash_times(luma, luma_fps)
    if flashes:
        found.append(
            {"type": "flash", "perMin": round(len(flashes) / minutes, 2), "intensity": 0.6}
        )
    return found


def flash_times(
    luma: list[float], fps: float, jump: float = 40.0, max_frames: int = 4
) -> list[float]:
    """Times where mean luma jumps by `jump` and falls back within `max_frames` frames."""
    out: list[float] = []
    i = 1
    while i < len(luma) - 1:
        before = luma[i - 1]
        if luma[i] - before >= jump:
            for j in range(i + 1, min(i + 1 + max_frames, len(luma))):
                if luma[j] - before < jump / 2:
                    out.append(round(i / fps, 3))
                    i = j
                    break
        i += 1
    return out
