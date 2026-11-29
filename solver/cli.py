"""AXIOM — solver CLI transport (stdin/stdout JSON).

Usage:  python -m solver.cli            < solve-request.json     > result.json
        python -m solver.cli validate   < validate-request.json  > report.json

The JSON contract is identical to the HTTP service (solver/service.py):
  solve request     = { dataset: {...}, options: {...}? }
  solve result      = { status, placements, validation, objective, explanation,
                       datasetWarnings, meta }
  validate request  = { dataset: {...}, placements: [...] }
  validate result   = { passed, errors: [...], warnings: [...] }

Exit code: 0 on any COMPLETED exchange (including INFEASIBLE/ERROR results —
the caller reads the status from the JSON); 1 on malformed input or an
unexpected internal exception (never a silent wrong answer).
"""

from __future__ import annotations

import json
import sys
import traceback

from .contract import ContractError, Placement, parse_dataset, parse_options, parse_placement, parse_request
from .solve import solve
from .validate_only import validate_only


def _error_result(code: str, message: str) -> dict:
    return {
        # `passed: false` is carried so validate-mode CONTRACT/INTERNAL errors
        # surface as failures in BOTH transports (audit D24 — the TS client
        # reads this shape directly on exit-1 paths)
        "passed": False,
        "status": "ERROR",
        "placements": [],
        "validation": {
            "passed": False,
            "errors": [{"code": code, "message": message, "entityIds": []}],
            "warnings": [],
        },
        "objective": None,
        "explanation": None,
        "datasetWarnings": [],
        "meta": {"ortoolsVersion": None, "statusDetail": code},
    }


def run(request_payload: dict) -> dict:
    req = parse_request(request_payload)
    return solve(req.dataset, req.options)


def run_validate(payload: dict) -> dict:
    body = payload if isinstance(payload, dict) else {}
    ds = parse_dataset(body.get("dataset"))
    placements_raw = body.get("placements", [])
    if not isinstance(placements_raw, list):
        raise ContractError("placements: expected array")
    # STRICT parsing (audit D10): the old code coerced with str()/int(),
    # silently truncating e.g. dayIndex 3.7 -> 3 and stringifying None;
    # malformed placements are now rejected with precise messages.
    placements = [
        parse_placement(p, f"placements[{i}]")
        for i, p in enumerate(placements_raw)
    ]
    return validate_only(ds, placements)


def main() -> int:
    args = sys.argv[1:]
    mode = args[0] if args else "solve"
    if mode not in ("solve", "validate"):
        json.dump(_error_result("UNKNOWN_MODE", f"unknown mode {mode}"), sys.stdout)
        return 1
    try:
        payload = json.loads(sys.stdin.read())
    except json.JSONDecodeError as exc:
        json.dump(_error_result("INVALID_JSON", str(exc)), sys.stdout)
        return 1
    try:
        result = run_validate(payload) if mode == "validate" else run(payload)
    except ContractError as exc:
        json.dump(_error_result("CONTRACT_ERROR", str(exc)), sys.stdout)
        return 1
    except Exception:
        json.dump(
            _error_result("INTERNAL_ERROR", traceback.format_exc(limit=5)),
            sys.stdout,
        )
        return 1
    json.dump(result, sys.stdout)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
