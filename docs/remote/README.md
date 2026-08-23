# Remote-Betrieb: der GA4-MCP als dauerhaft erreichbarer Server

Dieses Dokument beschreibt, wie aus dem lokalen stdio-Prozess ein dauerhaft
erreichbarer MCP-Server wird, und wie er in Blockbrain **einmalig** registriert
wird — statt jeden Morgen neu.

Vorgänger dieses Dokuments ist [`../n8n/`](../n8n/): dort wurde derselbe
Tool-Katalog als n8n-Workflow nachgebaut und schon einmal erfolgreich an
Blockbrain angebunden. Die dort erarbeiteten Fallstricke gelten weiter und
werden hier verlinkt statt wiederholt. Neu ist, dass der **Originalserver**
selbst spricht — der Nachbau entfällt.

---

## 1. Was sich am Server geändert hat

Der Server läuft jetzt auf **FastMCP** und bringt zwei Transporte mit, die
denselben Tool-Katalog bedienen:

| Transport | Einstiegspunkt | Wofür |
|---|---|---|
| stdio | `analytics-mcp` (unverändert) | lokale MCP-Hosts, `pipx run analytics-mcp` |
| Streamable HTTP | `analytics-mcp-http` (neu) | gehosteter Betrieb, Remote-Clients |

Der stdio-Weg ist unverändert; bestehende Konfigurationen laufen weiter.

Zwei Nebenwirkungen der FastMCP-Umstellung, die man kennen sollte:

- **`google-adk` ist keine Abhängigkeit mehr.** Die Tool-Schemas kommen jetzt
  über pydantic direkt aus den Funktionssignaturen. Damit entfielen auch drei
  Workarounds, die nur wegen ADK existierten.
- **pydantic validiert eingehende Argumente.** Vorher wurde durchgereicht, was
  ankam. Das ist strenger und deckt Fehler früher auf — hat aber einen Preis,
  siehe Abschnitt 6.

Der Tool-Kontrakt (Namen, Beschreibungen, Schemas, `_meta`) ist in
[`../../tests/data/tool_schemas_golden.json`](../../tests/data/tool_schemas_golden.json)
festgeschrieben. `tests/schema_golden_test.py` schlägt an, sobald er sich ändert;
das ist Absicht, weil Beschreibungen die Tool-Auswahl und Schemas die
Argumentbildung des Clients steuern.

---

## 2. Konfiguration

Alles über Umgebungsvariablen; das Paket liest sie ausschließlich in
`analytics_mcp/config.py`.

| Variable | Default | Bedeutung |
|---|---|---|
| `GA_MCP_BEARER_TOKEN` | — (**Pflicht**) | Erwartetes Token, **nackt** ohne `Bearer `-Präfix, mindestens 24 Zeichen. Fehlt es, startet der Server nicht. |
| `GA_MCP_ALLOW_UNAUTHENTICATED` | `false` | Der einzige Weg, ohne Token zu starten. Siehe Abschnitt 5. |
| `GA_MCP_PATH` | `/mcp` | Pfad des MCP-Endpunkts. |
| `GA_MCP_HEALTH_PATH` | `/healthz` | Immer unauthentifiziert. Darf nicht gleich `GA_MCP_PATH` sein. |
| `GA_MCP_HOST` | `0.0.0.0` | Bind-Adresse. |
| `GA_MCP_PORT` | `8080` | Port. `PORT` wird als Fallback akzeptiert. |
| `GA_MCP_STATELESS` | `true` | `false` ⇒ Session-Tracking, dann **nur eine Replica**. |
| `GA_MCP_JSON_RESPONSE` | `false` | `true` ⇒ JSON-Antworten statt SSE-Framing. |
| `GA_MCP_ALLOWED_HOSTS` | leer | Kommaliste. Siehe Abschnitt 4 — **wichtig**. |
| `GA_MCP_LOG_LEVEL` | `INFO` | |
| `GA_MCP_ACCESS_LOG` | `true` | Im Secret-Pfad-Modus auf `false` setzen. |
| `GA_MCP_FORWARDED_ALLOW_IPS` | `*` | uvicorn-Vertrauen für `X-Forwarded-*`. |
| `GOOGLE_SERVICE_ACCOUNT_JSON_BASE64` | — | Nur vom Container-Entrypoint gelesen, nie von Python. |

