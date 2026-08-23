# GA4 Visual Query Builder

Eine **MCP-Apps-View** für den GA4-MCP-Server: ein grafischer Query Builder, der
zu **einer einzigen, in sich geschlossenen `index.html`** kompiliert und vom Host
(Blockbrain, Claude Desktop) in einem sandboxed iFrame gerendert wird.

Der Feldkatalog ist nicht ausgedacht — er stammt aus
[`docs/n8n/execution-analysis.md`](../docs/n8n/execution-analysis.md), der
Auswertung aller 201 Tool-Aufrufe des laufenden Servers.

```sh
npm install
npm run build         # tsc --noEmit && vite build  →  dist/index.html
npm run build:server  # baut und legt das Bundle im Python-Paket ab
npm test              # Smoke-Test in Chromium gegen einen Mock-Host
npm run dev           # Vorschaumodus ohne Host
```

Aktueller Build: **29 kB** (gzip 10,3 kB), keine externe Referenz außer dem
SVG-Namespace.

---

## Vier Abweichungen von der ursprünglichen Spezifikation

Die Anforderungen stammen aus einer Vorlage, die an vier Stellen nicht dem
finalen Standard entspricht (MCP Apps, Spezifikation 2026-01-26, Extension-ID
`io.modelcontextprotocol/ui`). Was tatsächlich gebaut wurde:

### 1. `ui/state` existiert nicht

Die Vorlage verlangt, den UI-Zustand „verschlüsselt an den Client-Host
auszulagern". Die finale Spezifikation kennt **keinerlei** State-Persistenz —
kein `ui/state`, kein `ui/state/get`, kein `ui/state/set`. `ui/resource-teardown`
kündigt das Ende an, ohne einen Ablageort anzubieten.

Umgesetzt ist deshalb `localStorage`, gekapselt in [`src/state.ts`](src/state.ts).
Was das leistet und was nicht:

| | |
|---|---|
| übersteht Teardown/Reopen und Reload im selben Browserprofil | ✅ |
| privat für diese View (eigener Origin je App) | ✅ |
| folgt dem Nutzer auf ein anderes Gerät oder in einen anderen Browser | ❌ |
| funktioniert bei blockierten Site-Daten oder in Vorschaukontexten | ❌ |

Jeder Zugriff ist in `try/catch` gekapselt; ein Storage-Fehler darf die UI nie
mitreißen. Zusätzlich wird bei `ui/resource-teardown` noch einmal gespeichert.

### 2. Die CSS-Variablen heißen anders

Die Vorlage nennt `--mcp-background`, `--mcp-text`, `--mcp-accent`. **Diese
Namen setzt kein Host.** Der Standard definiert einen festen Satz Design-Tokens:
`--color-background-primary`, `--color-text-primary`, `--color-border-primary`,
`--color-ring-primary`, `--font-sans` und weitere.

Zweiter Unterschied: Hosts injizieren die Werte **nicht automatisch**. Sie kommen
in `hostContext.styles.variables` an, und die View muss sie selbst auf `:root`
schreiben — genau das tut [`src/theme.ts`](src/theme.ts). Für jede genutzte
Variable liegt in [`src/styles.css`](src/styles.css) ein Fallback bereit, damit
die UI auch bei einem Host ohne Palette vollständig lesbar bleibt.

Beim Übernehmen wird gefiltert: nur bekannte Präfixe, Werte ohne `;`, `{`, `}`,
`url(` oder `@import`. Ein Design-Token ist Fremdeingabe, die in ein Stylesheet
geschrieben wird.

### 3. Elicitations kann eine View nicht deklarieren

Die Vorlage fordert, für textbasierte Clients wie Claude Code „sequentielle
Elicitations zu deklarieren". Das geht hier nicht: Elicitation ist eine
**Server**-Fähigkeit (`elicitation/create`, Server → Client). Eine View ist HTML
in einem iFrame und kann gar nichts deklarieren — und Claude Code rendert
`ui://`-Ressourcen ohnehin nicht, es gibt dort kein iFrame.

