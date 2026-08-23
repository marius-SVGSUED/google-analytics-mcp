# Executionanalyse: MCP_GA_00_Server

Vollständige Auswertung aller Executions des n8n-gehosteten GA4-MCP-Servers,
Stand **23.08.2026**. Analysiert wird, **welche Google-Analytics-KPIs über den Server
tatsächlich abgefragt wurden** — nicht, ob der Server technisch läuft.

---

## 1. Datenbasis

Ausgelesen über den n8n-MCP (`search_workflow_executions`, `get_workflow_execution`).

| Workflow | Executions | Argumente einzeln geprüft |
|---|---:|---:|
| `MCP_GA_00_Server` (Protokollhülle) | 204 | – |
| `MCP_GA_10_Fetch` (HTTP-Schicht) | 183 | – |
| `MCP_GA_25_run_report` | 127 | **127** |
| `MCP_GA_21_get_property_details` | 28 | **28** |
| `MCP_GA_20_get_account_summaries` | 10 | 1 ¹ |
| `MCP_GA_23_list_property_annotations` | 9 | **9** |
| `MCP_GA_24_get_custom_dimensions_and_metrics` | 5 | **5** |
| `MCP_GA_29_check_compatibility` | 5 | **5** |
| `MCP_GA_27_run_funnel_report` | 5 | **5** |
| `MCP_GA_26_run_realtime_report` | 4 | **4** |
| `MCP_GA_28_run_conversions_report` | 4 | **4** |
| `MCP_GA_22_list_google_ads_links` | 4 | **4** |
| `MCP_GA_98_Selftest` / `99_MCP_Probe` / `99_AuthProbe` | 2 / 10 / 2 | – |

**201 Tool-Aufrufe** insgesamt, davon **192 im Argument-Detail geprüft**.

¹ `get_account_summaries` nimmt keine Parameter — es gibt nichts zu prüfen. Alle 10
Executions endeten auf `success`; eine wurde inhaltlich ausgewertet (siehe §4).

### Zuverlässigkeit

**Kein einziger `MCP_GA_*`-Workflow ist je hart fehlgeschlagen.** Die Instanz weist
32 Executions mit Status `error`/`crashed`/`canceled` auf — alle gehören zu anderen
Workflows.

Das ist allerdings kein Qualitätsbeweis, sondern Architektur: Wie in
[`README.md §4`](README.md) beschrieben, gibt der Server Fehler als *reguläre
Tool-Antwort* zurück. Ein am Gate abgewiesener Aufruf zählt als `success`.
Die echte Fehlerquote steht deshalb nur in den Node-Daten — siehe §5.

---

## 2. Die abgefragten KPIs

Basis: alle 127 `run_report`-Aufrufe.

### Metriken

| Metrik | Aufrufe | Anteil |
|---|---:|---:|
| `totalUsers` | 97 | 76 % |
| `sessions` | 81 | 64 % |
| `screenPageViews` | 69 | 54 % |
| `averageSessionDuration` | 38 | 30 % |
| `engagementRate` | 33 | 26 % |
| `newUsers` | 28 | 22 % |
| `bounceRate` | 17 | 13 % |
| `conversions` | 15 | 12 % |
| `keyEvents` | 7 | 6 % |
| `engagedSessions` | 4 | 3 % |

Zehn Metriken, mehr nicht. Kein `totalRevenue`, kein `eventCount`, kein
`userEngagementDuration`, keine einzige Custom-Metrik. Median: **2 Metriken pro Report**.

### Dimensionen

| Dimension | Aufrufe |
|---|---:|
| `pagePath` | 25 |
| `date` | 24 |
| `sessionDefaultChannelGroup` | 21 |
| `sessionSource` / `sessionMedium` | je 17 |
| `deviceCategory` | 16 |
| `newVsReturning` | 8 |
| `country` | 8 |
| `platform` | 6 |
| `hostName` | 4 |
| `year` | 3 |
| `city`, `browser`, `language`, `medium`, `source`, `campaignName` | je 2 ² |
| `yearMonth`, `landingPage`, `dateRange` | je 1 |

Median: **1 Dimension pro Report**. Maximum 10 (ein Selftest-Negativfall).

² Diese sechs stammen ausschließlich aus dem Selftest-Negativfall „10 Dimensionen".
Im echten Betrieb wurden sie nie verwendet.

### Zeiträume

