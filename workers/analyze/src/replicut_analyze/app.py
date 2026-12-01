"""HTTP entrypoint for the analyzer worker (hello-world; analysis lands in roadmap tasks 7-9)."""

from fastapi import FastAPI

app = FastAPI(title="replicut-analyze")


@app.get("/healthz")
def healthz() -> dict[str, str]:
    """Liveness: the process is up."""
    return {"status": "ok", "service": "analyze"}
