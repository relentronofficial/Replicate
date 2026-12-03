"""Tempo, beats and energy (librosa)."""

from __future__ import annotations

from dataclasses import dataclass

import librosa
import numpy as np
import numpy.typing as npt


@dataclass(frozen=True)
class Rhythm:
    bpm: float
    beats: list[float]
    energy: str
    rms_db: float


def rhythm(samples: npt.NDArray[np.float32], sample_rate: int) -> Rhythm | None:
    """Tempo and beat times; None for silent or very short audio."""
    if len(samples) < sample_rate * 2 or float(np.abs(samples).max(initial=0.0)) < 1e-4:
        return None
    tempo, beat_frames = librosa.beat.beat_track(y=samples, sr=sample_rate, start_bpm=120.0)
    beats = [round(float(t), 3) for t in librosa.frames_to_time(beat_frames, sr=sample_rate)]
    # librosa's tempo snaps to tempogram bins (~2-3 BPM apart) and beat times to the hop size
    # (~23 ms). A least-squares fit of beat time against beat index averages both out.
    if len(beats) >= 5:
        period = float(np.polyfit(np.arange(len(beats)), beats, 1)[0])
        bpm = 60.0 / period
    else:
        bpm = float(np.atleast_1d(tempo)[0])
    if len(beats) < 2 or not np.isfinite(bpm) or bpm <= 0:
        return None  # sound but no pulse (speech, a drone): tempo is unknown
    rms = float(np.sqrt(np.mean(samples.astype(np.float64) ** 2)))
    rms_db = 20 * np.log10(max(rms, 1e-9))
    energy = "high" if rms_db > -14 else "medium" if rms_db > -24 else "low"
    return Rhythm(bpm=round(bpm, 1), beats=beats, energy=energy, rms_db=round(rms_db, 1))


def beat_synced(cuts: list[float], beats: list[float], tolerance: float = 0.1) -> bool:
    """True when at least half of the cuts (and at least 4) land within `tolerance` s of a beat."""
    if len(cuts) < 4 or not beats:
        return False
    b = np.array(beats)
    near = sum(1 for c in cuts if float(np.abs(b - c).min()) <= tolerance)
    return near / len(cuts) >= 0.5