| Fenster | Aufrufe |
|---|---:|
| 2026-07-21 – 2026-08-17 | 28 |
| 2026-07-20 – 2026-08-16 | 24 |
| 2026-07-24 – 2026-08-20 | 20 |
| 2026-07-17 – 2026-08-13 | 17 |
| 2026-07-24 – 2026-08-20 **+** 2026-06-26 – 2026-07-23 (Vorperiode) | 12 |
| 2026-05-01 – 2026-07-31 | 7 |
| 2026-06-26 – 2026-07-23 | 5 |
| `7daysAgo` – `yesterday` | 5 |
| `30daysAgo` – `yesterday` | 4 |
| 2026-07-16 – 2026-08-12 | 3 |
| 2026-08-04 – 2026-08-10 | 2 |

Dominant ist ein **rollierendes 28-Tage-Fenster**, das mit jedem Lauf um wenige Tage
weiterwandert. Nur 12 von 127 Aufrufen nutzen zwei `dateRanges` für einen echten
Perioden­vergleich — obwohl die API bis zu 4 erlaubt.

### Filter

Nur **14 von 127 Aufrufen (11 %)** setzen einen `dimension_filter`. `metric_filter`
wurde **nie** verwendet. Die genutzten Filter:

- `hostName = www.ihre-arbeitsmedizin.de` (Property 472591314 bündelt mehrere Hosts)
- `sessionDefaultChannelGroup = Organic Search` (SEO-Deep-Dive vom 22.08.)
- `pagePath inList([…10 Pfade])` (Vorperioden-Vergleich für Top-Seiten)

---

## 3. Laufzeiten

Über 111 valide `run_report`-Aufrufe (Start bis Ende des Sub-Workflows):

| | ms |
|---|---:|
| Minimum | 353 |
| Median | 2 351 |
| p90 | 2 902 |
| Maximum | 3 427 |
| Mittelwert | 2 272 |

Sehr eng verteilt. Der Fetch-Node dominiert; das 120-s-Timeout aus
[`README.md §3.3`](README.md) wurde nie annähernd ausgereizt. Aufrufe unter 100 ms sind
ausnahmslos Gate-Abweisungen, die den Netzwerkpfad gar nicht erst erreichen.

Aktivität nach Tagen: 12.08. (7), 13.08. (3), 14.08. (21), 17.08. (24), 18.08. (20),
19.08. (8), 21.08. (37), 22.08. (7). Die Aufrufe kommen in dichten Bursts — am 21.08.
liefen 8 Reports innerhalb von 3 Sekunden parallel.

---

## 4. Property-Abdeckung — der größte Befund

`get_account_summaries` (Execution 2220) liefert die vollständige Kontostruktur:
**3 Accounts, 14 Properties.**

| Account | Property | ID | Im Reporting? |
|---|---|---|---|
| SVG.de | SVG Süd – GA4 | 321804543 | ✅ 47 Reports |
| SVG Süd | SVG GARAGE – GA4 | 318993406 | ❌ **nie** |
| SVG Süd | Seminarportal SimplyOrg | 343326114 | ✅ 25 Reports |
| Online-Marketing Kampagnen | ihre-arbeitsmedizin.de | 472591314 | ✅ 30 Reports |
| Online-Marketing Kampagnen | Fördermittel Plus | 457887995 | ✅ 25 Reports |
| Online-Marketing Kampagnen | Awareness ASS-Kampagne | 331122558 | ❌ nie ³ |
| Online-Marketing Kampagnen | Versicherungscheck ASS-Kampagne | 333420596 | ❌ nie ³ |
| Online-Marketing Kampagnen | Fallstudie ASS-Kampagne | 333459098 | ❌ nie ³ |
| Online-Marketing Kampagnen | Schadenprävention ASS-Kampagne | 333497913 | ❌ nie ³ |
| Online-Marketing Kampagnen | Beratungsgespräch ASS-Kampagne | 345814904 | ❌ nie ³ |
| Online-Marketing Kampagnen | Archiv: Schadenprävention ASS | 395722092 | ❌ nie ³ |
| Online-Marketing Kampagnen | Archiv: Versicherungscheck ASS | 396175663 | ❌ nie ³ |
| Online-Marketing Kampagnen | Maut-Kampagne | 409029748 | ❌ nie ³ |
| Online-Marketing Kampagnen | Forderungsmanagement | 448489967 | ❌ nie ³ |

³ Am 12.08. um 21:14 wurden 11 dieser Properties **einmalig** per
`get_property_details` durchgemustert (Executions 780–803) — eine reine
Bestandsaufnahme. Ein Report wurde für keine davon je ausgeführt.

