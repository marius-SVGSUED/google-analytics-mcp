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

"""Optional tool-parameter types that tolerate a blank instead of an omission.

Some MCP clients send *every* declared parameter on every call and represent
"not set" as an empty string rather than by leaving the key out or sending
``null``. Section 5 of ``docs/n8n/blockbrain.md`` records this being measured
against a real client.

Against the argument models FastMCP builds with pydantic, ``""`` is a hard
validation error for an integer, an object or an array -- the call fails before
the tool runs, and the client sees an opaque "Input should be a valid integer".
These aliases normalise a blank to ``None`` first, which is what the sender
meant.

Deliberately narrow: only a genuinely empty string becomes ``None``, and only for
parameters that are already optional. A whitespace-only or otherwise non-empty
value is still passed through to pydantic and still rejected, because that is a
real mistake worth reporting rather than silently discarding. The JSON Schema is
unaffected -- ``BeforeValidator`` changes validation, not the advertised
contract -- so clients see exactly the same ``anyOf`` as before.
"""

from typing import Annotated, Any, Dict, Final, List, TypeVar

from pydantic import BeforeValidator

_T = TypeVar("_T")


def _blank_to_none(value: Any) -> Any:
    """Maps an empty string to ``None``, passing everything else through."""
    return None if value == "" else value


_Blankable: Final = BeforeValidator(_blank_to_none)

#: An optional JSON object, e.g. a Data API ``FilterExpression``.
OptionalObject = Annotated[Dict[str, Any] | None, _Blankable]

#: An optional array of JSON objects, e.g. ``order_bys`` or ``date_ranges``.
OptionalObjectList = Annotated[List[Dict[str, Any]] | None, _Blankable]

#: An optional integer, e.g. ``limit`` or ``offset``.
OptionalInt = Annotated[int | None, _Blankable]

#: An optional string, e.g. ``currency_code``.
OptionalStr = Annotated[str | None, _Blankable]