Der Server startet **fail closed**: ohne Token verweigert er den Start mit einer
Klartextmeldung, statt einen offenen Endpunkt zu veröffentlichen. Ein Token, das
selbst mit `Bearer ` beginnt, wird ebenfalls abgelehnt — das ist der
`Bearer Bearer <token>`-Fehler aus [`../n8n/blockbrain.md`](../n8n/blockbrain.md),
Abschnitt 1.

---

## 3. Google-Identität

Der Server hat **eine** Google-Identität; jeder Client sieht dieselben
Properties. Für „ein Team fragt GA4-Zahlen ab" ist das richtig. Wer pro Nutzer
trennen will, braucht OAuth und ein anderes Credential-Modell — das ist hier
bewusst nicht gebaut.

**Bevorzugt: plattformseitige ADC.** Auf Cloud Run, GCE oder GKE mit
angehängtem Service-Account findet `google.auth.default()` den Metadata-Server.
Es existiert **kein Schlüsselmaterial**, nichts rotiert manuell, und der
Entrypoint tut nichts. Wo das verfügbar ist, ist es die richtige Wahl.

**Sonst: Service-Account-Key.** Schritte:

1. Service-Account im GCP-Projekt anlegen, JSON-Key erzeugen.
2. **Analytics Data API** und **Analytics Admin API** im Projekt aktivieren.
3. Den Key base64-kodieren und als `GOOGLE_SERVICE_ACCOUNT_JSON_BASE64`
   hinterlegen:
   ```bash
   base64 -w0 service-account.json
   ```
   Base64 statt Rohtext, weil der `private_key` `\n`-Escapes enthält und
   mehrzeilige Env-Editoren die umbrechen. Das Ergebnis ist ein
   `ValueError: No key could be detected`, der wie alles aussieht, nur nicht wie
   ein Formatierungsproblem. Der Entrypoint validiert den Key deshalb beim Start
   und bricht mit einer eindeutigen Meldung ab.
4. **Der Schritt, der zuverlässig vergessen wird:** die Mailadresse des
   Service-Accounts (`…@….iam.gserviceaccount.com`) in **jeder** GA4-Property
   unter *Verwaltung → Property-Zugriffsverwaltung* als **Betrachter**
   eintragen. Fehlt das, liefern die Tools **leere Listen statt eines Fehlers** —
   der Server wirkt funktionsfähig und antwortet nur nichts.

Falls die Organisation `iam.disableServiceAccountKeyCreation` erzwingt, sind
Keys nicht erlaubt; dann bleibt plattformseitige ADC oder Workload Identity
Federation.

**Ohne Credentials läuft der Server trotzdem an.** `initialize`, `tools/list`,
`resources/*` und `ga4_glossary` funktionieren vollständig — Credentials werden
erst beim ersten Google-Aufruf geholt. Das ist Absicht: genau diese Endpunkte
will man verfügbar haben, während man ein Credential-Problem debuggt. Beim Start
protokolliert der Server einmal deutlich, ob er eine Identität gefunden hat.

---

## 4. Der 421-Fallstrick

**Gemessen, nicht theoretisch.** FastMCP aktiviert den DNS-Rebinding-Schutz
automatisch, wenn keine Policy übergeben wird *und* seine `host`-Einstellung wie
Localhost aussieht — was der Default tut. Die erlaubten Hosts sind dann
`127.0.0.1:*`, `localhost:*`, `[::1]:*`. Ein Request, der durch Traefik kommt,
trägt den öffentlichen Hostnamen im `Host`-Header, passt auf keinen davon und
wird mit **`421 Misdirected Request`** abgewiesen. Der erste
End-to-End-Durchlauf dieses Servers hat genau das geliefert.

Deshalb wird die Policy in `analytics_mcp/http_server.py` **immer explizit**
gesetzt, in beide Richtungen:

