# syntax=docker/dockerfile:1
FROM python:3.12-slim AS base
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
WORKDIR /app

RUN groupadd --system --gid 10001 app && useradd --system --uid 10001 --gid app --home /app --shell /usr/sbin/nologin app

COPY requirements.txt ./
RUN pip install -r requirements.txt

COPY applyforge ./applyforge
COPY alembic ./alembic
COPY alembic.ini pyproject.toml ./
RUN chown -R app:app /app

USER app
ENV APP_ENV=prod AUTO_CREATE_TABLES=false PORT=8000
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD python -c "import os,urllib.request; urllib.request.urlopen(f'http://127.0.0.1:{os.environ.get(\"PORT\",\"8000\")}/healthz', timeout=2)" || exit 1

# Run migrations first (separate job or init container): alembic upgrade head
CMD ["sh", "-c", "exec uvicorn applyforge.main:get_app --factory --host 0.0.0.0 --port ${PORT} --proxy-headers --no-server-header"]