Wer die Terminal-Erfahrung verbessern will, muss das im **Server** tun. Für die
View bleibt eine echte Degradation: Antwortet niemand auf `ui/initialize`, meldet
die App das offen und schaltet in einen Vorschaumodus, in dem Auswahl und
Validierung funktionieren und „Argumente anzeigen" den fertigen `tools/call`
ausgibt — statt an einem Spinner hängen zu bleiben.

### 4. Kein Chart.js

Die Vorlage nennt Chart.js oder D3. Das Diagramm ist stattdessen handgezeichnetes
Inline-SVG ([`src/render.ts`](src/render.ts)). Zwei Gründe: Das Bundle muss jedes
Byte inlinen, und eine Charting-Bibliothek kostet mehr als der eine Diagrammtyp,
den diese View braucht. Inline-SVG erbt außerdem die Host-Variablen direkt — ein
Theme-Wechsel färbt Achsen und Balken ohne eine Zeile JavaScript um.

---

## Wie die sechs Anforderungen erfüllt sind

**1 · Dynamische Schema-Interpretation.** Beim Start fragt die View `tools/list`
ab und leitet die Felder aus dem gelieferten JSON Schema ab
([`src/schema.ts`](src/schema.ts)). Kein GA4-Feld ist als Formular hartkodiert.
Parameter, die das spezialisierte Formular nicht abdeckt, erscheinen automatisch
unter „Weitere Server-Parameter" — ein neuer Parameter am Server geht damit nie
still verloren.

Eine Eigenheit der n8n-Portierung, die **hier nicht gilt**: dort ist jeder
Parameter als `string` deklariert, auch Zahlen und JSON-Strukturen (Begründung
in [`docs/n8n/README.md`](../docs/n8n/README.md) §3.4 — `mcpTrigger`s eigene
Beschränkung). Diese View spricht mit dem echten Python-Server, dessen Schema
native Typen trägt (`array`, `object`, `integer`, `boolean`); siehe den
Abschnitt „Wire-Format" unten. Ein Schema allein kann trotzdem ein Zeilenlimit
nicht von einem Filterausdruck unterscheiden; wo ein besseres Widget
gerechtfertigt ist, entscheidet zusätzlich der Parametername, und alles
Unbekannte fällt auf ein generisches Feld zurück, dessen Kodierung ebenfalls
aus dem Schema kommt (`wireTypeFor()` in [`src/schema.ts`](src/schema.ts)).

**2 · Single-File-Bundle.** `vite-plugin-singlefile` inlined CSS und JS
vollständig. Der Build ist verifiziert frei von externen Referenzen — Pflicht
unter der strengen CSP eines sandboxed iFrames.

**3 · Transport-Agnostizismus.** [`src/bridge.ts`](src/bridge.ts) spricht
ausschließlich JSON-RPC 2.0 über `postMessage` an `window.parent`. Ob der Host
darunter stdio (Claude Desktop) oder Streamable HTTP (Blockbrain) fährt, kommt in
diesem Code nicht vor.

**4 · Lifecycle.** `ui/initialize` → `ui/notifications/initialized`,
`ui/notifications/size-changed` bei jeder Layoutänderung,
`ui/resource-teardown` wird beantwortet. State: siehe Abweichung 1.

**5 · Theme-Mapping.** Siehe Abweichung 2. Zusätzlich reagiert die View auf
`ui/notifications/host-context-changed`, also auch auf einen Theme-Wechsel zur
Laufzeit.

**6 · Token-Isolierung.** Die View sieht nie einen Google-Credential. Sie baut
Argumente und übergibt sie dem Host; die Authentifizierung bleibt im MCP-Server.
Es gibt in diesem Bundle keinen einzigen `fetch`.

---

## Was die Executionanalyse konkret verändert hat

