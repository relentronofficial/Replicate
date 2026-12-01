"""HTTP entrypoint for the analyzer worker.

Roadmap task 6 adds stub analysis jobs: they report progress to the dispatcher and succeed.
Real reference and source analysis replaces them in tasks 7-9.
"""

import os
import time
import urllib.error
import urllib.request

from fastapi import FastAPI
from fastapi.responses import JSONResponse
from pydantic import ValidationError

from replicut_analyze.schemas import JobDelivery, JobFailure, JobProgressReport

app = FastAPI(title="replicut-analyze")

STUB_STEPS: dict[str, list[str]] = {
    "analyze_ref": ["sampling_frames", "detecting_cuts", "measuring_color"],
    "analyze_src": ["transcribing", "finding_beats"],
}


def _step_delay_sec() -> float:
    return int(os.environ.get("STUB_STEP_MS", "500")) / 1000


def _failure(status: int, code: str, message: str, retryable: bool) -> JSONResponse:
    body = JobFailure(code=code, message=message, retryable=retryable)
    return JSONResponse(status_code=status, content=body.model_dump(mode="json"))


def _report(progress_url: str, report: JobProgressReport) -> bool:
    """POSTs one progress report; False when the dispatcher no longer owns the job."""
    request = urllib.request.Request(
        progress_url,
        data=report.model_dump_json().encode(),
        headers={"content-type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=10) as response:  # noqa: S310 (internal URL)
            status: int = response.status
            return 200 <= status < 300
    except urllib.error.HTTPError:
        return False


@app.get("/healthz")
def healthz() -> dict[str, str]:
    """Liveness: the process is up."""
    return {"status": "ok", "service": "analyze"}


@app.post("/internal/jobs/{job_type}", response_model=None)
def run_job(job_type: str, body: dict[str, object]) -> dict[str, str] | JSONResponse:
    """Runs a pushed analysis job (sync, so FastAPI runs it in a worker thread)."""
    steps = STUB_STEPS.get(job_type)
    try:
        delivery = JobDelivery.model_validate(body)
    except ValidationError:
        return _failure(422, "BAD_DELIVERY", "The job delivery is invalid.", retryable=False)
    if steps is None or delivery.type != job_type:
        return _failure(404, "UNKNOWN_JOB", "This worker handles analysis jobs.", retryable=False)

    for i, step in enumerate(steps, start=1):
        time.sleep(_step_delay_sec())
        report = JobProgressReport(step=step, pct=round(i / len(steps) * 100))
        if not _report(str(delivery.progressUrl), report):
            return _failure(409, "JOB_NOT_RUNNING", "Job was taken back.", retryable=False)
    return {"status": "ok"}
