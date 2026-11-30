"""AXIOM — solver HTTP service (FastAPI transport, production).

Run:  python -m solver.service            (default port 8001, 127.0.0.1)
      python -m solver.service --port 8001 --host 0.0.0.0

Endpoints (same JSON contract as solver/cli.py):
  GET  /health   — liveness + OR-Tools version
  POST /solve    — request body { dataset, options? } → solve result

The Next.js client (src/lib/scheduling/solver-client.ts) reaches this service
through AXIOM_SOLVER_URL when configured; without it, it uses the CLI
subprocess transport (sandbox/tests). This service never touches the
database — the dataset is built by the application and passed in.
"""

from __future__ import annotations

import argparse
import logging

import ortools
from fastapi import FastAPI
from fastapi.responses import JSONResponse

from .contract import ContractError, parse_request
from .solve import solve

logger = logging.getLogger("axiom.solver")
app = FastAPI(title="AXIOM Solver Service", version="1")


@app.get("/health")
def health() -> dict:
    return {"status": "ok", "ortoolsVersion": ortools.__version__}


@app.post("/validate")
def validate_endpoint(payload: dict) -> JSONResponse:
    """Validate a GIVEN placement set (manual-editor preview/save pipeline);
    no model is built and no solve happens (E3 independence preserved)."""
    from .cli import run_validate
    from .contract import ContractError

    try:
        result = run_validate(payload)
    except ContractError as exc:
        return JSONResponse(
            status_code=422,
            content={
                "passed": False,
                "errors": [{"code": "CONTRACT_ERROR", "message": str(exc), "entityIds": []}],
                "warnings": [],
            },
        )
    except Exception:  # noqa: BLE001 — keep traceback in server logs only
        logger.exception("Unexpected solver validation failure")
        return JSONResponse(
            status_code=500,
            content={
                "passed": False,
                "errors": [{"code": "INTERNAL_ERROR", "message": "Internal validation error; check service logs.", "entityIds": []}],
                "warnings": [],
            },
        )
    return JSONResponse(content=result)


@app.post("/solve")
def solve_endpoint(payload: dict) -> JSONResponse:
    try:
        req = parse_request(payload)
    except ContractError as exc:
        return JSONResponse(
            status_code=422,
            content={
                "status": "ERROR",
                "placements": [],
                "validation": {"passed": False, "errors": [{"code": "CONTRACT_ERROR", "message": str(exc), "entityIds": []}], "warnings": []},
                "objective": None,
                "explanation": None,
                "datasetWarnings": [],
                "meta": {"ortoolsVersion": ortools.__version__, "statusDetail": "CONTRACT_ERROR"},
            },
        )
    try:
        result = solve(req.dataset, req.options)
    except Exception:  # noqa: BLE001 — keep traceback in server logs only
        logger.exception("Unexpected solver execution failure")
        return JSONResponse(
            status_code=500,
            content={
                "status": "ERROR",
                "placements": [],
                "validation": {"passed": False, "errors": [{"code": "INTERNAL_ERROR", "message": "Internal solver error; check service logs.", "entityIds": []}], "warnings": []},
                "objective": None,
                "explanation": None,
                "datasetWarnings": [],
                "meta": {"ortoolsVersion": ortools.__version__, "statusDetail": "INTERNAL_ERROR"},
            },
        )
    return JSONResponse(content=result)


def main() -> None:
    import uvicorn

    parser = argparse.ArgumentParser(description="AXIOM CP-SAT solver service")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8001)
    args = parser.parse_args()
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
