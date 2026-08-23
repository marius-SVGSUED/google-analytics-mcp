# syntax=docker/dockerfile:1

# ---- build ------------------------------------------------------------------
# Two stages only to leave pip, its cache and the build backend out of the
# runtime image. No compiler is installed because grpcio, protobuf and
# pydantic-core all ship manylinux wheels; if a future dependency does not, this
# is the stage where build-essential belongs.
FROM python:3.12-slim AS builder

ENV PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_NO_CACHE_DIR=1 \
    PYTHONDONTWRITEBYTECODE=1

RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

WORKDIR /src
# README.md is required at install time: pyproject declares readme = "README.md".
COPY pyproject.toml README.md ./
COPY analytics_mcp ./analytics_mcp
RUN pip install --no-cache-dir .

# ---- runtime ----------------------------------------------------------------
FROM python:3.12-slim AS runtime

ENV PATH="/opt/venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    GA_MCP_HOST=0.0.0.0 \
    GA_MCP_PORT=8080

RUN groupadd --gid 10001 app \
    && useradd --uid 10001 --gid 10001 --no-create-home \
       --shell /usr/sbin/nologin app

COPY --from=builder /opt/venv /opt/venv
COPY --chmod=0755 docker/entrypoint.sh /usr/local/bin/entrypoint.sh

USER 10001:10001
# /tmp is where the entrypoint materialises a credential file, and the only
# path this user needs to write.
WORKDIR /tmp
EXPOSE 8080

# python rather than curl, which slim does not ship. urlopen raises on any
# non-2xx, so a non-zero exit needs no explicit status check.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["python", "-c", "import os,urllib.request; urllib.request.urlopen('http://127.0.0.1:'+os.environ.get('GA_MCP_PORT','8080')+os.environ.get('GA_MCP_HEALTH_PATH','/healthz'), timeout=3)"]

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
# As CMD rather than baked into ENTRYPOINT, so `docker run <image> analytics-mcp`
# still gives the stdio transport for debugging.
CMD ["analytics-mcp-http"]
