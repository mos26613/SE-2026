# syntax=docker/dockerfile:1
# Backend image, built in two stages (User Story 1.4.1; made smaller in US 1.4.3, AB#256).
# Sizes and startup time: docs/infrastructure/docker.md. CI fails if the image reaches 250 MB.

# 1. Download the packages of requirements.txt as ready-made wheels. --only-binary: never compile a
#    package here, so no compiler is needed in any stage (a package without a wheel fails the build
#    instead of quietly pulling in build-essential). pip's download cache is a BuildKit cache, kept
#    between builds and never part of an image.
FROM python:3.12-slim AS builder
WORKDIR /build
COPY requirements.txt .
RUN --mount=type=cache,target=/root/.cache/pip \
    pip wheel --only-binary=:all: --wheel-dir /wheels -r requirements.txt

# 2. The image that runs: Python, the packages installed from those wheels (offline), and the code.
#    The wheels are mounted for the install only, so they don't stay in the image. Test tools are in
#    requirements-dev.txt and never installed here; tests and scripts are left out by .dockerignore.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

RUN --mount=type=bind,from=builder,source=/wheels,target=/wheels \
    pip install --no-cache-dir --no-index --find-links /wheels /wheels/*.whl

COPY . .

# Run as a non-root user
RUN useradd --create-home appuser
USER appuser

EXPOSE 8000

# Docker marks the container "healthy" when /health answers. docker-compose.yml starts the
# frontend only after that.
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://localhost:8000/health', timeout=4)"

# Several worker processes (US 1.2.4, task AB#579): one process queued requests under load (median
# 6 s with 500 students). WEB_CONCURRENCY sets how many; uvicorn reads it. 4 suits a 2-4 core host.
# docker-compose.yml runs a single process with --reload instead, for local development.
ENV WEB_CONCURRENCY=4
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers ${WEB_CONCURRENCY}"]
