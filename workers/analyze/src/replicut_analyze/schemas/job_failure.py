# Generated from packages/schemas/json/job-failure.json. Do not edit; run `pnpm --filter @replicut/analyze gen:schemas`.

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, RootModel


class TokensIn(RootModel[int]):
    root: Annotated[int, Field(ge=0, le=9007199254740991)]


class TokensOut(RootModel[int]):
    root: Annotated[int, Field(ge=0, le=9007199254740991)]


class CostUsd(RootModel[float]):
    root: Annotated[float, Field(ge=0.0)]


class AiCall(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    role: Literal["vision", "reasoning", "fast", "judge", "video", "image", "music"]
    modelId: str
    promptRef: str
    tokensIn: TokensIn | None
    tokensOut: TokensOut | None
    costUsd: CostUsd | None
    latencyMs: Annotated[int, Field(ge=0, le=9007199254740991)]
    ok: bool
    error: str | None


class JobFailure(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    code: Annotated[str, Field(max_length=64, min_length=1)]
    message: Annotated[str, Field(max_length=500)]
    retryable: bool
    aiCalls: list[AiCall] | None = None
