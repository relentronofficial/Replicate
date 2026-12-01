import json
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Any

import pytest
from fastapi.testclient import TestClient

from replicut_analyze.app import app

client = TestClient(app)


class _Callback:
    """A local stand-in for the dispatcher's progress endpoint."""

    def __init__(self) -> None:
        self.reports: list[dict[str, Any]] = []
        self.status = 204
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:
                length = int(self.headers["content-length"])
                outer.reports.append(json.loads(self.rfile.read(length)))
                self.send_response(outer.status)
                self.end_headers()

            def log_message(self, *args: Any) -> None:
                pass

        self.server = HTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}/progress"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()


@pytest.fixture
def callback(monkeypatch: pytest.MonkeyPatch) -> Iterator[_Callback]:
    monkeypatch.setenv("STUB_STEP_MS", "0")
    cb = _Callback()
    yield cb
    cb.server.shutdown()


def _delivery(job_type: str, progress_url: str) -> dict[str, Any]:
    return {
        "jobId": "0193aaaa-0000-7000-8000-000000000001",
        "generationId": "0193aaaa-0000-7000-8000-000000000002",
        "type": job_type,
        "attempt": 1,
        "progressUrl": progress_url,
    }


def test_healthz_returns_ok() -> None:
    response = client.get("/healthz")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "service": "analyze"}


@pytest.mark.parametrize(
    ("job_type", "steps"),
    [
        ("analyze_ref", ["sampling_frames", "detecting_cuts", "measuring_color"]),
        ("analyze_src", ["transcribing", "finding_beats"]),
    ],
)
def test_stub_job_reports_steps_and_succeeds(
    callback: _Callback, job_type: str, steps: list[str]
) -> None:
    response = client.post(f"/internal/jobs/{job_type}", json=_delivery(job_type, callback.url))
    assert response.status_code == 200
    assert [r["step"] for r in callback.reports] == steps
    assert callback.reports[-1]["pct"] == 100


def test_refuses_job_types_it_does_not_handle(callback: _Callback) -> None:
    response = client.post("/internal/jobs/render", json=_delivery("render", callback.url))
    assert response.status_code == 404
    assert response.json() == {
        "code": "UNKNOWN_JOB",
        "message": "This worker handles analysis jobs.",
        "retryable": False,
    }


def test_rejects_an_invalid_delivery() -> None:
    response = client.post("/internal/jobs/analyze_ref", json={"type": "analyze_ref"})
    assert response.status_code == 422
    assert response.json()["code"] == "BAD_DELIVERY"


def test_stops_when_the_dispatcher_no_longer_owns_the_job(callback: _Callback) -> None:
    callback.status = 409
    response = client.post(
        "/internal/jobs/analyze_ref", json=_delivery("analyze_ref", callback.url)
    )
    assert response.status_code == 409
    assert len(callback.reports) == 1
