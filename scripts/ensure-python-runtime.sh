#!/bin/bash
# AXIOM — Python runtime self-heal (2026-11-28 release-blocking incident fix).
#
# WHY: the sandbox platform restores the project archive on every boot and
# EXCLUDES .venv (verified: `tar tf /home/sync/repo.tar | grep -c '^\.venv/'`
# → 0). The Wave 3 delivery had a working .venv on disk, but the first
# sandbox recycle after delivery left the app with NO Python interpreter
# carrying OR-Tools/reportlab — every solve returned 503 SOLVER_UNAVAILABLE
# and every PDF export 503 EXPORT_UNAVAILABLE.
#
# WHAT: idempotently ensure .venv/bin/python can import the packages the
# Python service boundaries need (probed) and the test suite needs (installed
# but not probed — the app must boot even if a test-only wheel is missing):
#   solver (CP-SAT subprocess):  ortools
#   solver.service (FastAPI):    fastapi, uvicorn
#   solver.export_pdf:          reportlab, arabic_reshaper, bidi (python-bidi)
#   QR decode verification:      pillow, zxingcpp
# It is invoked (backgrounded) by the `dev` script in package.json, which
# the platform runs on every boot — so the runtime survives recycles.
# Output goes to pyruntime.log next to this script's project root.
#
# Failure behavior: the app NEVER crashes because of this script. If the
# venv cannot be provisioned, solver/PDF routes keep returning their honest
# 503 errors and pyruntime.log explains why.

set -uo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$PROJECT_DIR"

LOG="$PROJECT_DIR/pyruntime.log"
PROBE_PACKAGES="import ortools, reportlab, arabic_reshaper, bidi"
# Full package set: app runtime (first four) + solver HTTP service + test deps.
PY_PACKAGES="ortools reportlab arabic-reshaper python-bidi fastapi uvicorn pillow zxing-cpp"

log() {
  echo "[$(date -u +%FT%TZ)] $*" >>"$LOG"
}

probe() {
  if [ ! -x ".venv/bin/python" ]; then return 1; fi
  ".venv/bin/python" -c "$PROBE_PACKAGES" >/dev/null 2>&1
}

# Fast path: runtime already healthy (e.g. warm boot).
if probe; then
  log "python runtime OK (.venv already provides ortools/reportlab/arabic_reshaper/bidi)"
  exit 0
fi

log "python runtime MISSING (.venv absent or incomplete) — provisioning"

ATTEMPTS="${AXIOM_PYTHON_RUNTIME_ATTEMPTS:-10}"
for i in $(seq 1 "$ATTEMPTS"); do
  # uv first (present in the platform image); fall back to plain venv+pip.
  if command -v uv >/dev/null 2>&1; then
    log "attempt $i/$ATTEMPTS: uv venv + uv pip install"
    rm -rf .venv
    if uv venv --quiet .venv >>"$LOG" 2>&1 \
       && uv pip install --quiet --python .venv/bin/python \
            $PY_PACKAGES >>"$LOG" 2>&1; then
      :
    else
      log "attempt $i/$ATTEMPTS: uv provisioning failed (see lines above)"
    fi
  else
    log "attempt $i/$ATTEMPTS: python3 -m venv + pip"
    rm -rf .venv
    if python3 -m venv .venv >>"$LOG" 2>&1 \
       && .venv/bin/pip install --quiet \
            $PY_PACKAGES >>"$LOG" 2>&1; then
      :
    else
      log "attempt $i/$ATTEMPTS: pip provisioning failed (see lines above)"
    fi
  fi

  if probe; then
    log "python runtime provisioned OK on attempt $i"
    exit 0
  fi

  log "attempt $i/$ATTEMPTS: probe still failing; retrying in 30s (network may still be warming up at boot)"
  sleep 30
done

log "ERROR: python runtime could NOT be provisioned after $ATTEMPTS attempts — solver and PDF export will return 503 until this is fixed"
exit 1
