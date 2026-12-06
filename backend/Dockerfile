# Backend image, built in two stages (User Story 1.4.1).

# 1. Install the Python packages into their own folder, so pip and its cache stay out of
#    the image that runs.
FROM python:3.12-slim AS builder
WORKDIR /build
COPY requirements.txt .
RUN pip install --no-cache-dir --prefix=/install -r requirements.txt

# 2. The image that runs: Python, the installed packages and the code.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1

WORKDIR /app

COPY --from=builder /install /usr/local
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
