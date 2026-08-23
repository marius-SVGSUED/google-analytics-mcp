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

"""German selection keywords appended to each tool description.

Why this exists: the people who use this server prompt in German, and tool
selection happens on the description text alone. In the n8n port that steering
lives in the agent's core prompt (`docs/n8n/agent-core-prompt.md`), but Claude
Desktop and Claude Code expose no such prompt — here the description is the only
place a German speaker can be met.

Why it lives here and not in the docstrings: five of the nine descriptions come
straight from docstrings in `analytics_mcp/tools/**`, which are upstream files.
Editing them would produce a merge conflict on every sync with
`googleanalytics/google-analytics-mcp`. `coordinator.py` is already this fork's
override layer, so the keywords are appended there instead — one place to
maintain, zero upstream friction.

Deliberately short. Descriptions are billed on *every* `tools/list`; the four
report tools alone already cost about 11,700 tokens. These lines add roughly 3%.
Bulk German — the field-name glossary — belongs in the retrievable `ga4_glossary`
tool instead, following the same reasoning as deviation C2 in
`docs/n8n/deviations.md`.

Field names, metric names and tool names stay English and are never translated,
matching the rule the agent prompt already states.
"""

from typing import Final

_PREFIX: Final[str] = (
    "Deutsche Stichworte (nur zur Werkzeugwahl; Feld- und Tool-Namen bleiben "
    "englisch): "
)

#: Tool name -> comma-separated German trigger terms.
KEYWORDS_DE: Final[dict[str, str]] = {
    "get_account_summaries": (
        "Konten, Properties, welche Properties habe ich, Übersicht aller "
        "Datenansichten, Zugänge, Kontostruktur"
    ),
    "get_property_details": (
        "Property-Details, Zeitzone, Währung, Datenaufbewahrung, Service-Level, "
        "Stammdaten einer Property"
    ),
    "list_google_ads_links": (
        "Google Ads, Ads-Verknüpfung, Anzeigenkonto, Kampagnenanbindung, "
        "ist Google Ads verbunden"
    ),
    "list_property_annotations": (
        "Anmerkungen, Notizen, Ereignisse im Zeitverlauf, Releases, "
        "Kampagnenstarts, Ausreißer erklären"
    ),
    "get_custom_dimensions_and_metrics": (
        "benutzerdefinierte Dimensionen, eigene Felder, Custom Fields, "
        "Conversion-Actions, Schlüsselereignisse, welche Felder gibt es"
    ),
    "run_report": (
        "Bericht, Auswertung, Kennzahlen, Sitzungen, Nutzer, Seitenaufrufe, "
        "Kanäle, Quellen, Seiten, Zeitraum, Vorperiode, Vergleich, Entwicklung"
    ),
    "run_realtime_report": (
        "Echtzeit, gerade jetzt, aktuell online, aktive Nutzer, "
        "letzte 30 Minuten, live"
    ),
    "run_funnel_report": (
        "Funnel, Trichter, Conversion-Pfad, Abbruchquote, Schritt für Schritt, "
        "wo springen Nutzer ab"
    ),
    "run_conversions_report": (
        "Conversions nach Werbekosten, Anzeigenausgaben, ROAS, "
        "Return on Ad Spend, Attribution, Kosten pro Conversion"
    ),
    # The glossary needs to be findable in German above all — it is the tool
    # that resolves German wording in the first place.
    "ga4_glossary": (
        "wie heißt X in GA4, deutscher Begriff, Übersetzung, Feldname gesucht, "
        "welche Metrik ist gemeint, Absprungrate, Seitenaufrufe, Kanal"
    ),
}


def keyword_line(tool_name: str) -> str | None:
    """Returns the keyword block for a tool, or None if it has none."""
    terms = KEYWORDS_DE.get(tool_name)
    if terms is None:
        return None
    return f"\n\n{_PREFIX}{terms}\n"
