# Generated from packages/schemas/json/analyze-src-result.json. Do not edit; run `pnpm --filter @replicut/analyze gen:schemas`.

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, RootModel


class KeyPhrase(RootModel[str]):
    root: Annotated[str, Field(min_length=1)]


class Word(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    w: Annotated[str, Field(min_length=1)]
    s: Annotated[float, Field(ge=0.0)]
    e: Annotated[float, Field(ge=0.0)]


class Shot(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    s: Annotated[float, Field(ge=0.0)]
    e: Annotated[float, Field(ge=0.0)]
    faceBoxes: Annotated[str | None, Field(pattern="^gs:\\/\\/.+")] = None


class StoryBeat(RootModel[Literal["hook", "problem", "explanation", "example", "solution", "cta"]]):
    root: Literal["hook", "problem", "explanation", "example", "solution", "cta"]


class Silence(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    s: Annotated[float, Field(ge=0.0)]
    e: Annotated[float, Field(ge=0.0)]


class FacePoint(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    t: Annotated[float, Field(ge=0.0)]
    x: Annotated[float, Field(ge=0.0, le=1.0)]
    y: Annotated[float, Field(ge=0.0, le=1.0)]
    w: Annotated[float, Field(ge=0.0, le=1.0)]
    h: Annotated[float, Field(ge=0.0, le=1.0)]


class SampledFrame(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    t: Annotated[float, Field(ge=0.0)]
    jpegBase64: Annotated[str, Field(min_length=1)]


class Beat(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    beat: StoryBeat
    s: Annotated[float, Field(ge=0.0)]
    e: Annotated[float, Field(ge=0.0)]
    text: str
    score: Annotated[float, Field(ge=0.0, le=1.0)]


class ContentDNA(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    version: Literal[1]
    durationSec: Annotated[float, Field(gt=0.0)]
    language: Annotated[str, Field(min_length=2)]
    transcript: list[Word]
    shots: list[Shot]
    beats: list[Beat]
    keyPhrases: list[KeyPhrase]
    silences: list[Silence]
    fillers: list[Word] | None = None
    loudnessLufs: Annotated[float | None, Field(le=0.0)] = None
    faceTrack: list[FacePoint] | None = None


class AnalyzeSrcResult(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    contentDna: Annotated[ContentDNA, Field(title="ContentDNA")]
    frames: Annotated[list[SampledFrame], Field(max_length=12)]
    matteMp4Base64: str | None
