import functools
import json
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, HTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from replicut_analyze import app as app_module
from replicut_analyze.analysis import asr
from replicut_analyze.app import app
from replicut_analyze.schemas import AnalyzeRefResult, AnalyzeSrcResult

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


def _delivery(
    job_type: str, progress_url: str, media_url: str = "http://127.0.0.1:9/none.mp4"
) -> dict[str, Any]:
    return {
        "jobId": "0193aaaa-0000-7000-8000-000000000001",
        "generationId": "0193aaaa-0000-7000-8000-000000000002",
        "type": job_type,
        "attempt": 1,
        "progressUrl": progress_url,
        "input": {"mediaUrl": media_url},
    }


@pytest.fixture
def media_server(cuts_clip: Path) -> Iterator[str]:
    """Serves the fixture clips over HTTP, as storage does."""
    handler = functools.partial(SimpleHTTPRequestHandler, directory=str(cuts_clip.parent))
    handler.log_message = lambda *a: None  # type: ignore[method-assign]
    server = HTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_port}"
    server.shutdown()


def test_healthz_returns_ok() -> None:
    response = client.get("/healthz")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "service": "analyze"}


def test_analyze_ref_measures_the_reference(callback: _Callback, media_server: str) -> None:
    response = client.post(
        "/internal/jobs/analyze_ref",
        json=_delivery("analyze_ref", callback.url, f"{media_server}/cuts.mp4"),
    )
    assert response.status_code == 200, response.text
    result = AnalyzeRefResult.model_validate(response.json())
    assert result.styleDna.model_dump(mode="json")["editing"]["cutsPerMin"] > 0
    assert 1 <= len(result.frames) <= 24
    steps = [r["step"] for r in callback.reports]
    assert steps[0] == "downloading"
    assert steps[-1] == "sampling_frames"
    assert [r["pct"] for r in callback.reports] == sorted(r["pct"] for r in callback.reports)


def test_analyze_ref_reports_unreachable_media_as_retryable(callback: _Callback) -> None:
    response = client.post(
        "/internal/jobs/analyze_ref", json=_delivery("analyze_ref", callback.url)
    )
    assert response.status_code == 503
    assert response.json()["retryable"] is True


class _FixedAsr:
    name = "fixed"

    def transcribe(self, wav: Path) -> list[asr.Word]:
        return [asr.Word("vanakkam", 0.1, 0.5)]


def test_analyze_src_builds_content_dna(callback: _Callback, media_server: str) -> None:
    app_module.set_asr_provider(_FixedAsr())
    try:
        response = client.post(
            "/internal/jobs/analyze_src",
            json=_delivery("analyze_src", callback.url, f"{media_server}/cuts.mp4"),
        )
    finally:
        app_module.set_asr_provider(None)
    assert response.status_code == 200, response.text
    result = AnalyzeSrcResult.model_validate(response.json())
    assert [w.w for w in result.contentDna.transcript] == ["vanakkam"]
    assert "transcribing" in [r["step"] for r in callback.reports]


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
