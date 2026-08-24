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

"""Tests for the Streamable HTTP transport.

Driven with `starlette.testclient.TestClient` rather than an ASGI transport
wired straight into an HTTP client, because the session manager FastMCP builds
lives in the application's lifespan; without running it every MCP request fails
with "Task group is not initialized".

Nothing here needs Google credentials or a network. Credential resolution is
lazy -- it happens inside a tool call -- so the handshake, `tools/list`,
`resources/*` and the credential-free `ga4_glossary` tool are all exercisable in
full, which is also what makes them safe to check in CI.
"""

import json
import unittest
from unittest import mock

from starlette.testclient import TestClient

from analytics_mcp import coordinator
from analytics_mcp.config import HttpConfig
from analytics_mcp.http_server import build_asgi_app

TOKEN = "test-token-aaaabbbbccccddddeeee"
_ACCEPT = "application/json, text/event-stream"


def _client(**overrides) -> TestClient:
    """Builds a client over a freshly configured app.

    `json_response` is on by default here so assertions can read `resp.json()`
    instead of unpacking SSE frames; the SSE default is covered explicitly by
    `StreamingModeTest`.
    """
    env = {"GA_MCP_BEARER_TOKEN": TOKEN, "GA_MCP_JSON_RESPONSE": "true"}
    env.update(overrides)
    return TestClient(build_asgi_app(HttpConfig.from_env(env)))


def _rpc(
    client: TestClient,
    method: str,
    params: dict | None = None,
    token: str | None = TOKEN,
    path: str = "/mcp",
    accept: str = _ACCEPT,
):
    headers = {"Content-Type": "application/json", "Accept": accept}
    if token is not None:
        headers["Authorization"] = f"Bearer {token}"
    return client.post(
        path,
        headers=headers,
        content=json.dumps(
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": method,
                "params": params or {},
            }
        ),
    )


def _sse_payload(response) -> dict:
    """Extracts the single JSON-RPC message from an SSE response body."""
    for line in response.text.splitlines():
        if line.startswith("data: "):
            return json.loads(line[len("data: ") :])
    raise AssertionError(f"no SSE data frame in {response.text!r}")


class HealthEndpointTest(unittest.TestCase):
    def test_reachable_without_a_credential(self):
        with _client() as client:
            response = client.get("/healthz")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"status": "ok"})

    def test_a_wrong_credential_does_not_break_it(self):
        """Proves it sits outside the guard, not merely that it happens to pass."""
        with _client() as client:
            response = client.get(
                "/healthz", headers={"Authorization": "Bearer wrong"}
            )
        self.assertEqual(response.status_code, 200)

    def test_does_not_depend_on_google_credentials(self):
        """A server that can still answer tools/list must not be restarted."""
        with mock.patch(
            "google.auth.default", side_effect=RuntimeError("no ADC")
        ):
            with _client() as client:
                response = client.get("/healthz")
        self.assertEqual(response.status_code, 200)

    def test_reveals_nothing_about_the_deployment(self):
        """It is reachable by anyone who can reach the port."""
        with _client() as client:
            body = client.get("/healthz").json()
        self.assertEqual(set(body), {"status"})


class BearerAuthTest(unittest.TestCase):
    def test_missing_header_is_401_without_an_error_code(self):
        """A bare challenge means "you sent nothing", which is the diagnosis a
        red connection-test button needs. See docs/n8n/blockbrain.md sec. 2."""
        with _client() as client:
            response = _rpc(client, "tools/list", token=None)
        self.assertEqual(response.status_code, 401)
        self.assertEqual(
            response.headers["WWW-Authenticate"], 'Bearer realm="mcp"'
        )
        self.assertIn("no Authorization header", response.text)

    def test_wrong_token_is_401_invalid_token(self):
        with _client() as client:
            response = _rpc(client, "tools/list", token="x" * len(TOKEN))
        self.assertEqual(response.status_code, 401)
        self.assertIn(
            'error="invalid_token"', response.headers["WWW-Authenticate"]
        )

    def test_a_token_differing_in_one_character_is_rejected(self):
        with _client() as client:
            response = _rpc(client, "tools/list", token=TOKEN[:-1] + "X")
        self.assertEqual(response.status_code, 401)

    def test_double_bearer_prefix_is_named_explicitly(self):
        """The client's template and the stored key both added the prefix."""
        with _client() as client:
            response = _rpc(client, "tools/list", token=f"Bearer {TOKEN}")
        self.assertEqual(response.status_code, 401)
        self.assertIn("Bearer", response.json()["error"]["data"]["reason"])

    def test_non_bearer_scheme_is_invalid_request(self):
        with _client() as client:
            response = client.post(
                "/mcp",
                headers={
                    "Content-Type": "application/json",
                    "Accept": _ACCEPT,
                    "Authorization": "Basic Zm9vOmJhcg==",
                },
                content='{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
            )
        self.assertEqual(response.status_code, 401)
        self.assertIn(
            'error="invalid_request"', response.headers["WWW-Authenticate"]
        )

    def test_scheme_match_is_case_insensitive(self):
        """RFC 7235 makes the scheme token case-insensitive."""
        with _client() as client:
            response = client.post(
                "/mcp",
                headers={
                    "Content-Type": "application/json",
                    "Accept": _ACCEPT,
                    "Authorization": f"bearer {TOKEN}",
                },
                content='{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}',
            )
        self.assertNotEqual(response.status_code, 401)

    def test_the_token_never_appears_in_a_rejection(self):
        with _client() as client:
            for token in (None, "wrong-token-wrong-token-wrong", TOKEN[:-1]):
                with self.subTest(token=token):
                    response = _rpc(client, "tools/list", token=token)
                    self.assertEqual(response.status_code, 401)
                    self.assertNotIn(TOKEN, response.text)
                    self.assertNotIn(TOKEN, str(response.headers))

    def test_unauthenticated_mode_serves_without_a_header(self):
        """The secret-path posture: an unguessable path and no header auth."""
        with _client(
            GA_MCP_BEARER_TOKEN="",
            GA_MCP_ALLOW_UNAUTHENTICATED="true",
            GA_MCP_PATH="/mcp/s3cr3t-segment",
        ) as client:
            served = _rpc(
                client, "tools/list", token=None, path="/mcp/s3cr3t-segment"
            )
            missing = _rpc(client, "tools/list", token=None, path="/mcp")
        self.assertEqual(served.status_code, 200)
        self.assertEqual(missing.status_code, 404)