- `GA_MCP_ALLOWED_HOSTS` gesetzt ⇒ Schutz an, auf diese Hostnamen beschränkt.
- `GA_MCP_ALLOWED_HOSTS` leer (Default) ⇒ Schutz **aus**.

Der Default ist bewusst „aus": den Endpunkt schützt das Bearer-Token, und DNS
Rebinding zielt auf browser-erreichbare Localhost-Server, nicht auf einen
tokengeschützten Dienst hinter TLS. Wer den Hostnamen zusätzlich festnageln
will, setzt ihn — dann aber vollständig, inklusive aller Namen, unter denen der
Dienst erreichbar ist.

---

## 5. Absicherung des Endpunkts

**Bearer-Token (Standard).** Blockbrain-Seite:

| Feld in Blockbrain | Wert |
|---|---|
| Server URL | `https://ga4-mcp.dev.svg-sued.de/mcp` |
| Authentifizierung | **API Key** |
| Auth Header Name | `Authorization` |
| Auth Header Template | `Bearer {{apiKey}}` |
| API Key | das **nackte** Token, ohne `Bearer `-Präfix |

Der Server unterscheidet die beiden Fehlerfälle, die auf dem n8n-Port beide
dasselbe undifferenzierte 403 ergaben — was die Diagnose damals Tage gekostet
hat ([`../n8n/blockbrain.md`](../n8n/blockbrain.md), Abschnitte 2 und 3):

| Situation | Antwort | `WWW-Authenticate` |
|---|---|---|
| kein `Authorization`-Header | 401 | `Bearer realm="mcp"` |
| Token falsch | 401 | `… error="invalid_token"` |
| `Bearer Bearer <token>` | 401 | `… error="invalid_token"`, Grund im Body benannt |
| Header kein `Bearer <x>` | 401 | `… error="invalid_request"` |

Alle vier sind 401, nicht 403: 403 hieße „gültiges Credential, zu wenig Rechte",
und das existiert hier nicht — es gibt ein Token, und es erlaubt alles.

Der Grund steht zusätzlich im JSON-Body unter `error.data.reason`, und jede
Ablehnung erzeugt eine Logzeile **mit User-Agent**, aber nie mit dem Token.
Damit ist der rote Blockbrain-Testknopf selbsterklärend: er schickt gar keinen
`Authorization`-Header (User-Agent `blockbrain-connection-tester/1.0.0`), und
das steht dann wörtlich im eigenen Log.

> **Ein roter Verbindungstest ist kein Beweis für einen kaputten Zugang.**
> Verifiziert wird mit einem echten Prompt, nicht mit dem Knopf.

**Secret-Pfad (Alternative).** Wer einen grünen Testknopf braucht:
`GA_MCP_BEARER_TOKEN` leer, `GA_MCP_ALLOW_UNAUTHENTICATED=true`,
`GA_MCP_PATH=/mcp/$(openssl rand -hex 16)`, `GA_MCP_ACCESS_LOG=false`. Das ist
schwächer — das Geheimnis reist in der URL und landet in Proxy-Logs, in
Blockbrains gespeicherter Konfiguration und in jedem `Referer`. Als Demo-Modus
mit rotierbarem Pfad brauchbar, nicht als dauerhafte Betriebsform.

---

## 6. Was Clients schicken dürfen

**Stateless.** Der Server vergibt **keine** `mcp-session-id`. Jeder Request
steht für sich; `tools/list` funktioniert ohne vorheriges `initialize`. Damit
gibt es keine Session-Affinität: Replicas sind unbedenklich und ein Redeploy
kann keine laufende Tool-Sequenz zerreißen. Das in
[`../n8n/blockbrain.md`](../n8n/blockbrain.md) Abschnitt 7 offen dokumentierte
Risiko entfällt. Preis: keine serverseitigen Notifications und keine
Resumability — beides nutzt dieser Server nicht.

**Protokollversion.** Blockbrain fragt `2025-11-25` an; das ist in mcp 1.29 die
neueste unterstützte Version und wird direkt bestätigt. Kein Downgrade wie beim
n8n-Port (`2024-11-05`).

