"""Silences and loudness from the audio track."""

from __future__ import annotations

import re
import subprocess
from pathlib import Path

import numpy as np
import numpy.typing as npt


def silences(
    samples: npt.NDArray[np.float32],
    sample_rate: int,
    *,
    min_sec: float = 0.5,
    window_sec: float = 0.02,
    floor_db: float = -40.0,
    below_peak_db: float = 30.0,
) -> list[tuple[float, float]]:
    """Runs of at least `min_sec` whose 20 ms RMS stays below both an absolute floor and
    `below_peak_db` under the loud parts (95th percentile)."""
    hop = max(1, int(sample_rate * window_sec))
    n = len(samples) // hop
    if n == 0:
        return []
    frames = samples[: n * hop].astype(np.float64).reshape(n, hop)
    db = 20 * np.log10(np.sqrt((frames**2).mean(axis=1)) + 1e-10)
    threshold = min(floor_db, float(np.percentile(db, 95)) - below_peak_db)
    quiet = db < threshold
    out: list[tuple[float, float]] = []
    start: int | None = None
    for i, q in enumerate([*quiet, False]):
        if q and start is None:
            start = i
        elif not q and start is not None:
            s, e = start * window_sec, i * window_sec
            if e - s >= min_sec:
                out.append((round(s, 3), round(min(e, len(samples) / sample_rate), 3)))
            start = None
    return out


def integrated_loudness(path: Path) -> float | None:
    """EBU R128 integrated loudness in LUFS, or None without audio."""
    proc = subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-nostats",
            "-i",
            str(path),
            "-vn",
            "-af",
            "ebur128",
            "-f",
            "null",
            "-",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    found = re.findall(r"I:\s+(-?[\d.]+) LUFS", proc.stderr)
    if not found:
        return None
    value = float(found[-1])
    return value if value > -70 else None
