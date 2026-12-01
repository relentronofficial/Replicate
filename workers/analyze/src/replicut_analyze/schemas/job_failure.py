# Generated from packages/schemas/json/job-failure.json. Do not edit; run `pnpm --filter @replicut/analyze gen:schemas`.

from __future__ import annotations

from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field


class JobFailure(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    code: Annotated[str, Field(max_length=64, min_length=1)]
    message: Annotated[str, Field(max_length=500)]
    retryable: bool