**Optionale Parameter.** Manche Clients schicken *alle* deklarierten Parameter
und stellen „nicht gesetzt" als Leerstring dar. Gegen pydantic ist `""` für eine
Zahl, ein Objekt oder ein Array ein harter Validierungsfehler. Gemessene
Toleranz nach der Härtung in `analytics_mcp/tools/optional_types.py`:

| Client schickt | Ergebnis |
|---|---|
| Parameter weggelassen | ok |
| `null` | ok |
| `""` (Leerstring) | ok — wird zu `null` normalisiert |
| `"5"` für eine Zahl | ok — pydantic konvertiert |
| `"  "` (nur Leerzeichen) | Fehler, absichtlich |

Nur ein **wirklich leerer** String wird umgedeutet, und nur bei Parametern, die
ohnehin optional sind. Für einen Pflichtparameter bleibt `""` ein Fehler.

**Fehlerformat.** Ein fehlgeschlagener Tool-Aufruf kommt jetzt als korrektes
`isError: true` mit Klartextmeldung zurück, statt als scheinbar erfolgreicher
Aufruf mit einem `{"error": …}`-Payload. Das ist die deutlichere Variante — aber
eine Änderung gegenüber dem n8n-Port. Für die Praxis heißt das: **HTTP-Status
und `isError` unterscheiden die Fehlerklassen.** Ein `401`/`421` ist Transport
oder Auth; ein `200` mit `isError: true` ist der Tool-Aufruf selbst, also fast
immer Credentials oder Property-Rechte.

---

## 7. Deployment auf Coolify

Voraussetzung: **DNS-A-Record** für `ga4-mcp.dev.svg-sued.de` auf den
Coolify-Host, **bevor** zum ersten Mal deployt wird — sonst schlägt die
Let's-Encrypt-Ausstellung fehl und man debuggt anschließend das falsche Problem.

1. Neues Projekt, neue **Application**.
2. **Source:** dieses GitHub-Repo, gewünschter Branch.
3. **Build Pack:** `Dockerfile`.
4. **Port:** `8080`.
5. **Domain:** `https://ga4-mcp.dev.svg-sued.de`.
6. **Health-Check-Pfad:** `/healthz`.
7. **Env-Variablen** (als Secrets, wo es Secrets sind):
   - `GA_MCP_BEARER_TOKEN` — z.B. `openssl rand -hex 32`
   - `GOOGLE_SERVICE_ACCOUNT_JSON_BASE64`
8. Deploy.

Traefik puffert SSE nicht, der Default `GA_MCP_JSON_RESPONSE=false` ist also in
Ordnung. Hinter einem nginx, der puffert, entweder `proxy_buffering off;` und
`proxy_read_timeout 300s;` setzen oder `GA_MCP_JSON_RESPONSE=true` verwenden.

Skaliert wird über **Replicas**, nicht über uvicorn-Worker: alle blockierenden
Google-Aufrufe liegen schon in `asyncio.to_thread`, ein Event Loop sättigt die
API lange vor der CPU, und grpc verträgt Forking schlecht. Replicas sind
unbedenklich, weil der Transport stateless ist.

---

## 8. Verifikation

```bash
BASE=https://ga4-mcp.dev.svg-sued.de
TOKEN=…                # nackt, ohne "Bearer "
```

**Health, ohne Token:**
```bash
curl -sS -i "$BASE/healthz"     # 200 {"status":"ok"}
```

**Erst der Negativtest** — bevor irgendetwas funktioniert:
```bash
curl -sS -i -X POST "$BASE/mcp" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```
Erwartet: `401` und `WWW-Authenticate: Bearer realm="mcp"` **ohne** `error=` —
also „du hast nichts geschickt".

