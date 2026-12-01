"""A 3D LUT (.cube) that applies a measured look to neutral footage (PRD RN-4)."""

from __future__ import annotations

import numpy as np


def look_lut(visual: dict[str, object], size: int = 17) -> str:
    """Builds a .cube LUT from StyleDNA visual parameters, where 0.5 means "no change"."""

    def p(key: str) -> float:
        value = visual.get(key, 0.5)
        return float(value) if isinstance(value, (int, float)) else 0.5

    grid = np.linspace(0.0, 1.0, size)
    # .cube order: red changes fastest, then green, then blue.
    b, g, r = np.meshgrid(grid, grid, grid, indexing="ij")
    rgb = np.stack([r, g, b], axis=-1).reshape(-1, 3)

    rgb = rgb + (p("brightness") - 0.5) * 0.25
    rgb = (rgb - 0.5) * (1.0 + (p("contrast") - 0.5) * 0.8) + 0.5
    luma = (rgb @ np.array([0.2126, 0.7152, 0.0722]))[:, None]
    rgb = luma + (rgb - luma) * (1.0 + (p("saturation") - 0.5) * 1.2)
    warm = (p("temperature") - 0.5) * 0.15
    rgb[:, 0] += warm
    rgb[:, 2] -= warm
    rgb[:, 1] -= (p("tint") - 0.5) * 0.1
    rgb = rgb.clip(0.0, 1.0)

    lines = ['TITLE "replicut look"', f"LUT_3D_SIZE {size}", "DOMAIN_MIN 0 0 0", "DOMAIN_MAX 1 1 1"]
    lines += [f"{x:.6f} {y:.6f} {z:.6f}" for x, y, z in rgb]
    return "\n".join(lines) + "\n"