class HandshakeTest(unittest.TestCase):
    def test_initialize_reports_this_server(self):
        with _client() as client:
            response = _rpc(
                client,
                "initialize",
                {
                    "protocolVersion": "2025-11-25",
                    "capabilities": {},
                    "clientInfo": {"name": "test", "version": "0"},
                },
            )
        self.assertEqual(response.status_code, 200)
        result = response.json()["result"]
        self.assertEqual(
            result["serverInfo"]["name"], "Google Analytics MCP Server"
        )
        # Not the mcp SDK's own version, which is what a server without an
        # explicit version would report.
        self.assertEqual(result["serverInfo"]["version"], "1.0.0")
        self.assertIn("tools", result["capabilities"])
        self.assertIn("resources", result["capabilities"])

    def test_negotiates_the_protocol_version_clients_ask_for(self):
        """A real client was observed requesting exactly this version."""
        with _client() as client:
            response = _rpc(
                client,
                "initialize",
                {
                    "protocolVersion": "2025-11-25",
                    "capabilities": {},
                    "clientInfo": {"name": "test", "version": "0"},
                },
            )
        self.assertEqual(
            response.json()["result"]["protocolVersion"], "2025-11-25"
        )

    def test_stateless_mode_issues_no_session_id(self):
        """No session id means no session affinity, so replicas and redeploys
        cannot strand a conversation mid-sequence."""
        with _client() as client:
            response = _rpc(
                client,
                "initialize",
                {
                    "protocolVersion": "2025-11-25",
                    "capabilities": {},
                    "clientInfo": {"name": "test", "version": "0"},
                },
            )
        self.assertNotIn("mcp-session-id", response.headers)


class ToolCatalogueTest(unittest.TestCase):
    def test_tools_list_needs_no_handshake_and_no_session(self):
        """The stateless contract: every request stands on its own."""
        with _client() as client:
            response = _rpc(client, "tools/list")
        self.assertEqual(response.status_code, 200)
        tools = response.json()["result"]["tools"]
        self.assertEqual(len(tools), 10)
        self.assertEqual(
            {tool["name"] for tool in tools},
            {
                "get_account_summaries",
                "list_google_ads_links",
                "get_property_details",
                "list_property_annotations",
                "get_custom_dimensions_and_metrics",
                "run_report",
                "run_realtime_report",
                "run_funnel_report",
                "run_conversions_report",
                "ga4_glossary",
            },
        )

    def test_tools_list_works_without_google_credentials(self):
        with mock.patch(
            "google.auth.default", side_effect=RuntimeError("no ADC")
        ):
            with _client() as client:
                response = _rpc(client, "tools/list")
        self.assertEqual(len(response.json()["result"]["tools"]), 10)

    def test_run_report_is_linked_to_the_query_builder(self):
        with _client() as client:
            tools = _rpc(client, "tools/list").json()["result"]["tools"]
        by_name = {tool["name"]: tool for tool in tools}
        self.assertEqual(
            by_name["run_report"]["_meta"]["ui"]["resourceUri"],
            "ui://ga4-query-builder/index.html",
        )

    def test_the_ui_resource_is_served_over_http_too(self):
        with _client() as client:
            listed = _rpc(client, "resources/list").json()["result"]
            read = _rpc(
                client,
                "resources/read",
                {"uri": "ui://ga4-query-builder/index.html"},
            ).json()["result"]
        resource = next(
            r
            for r in listed["resources"]
            if r["uri"] == "ui://ga4-query-builder/index.html"
        )
        self.assertEqual(resource["mimeType"], "text/html;profile=mcp-app")
        self.assertEqual(resource["_meta"]["ui"]["csp"]["connectDomains"], [])
        self.assertIn("<", read["contents"][0]["text"])


