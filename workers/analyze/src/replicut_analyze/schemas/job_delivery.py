# Generated from packages/schemas/json/job-delivery.json. Do not edit; run `pnpm --filter @replicut/analyze gen:schemas`.

from __future__ import annotations

from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import AnyUrl, BaseModel, ConfigDict, Field


class JobDelivery(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    jobId: UUID
    generationId: UUID
    type: Literal["analyze_ref", "analyze_src", "plan", "render", "score"]
    attempt: Annotated[int, Field(gt=0, le=9007199254740991)]
    progressUrl: AnyUrl
    input: dict[str, Any]
