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

"""Tests for the MCP Apps UI resource.

These drive the real server through an in-memory MCP session rather than calling
the handler functions directly, so the assertions cover what a host actually
sees: the negotiated capabilities, the `resources/list` entry, the bytes that
come back from `resources/read`, and the `_meta` that links a tool to the UI.
"""

import unittest

import mcp.types as mcp_types
from mcp.shared.memory import create_connected_server_and_client_session

from analytics_mcp import coordinator
from analytics_mcp.ui import (
    QUERY_BUILDER_URI,
    UI_MIME_TYPE,
    query_builder_ui_resource,
    read_query_builder_html,
    tool_ui_meta,
)


class UiResourceTest(unittest.IsolatedAsyncioTestCase):
    """Exercises the UI resource over a real client/server session."""

    async def _session(self):
        return create_connected_server_and_client_session(coordinator.app)

    async def test_server_declares_resources_capability(self):
        async with await self._session() as session:
            result = await session.initialize()
            self.assertIsNotNone(
                result.capabilities.resources,
                "server must advertise the resources capability so hosts ask "
                "for the UI at all",
            )

    async def test_list_resources_contains_query_builder(self):
        async with await self._session() as session:
            await session.initialize()
            result = await session.list_resources()

        uris = [str(r.uri) for r in result.resources]
        self.assertIn(QUERY_BUILDER_URI, uris)

        resource = next(
            r for r in result.resources if str(r.uri) == QUERY_BUILDER_URI
        )
        self.assertEqual(
            resource.mimeType,
            UI_MIME_TYPE,
            "the spec permits exactly one MIME type for ui:// HTML resources",
        )

    async def test_read_resource_returns_self_contained_html(self):
        async with await self._session() as session:
            await session.initialize()
            result = await session.read_resource(QUERY_BUILDER_URI)

        self.assertEqual(len(result.contents), 1)
        content = result.contents[0]
        self.assertIsInstance(content, mcp_types.TextResourceContents)
        self.assertEqual(content.mimeType, UI_MIME_TYPE)

        html = content.text
        self.assertTrue(html.lstrip().startswith("<!DOCTYPE html>"))
        self.assertIn("<title>GA4 Visual Query Builder</title>", html)

        # A host renders this under a CSP that blocks every outbound request, so
        # a reference to anything not inlined would render a broken page.
        for marker in ('src="http', "src='http", 'href="http', "href='http"):
            self.assertNotIn(
                marker,
                html,
                f"bundle must not reference external resources ({marker})",
            )

    async def test_read_unknown_resource_is_rejected(self):
        async with await self._session() as session:
            await session.initialize()
            with self.assertRaises(Exception):
                await session.read_resource("ui://ga4-query-builder/nope.html")

    async def test_run_report_links_to_the_ui_resource(self):
        async with await self._session() as session:
            await session.initialize()
            result = await session.list_tools()

        by_name = {t.name: t for t in result.tools}
        self.assertIn("run_report", by_name)
        self.assertEqual(by_name["run_report"].meta, tool_ui_meta())
        self.assertEqual(
            by_name["run_report"].meta["ui"]["resourceUri"], QUERY_BUILDER_URI
        )

    async def test_other_tools_are_untouched(self):
        """The extension is additive; text-only tools must not gain metadata."""
        async with await self._session() as session:
            await session.initialize()
            result = await session.list_tools()

        for tool in result.tools:
            if tool.name != "run_report":
                self.assertIsNone(
                    tool.meta, f"{tool.name} should carry no UI metadata"
                )

    def test_resource_grants_no_network_reach(self):
        """The bundle inlines everything, so it needs no CSP allowances."""
        meta = query_builder_ui_resource().meta
        self.assertEqual(meta["ui"]["csp"]["connectDomains"], [])
        self.assertEqual(meta["ui"]["csp"]["resourceDomains"], [])

    def test_bundled_html_is_present(self):
        html = read_query_builder_html()
        self.assertGreater(len(html), 1000)


if __name__ == "__main__":
    unittest.main()