| Befund aus der Analyse | Konsequenz in der UI |
|---|---|
| 14 Properties, IDs wie `472591314` ohne Klarnamen | Picker lädt `get_account_summaries` und gruppiert nach Konto mit `displayName` |
| `limit` kam 5× doppelt JSON-kodiert an (`"25"`) | Zahlenfeld; Zahlen laufen nie durch `JSON.stringify` in ein String-Feld |
| 9× Abweisung wegen leerer Dimensionsliste, danach 8 Zusatz-Aufrufe zur Krückensuche | Schalter „Nur Gesamtwerte" sendet `["dateRange"]` — dasselbe Ergebnis, keine Fehlversuche |
| 12 von 127 Aufrufen bauten den Perioden­vergleich von Hand | Ein Häkchen; die Vorperiode wird lückenlos berechnet |
| 10 Metriken und 8 Dimensionen decken 99 % ab | Chips in gemessener Häufigkeitsreihenfolge, mit Nutzungszahl im Tooltip |
| Einzige Conversion-Action ist ein Purchase-Event auf einer Seite ohne Shop | Bei Auswahl von `conversions`/`keyEvents` warnt die View vorab (statischer Hinweis aus dem Katalog — `get_custom_dimensions_and_metrics` liefert auf diesem Server keine Conversion-Actions, ein Live-Check ist also nicht möglich) |
| GA4-Limits (9 Dim., 10 Metriken) prüft erst der Server | Chips sperren beim Limit, der Button bleibt deaktiviert |

---

## Wire-Format: dieser Server ist kein n8n-Port

Diese View wurde ursprünglich gegen die Konventionen der n8n-Portierung
gebaut, aber sie spricht mit dem **echten Python-Server** dieses Forks — und
der unterscheidet sich in zwei Punkten, beide live gegen einen echten
Server-Subprozess über echtes stdio verifiziert, nicht vermutet:

1. **Argumente sind native JSON-Typen, keine JSON-kodierten Strings.**
   `metrics`, `dimensions`, `date_ranges` sind `array`; `dimension_filter` ist
   `object`; `limit` ist `integer`. Ein String wie `"[\"sessions\"]"` wird von
   der MCP-SDK-eigenen Schema-Validierung abgelehnt (`isError: true`,
   `"[\"sessions\"]" is not of type 'array'`), **bevor** der Server-Code
   überhaupt läuft. `src/schema.ts`s `wireTypeFor()`/`toWireValue()` fragen
   deshalb bei jedem Feld das *aktuelle* `tools/list`-Schema, statt eine
   Konvention zu unterstellen.
2. **Verschachtelte Feldnamen sind snake_case, nicht camelCase.** Der Server
   reicht `date_ranges`- und `dimension_filter`-Elemente direkt an
   `google-analytics-data`s proto-plus-Konstruktoren weiter
   (`analytics_mcp/tools/reporting/core.py`), die nur die Protobuf-eigenen
   Feldnamen kennen — `start_date`, `field_name`, `string_filter`,
   `match_type`. Ein camelCase-Feld wie `startDate` wird nicht ignoriert,
   sondern wirft `ValueError: Unknown field for DateRange: startDate`.
   Ebenso kommt ein erfolgreicher `run_report`-Report mit
   `preserving_proto_field_name=True` zurück (`analytics_mcp/tools/utils.py`):
   `dimension_headers`, `metric_headers`, `row_count`, `metadata.currency_code`
   — nicht die camelCase-Namen der GA4-REST-API. `src/main.ts`s
   `toWireDateRange()`/`buildDimensionFilter()` übersetzen an der einzigen
   Stelle, an der diese Form auf die Leitung geht; `src/render.ts`s `Report`
   liest die Antwort in genau dieser Form.
3. **Es gibt keine `{ok, tool, applied_filters, errors: [...]}`-Hülle.** Das
   ist eine Erfindung des n8n-`Shape`-Schritts
   (`docs/n8n/README.md` §3.2). Dieser Server liefert bei Erfolg das
   Tool-Ergebnis unverändert (bei `run_report` also den Report direkt, ohne
   `.report`-Wrapper) und bei jedem Fehler ein einzelnes `{"error": "..."}`
   (`coordinator.py`s `call_mcp_tool`, das jede Exception so einfängt).

