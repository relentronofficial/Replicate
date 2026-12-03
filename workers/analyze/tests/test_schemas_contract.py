"""Contract tests: generated pydantic models agree with the Zod source in @replicut/schemas.

The same fixtures are checked by Vitest in packages/schemas, so together the two suites cover
TS -> JSON -> pydantic -> JSON -> TS.
"""

import json
from pathlib import Path
from typing import Any

import pytest
from pydantic import BaseModel, ValidationError

from replicut_analyze.schemas import ContentDNA, EditPlan, StyleDNA

FIXTURES = Path(__file__).resolve().parents[3] / "packages" / "schemas" / "fixtures"
MODELS: dict[str, type[BaseModel]] = {
    "style-dna": StyleDNA,
    "content-dna": ContentDNA,
    "edit-plan": EditPlan,
}


def _fixtures(kind: str) -> list[tuple[str, type[BaseModel], Any]]:
    out = []
    for path in sorted((FIXTURES / kind).glob("*.json")):
        out.append((path.name, MODELS[path.name.split(".")[0]], json.loads(path.read_text())))
    return out


def test_fixtures_cover_every_model() -> None:
    assert {model for _, model, _ in VALID} == set(MODELS.values())


VALID = _fixtures("valid")
INVALID = _fixtures("invalid")


@pytest.mark.parametrize(("name", "model", "data"), VALID, ids=[f[0] for f in VALID])
def test_valid_fixture_round_trips_unchanged(name: str, model: type[BaseModel], data: Any) -> None:
    parsed = model.model_validate(data)
    dumped = parsed.model_dump(mode="json", by_alias=True, exclude_unset=True)
    assert json.loads(json.dumps(dumped)) == data, name


@pytest.mark.parametrize(("name", "model", "data"), INVALID, ids=[f[0] for f in INVALID])
def test_invalid_fixture_is_rejected(name: str, model: type[BaseModel], data: Any) -> None:
    with pytest.raises(ValidationError):
        model.model_validate(data)
