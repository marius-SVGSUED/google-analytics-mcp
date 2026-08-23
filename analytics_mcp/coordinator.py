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

"""Module declaring the singleton MCP server.

The singleton allows other modules to register their tools with the same MCP
server, and lets both transports — stdio (``analytics_mcp/server.py``) and
Streamable HTTP (``analytics_mcp/http_server.py``) — serve the identical tool
catalogue.

Built on ``FastMCP`` rather than the low-level ``Server``. FastMCP derives every
tool's ``inputSchema`` from the function signature via pydantic, which is why
this module no longer patches generated schemas: the annotations in
``analytics_mcp/tools/**`` are the single source of truth, and pydantic also
*validates* incoming arguments against them instead of passing whatever arrived
straight through to the function.
"""

import inspect
import sys
from typing import Any, Callable, Final

from mcp.server.fastmcp import FastMCP

from analytics_mcp.tools.admin.info import (
    get_account_summaries,
    list_google_ads_links,
    get_property_details,
    list_property_annotations,
)
from analytics_mcp.tools.reporting.core import (
    run_report,
    _run_report_description,
)
from analytics_mcp.tools.reporting.realtime import (
    run_realtime_report,
    _run_realtime_report_description,
)
from analytics_mcp.tools.reporting.metadata import (
    get_custom_dimensions_and_metrics,
)
from analytics_mcp.tools.reporting.funnel import (
    run_funnel_report,
    _run_funnel_report_description,
)
from analytics_mcp.tools.reporting.conversions import (
    run_conversions_report,
    _run_conversions_report_description,
)
from analytics_mcp.tools.glossary import ga4_glossary
from analytics_mcp.tools.keywords_de import keyword_line
from analytics_mcp.ui import (
    UiResourceUnavailableError,
    query_builder_ui_resource,
    read_query_builder_html,
    tool_ui_meta,
)

#: Version reported in the ``initialize`` handshake. Set explicitly because
#: ``Server.create_initialization_options()`` falls back to the *mcp SDK's* own
#: version when the server has none, which would make this server introduce
#: itself as "1.29.0".
SERVER_VERSION: Final[str] = "1.0.0"

SERVER_NAME: Final[str] = "Google Analytics MCP Server"

mcp: Final[FastMCP] = FastMCP(name=SERVER_NAME)

# FastMCP does not forward a version to the server it wraps, and the handshake
# reads it from there. One assignment is cheaper than reimplementing the
# initialization options.
mcp._mcp_server.version = SERVER_VERSION

#: Tools whose description is assembled by a helper rather than taken from the
#: docstring, because they need the generated field and hint tables inlined.
#: Passed through verbatim — these builders already control their own layout.
_DESCRIPTION_BUILDERS: Final[dict[str, Callable[[], str]]] = {
    "run_report": _run_report_description,
    "run_realtime_report": _run_realtime_report_description,
    "run_funnel_report": _run_funnel_report_description,
    "run_conversions_report": _run_conversions_report_description,
}

#: Tools linked to the query builder UI (MCP Apps extension). Hosts without the
#: extension ignore ``_meta`` and behave exactly as before, so this is additive:
#: nothing about the text-only path changes.
_UI_LINKED_TOOLS: Final[frozenset[str]] = frozenset({"run_report"})

#: Registered in catalogue order, which is the order `tools/list` returns.
_TOOL_FUNCTIONS: Final[tuple[Callable[..., Any], ...]] = (
    get_account_summaries,
    list_google_ads_links,
    get_property_details,
    list_property_annotations,
    get_custom_dimensions_and_metrics,
    run_report,
    run_realtime_report,
    run_funnel_report,
    run_conversions_report,
    ga4_glossary,
)


def _description_for(fn: Callable[..., Any]) -> str:
    """Returns the description to advertise for a tool function.

    Docstrings are run through ``inspect.cleandoc`` because FastMCP uses
    ``fn.__doc__`` raw, which would leave every continuation line carrying the
    source file's indentation.

    The German keyword line is appended here rather than edited into the
    docstrings under ``analytics_mcp/tools/**``, which are upstream files: this
    keeps the fork free of merge conflicts on every sync. It also matters for
    retrieval — see ``analytics_mcp/tools/keywords_de.py`` and section 5 of
    ``docs/n8n/blockbrain.md``, where a client was measured selecting only the
    top 5 tools by keyword relevance out of everything on offer.
    """
    builder = _DESCRIPTION_BUILDERS.get(fn.__name__)
    base = builder() if builder else inspect.cleandoc(fn.__doc__ or "")
    return base.rstrip() + keyword_line(fn.__name__)


for _fn in _TOOL_FUNCTIONS:
    mcp.add_tool(
        _fn,
        description=_description_for(_fn),
        meta=tool_ui_meta() if _fn.__name__ in _UI_LINKED_TOOLS else None,
        # Every tool is annotated `-> Dict[str, Any]`, from which FastMCP would
        # otherwise derive an `outputSchema` and answer with `structuredContent`
        # alongside the text block. That is a wire-format change: the query
        # builder in `ga4-client-app/` prefers `structuredContent` when present
        # (see `unwrapResult` in its `src/bridge.ts`), so enabling it silently
        # reroutes how results are read. Text-only keeps the contract stable.
        structured_output=False,
    )


def _register_ui_resource() -> None:
    """Publishes the query builder, but only if it was actually bundled.

    Advertising a resource that ``resources/read`` cannot then serve would leave
    a host showing an empty panel with no explanation, so an installation
    without the compiled asset advertises nothing at all.
    """
    try:
        read_query_builder_html()
    except UiResourceUnavailableError as exc:
        print(f"MCP Server: UI resource unavailable: {exc}", file=sys.stderr)
        return
    mcp.add_resource(query_builder_ui_resource())


_register_ui_resource()

#: The low-level server FastMCP wraps. Exposed because the in-memory test
#: harness (``mcp.shared.memory.create_connected_server_and_client_session``)
#: and anything mounting this server elsewhere need the protocol object, not
#: the FastMCP façade.
app = mcp._mcp_server