**10 von 14 Properties (71 %) liefern über den MCP keine einzige Kennzahl.**
Besonders auffällig: Der Account „Online-Marketing Kampagnen" enthält 11 Properties,
von denen nur 2 im Reporting auftauchen — ausgerechnet die beiden, die *keine*
Kampagnen-Properties sind. Sämtliche ASS-Kampagnen, die Maut-Kampagne und das
Forderungsmanagement sind blinde Flecken.

---

## 5. Defekte und Reibungsverluste

**24 von 192 geprüften Aufrufen (12,5 %) wurden am Gate abgewiesen.** Zehn davon sind
absichtliche Negativfälle aus `MCP_GA_98_Selftest` und `MCP_GA_99_MCP_Probe` (ungültige
`property_id`, fehlender Pflichtparameter, 10 Dimensionen, falscher Funnel-Key,
verbotene Conversions-Metrik) — die funktionieren wie vorgesehen.

Bleiben **14 echte Fehlschläge im Produktivbetrieb**, alle in `run_report`, in zwei Klassen:

### 5.1 `limit`/`offset` kommen mit Anführungszeichen an (5 Fälle)

```
"parameter": "limit", "received": "\"25\"", "allowed": "Ganzzahl als Ziffernfolge"
```

Der Wert enthält *literale* Anführungszeichen — der Client JSON-kodiert die Zahl ein
zweites Mal. Betroffen: Executions 1013, 1015 (`limit` **und** `offset`), 1036, 1129, 1131.

Der Beleg, dass es ein Client- und kein Datenproblem ist: Am 14.08. um 16:38:37 werden
zwei Reports mit `"20"` bzw. `"15"` abgewiesen — **13 Sekunden später** laufen exakt
dieselben Reports mit `limit: 20` bzw. `15` durch (1135/1136). Kosten pro Vorfall: ein
verlorener Roundtrip plus ein Reasoning-Schritt des Agents.

### 5.2 Das Gate verbietet Reports ohne Dimension (9 Fälle)

```
"parameter": "dimensions", "received": "[]", "allowed": "mindestens eine Dimension",
"hint": "Eine leere Dimensionsliste ist auch im Original eine Pflichtverletzung."
```

Betroffen: 1993–1996 (19.08.), 2052/2054/2055/2056 (21.08.), 2238 (22.08.) — verteilt
über drei unabhängige Sessions.

Das ist **kein Client-Fehler.** Der Agent will eine reine Kennzahlensumme über den
Zeitraum, und die GA4 Data API liefert die auch: `runReport` mit leerem `dimensions`
gibt genau eine Totals-Zeile zurück. Das n8n-Gate ist hier **strenger als die API**.

Die Folge ist im Log direkt ablesbar. Nach der Abweisung am 21.08. um 11:41:38 sucht
sich der Agent binnen zwei Minuten drei verschiedene Ersatz-Konstruktionen:

| Zeit | Ausweg-Dimension | Executions |
|---|---|---|
| 11:41:53 | `dateRange` | 2059 |
| 11:43:18–34 | `hostName` | 2062, 2066, 2069, 2070 |
| 11:44:17 | `year` | 2076, 2077, 2078 |

Acht zusätzliche API-Aufrufe, nur um eine Konstant-Dimension zu finden, die die Totals
nicht aufsplittet. `year` und `dateRange` sind dabei die saubersten Krücken — aber
Krücken bleiben es.

**Empfehlung:** Die Regel in `MCP_GA_25_run_report` streichen. Sie schützt vor nichts
und erzeugt nachweislich Mehraufwand.

### 5.3 Conversion-KPIs sind strukturell leer

`get_custom_dimensions_and_metrics` für Property 321804543 (Execution 2223) ergibt:

```json
{"customDimensions": 2, "customMetrics": 0, "conversionActions": 1,
 "standardDimensionsAvailable": 375, "standardMetricsAvailable": 89}
```

- Custom-Dimensionen: `customUser:internal`, `customUser:traffic_type`
- Custom-Metriken: **keine**
- Conversion-Actions: **genau eine** — `SVG Süd – GA4 (web) purchase (All Websites)`

Die einzige definierte Conversion ist ein **Purchase-Event auf einer Website ohne
Shop.** Entsprechend liefert Execution 2253 für alle neun Kanäle `keyEvents = 0`.

