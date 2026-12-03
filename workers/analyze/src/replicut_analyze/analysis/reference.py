"""Reference analysis: the measured part of StyleDNA (PRD 7.1 engine 1, AN-1)."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from replicut_analyze.analysis import audio, color, faces, media, motion, shots
from replicut_analyze.analysis import music as music_analysis
from replicut_analyze.analysis.lut import look_lut
from replicut_analyze.schemas import StyleDNA

SAMPLE_RATE = 22050
MAX_FRAMES_FOR_VISION = 24


@dataclass
class ReferenceAnalysis:
    style_dna: StyleDNA
    frames: list[tuple[float, str]]  # (time, base64 JPEG)
    lut_cube: str | None


OnStep = Callable[[str, int], None]


def _no_step(step: str, pct: int) -> None:
    pass


def analyze_reference(path: Path, on_step: OnStep = _no_step) -> ReferenceAnalysis:
    info = media.probe(path)
    on_step("detecting_cuts", 10)
    duration = info.duration_sec

    shot_list = shots.detect_shots(path, duration)
    cuts = shots.cut_times(shot_list)
    stats = shots.shot_stats(shot_list, duration)

    on_step("measuring_color", 35)
    colour_frames, _ = media.frames(path, info, fps=2, width=160)
    visual = color.visual(colour_frames)

    on_step("finding_faces", 50)
    face_frames, face_times = media.frames(path, info, fps=5, width=320)
    boxes = faces.detect_faces(face_frames, face_times)
    comp = faces.composition(boxes, len(face_frames))

    on_step("measuring_motion", 65)
    flow_gray, flow_times = media.frames(path, info, fps=10, width=160, gray=True)
    flow = motion.frame_motion(flow_gray, flow_times, cuts)
    luma_frames, _ = media.frames(path, info, fps=None, width=32, gray=True)
    luma = [float(f.mean()) for f in luma_frames]
    effect_list = motion.effects(flow, luma, info.fps, duration)

    flashes = motion.flash_times(luma, info.fps)
    flash_cuts = sum(1 for c in cuts if any(abs(c - f) <= 3 / info.fps for f in flashes))
    transitions: list[dict[str, object]] | str = "unknown"
    if cuts:
        transitions = [{"type": "cut", "share": round(1 - flash_cuts / len(cuts), 3)}]
        if flash_cuts:
            transitions.append({"type": "flash", "share": round(flash_cuts / len(cuts), 3)})

    on_step("finding_beats_music", 80)
    samples = media.audio(path, SAMPLE_RATE) if info.has_audio else None
    # The music with the voice separated out gives the true tempo, key and level; the full mix
    # is the fallback when no repeating music is found under the voice.
    measured = music_analysis.measure(samples, SAMPLE_RATE) if samples is not None else None
    rhythm = (
        measured.rhythm
        if measured
        else audio.rhythm(samples, SAMPLE_RATE)
        if samples is not None
        else None
    )
    music: dict[str, object] | str = "unknown"
    if rhythm:
        # Mood is a judgement made by the vision/text model later; "unknown" until then.
        music = {
            "bpm": rhythm.bpm,
            "energy": rhythm.energy,
            "mood": "unknown",
            "duckUnderSpeech": True,
        }
    if measured and isinstance(music, dict) and samples is not None:
        extra = {
            "key": measured.key,
            "levelDb": measured.level_db,
            "presence": measured.presence,
            "startSec": measured.start_sec,
            "endSec": measured.end_sec,
        }
        music.update({k: v for k, v in extra.items() if v is not None})
        match = music_analysis.identify(samples, SAMPLE_RATE, measured.start_sec or 0.0)
        if match:
            music["match"] = match

    editing = {
        "pace": shots.pace(stats["avgShotSec"]),
        "avgShotSec": round(max(stats["avgShotSec"], 0.01), 3),
        "shotSecP90": round(max(stats["shotSecP90"], 0.01), 3),
        "cutsPerMin": round(stats["cutsPerMin"], 2),
        "beatSynced": audio.beat_synced(cuts, rhythm.beats) if rhythm else False,
        "speedRamps": False,
    }

    confidence = {
        "visual": 1.0,
        "editing": 1.0,
        "composition": round(min(1.0, len(boxes) / max(len(face_frames), 1)), 2) if comp else 0.0,
        "effects": 0.6,
        "transitions": 0.5 if cuts else 0.0,
        "music": 0.8 if rhythm else 0.0,
    }
    style = StyleDNA.model_validate(
        {
            "version": 1,
            "visual": visual,
            "composition": comp or "unknown",
            "editing": editing,
            "captions": "unknown",
            "effects": effect_list,
            "transitions": transitions,
            "music": music,
            "structure": "unknown",
            "confidence": confidence,
        }
    )
    on_step("sampling_frames", 95)
    return ReferenceAnalysis(
        style_dna=style,
        frames=vision_frames(path, info, shot_list, MAX_FRAMES_FOR_VISION),
        lut_cube=look_lut(visual),
    )


def vision_frames(
    path: Path, info: media.MediaInfo, shot_list: list[shots.Shot], limit: int
) -> list[tuple[float, str]]:
    """One frame from the middle of each shot (longest shots first if there are too many)."""
    picked = sorted(shot_list, key=lambda s: -s.length)[:limit]
    times = sorted((s.start + s.end) / 2 for s in picked)
    if len(times) < min(limit, 6):
        times = sorted(
            set(times) | set(np.linspace(0, info.duration_sec, 8, endpoint=False)[1:].tolist())
        )
        times = times[:limit]
    all_frames, all_times = media.frames(path, info, fps=4, width=512)
    if not all_frames:
        return []
    out = []
    for t in times:
        i = int(np.argmin([abs(x - t) for x in all_times]))
        out.append((round(all_times[i], 3), media.jpeg_base64(all_frames[i], 512)))
    return out
