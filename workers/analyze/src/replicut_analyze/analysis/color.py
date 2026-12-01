"""Colour statistics in Lab and a k-means palette (PRD 7.1 Style Analyzer inputs)."""

from __future__ import annotations

import cv2
import numpy as np
from sklearn.cluster import KMeans

from replicut_analyze.analysis.media import Frame


def _clamp(v: float) -> float:
    return float(min(1.0, max(0.0, v)))


def palette(frames: list[Frame], k: int = 5, seed: int = 0) -> list[str]:
    """Dominant colours (largest cluster first) as #rrggbb, clustered in Lab."""
    pixels = np.concatenate([f.reshape(-1, 3) for f in frames])
    rng = np.random.default_rng(seed)
    if len(pixels) > 20000:
        pixels = pixels[rng.choice(len(pixels), 20000, replace=False)]
    lab = (
        cv2.cvtColor(pixels.reshape(-1, 1, 3), cv2.COLOR_BGR2LAB).reshape(-1, 3).astype(np.float32)
    )
    distinct = len(np.unique(lab.round(), axis=0))
    k = max(1, min(k, distinct))
    km = KMeans(n_clusters=k, n_init=4, random_state=seed).fit(lab)
    counts = np.bincount(km.labels_, minlength=k)
    order = np.argsort(-counts)
    centres = km.cluster_centers_[order].clip(0, 255).astype(np.uint8).reshape(-1, 1, 3)
    bgr = cv2.cvtColor(centres, cv2.COLOR_LAB2BGR).reshape(-1, 3)
    return [f"#{int(r):02x}{int(g):02x}{int(b):02x}" for b, g, r in bgr]


def visual(frames: list[Frame]) -> dict[str, object]:
    """Brightness, contrast, saturation, temperature, tint, grain, vignette, palette, look."""
    lab = np.stack([cv2.cvtColor(f, cv2.COLOR_BGR2LAB) for f in frames]).astype(np.float32)
    lum, a, b = lab[..., 0], lab[..., 1] - 128.0, lab[..., 2] - 128.0
    brightness = _clamp(float(lum.mean()) / 255.0)
    contrast = _clamp(float(lum.std()) / 80.0)
    saturation = _clamp(float(np.sqrt(a**2 + b**2).mean()) / 60.0)
    temperature = _clamp(0.5 + float(b.mean()) / 60.0)
    tint = _clamp(0.5 + float(a.mean()) / 60.0)

    gray = [cv2.cvtColor(f, cv2.COLOR_BGR2GRAY) for f in frames]
    grain = _clamp(
        float(np.mean([np.abs(g.astype(np.float32) - cv2.medianBlur(g, 3)).mean() for g in gray]))
        / 12.0
    )
    h, w = gray[0].shape
    cy, cx = slice(h // 3, 2 * h // 3), slice(w // 3, 2 * w // 3)
    centre = float(np.mean([g[cy, cx].mean() for g in gray]))
    ch, cw = max(1, h // 6), max(1, w // 6)
    corners = float(
        np.mean(
            [
                np.mean(
                    [
                        g[:ch, :cw].mean(),
                        g[:ch, w - cw :].mean(),
                        g[h - ch :, :cw].mean(),
                        g[h - ch :, w - cw :].mean(),
                    ]
                )
                for g in gray
            ]
        )
    )
    vignette = _clamp((centre - corners) / centre) if centre > 1 else 0.0

    warmth = "warm" if temperature > 0.55 else "cool" if temperature < 0.45 else "neutral"
    punch = "high" if contrast > 0.6 else "low" if contrast < 0.35 else "medium"
    return {
        "brightness": round(brightness, 3),
        "contrast": round(contrast, 3),
        "saturation": round(saturation, 3),
        "temperature": round(temperature, 3),
        "tint": round(tint, 3),
        "palette": palette(frames),
        "grain": round(grain, 3),
        "vignette": round(vignette, 3),
        "look": f"{warmth}-{punch}-contrast",
    }