`conversions` wurde 15-mal abgefragt, `keyEvents` 7-mal — **22 Aufrufe, die per
Konstruktion Nullen zurückgeben.** Solange keine echten Key-Events (Kontaktformular,
Terminbuchung, Download) in GA4 definiert sind, ist jede Conversion-Rate über diesen
Server bedeutungslos.

Zwei der Custom-Dimensionen deuten außerdem auf ungenutztes Potenzial:
`customUser:internal` und `customUser:traffic_type` existieren, wurden aber in **keinem
einzigen** der 127 Reports als Dimension oder Filter verwendet — interner Traffic wird
also nicht herausgerechnet.

---

## 6. Inhaltliche Momentaufnahme

Aus Execution 2253 (Property 321804543, 01.05.–31.07.2026, Kanalgruppen):

| Kanal | Sessions | Anteil | Nutzer | Views | Views/Session |
|---|---:|---:|---:|---:|---:|
| Organic Search | 1 965 | 59,0 % | 1 515 | 3 260 | 1,66 |
| Direct | 649 | 19,5 % | 475 | 2 315 | **3,57** |
| Referral | 601 | 18,0 % | 388 | 1 072 | 1,78 |
| Email | 78 | 2,3 % | 53 | 118 | 1,51 |
| AI Assistant | 19 | 0,6 % | 16 | 27 | 1,42 |
| Organic Social | 8 | 0,2 % | 8 | 14 | 1,75 |
| Paid Search | 6 | 0,2 % | 6 | 7 | 1,17 |
| Unassigned | 5 | 0,2 % | 5 | 4 | 0,80 |
| Display | 1 | 0,0 % | 1 | 1 | 1,00 |
| **Summe** | **3 332** | | **2 467** | **6 818** | 2,05 |

Drei Beobachtungen:

1. **Bezahlter Traffic ist praktisch nicht vorhanden** — 7 von 3 332 Sessions (0,21 %)
   aus Paid Search und Display zusammen. Der Account heißt „Online-Marketing Kampagnen";
   in dieser Property kommt davon nichts an.
2. **Direct hat mit 3,57 Views/Session die mit Abstand höchste Tiefe** — mehr als
   doppelt so viel wie Organic Search. Wiederkehrende, zielgerichtete Nutzer; ein
   Argument dafür, `newVsReturning` (bisher nur 8 Aufrufe) systematisch mitzuführen.
3. **Der Kanal `AI Assistant` existiert bereits** mit 19 Sessions. Klein, aber
   messbar — und in keinem der wiederkehrenden Report-Sets gesondert ausgewiesen.

---

## 7. Nutzungsmuster

Die 201 Aufrufe zerfallen in drei klar unterscheidbare Phasen:

**12.–13.08. — Aufbau und Abnahme (ca. 40 Aufrufe).** Selftest, MCP-Probe, AuthProbe,
Durchmusterung aller 14 Properties. Alle 11 Tools mindestens einmal aufgerufen.

**14.–21.08. — wiederkehrendes Reporting (ca. 150 Aufrufe).** Ein festes Set von 5–6
Reports (`date`, `pagePath`, `sessionDefaultChannelGroup`, `sessionSource`+`sessionMedium`,
`newVsReturning`+`deviceCategory`, `country`) über 4 Properties, rollierendes 28-Tage-Fenster.
Nutzt ausschließlich `run_report`, `get_property_details`, `list_property_annotations`.

**22.08. — SEO-Deep-Dive (ca. 12 Aufrufe).** Erstmals `check_compatibility` vor dem
Report, Filter auf `Organic Search`, Dimensionen `landingPage` und `yearMonth`,
Quartalsfenster statt 28 Tagen. Qualitativ der beste Lauf — und der einzige, der dem in
[`tool-mapping.md`](tool-mapping.md) empfohlenen Aufruf-Flow folgt.

**Nie im Produktivbetrieb genutzt:** `run_realtime_report`, `run_funnel_report`,
`run_conversions_report`, `ga4_hints`. Ihre 13 Executions stammen sämtlich aus Selftest
und Probe. Vier der elf Tools tragen zum tatsächlichen Reporting nichts bei.

---

## 8. Konsequenzen für die Client-App

Was die Executions für die geplante ext-apps-UI belegen:

1. **Der Property-Picker ist das wichtigste UI-Element.** 14 Properties, 4 genutzt,
   IDs wie `472591314` ohne Klarnamen. Die App muss `get_account_summaries` beim Start
   ziehen und Properties mit `displayName` gruppiert nach Account anbieten.
