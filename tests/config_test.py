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

"""Tests for the HTTP transport's environment contract."""

import unittest

from analytics_mcp.config import ConfigError, HttpConfig

TOKEN = "test-token-aaaabbbbccccddddeeee"


class ConfigTest(unittest.TestCase):
    def test_defaults(self):
        config = HttpConfig.from_env({"GA_MCP_BEARER_TOKEN": TOKEN})
        self.assertEqual(config.host, "0.0.0.0")
        self.assertEqual(config.port, 8080)
        self.assertEqual(config.path, "/mcp")
        self.assertEqual(config.health_path, "/healthz")
        self.assertTrue(config.stateless)
        self.assertFalse(config.json_response)
        self.assertTrue(config.auth_required)
        self.assertEqual(config.allowed_hosts, ())

    def test_missing_token_refuses_to_start(self):
        """Fail closed: this server's Google identity answers for every caller."""
        with self.assertRaises(ConfigError) as ctx:
            HttpConfig.from_env({})
        message = str(ctx.exception)
        self.assertIn("GA_MCP_BEARER_TOKEN", message)
        self.assertIn("GA_MCP_ALLOW_UNAUTHENTICATED", message)

    def test_unauthenticated_opt_in(self):
        config = HttpConfig.from_env({"GA_MCP_ALLOW_UNAUTHENTICATED": "true"})
        self.assertFalse(config.auth_required)
        self.assertEqual(config.bearer_token, "")

    def test_token_carrying_bearer_prefix_is_rejected(self):
        """The client's header template adds the prefix; both would send
        "Bearer Bearer <token>". See docs/n8n/blockbrain.md section 1."""
        with self.assertRaises(ConfigError) as ctx:
            HttpConfig.from_env({"GA_MCP_BEARER_TOKEN": f"Bearer {TOKEN}"})
        self.assertIn("without a 'Bearer '", str(ctx.exception))

    def test_short_token_is_rejected(self):
        with self.assertRaises(ConfigError):
            HttpConfig.from_env({"GA_MCP_BEARER_TOKEN": "short"})

    def test_port_resolution_order(self):
        self.assertEqual(
            HttpConfig.from_env(
                {"GA_MCP_BEARER_TOKEN": TOKEN, "PORT": "9000"}
            ).port,
            9000,
        )
        self.assertEqual(
            HttpConfig.from_env(
                {
                    "GA_MCP_BEARER_TOKEN": TOKEN,
                    "GA_MCP_PORT": "8081",
                    "PORT": "9000",
                }
            ).port,
            8081,
        )

    def test_invalid_ports(self):
        for value in ("abc", "0", "70000"):
            with self.subTest(port=value):
                with self.assertRaises(ConfigError):
                    HttpConfig.from_env(
                        {"GA_MCP_BEARER_TOKEN": TOKEN, "GA_MCP_PORT": value}
                    )

    def test_path_must_be_absolute(self):
        with self.assertRaises(ConfigError):
            HttpConfig.from_env(
                {"GA_MCP_BEARER_TOKEN": TOKEN, "GA_MCP_PATH": "mcp"}
            )

    def test_trailing_slash_is_normalised(self):
        config = HttpConfig.from_env(
            {"GA_MCP_BEARER_TOKEN": TOKEN, "GA_MCP_PATH": "/mcp/"}
        )
        self.assertEqual(config.path, "/mcp")

    def test_health_path_may_not_collide_with_mcp_path(self):
        with self.assertRaises(ConfigError):
            HttpConfig.from_env(
                {
                    "GA_MCP_BEARER_TOKEN": TOKEN,
                    "GA_MCP_PATH": "/mcp",
                    "GA_MCP_HEALTH_PATH": "/mcp",
                }
            )

    def test_boolean_parsing(self):
        for raw, expected in (
            ("1", True),
            ("true", True),
            ("YES", True),
            ("on", True),
            ("0", False),
            ("false", False),
            ("no", False),
            ("off", False),
        ):
            with self.subTest(raw=raw):
                config = HttpConfig.from_env(
                    {"GA_MCP_BEARER_TOKEN": TOKEN, "GA_MCP_STATELESS": raw}
                )
                self.assertEqual(config.stateless, expected)

    def test_rejects_nonsense_boolean(self):
        with self.assertRaises(ConfigError):
            HttpConfig.from_env(
                {"GA_MCP_BEARER_TOKEN": TOKEN, "GA_MCP_STATELESS": "maybe"}
            )

    def test_log_level_validation(self):
        self.assertEqual(
            HttpConfig.from_env(
                {"GA_MCP_BEARER_TOKEN": TOKEN, "GA_MCP_LOG_LEVEL": "debug"}
            ).log_level,
            "DEBUG",
        )
        with self.assertRaises(ConfigError):
            HttpConfig.from_env(
                {"GA_MCP_BEARER_TOKEN": TOKEN, "GA_MCP_LOG_LEVEL": "verbose"}
            )

    def test_allowed_hosts_is_a_comma_list(self):
        config = HttpConfig.from_env(
            {
                "GA_MCP_BEARER_TOKEN": TOKEN,
                "GA_MCP_ALLOWED_HOSTS": " a.example , b.example ,",
            }
        )
        self.assertEqual(config.allowed_hosts, ("a.example", "b.example"))

    def test_from_env_does_not_read_the_process_environment(self):
        """The mapping is the whole input, so tests never touch os.environ."""
        config = HttpConfig.from_env(
            {"GA_MCP_BEARER_TOKEN": TOKEN, "GA_MCP_PORT": "12345"}
        )
        self.assertEqual(config.port, 12345)


if __name__ == "__main__":
    unittest.main()
