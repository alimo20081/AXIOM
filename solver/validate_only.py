"""AXIOM — validate-only entry point (Phase F, ADR-021).

Runs the pre-solve dataset diagnostics + the INDEPENDENT validator over a
GIVEN placement set (from the manual editor's preview/save pipeline). No
model is built and no solve happens — validation must stay independent of
the solver's own success status (E3).

CLI:    python -m solver.cli validate < request.json
HTTP:   POST /validate  (solver/service.py)

Request:  { dataset, placements: [{assignmentId, dayIndex, periodIndex,
            length, roomId?}] }
Response: { passed, errors: [...], warnings: [...] }
"""

from __future__ import annotations

from .contract import Dataset, Placement
from .diagnostics import run_diagnostics
from .validator import validate


def validate_only(ds: Dataset, placements: list[Placement]) -> dict:
    errors, warnings = run_diagnostics(ds)
    report = validate(ds, placements)
    if errors:
        # dataset diagnostics are fatal for generation but for VALIDATION of
        # a manual draft we still report the placement findings; the caller
        # decides. Both are returned; `passed` is False when either fails.
        return {
            "passed": False,
            "errors": [
                {
                    "code": e.code,
                    "message": e.message,
                    "entityIds": e.entity_ids,
                }
                for e in errors
            ] + [v.to_json() for v in report.errors],
            "warnings": [v.to_json() for v in report.warnings]
            + [w.to_json() for w in warnings],
        }
    return report.to_json()