class ToolInvocationTest(unittest.TestCase):
    def _call(self, client, name, arguments):
        return _rpc(
            client, "tools/call", {"name": name, "arguments": arguments}
        )

    def test_a_credential_free_tool_runs_end_to_end(self):
        """`ga4_glossary` is a local lookup, so it exercises auth, transport,
        dispatch and serialisation without touching Google."""
        with mock.patch(
            "google.auth.default", side_effect=RuntimeError("no ADC")
        ):
            with _client() as client:
                response = self._call(
                    client, "ga4_glossary", {"topic": "metriken"}
                )
        self.assertEqual(response.status_code, 200)
        result = response.json()["result"]
        self.assertFalse(result.get("isError"))
        payload = json.loads(result["content"][0]["text"])
        self.assertEqual(payload["topic"], "metriken")

    def test_an_invalid_enum_value_is_rejected(self):
        with _client() as client:
            response = self._call(client, "ga4_glossary", {"topic": "nonsense"})
        self.assertTrue(response.json()["result"]["isError"])

    def test_optional_parameters_may_arrive_as_null(self):
        """Some clients send every declared parameter on every call."""
        with _client() as client:
            response = self._call(
                client,
                "run_report",
                {
                    "property_id": "properties/1",
                    "date_ranges": [
                        {"start_date": "2024-01-01", "end_date": "2024-01-02"}
                    ],
                    "dimensions": ["date"],
                    "metrics": ["sessions"],
                    "dimension_filter": None,
                    "metric_filter": None,
                    "order_bys": None,
                    "limit": None,
                    "offset": None,
                    "currency_code": None,
                    "return_property_quota": False,
                },
            )
        self.assertNotIn("validation error", response.text)

    def test_optional_parameters_may_arrive_as_blank_strings(self):
        """...and some represent "unset" as an empty string rather than null.

        Measured against a real client; see docs/n8n/blockbrain.md section 5.
        Without the coercion in analytics_mcp/tools/optional_types.py these are
        pydantic validation errors and the report never runs.
        """
        with _client() as client:
            response = self._call(
                client,
                "run_report",
                {
                    "property_id": "properties/1",
                    "date_ranges": [
                        {"start_date": "2024-01-01", "end_date": "2024-01-02"}
                    ],
                    "dimensions": ["date"],
                    "metrics": ["sessions"],
                    "dimension_filter": "",
                    "metric_filter": "",
                    "order_bys": "",
                    "limit": "",
                    "offset": "",
                    "currency_code": "",
                },
            )
        self.assertNotIn("validation error", response.text)

    def test_a_blank_is_not_accepted_for_a_required_parameter(self):
        """Only optional parameters tolerate a blank; a missing required
        argument is a real mistake and stays an error."""
        with _client() as client:
            response = self._call(client, "ga4_glossary", {"topic": ""})
        self.assertTrue(response.json()["result"]["isError"])


class StreamingModeTest(unittest.TestCase):
    """The default framing, which is what a hosted deployment actually serves."""

    def test_sse_is_the_default_response_framing(self):
        with _client(GA_MCP_JSON_RESPONSE="false") as client:
            response = _rpc(
                client,
                "initialize",
                {
                    "protocolVersion": "2025-11-25",
                    "capabilities": {},
                    "clientInfo": {"name": "test", "version": "0"},
                },
            )
        self.assertEqual(response.status_code, 200)
        self.assertTrue(
            response.headers["content-type"].startswith("text/event-stream")
        )
        self.assertEqual(
            _sse_payload(response)["result"]["serverInfo"]["name"],
            "Google Analytics MCP Server",
        )

    def test_accepting_only_json_is_406_with_a_usable_message(self):
        """The most common hand-rolled-curl mistake, so the message is a
        contract rather than an accident."""
        with _client(GA_MCP_JSON_RESPONSE="false") as client:
            response = _rpc(client, "tools/list", accept="application/json")
        self.assertEqual(response.status_code, 406)
        self.assertIn("text/event-stream", response.text)


class TransportSecurityTest(unittest.TestCase):
    def test_host_checking_is_off_unless_hosts_are_configured(self):
        """FastMCP auto-enables DNS rebinding protection scoped to localhost
        when given no policy, which answers 421 to every request arriving with a
        public hostname through a reverse proxy. The policy is therefore always
        stated explicitly."""
        with _client() as client:
            response = _rpc(client, "tools/list")
        self.assertEqual(response.status_code, 200)

    def test_configured_hosts_are_enforced(self):
        with _client(GA_MCP_ALLOWED_HOSTS="ga4-mcp.example") as client:
            rejected = _rpc(client, "tools/list")
        self.assertEqual(rejected.status_code, 421)


if __name__ == "__main__":
    unittest.main()
