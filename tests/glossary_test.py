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

"""Tests for the German keywords and the ga4_glossary tool.

Driven through a real in-memory MCP session where the assertion is about what a
host sees, so the protocol shape is covered and not just the Python objects.
"""

import json
import unittest

from mcp.shared.memory import create_connected_server_and_client_session

from analytics_mcp import coordinator
from analytics_mcp.tools.glossary import TOPICS, ga4_glossary
from analytics_mcp.tools.keywords_de import KEYWORDS_DE, keyword_line

_MARKER = "Deutsche Stichworte"

# Descriptions are billed on every tools/list, so the keyword block must stay a
# footnote. Measured baseline before the keywords: 46,961 characters.
_KEYWORD_BUDGET_CHARS = 2500


class KeywordsTest(unittest.IsolatedAsyncioTestCase):

    async def _tools(self):
        async with create_connected_server_and_client_session(
            coordinator.app
        ) as session:
            await session.initialize()
            result = await session.list_tools()
        return {t.name: t for t in result.tools}

    async def test_every_tool_carries_german_keywords(self):
        tools = await self._tools()
        for name, tool in tools.items():
            with self.subTest(tool=name):
                self.assertIn(
                    _MARKER,
                    tool.description or "",
                    f"{name} has no German keyword block",
                )

    async def test_keywords_are_defined_for_every_registered_tool(self):
        """Guards against a tool being added without keywords."""
        tools = await self._tools()
        self.assertEqual(
            set(tools) - set(KEYWORDS_DE),
            set(),
            "registered tools missing from KEYWORDS_DE",
        )
        self.assertEqual(
            set(KEYWORDS_DE) - set(tools),
            set(),
            "KEYWORDS_DE names a tool that is not registered",
        )

    async def test_original_description_is_only_appended_to(self):
        """The English description must survive untouched.

        The keyword block is additive by construction; this pins that down so a
        future edit cannot quietly rewrite upstream prose. Checking the German
        words themselves would be meaningless — they are the point.
        """
        tools = await self._tools()
        description = tools["run_report"].description

        self.assertEqual(
            description.count(_MARKER),
            1,
            "keyword block appended more than once",
        )
        head, _, tail = description.partition(_MARKER)

        # Parameter names stay English, per the rule in the agent core prompt.
        # (GA4 metric names like `sessions` are not spelled out here — the
        # description links the API schema tables instead.)
        for field in (
            "property_id",
            "date_ranges",
            "dimension_filter",
            "order_bys",
            "field_name",
        ):
            with self.subTest(field=field):
                self.assertIn(field, head)

        # Nothing follows the keyword block.
        self.assertEqual(tail.strip().count("\n\n"), 0)

    async def test_keyword_overhead_stays_small(self):
        tools = await self._tools()
        overhead = sum(
            len(keyword_line(name) or "")
            for name in tools
            if name in KEYWORDS_DE
        )
        self.assertLess(
            overhead,
            _KEYWORD_BUDGET_CHARS,
            "keyword blocks have grown past their budget; move bulk into "
            "ga4_glossary instead",
        )

    def test_keyword_line_is_none_for_unknown_tool(self):
        self.assertIsNone(keyword_line("does_not_exist"))


class GlossaryToolTest(unittest.IsolatedAsyncioTestCase):

    async def _call(self, topic):
        async with create_connected_server_and_client_session(
            coordinator.app
        ) as session:
            await session.initialize()
            result = await session.call_tool("ga4_glossary", {"topic": topic})
        return json.loads(result.content[0].text)

    async def test_tool_is_listed_with_topic_enum(self):
        async with create_connected_server_and_client_session(
            coordinator.app
        ) as session:
            await session.initialize()
            result = await session.list_tools()

        tool = next(t for t in result.tools if t.name == "ga4_glossary")
        self.assertEqual(tool.inputSchema["required"], ["topic"])
        self.assertEqual(
            tool.inputSchema["properties"]["topic"]["enum"], list(TOPICS)
        )

    async def test_every_topic_returns_content(self):
        for topic in TOPICS:
            with self.subTest(topic=topic):
                payload = await self._call(topic)
                self.assertNotIn("error", payload)
                self.assertEqual(payload["topic"], topic)

    async def test_resolves_the_common_german_terms(self):
        payload = await self._call("metriken")
        by_term = {
            term.lower(): entry["field"]
            for entry in payload["metriken"]
            for term in entry["de"]
        }
        self.assertEqual(by_term["absprungrate"], "bounceRate")
        self.assertEqual(by_term["seitenaufrufe"], "screenPageViews")
        self.assertEqual(by_term["sitzungen"], "sessions")

        payload = await self._call("dimensionen")
        by_term = {
            term.lower(): entry["field"]
            for entry in payload["dimensionen"]
            for term in entry["de"]
        }
        self.assertEqual(by_term["kanalgruppe"], "sessionDefaultChannelGroup")
        self.assertEqual(by_term["seitenpfad"], "pagePath")

    async def test_records_the_two_field_names_that_do_not_exist(self):
        """The most common wrong guesses, per docs/n8n/tool-mapping.md."""
        payload = await self._call("fallstricke")
        wrong = {e["falsch"]: e["richtig"] for e in payload["fallstricke"]}
        self.assertEqual(wrong["pageViews"], "screenPageViews")
        self.assertIn("totalUsers", wrong["users"])

    async def test_conversion_metrics_carry_the_zero_warning(self):
        """The finding from the execution analysis, surfaced where it helps."""
        payload = await self._call("metriken")
        entry = next(
            e for e in payload["metriken"] if e["field"] == "conversions"
        )
        self.assertIn("0", entry["hinweis"])

    async def test_invalid_topic_is_rejected_by_the_schema(self):
        """The enum should stop a bad topic before the tool is ever entered."""
        with self.assertRaises(Exception):
            await self._call("quatsch")

    async def test_function_still_answers_helpfully_if_reached_directly(self):
        """Defence in depth: a caller bypassing the schema gets the valid set."""
        payload = await ga4_glossary("quatsch")
        self.assertIn("error", payload)
        self.assertEqual(payload["allowed"], list(TOPICS))

    async def test_empty_topic_falls_back_to_everything(self):
        result = await ga4_glossary("")
        self.assertEqual(result["topic"], "alle")
        self.assertIn("metriken", result)

    async def test_glossary_data_ships_in_the_package(self):
        result = await ga4_glossary("alle")
        for section in ("metriken", "dimensionen", "zeitraeume", "fallstricke"):
            self.assertGreater(len(result[section]), 0)


if __name__ == "__main__":
    unittest.main()
