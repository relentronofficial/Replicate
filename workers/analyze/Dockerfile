# syntax=docker/dockerfile:1
# Analyzer worker image (PRD 11.4). Build context: workers/analyze.

FROM python:3.12-slim-trixie AS build
RUN pip install --no-cache-dir uv==0.11.32
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never
WORKDIR /app
COPY pyproject.toml uv.lock .python-version ./
RUN --mount=type=cache,target=/root/.cache/uv uv sync --locked --no-dev --no-install-project
COPY src ./src
RUN --mount=type=cache,target=/root/.cache/uv uv sync --locked --no-dev --no-editable

FROM python:3.12-slim-trixie
# FFmpeg 7 for decoding; libEGL/GLES are loaded by MediaPipe even on CPU.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg libegl1 libgles2 \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --create-home --uid 10001 app \
 # The speech model cache is a volume: create it owned by the app user so new volumes inherit it.
 && mkdir -p /home/app/.cache/huggingface && chown -R app:app /home/app/.cache
COPY --from=build /app/.venv /app/.venv
# numba (librosa) caches compiled code; the venv is read-only for the app user.
ENV PATH=/app/.venv/bin:$PATH PYTHONUNBUFFERED=1 NUMBA_CACHE_DIR=/tmp/numba-cache
USER app
EXPOSE 8001
CMD ["uvicorn", "replicut_analyze.app:app", "--host", "0.0.0.0", "--port", "8001"]
