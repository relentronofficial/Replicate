# Generated from packages/schemas/json/edit-plan.v1.json. Do not edit; run `pnpm --filter @replicut/analyze gen:schemas`.

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, RootModel


class Output(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    w: Literal[1080]
    h: Literal[1920]
    fps: Literal[30]


class Crop(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    mode: Literal["face", "center"]
    scale: Annotated[float, Field(ge=1.0, le=3.0)]


class Line(RootModel[str]):
    root: Annotated[str, Field(min_length=1)]


class HighlightItem(RootModel[str]):
    root: Annotated[str, Field(min_length=1)]


class Word(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    w: Annotated[str, Field(min_length=1)]
    at: Annotated[float, Field(ge=0.0)]


class CaptionCue(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    at: Annotated[float, Field(ge=0.0)]
    until: Annotated[float, Field(ge=0.0)]
    lines: Annotated[list[Line], Field(max_length=3, min_length=1)]
    highlight: list[HighlightItem] | None = None
    words: Annotated[list[Word] | None, Field(max_length=40)] = None


class EffectType(
    RootModel[Literal["punchZoom", "shake", "motionBlur", "flash", "zoomIn", "zoomOut"]]
):
    root: Literal["punchZoom", "shake", "motionBlur", "flash", "zoomIn", "zoomOut"]


class TransitionType(RootModel[Literal["cut", "whip", "zoom", "flash", "matchCut", "fade"]]):
    root: Literal["cut", "whip", "zoom", "flash", "matchCut", "fade"]


class PlanColor(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    lut3d: Annotated[str | None, Field(pattern="^gs:\\/\\/.+")] = None
    strength: Annotated[float, Field(ge=0.0, le=1.0)]


class PlanMusic(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    trackId: Annotated[str, Field(min_length=1)]
    gainDb: Annotated[float, Field(le=0.0)]
    duck: bool
    beatAlign: bool
    startSec: Annotated[float | None, Field(ge=0.0)] = None


class Logo(RootModel[str]):
    root: Annotated[str, Field(pattern="^gs:\\/\\/.+")]


class Cta(RootModel[str]):
    root: Annotated[str, Field(min_length=1)]


class Brand(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    logo: Logo | None
    cta: Cta | None


class TitleOverlay(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    type: Literal["title"]
    at: Annotated[float, Field(ge=0.0)]
    until: Annotated[float, Field(ge=0.0)]
    text: Annotated[str, Field(max_length=24, min_length=1)]
    accent: Annotated[str | None, Field(max_length=24, min_length=1)] = None
    look: Literal["glow", "gradient", "box"]
    color: Annotated[str, Field(pattern="^#[0-9a-fA-F]{6}$")]
    animation: Literal["spring", "typewriter", "flicker"] | None = None
    position: Literal["upper", "center", "lower", "bottom"] | None = None
    accentColor: Annotated[str | None, Field(pattern="^#[0-9a-fA-F]{6}$")] = None
    behind: bool | None = None


class StampOverlay(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    type: Literal["stamp"]
    at: Annotated[float, Field(ge=0.0)]
    until: Annotated[float, Field(ge=0.0)]
    text: Annotated[str, Field(max_length=24, min_length=1)]
    color: Annotated[str, Field(pattern="^#[0-9a-fA-F]{6}$")]


class ParticlesOverlay(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    type: Literal["particles"]
    at: Annotated[float, Field(ge=0.0)]
    until: Annotated[float, Field(ge=0.0)]
    color: Annotated[str, Field(pattern="^#[0-9a-fA-F]{6}$")]


class FollowOverlay(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    type: Literal["follow"]
    at: Annotated[float, Field(ge=0.0)]
    until: Annotated[float, Field(ge=0.0)]
    handle: Annotated[str, Field(pattern="^[A-Za-z0-9._]{1,30}$")]


class StickerOverlay(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    type: Literal["sticker"]
    at: Annotated[float, Field(ge=0.0)]
    until: Annotated[float, Field(ge=0.0)]
    assetId: Annotated[str, Field(pattern="^[a-z0-9-]{1,40}$")]
    position: Literal["upper", "center", "lower", "left", "right"]
    size: Annotated[float, Field(ge=0.15, le=0.9)]
    animation: Literal["pop", "drop", "float"]


class BackgroundSwap(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    at: Annotated[float, Field(ge=0.0)]
    until: Annotated[float, Field(ge=0.0)]
    assetId: Annotated[str, Field(pattern="^[a-z0-9-]{1,40}$")]
    motion: Literal["still", "push", "drift"]
    animated: bool | None = None


class BrollCut(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    at: Annotated[float, Field(ge=0.0)]
    until: Annotated[float, Field(ge=0.0)]
    assetId: Annotated[str, Field(pattern="^[a-z0-9-]{1,40}$")]
    motion: Literal["still", "push", "drift"]
    animated: bool | None = None


class SfxCue(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    at: Annotated[float, Field(ge=0.0)]
    kind: Literal["whoosh", "pop", "ding", "riser", "boom", "click", "typing"]
    gainDb: Annotated[float, Field(ge=-40.0, le=0.0)]


class SegmentCaption(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    lines: Annotated[list[Line], Field(max_length=3, min_length=1)]
    highlight: list[HighlightItem]
    style: Annotated[str, Field(min_length=1)]
    anim: Annotated[str, Field(min_length=1)]
    cues: Annotated[list[CaptionCue] | None, Field(max_length=40)] = None


class SegmentEffect(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    type: EffectType
    at: Annotated[float, Field(ge=0.0)]
    intensity: Annotated[float, Field(ge=0.0, le=1.0)]


class Transition(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    type: TransitionType
    dur: Annotated[float, Field(gt=0.0, le=2.0)]


class Overlay(
    RootModel[TitleOverlay | StampOverlay | ParticlesOverlay | FollowOverlay | StickerOverlay]
):
    root: TitleOverlay | StampOverlay | ParticlesOverlay | FollowOverlay | StickerOverlay


class Segment(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    src: Literal["source"]
    in_: Annotated[float, Field(alias="in", ge=0.0)]
    out: Annotated[float, Field(ge=0.0)]
    speed: Annotated[float, Field(ge=0.25, le=4.0)]
    crop: Crop
    caption: SegmentCaption | None = None
    effects: list[SegmentEffect] | None = None
    transitionOut: Transition | None = None


class EditPlan(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    version: Literal[1]
    output: Output
    segments: Annotated[list[Segment], Field(min_length=1)]
    color: PlanColor | None = None
    music: PlanMusic | None = None
    brand: Brand | None = None
    overlays: Annotated[list[Overlay] | None, Field(max_length=60)] = None
    backgrounds: Annotated[list[BackgroundSwap] | None, Field(max_length=6)] = None
    broll: Annotated[list[BrollCut] | None, Field(max_length=8)] = None
    sfx: Annotated[list[SfxCue] | None, Field(max_length=120)] = None