Alle drei Punkte hat erst ein echter End-to-End-Test aufgedeckt: eine
Playwright-Suite gegen einen selbstgebauten Mock-Host teilt jede falsche
Annahme, die in den Mock eingebaut wurde. Der Mock in
[`test/mock-host.mjs`](test/mock-host.mjs) bildet inzwischen diese drei Punkte
nach und validiert `run_report`-Argumente grob gegen sein `inputSchema`, damit
ein Rückfall in JSON-kodierte Strings wieder als `isError` durchschlägt statt
nur gegen eine veraltete Fixture zu bestehen.

---

## Test

`npm test` startet Chromium, lädt das **gebaute** Bundle in einen iFrame eines
Mock-Hosts ([`test/mock-host.mjs`](test/mock-host.mjs)) und prüft 30 Punkte:
Handshake, Theme-Übernahme, schema-getriebener Formularaufbau, Rendering — und
vor allem die exakte Gestalt der Argumente, die die View verlässt (`limit` als
echte Zahl, `date_ranges`-Elemente mit `start_date`/`end_date`, `dimensions`
nie leer, zwei Zeiträume beim Vergleich, unbenutzte optionale Parameter
weggelassen statt leer mitgesendet).

Der Mock-Host antwortet mit den Formen, die der echte Server tatsächlich
sendet (siehe „Wire-Format" oben) — verifiziert über echtes stdio gegen einen
echten Server-Subprozess, nicht aus den analysierten n8n-Executions
übernommen.

`npm test -- --screenshot` legt zusätzlich `test/screenshot.png` ab.

---

## Einbindung als `ui://`-Ressource

Der Server veröffentlicht das Bundle unter
**`ui://ga4-query-builder/index.html`** mit dem MIME-Typ
`text/html;profile=mcp-app` — dem einzigen, den die Spezifikation dafür zulässt.
Das Tool `run_report` verweist per `_meta.ui.resourceUri` darauf. Hosts mit der
Extension holen die Datei ab und rendern sie; Hosts ohne sie ignorieren `_meta`
und verhalten sich exakt wie vorher. Die Erweiterung ist rein additiv.

Implementiert in [`analytics_mcp/ui/`](../analytics_mcp/ui/__init__.py),
registriert in [`analytics_mcp/coordinator.py`](../analytics_mcp/coordinator.py).

Der CSP-Block der Ressource ist bewusst leer (`connectDomains: []`,
`resourceDomains: []`): Das Bundle inlined alles, was es braucht, also gibt es
keinen Grund, ihm Netzwerkreichweite einzuräumen. Alles, was es von Google
Analytics will, läuft als `tools/call` über den Host — dort, wo die Credential
liegt.

### Bundle aktualisieren

```sh
npm --prefix ga4-client-app run build:server
```

Baut und kopiert nach `analytics_mcp/ui/static/ga4-query-builder.html`. Diese
Datei ist Build-Artefakt und wird mitversioniert, damit ein `pip install` des
Pakets die UI enthält, ohne dass eine Node-Toolchain nötig wäre —
`[tool.setuptools.package-data]` nimmt sie ins Wheel auf.

Fehlt sie in einer Installation, meldet der Server das auf stderr und
**inseriert die Ressource gar nicht erst**, statt eine zu listen, die
`resources/read` anschließend nicht liefern kann.

**Dieser Fork ist ein Python-Server** (`analytics_mcp/`, Entry
`analytics_mcp/server.py`, stdio) — Vite und TypeScript betreffen ausschließlich
dieses UI-Bundle, nicht den Server. Die Node-Pfade aus der ursprünglichen Vorlage
(`node …/dist/index.js`) gelten hier nicht.
