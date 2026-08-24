# Copyright 2025 Google LLC All Rights Reserved.
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#      http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""Streamable HTTP entry point for the Google Analytics MCP server.

Serves the same ``coordinator.mcp`` singleton as ``analytics_mcp/server.py``,
over Streamable HTTP instead of stdio, so one hosted process can answer remote
clients. The stdio entry point is untouched and remains the supported way to run
this server locally.
"""

import hashlib
import hmac
import logging
from typing import Final

from mcp.server.transport_security import TransportSecuritySettings
from mcp.types import INVALID_REQUEST
from starlette.datastructures import Headers
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.types import ASGIApp, Receive, Scope, Send

from analytics_mcp import coordinator
from analytics_mcp.config import HttpConfig

logger: Final[logging.Logger] = logging.getLogger("analytics_mcp.http")


def _unauthorized(error: str | None, detail: str) -> JSONResponse:
    """Builds the 401 for a caller whose credential is absent or unusable.

    A JSON-RPC-shaped body, because every MCP client already parses one, and an
    RFC 6750 challenge, because that is where "sent nothing" and "sent something
    wrong" can be told apart without leaking anything: a caller that sent no
    header gets a bare challenge, a caller that sent a bad token gets
    ``error="invalid_token"``.

    All of these are 401, not 403. 403 would mean a valid credential with
    insufficient rights, which does not exist here -- there is one token and it
    grants everything. Getting this distinction right is the whole point: on the
    n8n port the same two causes both produced an undifferentiated 403
    ("Authorization data is wrong!"), and telling them apart cost days. See
    docs/n8n/blockbrain.md, sections 2 and 3.
    """
    challenge = 'Bearer realm="mcp"'
    if error is not None:
        challenge += f', error="{error}"'
    return JSONResponse(
        {
            "jsonrpc": "2.0",
            "id": None,
            "error": {
                "code": INVALID_REQUEST,
                "message": "Unauthorized",
                "data": {"reason": detail},
            },
        },
        status_code=401,
        headers={"WWW-Authenticate": challenge},
    )


class BearerAuthMiddleware:
    """Requires a bearer token on every request except the health endpoint.

    A raw ASGI wrapper rather than Starlette's ``BaseHTTPMiddleware``, which
    buffers responses and would break the SSE stream this transport returns.
    """

    def __init__(self, app: ASGIApp, config: HttpConfig) -> None:
        self._app = app
        self._health_path = config.health_path
        # Both sides are hashed so the constant-time compare runs over two
        # fixed-length digests. compare_digest on the raw strings would still
        # leak the expected token's length through its early return.
        self._expected = hashlib.sha256(
            config.bearer_token.encode("utf-8")
        ).digest()

    async def __call__(
        self, scope: Scope, receive: Receive, send: Send
    ) -> None:
        if scope["type"] != "http" or scope.get("path") == self._health_path:
            await self._app(scope, receive, send)
            return

        header = Headers(scope=scope).get("authorization")
        if header is None:
            await self._deny(
                scope, receive, send, None, "no Authorization header received"
            )
            return

        scheme, _, token = header.partition(" ")
        token = token.strip()
        if scheme.lower() != "bearer" or not token:
            await self._deny(
                scope,
                receive,
                send,
                "invalid_request",
                "Authorization header is not a non-empty 'Bearer <token>'",
            )
            return

        if token.lower().startswith("bearer "):
            # Sent as "Bearer Bearer <token>": the client's header template
            # added a prefix the configured key already carried.
            await self._deny(
                scope,
                receive,
                send,
                "invalid_token",
                "token itself starts with 'Bearer ' -- the client's header "
                "template and the stored key both add the prefix",
            )
            return

        presented = hashlib.sha256(token.encode("utf-8")).digest()
        if not hmac.compare_digest(presented, self._expected):
            await self._deny(
                scope, receive, send, "invalid_token", "token does not match"
            )
            return

        await self._app(scope, receive, send)

    async def _deny(
        self,
        scope: Scope,
        receive: Receive,
        send: Send,
        error: str | None,
        detail: str,
    ) -> None:
        # The user-agent is the load-bearing field here. A red "Test Streaming
        # Connection" in Blockbrain comes from a tester client that sends no
        # Authorization header at all (blockbrain-connection-tester/1.0.0);
        # establishing that against n8n took days because nothing was logged.
        # The token is never logged, at any level.
        client = scope.get("client")
        logger.warning(
            "401 %s %s (%s) from %s ua=%r",
            scope.get("method", "?"),
            scope.get("path", "?"),
            detail,
            client[0] if client else "?",
            Headers(scope=scope).get("user-agent", ""),
        )
        await _unauthorized(error, detail)(scope, receive, send)


def _transport_security(config: HttpConfig) -> TransportSecuritySettings:
    """Returns an explicit DNS-rebinding-protection policy.

    Always explicit, never left to the default, because the default is a trap
    behind a reverse proxy: FastMCP auto-enables protection whenever no policy
    is supplied *and* its `host` setting looks like localhost -- which it does by
    default -- with `allowed_hosts=["127.0.0.1:*", "localhost:*", "[::1]:*"]`.
    A request arriving through Traefik carries the public hostname in `Host`,
    matches none of those, and is answered `421 Misdirected Request`. Measured,
    not theorised: the first end-to-end run of this server returned exactly that.

    So the policy is stated here in both directions. With GA_MCP_ALLOWED_HOSTS
    set, protection is on and scoped to those hostnames. Without it, protection
    is off: the bearer token is what guards this endpoint, and DNS rebinding
    targets browser-reachable localhost servers rather than a token-protected
    service behind TLS.
    """
    if not config.allowed_hosts:
        return TransportSecuritySettings(enable_dns_rebinding_protection=False)
    return TransportSecuritySettings(
        enable_dns_rebinding_protection=True,
        allowed_hosts=list(config.allowed_hosts),
        allowed_origins=[
            f"{scheme}://{host}"
            for host in config.allowed_hosts
            for scheme in ("https", "http")
        ],
    )


def build_asgi_app(config: HttpConfig) -> ASGIApp:
    """Builds the ASGI application for the configured transport.

    Applies the config to the FastMCP singleton before asking it for an app,
    because ``streamable_http_app()`` reads ``settings`` lazily -- so the order
    matters -- and then caches what it built.

    That cache is also why the two lazy fields are cleared first. A session
    manager's ``run()`` may only be called once per instance, and custom routes
    accumulate on every registration, so a second call over the same singleton
    would otherwise hand back an application that cannot start and carries a
    duplicate health route. Production calls this once; making it repeatable
    keeps that from being a rule you have to know.
    """
    mcp = coordinator.mcp
    mcp.settings.stateless_http = config.stateless
    mcp.settings.json_response = config.json_response
    mcp.settings.streamable_http_path = config.path
    mcp.settings.transport_security = _transport_security(config)
    mcp._session_manager = None
    mcp._custom_starlette_routes.clear()

    async def healthz(request: Request) -> Response:
        """Liveness only: no credential, no Google API, no MCP session.

        Deliberately says nothing about tool count, version or credential
        state -- it is reachable by anyone who can reach the port, so it should
        not fingerprint the deployment. It must also not fail when Google
        credentials are missing: a server that can still answer tools/list is
        not a container that should be restarted.
        """
        return JSONResponse({"status": "ok"})

    # Registered through FastMCP so it lands on the same Starlette app. FastMCP
    # documents custom routes as deliberately outside authorization; the bearer
    # middleware below therefore exempts this path explicitly rather than
    # relying on that.
    mcp.custom_route(config.health_path, methods=["GET"])(healthz)

    app: ASGIApp = mcp.streamable_http_app()
    if config.auth_required:
        app = BearerAuthMiddleware(app, config)
    return app


def run_http_server() -> None:
    """Console-script entry point: ``analytics-mcp-http``."""
    import uvicorn

    from analytics_mcp.tools.client import preflight_credentials

    config = HttpConfig.from_env()
    logging.basicConfig(
        level=config.log_level,
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )

    ok, detail = preflight_credentials()
    if ok:
        logger.info("Google credentials resolved: %s", detail)
    else:
        # Not fatal on purpose: initialize, tools/list and ga4_glossary all work
        # without credentials, and that is exactly what you want available while
        # debugging a credential problem.
        logger.warning(
            "Google credentials are NOT available (%s). The handshake, "
            "tools/list and ga4_glossary will work; every tool that talks to "
            "Google Analytics will fail. Supply "
            "GOOGLE_SERVICE_ACCOUNT_JSON_BASE64 to the container entrypoint, "
            "set GOOGLE_APPLICATION_CREDENTIALS, or run on a platform that "
            "provides application default credentials.",
            detail,
        )

    if not config.auth_required:
        logger.warning(
            "Header authentication is DISABLED. Anyone who can reach %s can "
            "call every tool with this server's Google credentials. Only safe "
            "if GA_MCP_PATH carries an unguessable segment, or the port is not "
            "publicly reachable.",
            config.path,
        )

    logger.info(
        "Serving MCP over Streamable HTTP: path=%s health=%s stateless=%s "
        "json_response=%s auth=%s",
        config.path,
        config.health_path,
        config.stateless,
        config.json_response,
        "bearer" if config.auth_required else "NONE",
    )

    uvicorn.run(
        build_asgi_app(config),
        host=config.host,
        port=config.port,
        log_level=config.log_level.lower(),
        access_log=config.access_log,
        proxy_headers=True,
        forwarded_allow_ips=config.forwarded_allow_ips,
        timeout_keep_alive=75,
        # One worker. Every blocking Google call already runs in
        # asyncio.to_thread, so a single event loop saturates the API long
        # before the CPU, and grpc's fork support is fragile -- which is what
        # uvicorn's multi-worker mode would exercise. Scale with replicas,
        # which is safe precisely because the transport is stateless.
    )


if __name__ == "__main__":
    run_http_server()
