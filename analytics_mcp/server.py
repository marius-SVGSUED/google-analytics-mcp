#!/usr/bin/env python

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

"""Entry point for the Google Analytics MCP server (stdio transport).

This is the transport for running the server as a local subprocess, which is how
every desktop MCP host launches it. For a hosted, network-reachable deployment
see ``analytics_mcp/http_server.py`` and ``docs/remote/README.md``.
"""

import sys

import analytics_mcp.coordinator as coordinator


def run_server() -> None:
    """Runs the MCP server over standard I/O.

    Kept as a zero-argument callable because two published console scripts point
    at it (``analytics-mcp`` and the legacy ``google-analytics-mcp``), and
    existing hosts invoke them directly.
    """
    print("Starting MCP Stdio Server:", coordinator.mcp.name, file=sys.stderr)
    coordinator.mcp.run(transport="stdio")


if __name__ == "__main__":
    try:
        run_server()
    except KeyboardInterrupt:
        print("\nMCP Server (stdio) stopped by user.", file=sys.stderr)
    except Exception:
        import traceback

        print("MCP Server (stdio) encountered an error:", file=sys.stderr)
        traceback.print_exc()
    finally:
        print("MCP Server (stdio) process exiting.", file=sys.stderr)
