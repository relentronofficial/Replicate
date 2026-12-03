"""Face boxes per sampled frame (MediaPipe BlazeFace, vendored model) and composition labels."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import cv2
import mediapipe as mp
import numpy as np
from mediapipe.tasks.python import BaseOptions, vision

from replicut_analyze.analysis.media import Frame

MODEL = Path(__file__).resolve().parent.parent / "models" / "blaze_face_short_range.tflite"


@dataclass(frozen=True)
class FaceBox:
    """Largest face in a frame, normalised to 0-1 frame coordinates."""

    t: float
    x: float
    y: float
    w: float
    h: float

    @property
    def cx(self) -> float:
        return self.x + self.w / 2


def detect_faces(
    frames: list[Frame], times: list[float], min_confidence: float = 0.5
) -> list[FaceBox]:
    options = vision.FaceDetectorOptions(
        base_options=BaseOptions(model_asset_path=str(MODEL)),
        min_detection_confidence=min_confidence,
    )
    boxes: list[FaceBox] = []
    with vision.FaceDetector.create_from_options(options) as detector:
        for frame, t in zip(frames, times, strict=True):
            h, w = frame.shape[:2]
            image = mp.Image(
                image_format=mp.ImageFormat.SRGB, data=cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
            )
            result = detector.detect(image)
            if not result.detections:
                continue
            bb = max((d.bounding_box for d in result.detections), key=lambda b: b.width * b.height)
            boxes.append(
                FaceBox(
                    t=round(t, 3),
                    x=round(max(0.0, bb.origin_x / w), 4),
                    y=round(max(0.0, bb.origin_y / h), 4),
                    w=round(min(1.0, bb.width / w), 4),
                    h=round(min(1.0, bb.height / h), 4),
                )
            )
    return boxes


def composition(boxes: list[FaceBox], frame_count: int) -> dict[str, object] | None:
    """Composition labels from the face track; None when faces are too rare to judge."""
    if frame_count == 0 or len(boxes) / frame_count < 0.2:
        return None
    cx = float(np.mean([b.cx for b in boxes]))
    size = float(np.mean([b.h for b in boxes]))
    top = float(np.mean([b.y for b in boxes]))
    spread = float(np.std([b.cx for b in boxes]) + np.std([b.h for b in boxes]))
    return {
        "subjectPosition": "left" if cx < 0.4 else "right" if cx > 0.6 else "center",
        "faceCrop": "close-up"
        if size > 0.45
        else "medium-close"
        if size > 0.28
        else "medium"
        if size > 0.15
        else "wide",
        "headroom": "low" if top < 0.08 else "normal" if top < 0.2 else "high",
        "dynamicReframing": spread > 0.05,
    }
