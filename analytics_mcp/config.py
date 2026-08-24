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

"""Environment-driven configuration for the Streamable HTTP transport.

The rest of this package reads no environment variables at all. This module is
the single place where the process environment becomes values, which is why
``from_env`` takes an explicit mapping: tests pass a dict instead of mutating
``os.environ``, and nothing else in the package needs to know env vars exist.
"""

import dataclasses
import os
from typing import Final, Mapping, Optional, Tuple

_TRUE: Final[frozenset[str]] = frozenset({"1", "true", "yes", "on"})
_FALSE: Final[frozenset[str]] = frozenset({"0", "false", "no", "off"})
_LOG_LEVELS: Final[frozenset[str]] = frozenset(
    {"CRITICAL", "ERROR", "WARNING", "INFO", "DEBUG"}
)

#: Minimum bearer token length. 24 characters of base64 is roughly 144 bits of
#: entropy; a short token turns the whole check into decoration, and this is the
#: one misconfiguration that looks like it works.
_MIN_TOKEN_LENGTH: Final[int] = 24


class ConfigError(ValueError):
    """Raised when the environment does not describe a usable server."""


def _flag(env: Mapping[str, str], name: str, default: bool) -> bool:
    raw = env.get(name)
    if raw is None or not raw.strip():
        return default
    value = raw.strip().lower()
    if value in _TRUE:
        return True
    if value in _FALSE:
        return False
    raise ConfigError(
        f"{name} must be a boolean "
        f"({'/'.join(sorted(_TRUE | _FALSE))}), got {raw!r}"
    )


def _resolve_port(env: Mapping[str, str]) -> int:
    # PORT is honoured as a fallback so the same image runs unmodified on hosts
    # that inject it and ignore EXPOSE.
    raw = env.get("GA_MCP_PORT") or env.get("PORT") or "8080"
    try:
        port = int(raw)
    except ValueError as exc:
        raise ConfigError(f"port must be an integer, got {raw!r}") from exc
    if not 1 <= port <= 65535:
        raise ConfigError(f"port out of range: {port}")
    return port


def _resolve_path(env: Mapping[str, str], name: str, default: str) -> str:
    raw = (env.get(name) or default).strip()
    if not raw.startswith("/"):
        raise ConfigError(f"{name} must start with '/', got {raw!r}")
    return raw if raw == "/" else raw.rstrip("/")


def _resolve_token(env: Mapping[str, str]) -> str:
    raw = env.get("GA_MCP_BEARER_TOKEN", "").strip()
    if not raw:
        if _flag(env, "GA_MCP_ALLOW_UNAUTHENTICATED", False):
            return ""
        raise ConfigError(
            "GA_MCP_BEARER_TOKEN is not set. A publicly reachable MCP server "
            "must require a credential, because this server's Google identity "
            "answers for every caller. Either set GA_MCP_BEARER_TOKEN, or set "
            "GA_MCP_ALLOW_UNAUTHENTICATED=true and put an unguessable segment "
            "in GA_MCP_PATH if you deliberately want header-free access. See "
            "docs/remote/README.md."
        )
    if raw.lower().startswith("bearer "):
        # The client's auth header template supplies the prefix. A token that
        # carries it too produces "Bearer Bearer <token>" and a permanent 401 --
        # the exact misconfiguration recorded in docs/n8n/blockbrain.md, sec. 1.
        raise ConfigError(
            "GA_MCP_BEARER_TOKEN must be the bare token without a 'Bearer ' "
            "prefix; the client adds it."
        )
    if len(raw) < _MIN_TOKEN_LENGTH:
        raise ConfigError(
            f"GA_MCP_BEARER_TOKEN must be at least {_MIN_TOKEN_LENGTH} "
            f"characters, got {len(raw)}"
        )
    return raw


@dataclasses.dataclass(frozen=True)
class HttpConfig:
    """Everything the HTTP transport needs, resolved and validated."""

    host: str = "0.0.0.0"
    port: int = 8080
    path: str = "/mcp"
    health_path: str = "/healthz"
    bearer_token: str = ""
    log_level: str = "INFO"
    stateless: bool = True
    json_response: bool = False
    access_log: bool = True
    forwarded_allow_ips: str = "*"
    allowed_hosts: Tuple[str, ...] = ()

    @property
    def auth_required(self) -> bool:
        """Whether requests must carry a bearer token."""
        return bool(self.bearer_token)

    @classmethod
    def from_env(cls, env: Optional[Mapping[str, str]] = None) -> "HttpConfig":
        """Builds a config from a mapping, defaulting to the real environment.

        Raises:
            ConfigError: if the environment describes a server that should not
                be started. Refusing to boot with an explanation beats booting
                into a surprising posture.
        """
        env = os.environ if env is None else env
        config = cls(
            host=(env.get("GA_MCP_HOST") or "0.0.0.0").strip(),
            port=_resolve_port(env),
            path=_resolve_path(env, "GA_MCP_PATH", "/mcp"),
            health_path=_resolve_path(env, "GA_MCP_HEALTH_PATH", "/healthz"),
            bearer_token=_resolve_token(env),
            log_level=(env.get("GA_MCP_LOG_LEVEL") or "INFO").strip().upper(),
            stateless=_flag(env, "GA_MCP_STATELESS", True),
            json_response=_flag(env, "GA_MCP_JSON_RESPONSE", False),
            access_log=_flag(env, "GA_MCP_ACCESS_LOG", True),
            forwarded_allow_ips=(
                env.get("GA_MCP_FORWARDED_ALLOW_IPS") or "*"
            ).strip(),
            allowed_hosts=tuple(
                h.strip()
                for h in (env.get("GA_MCP_ALLOWED_HOSTS") or "").split(",")
                if h.strip()
            ),
        )
        if config.log_level not in _LOG_LEVELS:
            raise ConfigError(
                f"GA_MCP_LOG_LEVEL must be one of {sorted(_LOG_LEVELS)}, "
                f"got {config.log_level!r}"
            )
        if config.health_path == config.path:
            raise ConfigError(
                f"GA_MCP_HEALTH_PATH and GA_MCP_PATH are both "
                f"{config.path!r}; one of them would be unreachable"
            )
        return config
