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

"""UI resources served by this MCP server.

Implements the MCP Apps extension (`io.modelcontextprotocol/ui`, specification
2026-01-26): the server publishes an HTML document under a `ui://` URI, hosts
that support the extension fetch it and render it in a sandboxed iframe, and the
page talks back over the same JSON-RPC protocol as every other MCP message.

The HTML is a build artifact of ``ga4-client-app/`` — a single self-contained
file with every byte of CSS and JavaScript inlined, because the host's Content
Security Policy blocks anything the page would try to fetch at runtime.
"""

from importlib import resources
from typing import Final

from mcp.server.fastmcp.resources import FunctionResource
from pydantic import AnyUrl

#: Identifier of the extension this module implements.
EXTENSION_ID: Final[str] = "io.modelcontextprotocol/ui"

#: The only MIME type the specification permits for `ui://` HTML resources.
UI_MIME_TYPE: Final[str] = "text/html;profile=mcp-app"

#: URI under which the query builder is published.
QUERY_BUILDER_URI: Final[str] = "ui://ga4-query-builder/index.html"

_STATIC_PACKAGE: Final[str] = "analytics_mcp.ui.static"
_QUERY_BUILDER_FILE: Final[str] = "ga4-query-builder.html"


class UiResourceUnavailableError(RuntimeError):
    """Raised when the bundled UI asset is missing from the installation."""


def read_query_builder_html() -> str:
    """Returns the compiled query builder as an HTML string.

    Read through ``importlib.resources`` rather than a filesystem path so this
    keeps working when the package is installed as a wheel or a zipapp, where
    ``__file__`` need not point at anything readable.

    Raises:
        UiResourceUnavailableError: if the asset was not included in the
            installed package. That happens when the wheel was built without
            running the ``ga4-client-app`` build first, and it is worth naming
            explicitly — the alternative is a host silently rendering nothing.
    """
    try:
        return (
            resources.files(_STATIC_PACKAGE)
            .joinpath(_QUERY_BUILDER_FILE)
            .read_text(encoding="utf-8")
        )
    except (FileNotFoundError, ModuleNotFoundError) as exc:
        raise UiResourceUnavailableError(
            f"{_QUERY_BUILDER_FILE} is missing from the installed package. "
            "Build it with `npm --prefix ga4-client-app run build` and copy "
            f"dist/index.html to analytics_mcp/ui/static/{_QUERY_BUILDER_FILE}."
        ) from exc


def query_builder_ui_resource() -> FunctionResource:
    """Returns the registrable resource for the query builder.

    A ``FunctionResource`` so the HTML is read only when a host actually asks
    for it: ``resources/list`` stays cheap, and a 29 kB bundle is not held in
    memory for the lifetime of a process that may never serve it.

    The `_meta.ui.csp` block is deliberately empty of remote hosts: the bundle
    inlines everything it needs, so it has no reason to be granted any network
    reach. Anything it wants from Google Analytics goes through the host as a
    `tools/call`, where this server's credential does the talking.
    """
    return FunctionResource(
        uri=AnyUrl(QUERY_BUILDER_URI),
        name="ga4_query_builder",
        title="GA4 Visual Query Builder",
        description=(
            "Interactive form for building Google Analytics 4 reports: pick a "
            "property by name, choose metrics and dimensions, set a timeframe "
            "with an optional period comparison, and run the report."
        ),
        mime_type=UI_MIME_TYPE,
        meta={
            "ui": {
                "csp": {"connectDomains": [], "resourceDomains": []},
                "prefersBorder": True,
            }
        },
        fn=read_query_builder_html,
    )


def tool_ui_meta() -> dict:
    """Returns the `_meta` block that links a tool to the query builder.

    ``visibility`` lists both ``model`` and ``app``: the result is useful to the
    conversation as text *and* worth rendering, and a host that supports neither
    simply ignores the block.
    """
    return {
        "ui": {
            "resourceUri": QUERY_BUILDER_URI,
            "visibility": ["model", "app"],
        }
    }
