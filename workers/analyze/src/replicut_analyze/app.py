"""HTTP entrypoint for the analyzer worker: pushed jobs from the dispatcher (roadmap 6-8)."""

from __future__ import annotations

import base64
import urllib.error
import urllib.request
from collections.abc import Callable
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ValidationError

from replicut_analyze.analysis import asr, media
from replicut_analyze.analysis.reference import analyze_reference
from replicut_analyze.analysis.source import analyze_source
from replicut_analyze.schemas import (
    AnalyzeRefInput,
    AnalyzeRefResult,
    AnalyzeSrcInput,
    AnalyzeSrcResult,
    JobDelivery,
    JobFailure,
    JobProgressReport,
)

app = FastAPI(title="replicut-analyze")

_asr: asr.AsrProvider | None = None


def asr_provider() -> asr.AsrProvider:
    """The configured ASR provider, created on first use (tests replace it)."""
    global _asr
    if _asr is None:
        _asr = asr.provider_from_env()
    return _asr


def set_asr_provider(provider: asr.AsrProvider | None) -> None:
    global _asr
    _asr = provider


class JobTakenBack(Exception):
    """The dispatcher no longer owns the job (it was swept or finished elsewhere)."""


def _failure(status: int, code: str, message: str, retryable: bool) -> JSONResponse:
    body = JobFailure(code=code, message=message, retryable=retryable)
    return JSONResponse(status_code=status, content=body.model_dump(mode="json", exclude_none=True))


def _reporter(progress_url: str) -> Callable[[str, int], None]:
    def report(step: str, pct: int) -> None:
        body = JobProgressReport(step=step, pct=pct).model_dump_json().encode()
        request = urllib.request.Request(
            progress_url, data=body, headers={"content-type": "application/json"}, method="POST"
        )
        try:
            with urllib.request.urlopen(request, timeout=10):  # noqa: S310 (internal URL)
                pass
        except urllib.error.HTTPError as err:
            raise JobTakenBack from err

    return report


class BadInput(Exception):
    """The job input does not match its schema (a dispatcher bug; not retried)."""


def _input[T: BaseModel](model: type[T], value: dict[str, object]) -> T:
    try:
        return model.model_validate(value)
    except ValidationError as err:
        raise BadInput(str(err)[:300]) from err


def _analyze_ref(delivery: JobDelivery, report: Callable[[str, int], None]) -> BaseModel:
    job_input = _input(AnalyzeRefInput, delivery.input)
    with media.temp_dir() as tmp:
        report("downloading", 2)
        path = media.download(str(job_input.mediaUrl), Path(tmp))
        result = analyze_reference(path, on_step=report)
    return AnalyzeRefResult.model_validate(
        {
            "styleDna": result.style_dna.model_dump(mode="json", by_alias=True, exclude_none=True),
            "frames": [{"t": t, "jpegBase64": b64} for t, b64 in result.frames],
            "lutCube": result.lut_cube,
        }
    )


def _analyze_src(delivery: JobDelivery, report: Callable[[str, int], None]) -> BaseModel:
    job_input = _input(AnalyzeSrcInput, delivery.input)
    with media.temp_dir() as tmp:
        report("downloading", 2)
        path = media.download(str(job_input.mediaUrl), Path(tmp))
        result = analyze_source(path, asr_provider(), on_step=report)
    return AnalyzeSrcResult.model_validate(
        {
            "contentDna": result.content_dna.model_dump(
                mode="json", by_alias=True, exclude_none=True
            ),
            "frames": [{"t": t, "jpegBase64": b64} for t, b64 in result.frames],
            "matteMp4Base64": base64.b64encode(result.matte_mp4).decode()
            if result.matte_mp4
            else None,
        }
    )


HANDLERS: dict[str, Callable[[JobDelivery, Callable[[str, int], None]], BaseModel]] = {
    "analyze_ref": _analyze_ref,
    "analyze_src": _analyze_src,
}


@app.get("/healthz")
def healthz() -> dict[str, str]:
    """Liveness: the process is up."""
    return {"status": "ok", "service": "analyze"}


@app.post("/internal/jobs/{job_type}", response_model=None)
def run_job(job_type: str, body: dict[str, object]) -> dict[str, object] | JSONResponse:
    """Runs a pushed job (sync, so FastAPI runs it in a worker thread) and returns its result."""
    handler = HANDLERS.get(job_type)
    try:
        delivery = JobDelivery.model_validate(body)
    except ValidationError:
        return _failure(422, "BAD_DELIVERY", "The job delivery is invalid.", retryable=False)
    if handler is None or delivery.type != job_type:
        return _failure(404, "UNKNOWN_JOB", "This worker handles analysis jobs.", retryable=False)
    try:
        result = handler(delivery, _reporter(str(delivery.progressUrl)))
    except JobTakenBack:
        return _failure(409, "JOB_NOT_RUNNING", "Job was taken back.", retryable=False)
    except BadInput as err:
        return _failure(422, "BAD_INPUT", f"The job input is invalid: {err}", retryable=False)
    except asr.AsrUnavailable as err:
        return _failure(503, "ASR_UNAVAILABLE", str(err)[:300], retryable=True)
    except (urllib.error.URLError, OSError) as err:
        return _failure(503, "MEDIA_UNAVAILABLE", str(err)[:200], retryable=True)
    except Exception as err:  # noqa: BLE001 - any analysis crash is reported, then retried
        return _failure(
            500, "ANALYSIS_FAILED", f"{type(err).__name__}: {err}"[:300], retryable=True
        )
    body = result.model_dump(mode="json", by_alias=True, exclude_none=True)
    # Top-level nullable results (lutCube, matteMp4Base64) are sent as explicit nulls.
    return {**{k: None for k in type(result).model_fields}, **body}
