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

"""German-to-GA4 vocabulary lookup.

A purely local tool: it performs no network call and touches no credential. It
exists so that a German prompt like "Absprungrate nach Kanal" can be resolved to
`bounceRate` / `sessionDefaultChannelGroup` before a report is requested, rather
than after the API has rejected an invented field name.

Why a tool rather than more description text: these tables run to several
kilobytes, and tool descriptions are billed on *every* `tools/list`. As a
retrievable tool the cost is paid only when the vocabulary is actually needed —
the same reasoning that produced `ga4_hints` in the n8n port (deviation C2 in
`docs/n8n/deviations.md`).

The term list is seeded from the usage measured in
`docs/n8n/execution-analysis.md`, so the fields people actually ask for come
first.
"""

import json
from importlib import resources
from typing import Any, Dict, Final, List, Literal, get_args

_DATA_PACKAGE: Final[str] = "analytics_mcp.tools"
_DATA_FILE: Final[str] = "glossary_de.json"

#: Valid `topic` values, as a type. Declaring them here rather than patching an
#: enum onto the generated schema means the JSON Schema `enum` and the runtime
#: validation come from the same line, and an invalid topic is rejected at the
#: protocol edge before this module sees it.
GlossaryTopic = Literal[
    "metriken",
    "dimensionen",
    "zeitraeume",
    "fallstricke",
    "alle",
]

#: The same values as a tuple, for error messages and tests. Derived from the
#: type so the two can never drift apart.
TOPICS: Final[tuple[str, ...]] = get_args(GlossaryTopic)


def _load() -> Dict[str, Any]:
    raw = (
        resources.files(_DATA_PACKAGE)
        .joinpath(_DATA_FILE)
        .read_text(encoding="utf-8")
    )
    data = json.loads(raw)
    return {k: v for k, v in data.items() if not k.startswith("_")}


async def ga4_glossary(topic: GlossaryTopic) -> Dict[str, Any]:
    """Translates German analytics vocabulary into GA4 API field names.

    Use this before building a report when a request is phrased in German and the
    correct GA4 field name is not obvious. Returns the German synonyms for each
    field, plus notes on fields that behave unexpectedly.

    Args:
        topic: Which part of the vocabulary to return. One of:
          - 'metriken': measures such as Nutzer, Sitzungen, Absprungrate
          - 'dimensionen': breakdowns such as Kanal, Seitenpfad, Gerät
          - 'zeitraeume': timeframe wording, including period comparison
          - 'fallstricke': German terms that map to field names which do not
            exist in GA4, with the correct name
          - 'alle': everything above

    Returns:
        A dict with the requested sections. Each entry carries the GA4 `field`
        name and the German terms (`de`) that should map to it. Field names are
        returned exactly as the API expects them and must not be translated.
    """
    normalized = (topic or "").strip().lower()
    data = _load()

    if normalized in ("", "alle", "all"):
        return {"topic": "alle", **data}

    if normalized not in data:
        return {
            "error": f"Unbekanntes topic: {topic!r}",
            "allowed": list(TOPICS),
        }

    return {"topic": normalized, normalized: data[normalized]}
