"""Shot boundaries (PySceneDetect) and pacing statistics."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np
from scenedetect import ContentDetector, detect


@dataclass(frozen=True)
class Shot:
    start: float
    end: float

    @property
    def length(self) -> float:
        return self.end - self.start


def detect_shots(path: Path, duration_sec: float) -> list[Shot]:
    """Hard cuts via PySceneDetect's content detector. A clip with no cuts is one shot."""
    scenes = detect(str(path), ContentDetector(threshold=27.0, min_scene_len=3))
    if not scenes:
        return [Shot(0.0, duration_sec)]
    return [Shot(float(s.seconds), float(e.seconds)) for s, e in scenes]


def cut_times(shots: list[Shot]) -> list[float]:
    return [s.start for s in shots[1:]]


PACE_BUCKETS = [(0.8, "very-fast"), (1.5, "fast"), (3.0, "medium"), (6.0, "slow")]


def pace(avg_shot_sec: float) -> str:
    for limit, label in PACE_BUCKETS:
        if avg_shot_sec < limit:
            return label
    return "very-slow"


def shot_stats(shots: list[Shot], duration_sec: float) -> dict[str, float]:
    lengths = np.array([s.length for s in shots], dtype=float)
    return {
        "avgShotSec": float(lengths.mean()),
        "shotSecP90": float(np.percentile(lengths, 90)),
        "cutsPerMin": (len(shots) - 1) / (duration_sec / 60.0) if duration_sec > 0 else 0.0,
    }