**Handshake.** Beide `Accept`-Typen sind Pflicht, sonst `406`:
```bash
curl -sS -N -D /dev/stderr -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{
        "protocolVersion":"2025-11-25","capabilities":{},
        "clientInfo":{"name":"curl","version":"0"}}}' \
| sed -n 's/^data: //p' | python3 -m json.tool
```
Erwartet: `200`, `serverInfo.name` = `Google Analytics MCP Server`,
`serverInfo.version` = `1.0.0`, `protocolVersion` = `2025-11-25`, und in den
Headern **kein** `mcp-session-id`.

**Zehn Tools, ohne Handshake und ohne Session-Header:**
```bash
curl -sS -N -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}' \
| sed -n 's/^data: //p' \
| python3 -c 'import json,sys; t=json.load(sys.stdin)["result"]["tools"]; print(len(t)); print(sorted(x["name"] for x in t))'
```

**Tool-Aufruf ohne Google-Zugang.** `ga4_glossary` ist ein lokaler Lookup und
prüft Auth, Transport, Dispatch und Serialisierung in einem Zug:
```bash
curl -sS -N -X POST "$BASE/mcp" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{
        "name":"ga4_glossary","arguments":{"topic":"metriken"}}}' \
| sed -n 's/^data: //p' | python3 -m json.tool | head -20
```

**Erst danach der Google-Test:** `get_account_summaries` ist der erste Aufruf,
der die Identität wirklich braucht. Ein `200` mit `isError: true` heißt
Credentials oder Property-Rechte — nicht Transport.

**Lokal und im Container** funktionieren dieselben Aufrufe:
```bash
pip install -e .
GA_MCP_BEARER_TOKEN=$(openssl rand -hex 32) analytics-mcp-http

docker build -t ga4-mcp .
docker run --rm -p 8080:8080 \
  -e GA_MCP_BEARER_TOKEN=… \
  -e GOOGLE_SERVICE_ACCOUNT_JSON_BASE64="$(base64 -w0 sa.json)" ga4-mcp
```

**Testsuite:** `nox -s tests` und `nox -s lint`.

---

## 9. Registrierung in Blockbrain

Das eigentliche Ziel: **einmal** einrichten, danach nur noch benutzen.

1. **Admin → Agents → MCP Servers.** Neuen Server anlegen mit den Feldwerten aus
   Abschnitt 5. Transport-Anzeige „SSE" nach dem Speichern ist ohne Bedeutung —
   der tatsächliche Aufruf ist Streamable HTTP am Basispfad
   ([`../n8n/blockbrain.md`](../n8n/blockbrain.md), Abschnitt 1).
2. Die beiden Optionen setzen, die das morgendliche Ritual beenden:
   - **„Share with all users in your organisation"**
   - **„Activate after saving the configuration"**
3. **Den MCP einem Agent zuweisen.** Der Core-Prompt liegt in
   [`../n8n/agent-core-prompt.md`](../n8n/agent-core-prompt.md) und gilt weiter —
   mit einer Abweichung: dieser Server hat **10** Tools, der n8n-Port hatte 11.
   `check_compatibility` und `ga4_hints` gibt es hier nicht, `ga4_glossary`
   dafür schon.
4. **Im Knowledge-Bot** (Zahnrad → Setup) diesen Agent als **Default-Agent**
   setzen.

Ab hier chatten die Kolleginnen und Kollegen einfach — kein Start, keine
Verknüpfung, kein Agent-Bau pro Sitzung.

**Verifiziert wird mit einem echten deutschen Prompt**, nicht mit dem
Testknopf. Bewährt hat sich die in
[`../n8n/blockbrain.md`](../n8n/blockbrain.md) Abschnitt 5 gemessene Frage:

> *„Wie viele Sitzungen und Nutzer hatte SVG Süd letzte Woche?"*

Sie zieht `run_report` ins Top-5-Retrieval des Clients, löst die Property-ID
über `get_account_summaries` auf und deutet „letzte Woche" als Datumsbereich —
prüft also Retrieval, Argumentbildung, Auth, Transport und Tool-Aufruf
gemeinsam. Dass die Tool-Beschreibungen dafür deutsche Stichwörter tragen, ist
kein Zufall, sondern eine Retrieval-Maßnahme; `tests/schema_golden_test.py`
stellt sicher, dass sie nicht verloren gehen.
