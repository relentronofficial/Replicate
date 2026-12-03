# Generated from packages/schemas/json/analyze-ref-result.json. Do not edit; run `pnpm --filter @replicut/analyze gen:schemas`.

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import AnyUrl, BaseModel, ConfigDict, Field, RootModel

type ConfidenceAdditionalProperty = Annotated[float, Field(ge=0.0, le=1.0)]


class PaletteItem(RootModel[str]):
    root: Annotated[str, Field(pattern="^#[0-9a-fA-F]{6}$")]


class Visual(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    brightness: Annotated[float, Field(ge=0.0, le=1.0)]
    contrast: Annotated[float, Field(ge=0.0, le=1.0)]
    saturation: Annotated[float, Field(ge=0.0, le=1.0)]
    temperature: Annotated[float, Field(ge=0.0, le=1.0)]
    tint: Annotated[float, Field(ge=0.0, le=1.0)]
    palette: Annotated[list[PaletteItem], Field(max_length=12, min_length=1)]
    grain: Annotated[float, Field(ge=0.0, le=1.0)]
    vignette: Annotated[float, Field(ge=0.0, le=1.0)]
    look: Annotated[str, Field(min_length=1)]
    lut3d: Annotated[str | None, Field(pattern="^gs:\\/\\/.+")] = None


class Composition(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    subjectPosition: Annotated[str, Field(min_length=1)]
    faceCrop: Annotated[str, Field(min_length=1)]
    headroom: Annotated[str, Field(min_length=1)]
    dynamicReframing: bool


class Pace(RootModel[Literal["very-slow", "slow", "medium", "fast", "very-fast"]]):
    root: Literal["very-slow", "slow", "medium", "fast", "very-fast"]


class CaptionsOff(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    enabled: Literal[False]


class CaptionsOn(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    enabled: Literal[True]
    style: Annotated[str, Field(min_length=1)]
    wordsPerLine: Annotated[int, Field(ge=1, le=10)]
    case: Literal["upper", "lower", "sentence", "title"]
    font: Annotated[str, Field(min_length=1)]
    position: Annotated[str, Field(min_length=1)]
    highlightKeywords: bool
    highlightColor: Annotated[str | None, Field(pattern="^#[0-9a-fA-F]{6}$")] = None
    animation: Annotated[str, Field(min_length=1)]


class EffectType(
    RootModel[Literal["punchZoom", "shake", "motionBlur", "flash", "zoomIn", "zoomOut"]]
):
    root: Literal["punchZoom", "shake", "motionBlur", "flash", "zoomIn", "zoomOut"]


class TransitionType(RootModel[Literal["cut", "whip", "zoom", "flash", "matchCut", "fade"]]):
    root: Literal["cut", "whip", "zoom", "flash", "matchCut", "fade"]


class Energy(RootModel[Literal["low", "medium", "high"]]):
    root: Literal["low", "medium", "high"]


class MusicMatch(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    title: Annotated[str, Field(max_length=200, min_length=1)]
    artist: Annotated[str, Field(max_length=200, min_length=1)]
    offsetSec: Annotated[float | None, Field(ge=0.0)] = None
    link: AnyUrl | None = None


class StoryBeat(RootModel[Literal["hook", "problem", "explanation", "example", "solution", "cta"]]):
    root: Literal["hook", "problem", "explanation", "example", "solution", "cta"]


class StyleDimension(
    RootModel[
        Literal[
            "visual",
            "composition",
            "editing",
            "captions",
            "effects",
            "transitions",
            "music",
            "structure",
        ]
    ]
):
    root: Literal[
        "visual",
        "composition",
        "editing",
        "captions",
        "effects",
        "transitions",
        "music",
        "structure",
    ]


class SampledFrame(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    t: Annotated[float, Field(ge=0.0)]
    jpegBase64: Annotated[str, Field(min_length=1)]


class Editing(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    pace: Pace
    avgShotSec: Annotated[float, Field(gt=0.0)]
    shotSecP90: Annotated[float, Field(gt=0.0)]
    cutsPerMin: Annotated[float, Field(ge=0.0)]
    beatSynced: bool
    speedRamps: bool


class Captions(RootModel[CaptionsOff | CaptionsOn]):
    root: CaptionsOff | CaptionsOn


class EffectUsage(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    type: EffectType
    perMin: Annotated[float, Field(ge=0.0)]
    intensity: Annotated[float, Field(ge=0.0, le=1.0)]


class TransitionUsage(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    type: TransitionType
    share: Annotated[float, Field(ge=0.0, le=1.0)]


class Music(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    bpm: Annotated[float, Field(gt=0.0, le=300.0)]
    energy: Energy
    mood: Annotated[str, Field(min_length=1)]
    duckUnderSpeech: bool
    key: Annotated[str | None, Field(max_length=20, min_length=1)] = None
    levelDb: Annotated[float | None, Field(ge=-60.0, le=12.0)] = None
    presence: Annotated[float | None, Field(ge=0.0, le=1.0)] = None
    startSec: Annotated[float | None, Field(ge=0.0)] = None
    endSec: Annotated[float | None, Field(ge=0.0)] = None
    match: MusicMatch | None = None


class StructureBeat(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    beat: StoryBeat
    share: Annotated[float, Field(ge=0.0, le=1.0)]


class StyleDNA(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    version: Literal[1]
    visual: Visual | Literal["unknown"]
    composition: Composition | Literal["unknown"]
    editing: Editing | Literal["unknown"]
    captions: Captions | Literal["unknown"]
    effects: list[EffectUsage] | Literal["unknown"]
    transitions: list[TransitionUsage] | Literal["unknown"]
    music: Music | Literal["unknown"]
    structure: list[StructureBeat] | Literal["unknown"]
    confidence: (
        dict[
            Literal[
                "visual",
                "composition",
                "editing",
                "captions",
                "effects",
                "transitions",
                "music",
                "structure",
            ],
            ConfidenceAdditionalProperty,
        ]
        | None
    ) = None


class AnalyzeRefResult(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    styleDna: Annotated[StyleDNA, Field(title="StyleDNA")]
    frames: Annotated[list[SampledFrame], Field(max_length=24)]
    lutCube: str | None
