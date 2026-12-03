# Generated from packages/schemas/json/job-progress-report.json. Do not edit; run `pnpm --filter @replicut/analyze gen:schemas`.

from __future__ import annotations

from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field


class JobProgressReport(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    step: Annotated[str, Field(max_length=64, min_length=1)]
    pct: Annotated[int, Field(ge=0, le=100)]