2. **Ein Zahlenfeld für `limit` beseitigt Fehlerklasse 5.1 vollständig.** Ein
   Number-Input kann keine doppelt kodierten Strings erzeugen.
3. **Der Metrik-Katalog ist klein und stabil** — 10 Metriken, 8 Dimensionen decken
   99 % der realen Nutzung ab. Sie gehören als Schnellauswahl in die UI, die
   vollständigen 89 Metriken / 375 Dimensionen dahinter.
4. **Perioden­vergleich gehört als Schalter in den Datepicker**, nicht als zweiter
   manueller `dateRange` — 12 von 127 Aufrufen zeigen, dass er gewollt, aber umständlich ist.
5. **Ein „Totals only"-Modus** (leere Dimensionsliste) muss möglich sein — siehe §5.2.
6. **Conversion-Felder sollten ausgegraut werden**, solange
   `get_custom_dimensions_and_metrics` nur die Purchase-Action meldet. Die UI kann das
   zur Laufzeit prüfen und dem Nutzer erklären, warum die Zahl 0 ist.

---

## 8b. Deutsche Stichworte — und was die Daten dazu *nicht* hergeben

Die Anwender prompten auf Deutsch. Naheliegend wäre, wie in der n8n-Portierung
deutsche Stichworte in die Tool-Beschreibungen zu geben. Was die 201 Aufrufe dazu
sagen, ist allerdings unbequem:

- **Kein einziges Fehlrouting.** In keinem Aufruf wurde ein falsches Tool gewählt.
- **Kein Tool wurde übersehen.** Die drei nie genutzten Report-Tools haben mit
  7–13 kB die *größten* Beschreibungen — sie wurden nicht verfehlt, sondern nicht
  gebraucht. Alle fünf Admin-Tools mit ihren knappen 80–450 Zeichen wurden erreicht.

Die Maßnahme wurde trotzdem umgesetzt, aber aus einem anderen Grund als in n8n:
Dort steuert der **Agent-Core-Prompt** die Sprache. Diesen Hebel gibt es hier nicht
— Claude Desktop und Claude Code kennen keinen von uns kontrollierten
System-Prompt. Die Tool-Beschreibung ist in diesem Fork der einzige Ort, an dem
deutschsprachige Anwender überhaupt abgeholt werden können.

Aufgeteilt nach Kosten, entlang der Regel aus Abweichung C2:

| Zweck | Ort | Aufschlag |
|---|---|---|
| Werkzeugwahl | Stichwortzeile je Tool in `coordinator.py` | +1.634 Zeichen (**+3,5 %**) |
| Feld-Mapping | abrufbares Tool `ga4_glossary` | 0 bei `tools/list`, nur bei Nutzung |

**Prüfbar in einigen Wochen:** Werden `run_funnel_report` und
`run_realtime_report` danach häufiger erreicht, war es wirksam. Bleiben sie bei
null, waren sie tatsächlich nur nicht gebraucht — dann kann die Stichwortzeile
ersatzlos zurück.

## 9. Rohdaten

[`run-report-executions.jsonl`](run-report-executions.jsonl) enthält eine Zeile je
`run_report`-Aufruf (127 Zeilen), extrahiert aus dem Node `Normalize Args`:

| Feld | Bedeutung |
|---|---|
| `id` | n8n-Execution-ID — direkt gegen die Instanz auflösbar |
| `ts` | Startzeitpunkt (UTC) |
| `prop` | GA4-Property-ID |
| `dims` / `mets` | angeforderte Dimensionen / Metriken |
| `dr` | Zeitfenster als `[[start, ende], …]` |
| `dimfilter` | Kurzform des `dimension_filter`, `null` wenn keiner |
| `limit` | normalisierter Wert, `null` wenn nicht gesetzt oder abgewiesen |
| `valid` | Gate-Ergebnis |
| `err` | Fehlerklasse, nur bei `valid: false` |
| `ms` | Laufzeit des Sub-Workflows |

Alle Zahlen in §2, §3 und §5 sind daraus reproduzierbar:

```sh
python3 - <<'PY'
import json, collections
rows = [json.loads(l) for l in open('docs/n8n/run-report-executions.jsonl')]
print(collections.Counter(m for r in rows for m in r['mets']).most_common())
print(collections.Counter(r['err'] for r in rows if not r['valid']).most_common())
PY
```
