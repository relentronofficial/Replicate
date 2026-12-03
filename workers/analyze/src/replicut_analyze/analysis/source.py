"""Source analysis: ContentDNA without story beats or key phrases (PRD 7.1 engine 2, AN-2)."""

from __future__ import annotations

import subprocess
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from replicut_analyze.analysis import asr, faces, matte, media, shots, speech
from replicut_analyze.analysis.reference import vision_frames
from replicut_analyze.schemas import ContentDNA

SAMPLE_RATE = 16000
MAX_FRAMES_FOR_VISION = 12
OnStep = Callable[[str, int], None]


def _no_step(step: str, pct: int) -> None:
    pass


@dataclass
class SourceAnalysis:
    content_dna: ContentDNA
    frames: list[tuple[float, str]]
    #: Subject matte MP4 (engine 3), or None when no person is on screen often enough.
    matte_mp4: bytes | None = None


def analyze_source(
    path: Path, provider: asr.AsrProvider, on_step: OnStep = _no_step
) -> SourceAnalysis:
    info = media.probe(path)

    words: list[asr.Word] = []
    silence_list: list[tuple[float, float]] = []
    loudness: float | None = None
    if info.has_audio:
        on_step("transcribing", 10)
        wav = path.with_suffix(".wav")
        subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-y",
                "-i",
                str(path),
                "-vn",
                "-ac",
                "1",
                "-ar",
                str(SAMPLE_RATE),
                str(wav),
            ],
            check=True,
        )
        words = asr.align_words(provider.transcribe(wav), asr.read_wav(wav), SAMPLE_RATE)
        on_step("finding_silences", 45)
        silence_list = speech.silences(media.audio(path, SAMPLE_RATE), SAMPLE_RATE)
        loudness = speech.integrated_loudness(path)

    on_step("detecting_cuts", 60)
    shot_list = shots.detect_shots(path, info.duration_sec)

    on_step("finding_faces", 75)
    face_frames, face_times = media.frames(path, info, fps=5, width=320)
    track = faces.detect_faces(face_frames, face_times)

    matte_mp4: bytes | None = None
    # Cut the speaker out only when a face is on screen in a good share of the video.
    if face_times and len(track) / len(face_times) >= 0.3:
        on_step("cutting_out_subject", 82)
        matte_path = path.with_name("matte.mp4")
        if matte.subject_matte(path, info, matte_path):
            matte_mp4 = matte_path.read_bytes()

    on_step("sampling_frames", 90)
    dna = ContentDNA.model_validate(
        {
            "version": 1,
            "durationSec": round(info.duration_sec, 3),
            "language": "ta-en",
            "transcript": [{"w": w.w, "s": w.s, "e": max(w.e, w.s)} for w in words],
            "shots": [{"s": round(s.start, 3), "e": round(s.end, 3)} for s in shot_list],
            "beats": [],
            "keyPhrases": [],
            "silences": [{"s": s, "e": e} for s, e in silence_list],
            "fillers": [{"w": w.w, "s": w.s, "e": max(w.e, w.s)} for w in asr.fillers(words)],
            **({"loudnessLufs": round(loudness, 1)} if loudness is not None else {}),
            "faceTrack": [{"t": b.t, "x": b.x, "y": b.y, "w": b.w, "h": b.h} for b in track],
        }
    )
    return SourceAnalysis(
        content_dna=dna,
        frames=vision_frames(path, info, shot_list, MAX_FRAMES_FOR_VISION),
        matte_mp4=matte_mp4,
    )
