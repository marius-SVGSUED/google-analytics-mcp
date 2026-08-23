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

"""Pins the advertised tool contract against a checked-in snapshot.

Tool schemas are what a client reasons about: names, descriptions (which drive
keyword-based tool selection), input schemas (which drive argument construction)
and `_meta` (which drives the UI extension). They are generated -- from function
signatures by pydantic, and from docstrings -- so they can change as a side
effect of an edit that looked local.

This test makes that visible. A failure is not automatically a bug; it means the
contract moved, and the diff has to be read and either fixed or accepted by
regenerating `tests/data/tool_schemas_golden.json`:

    python -m tests.schema_golden_test --update
"""

import asyncio
import json
import pathlib
import sys
import unittest

from analytics_mcp import coordinator

_GOLDEN_PATH = (
    pathlib.Path(__file__).parent / "data" / "tool_schemas_golden.json"
)


def _snapshot() -> dict:
    """Returns the advertised contract for every tool, as plain JSON data."""
    tools = asyncio.run(coordinator.mcp.list_tools())
    return {
        tool.name: {
            "description": tool.description,
            "inputSchema": tool.inputSchema,
            "outputSchema": tool.outputSchema,
            "_meta": tool.meta,
        }
        for tool in tools
    }


class SchemaGoldenTest(unittest.TestCase):
    maxDiff = None

    def setUp(self):
        self.golden = json.loads(_GOLDEN_PATH.read_text(encoding="utf-8"))
        self.actual = _snapshot()

    def test_tool_set_is_unchanged(self):
        self.assertEqual(sorted(self.golden), sorted(self.actual))

    def test_each_tool_contract_is_unchanged(self):
        for name in sorted(self.golden):
            with self.subTest(tool=name):
                self.assertEqual(
                    self.golden[name],
                    self.actual.get(name),
                    f"The advertised contract for {name!r} changed. Read the "
                    "diff; if it is intended, regenerate the snapshot with "
                    "`python -m tests.schema_golden_test --update`.",
                )

    def test_no_tool_advertises_an_output_schema(self):
        """Tools are registered with `structured_output=False`.

        With an output schema, FastMCP also returns `structuredContent`, and the
        query builder in `ga4-client-app/` prefers that over the text block (see
        `unwrapResult` in its `src/bridge.ts`). Enabling it silently changes how
        every result is read, so it stays off until that is a deliberate change.
        """
        for name, contract in self.actual.items():
            with self.subTest(tool=name):
                self.assertIsNone(contract["outputSchema"])

    def test_every_description_carries_german_keywords(self):
        """Client-side tool selection is keyword-based and language-sensitive.

        A client was measured offering a model only the top 5 tools by keyword
        relevance; an English-only description does not match a German prompt.
        See section 5 of `docs/n8n/blockbrain.md`.
        """
        for name, contract in self.actual.items():
            with self.subTest(tool=name):
                self.assertIn("Deutsche Stichworte", contract["description"])

    def test_optional_parameters_accept_null(self):
        """Optional parameters must advertise null, not just a bare type.

        A client that sends every declared parameter needs a way to say "unset".
        A schema of `{"type": "integer", "default": null}` says null is invalid
        while defaulting to it, and pydantic then rejects the call.
        """
        for name, contract in self.actual.items():
            properties = contract["inputSchema"].get("properties", {})
            required = set(contract["inputSchema"].get("required") or ())
            for param, schema in properties.items():
                if param in required:
                    continue
                if "default" not in schema or schema["default"] is not None:
                    continue
                with self.subTest(tool=name, parameter=param):
                    self.assertIn(
                        {"type": "null"},
                        schema.get("anyOf", []),
                        f"{name}.{param} defaults to null but does not allow it",
                    )


if __name__ == "__main__":
    if "--update" in sys.argv:
        _GOLDEN_PATH.write_text(
            json.dumps(
                _snapshot(), indent=2, sort_keys=True, ensure_ascii=False
            )
            + "\n",
            encoding="utf-8",
        )
        print(f"Updated {_GOLDEN_PATH}")
    else:
        unittest.main()
