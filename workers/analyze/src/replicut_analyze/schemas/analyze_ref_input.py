# Generated from packages/schemas/json/analyze-ref-input.json. Do not edit; run `pnpm --filter @replicut/analyze gen:schemas`.

from __future__ import annotations

from pydantic import AnyUrl, BaseModel, ConfigDict


class AnalyzeRefInput(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    mediaUrl: AnyUrl
