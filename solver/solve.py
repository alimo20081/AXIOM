"""AXIOM — solve orchestration (Phase E2/E3/E5).

Lexicographic optimization (ADR-011, documented strategy):
  L0  hard feasibility — an INFEASIBLE model is never softened; it gets an
      explanation (explain.py). Soft constraints are penalties and can never
      cause infeasibility.
  L1  fairness — minimize M, the worst NORMALIZED per-teacher preference
      penalty, in EXACT integer arithmetic on the common scale
      SCALE = lcm(teacher weekly-period counts) with coefficients
      c_t = SCALE // n_t (mathematically sound; the Phase B experiment
      corrected the inexact 1000//n scaling).
  L2  total penalty — minimize the weighted sum of ALL soft penalties
      subject to M == M* (L1's optimum).

Every phase's solver status is inspected BEFORE any value is read; every
solved run passes the INDEPENDENT validator before placements are returned
(a solver that "succeeds" with an invalid timetable yields status ERROR,
never success).

Recorded per run: OR-Tools version, workers, seed, time limit, wall times,
phase statuses, objective values (M*, SCALE, total, per-component
breakdown), and the validator verdict.
"""

from __future__ import annotations

import time

import ortools
from ortools.sat.python import cp_model

from . import validator
from .contract import Dataset, Options, Placement
from .contract import validate_option_hints
from .diagnostics import run_diagnostics
from .explain import explain_infeasibility
from .model import SchedulingModel

# CP-SAT integer safety ceiling (audit D4): every objective coefficient and
# variable bound must stay comfortably below 2^63. The fairness scale guard
# uses this to decide when exact lcm-scaled L1 is safe.
INT64_SAFE = 2**62
# Upper bound on one teacher's total preference penalty:
# max preference weight (contract-capped at 100) x max teacher weekly load
# (<= 60 weekly-period cap per assignment is NOT the load bound; the load
# itself is bounded by the school week capacity, but stay defensive).
PREF_UB_PER_TEACHER = 100 * 400


def l1_scale_is_safe(scale: int) -> bool:
    """Exact lcm-scaled L1 is safe only when scale x worst-case-per-teacher
    penalty stays below the CP-SAT int64-safe ceiling (audit D4)."""
    return scale * PREF_UB_PER_TEACHER < INT64_SAFE


def _diagnostics_explanation(errors) -> dict:
    return {
        "kind": "DATASET_ERRORS",
        "sufficientCore": [],
        "elements": [
            {
                "id": e.code,
                "type": "DATASET_ERROR",
                "kind": "DATASET_ERROR",
                "messageEn": e.message,
                "messageAr": None,
                "entityIds": e.entity_ids,
            }
            for e in errors
        ],
        "summaryEn": (
            "Scheduling is impossible because the school's configuration is "
            "inconsistent (fix these first): "
            + "; ".join(e.message for e in errors)
        ),
        "summaryAr": None,
        "note": "Configuration errors — no solver run was attempted.",
    }


def _make_int(model, name: str, expr, ub: int = 10**9):
    v = model.NewIntVar(0, ub, name)
    model.Add(v == expr)
    return v


def _pref_penalty_by_component(sm: "SchedulingModel", solver) -> dict:
    """Per-component penalty breakdown of the LAST solved solution (audit D5;
    the solve.py docstring always promised this)."""
    out: dict[str, int] = {}
    for key, expr in sm.penalty_components.items():
        try:
            out[key] = int(solver.value(expr))
        except Exception:
            out[key] = None
    for tid, var in sm.pref_vars.items():
        out[f"pref:{tid}"] = int(solver.value(var)) if var is not None else None
    return out


def _component_values(sm: "SchedulingModel", solver) -> dict:
    """Per-component penalty breakdown of the last solved solution (audit D5)."""
    out: dict = {}
    for key, expr in sm.penalty_components.items():
        try:
            out[key] = int(solver.value(expr))
        except Exception:
            out[key] = None
    return out


def _extract_placements(sm: "SchedulingModel", solver) -> list[Placement]:
    placements: list[Placement] = []
    for slot in sm.slots:
        for key, var in slot.vars.items():
            if solver.value(var):
                day, period, length, room_id = sm._parse_key(key)
                placements.append(
                    Placement(
                        assignmentId=slot.assignment_id,
                        dayIndex=day,
                        periodIndex=period,
                        length=length,
                        roomId=room_id,
                    )
                )
                break
    placements.sort(key=lambda p: (p.assignmentId, p.dayIndex, p.periodIndex))
    return placements


def _feasible_fallback_result(
    ds: Dataset,
    options: Options,
    t0: float,
    placements: list[Placement],
    phase_statuses: dict[str, str],
    warnings,
    limits: dict,
    hinted: int,
) -> dict:
    """Return a validated feasibility incumbent when optimization times out."""
    report = validator.validate(ds, placements)
    if not report.passed:
        return _unknown_result(
            phase_statuses, options, t0,
            "FEASIBLE_INCUMBENT_FAILED_VALIDATION", warnings, limits,
        )

    phase_statuses["optimization"] = "STOPPED_AFTER_FEASIBLE_SCHEDULE"
    objective = {
        "fairnessM": None,
        "fairnessScale": None,
        "totalPenalty": None,
        "phaseStatuses": phase_statuses,
        "prefPenaltyByTeacher": None,
        "penaltyComponents": None,
    }
    return {
        "status": "FEASIBLE",
        "placements": [p.to_json() for p in placements],
        "validation": report.to_json(),
        "objective": objective,
        "explanation": None,
        "datasetWarnings": [w.to_json() for w in warnings],
        "meta": _meta(options, t0, "FEASIBLE_INCUMBENT", phase_statuses, hinted, limits),
    }


def solve(ds: Dataset, options: Options) -> dict:
    t0 = time.perf_counter()

    # ── L0 pre-checks: dataset diagnostics (defense in depth) ──────────────
    errors, warnings = run_diagnostics(ds)
    if errors:
        return {
            "status": "ERROR",
            "placements": [],
            "validation": {
                "passed": False,
                "errors": [{"code": "DATASET_ERRORS", "message": e.message, "entityIds": e.entity_ids} for e in errors],
                "warnings": [],
            },
            "objective": None,
            "explanation": _diagnostics_explanation(errors),
            "datasetWarnings": [w.to_json() for w in warnings],
            "meta": _meta(options, t0, "DATASET_ERRORS", {}),
        }

    # ── build the real model ───────────────────────────────────────────────
    try:
        sm = SchedulingModel(ds, options).build(include_objectives=False)
    except Exception as exc:  # BuildError and any construction-time conflict
        return {
            "status": "ERROR",
            "placements": [],
            "validation": {
                "passed": False,
                "errors": [{"code": "MODEL_BUILD_ERROR", "message": str(exc), "entityIds": []}],
                "warnings": [],
            },
            "objective": None,
            "explanation": {
                "kind": "MODEL_BUILD_ERROR",
                "sufficientCore": [],
                "elements": [],
                "summaryEn": f"The scheduling model could not be built: {exc}",
                "summaryAr": None,
                "note": "A hard configuration conflict was found while constructing the model.",
            },
            "datasetWarnings": [w.to_json() for w in warnings],
            "meta": _meta(options, t0, "MODEL_BUILD_ERROR", {}),
        }

    # warm-start hints (may be ignored by the solver). Hint references are
    # validated against the dataset (audit §5) and bad entries are DROPPED
    # with a recorded diagnostic — never silently honored as valid hints.
    hint_issues = validate_option_hints(options, ds)
    valid_hints = options.hints
    if hint_issues:
        bad_assignments = {
            issue.split("unknown assignment ")[1].split(" ")[0]
            for issue in hint_issues
            if "unknown assignment" in issue
        }
        valid_hints = [h for h in options.hints if h.assignmentId not in bad_assignments]
    hinted = 0
    for h in valid_hints:
        slots = sm.slots_by_assignment.get(h.assignmentId, [])
        for slot in slots:
            if slot.pinned is not None:
                continue
            key = f"{h.dayIndex}|{h.periodIndex}|{h.length}|{h.roomId if h.roomId is not None else '-'}"
            var = slot.vars.get(key)
            if var is not None:
                sm.model.AddHint(var, 1)
                hinted += 1
                break  # one hint per hint row (session index is a symmetry)

    # ── feasibility-first warm start ────────────────────────────────────────
    # Optimizing a large timetable before CP-SAT has any incumbent can consume
    # the entire request budget and return UNKNOWN. First ask CP-SAT for one
    # feasible schedule without an objective, then feed that complete schedule
    # back as a hint to the lexicographic optimization phases.
    budget = options.maxTimeSeconds
    feasibility_limit = min(60.0, max(0.1, budget * 0.8))
    phase_statuses: dict[str, str] = {}
    limits = {"feasibility_limit_s": feasibility_limit}

    feasibility_solver = cp_model.CpSolver()
    feasibility_solver.parameters.num_search_workers = options.workers
    feasibility_solver.parameters.random_seed = options.seed
    feasibility_solver.parameters.max_time_in_seconds = feasibility_limit
    feasibility_solver.parameters.stop_after_first_solution = True
    feasibility_status = feasibility_solver.solve(sm.model)
    phase_statuses["feasibility"] = feasibility_solver.StatusName(feasibility_status)

    if feasibility_status == cp_model.INFEASIBLE:
        return _infeasible_result(ds, options, t0, phase_statuses, warnings, limits)

    # The first-solution phase intentionally used only hard scheduling
    # constraints. Add soft-penalty auxiliaries now, after feasibility has
    # been established (or the feasibility slice has expired).
    sm.build_objectives()

    feasibility_placements: list[Placement] | None = None
    if feasibility_status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        feasibility_placements = _extract_placements(sm, feasibility_solver)
        # Replace partial user hints with the complete feasible assignment.
        # The user hints were already considered by the feasibility solve.
        sm.model.ClearHints()
        for slot in sm.slots:
            for var in slot.vars.values():
                sm.model.AddHint(var, int(feasibility_solver.value(var)))
            if slot.empty_var is not None:
                sm.model.AddHint(slot.empty_var, int(feasibility_solver.value(slot.empty_var)))

    # ── objective wiring ────────────────────────────────────────────────────
    fairness = sm.fairness_terms()
    total = _make_int(sm.model, "total_penalty", sm.total_penalty_expr())
    remaining_budget = max(0.1, budget - (time.perf_counter() - t0))

    m_star = None
    m_var = None
    scale = None

    # adaptive time budget: L1 (fairness) gets at most half the remaining
    # budget; L2 receives what is left. Feasible incumbents remain reportable.
    l1_limit = min(30.0, remaining_budget / 2.0)

    solver = cp_model.CpSolver()
    solver.parameters.num_search_workers = options.workers
    solver.parameters.random_seed = options.seed
    solver.parameters.max_time_in_seconds = l1_limit
    limits["L1_limit_s"] = l1_limit

    if fairness is not None:
        parts, scale = fairness
        # ── audit D4: exact-lcm scale overflow guard ─────────────────────
        # M lives on the lcm scale: M = max_t(pref_t * SCALE // n_t); the
        # worst-case M bound is SCALE x max-pref-bound. If that product would
        # exceed the CP-SAT int64-safe ceiling, EXACT scaled L1 is impossible
        # without overflow — skip L1, record the reason honestly, and solve
        # with L2 only (timetable validity is unaffected; fairness
        # optimization is best-effort by design and recorded as such).
        m_ub = scale * PREF_UB_PER_TEACHER
        if not l1_scale_is_safe(scale):
            phase_statuses["L1_fairness"] = (
                f"SKIPPED_SCALE_OVERFLOW (exact lcm scale {scale} x max-pref "
                f"{PREF_UB_PER_TEACHER} would exceed the int64-safe ceiling; "
                f"solved with L2 only)"
            )
            sm.model.Minimize(total)
            l2_limit = max(0.1, budget - (time.perf_counter() - t0))
            limits["L2_limit_s"] = l2_limit
            solver.parameters.max_time_in_seconds = l2_limit
            status2 = solver.solve(sm.model)
            phase_statuses["L2_total"] = solver.StatusName(status2)
            if status2 == cp_model.INFEASIBLE:
                if feasibility_placements is not None:
                    return _feasible_fallback_result(ds, options, t0, feasibility_placements, phase_statuses, warnings, limits, hinted)
                return _infeasible_result(ds, options, t0, phase_statuses, warnings, limits)
            if status2 not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
                if feasibility_placements is not None:
                    return _feasible_fallback_result(ds, options, t0, feasibility_placements, phase_statuses, warnings, limits, hinted)
                return _unknown_result(phase_statuses, options, t0, solver.StatusName(status2), warnings, limits)
        else:
            # per-teacher normalized penalties: pref_t * (SCALE // n_t), all EXACT
            m_var = sm.model.NewIntVar(0, m_ub, "fairness_M")
            for tid, expr in parts:
                n_t = sm.teacher_weekly_periods[tid]
                coeff = scale // n_t
                pref_var = _make_int(sm.model, f"pref_{tid}", expr)
                sm.pref_vars[tid] = pref_var
                sm.model.Add(m_var >= coeff * pref_var)
            # ── L1: minimize M ─────────────────────────────────────────────
            sm.model.Minimize(m_var)
            t1 = time.perf_counter()
            status1 = solver.solve(sm.model)
            phase_statuses["L1_fairness"] = solver.StatusName(status1)
            if status1 == cp_model.INFEASIBLE:
                if feasibility_placements is not None:
                    return _feasible_fallback_result(ds, options, t0, feasibility_placements, phase_statuses, warnings, limits, hinted)
                return _infeasible_result(ds, options, t0, phase_statuses, warnings, limits)
            if status1 == cp_model.UNKNOWN:
                # L1 could not even find a feasible solution in its slice (the
                # max-objective propagates weakly on large instances). Never lose
                # the run: proceed to L2 (total penalty) directly and record
                # honestly that NO fairness bound was established.
                phase_statuses["L1_fairness"] = (
                    "UNKNOWN (no fairness bound established; solved with L2 only)"
                )
                m_star = None
            else:
                m_star = solver.value(m_var)
            # ── L2: fix M == M*, minimize total ────────────────────────────
            if m_star is not None:
                sm.model.Add(m_var == m_star)
            sm.model.Minimize(total)
            elapsed = time.perf_counter() - t0
            l2_limit = max(0.1, budget - elapsed)
            limits["L2_limit_s"] = l2_limit
            solver.parameters.max_time_in_seconds = l2_limit
            t2 = time.perf_counter()
            status2 = solver.solve(sm.model)
            phase_statuses["L2_total"] = solver.StatusName(status2)
            if status2 not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
                if m_star is None:
                    if feasibility_placements is not None:
                        return _feasible_fallback_result(ds, options, t0, feasibility_placements, phase_statuses, warnings, limits, hinted)
                    return _unknown_result(phase_statuses, options, t0, solver.StatusName(status2), warnings, limits)
                # L1's solution was feasible; keep it (record the anomaly honestly)
                phase_statuses["L2_total"] = f"{solver.StatusName(status2)} (kept L1 solution)"
                # re-solve L1 (the model was mutated with Minimize(total))
                sm.model.ClearObjective()
                sm.model.Minimize(m_var)
                solver.parameters.max_time_in_seconds = max(0.1, budget - (time.perf_counter() - t0))
                status1b = solver.solve(sm.model)
                phase_statuses["L1_fairness_retry"] = solver.StatusName(status1b)
                if status1b not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
                    if feasibility_placements is not None:
                        return _feasible_fallback_result(ds, options, t0, feasibility_placements, phase_statuses, warnings, limits, hinted)
                    return _unknown_result(phase_statuses, options, t0, "L1_RETRY_FAILED", warnings, limits)
    else:
        sm.model.Minimize(total)
        l2_limit = max(0.1, budget - (time.perf_counter() - t0))
        limits["L2_limit_s"] = l2_limit
        solver.parameters.max_time_in_seconds = l2_limit
        status2 = solver.solve(sm.model)
        phase_statuses["L2_total"] = solver.StatusName(status2)
        if status2 == cp_model.INFEASIBLE:
            if feasibility_placements is not None:
                return _feasible_fallback_result(ds, options, t0, feasibility_placements, phase_statuses, warnings, limits, hinted)
            return _infeasible_result(ds, options, t0, phase_statuses, warnings, limits)
        if status2 not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            if feasibility_placements is not None:
                return _feasible_fallback_result(ds, options, t0, feasibility_placements, phase_statuses, warnings, limits, hinted)
            return _unknown_result(phase_statuses, options, t0, solver.StatusName(status2), warnings, limits)

    if hint_issues:
        phase_statuses["hint_validation"] = "; ".join(hint_issues)

    # ── extract placements ─────────────────────────────────────────────────
    placements = _extract_placements(sm, solver)

    # ── E3 gate: independent validation BEFORE reporting success ──────────
    report = validator.validate(ds, placements)
    total_value = solver.value(total) if total is not None else 0

    objective = {
        "fairnessM": m_star,
        "fairnessScale": scale,
        "totalPenalty": total_value,
        "phaseStatuses": phase_statuses,
        "prefPenaltyByTeacher": (
            {t: solver.value(v) for t, v in sm.pref_vars.items()} or None
        ),
        # audit D5: the per-component breakdown the docstring always promised
        "penaltyComponents": _component_values(sm, solver),
    }

    if not report.passed:
        return {
            "status": "ERROR",
            "placements": [p.to_json() for p in placements],
            "validation": report.to_json(),
            "objective": objective,
            "explanation": {
                "kind": "VALIDATION_FAILED",
                "sufficientCore": [],
                "elements": [],
                "summaryEn": (
                    "The solver returned a solution that FAILED independent "
                    "validation — this is a bug, not a timetable. The violations: "
                    + "; ".join(v.message for v in report.errors[:10])
                ),
                "summaryAr": None,
                "note": "Refused to report an unvalidated solution.",
            },
            "datasetWarnings": [w.to_json() for w in warnings],
            "meta": _meta(options, t0, "VALIDATION_FAILED", phase_statuses, hinted, limits),
        }

    return {
        "status": "OPTIMAL" if all(
            s.startswith("OPTIMAL") for s in phase_statuses.values()
        ) else "FEASIBLE",
        "placements": [p.to_json() for p in placements],
        "validation": report.to_json(),
        "objective": objective,
        "explanation": None,
        "datasetWarnings": [w.to_json() for w in warnings],
        "meta": _meta(options, t0, "SOLVED", phase_statuses, hinted, limits),
    }


def _infeasible_result(ds, options, t0, phase_statuses, warnings, limits=None) -> dict:
    explanation = explain_infeasibility(ds, options)
    if explanation is None:
        explanation = {
            "kind": "INFEASIBLE_UNEXPLAINED",
            "sufficientCore": [],
            "elements": [],
            "summaryEn": (
                "A valid timetable is impossible with the current configuration, "
                "and the explanation model did not return a conflict set within "
                "its time limit. Soft preferences never cause infeasibility."
            ),
            "summaryAr": None,
            "note": "Explanation unavailable (solver time limit).",
        }
    return {
        "status": "INFEASIBLE",
        "placements": [],
        "validation": {"passed": False, "errors": [], "warnings": []},
        "objective": None,
        "explanation": explanation,
        "datasetWarnings": [w.to_json() for w in warnings],
        "meta": _meta(options, t0, "INFEASIBLE", phase_statuses, limits=limits),
    }


def _unknown_result(phase_statuses, options, t0, status_name, warnings, limits=None) -> dict:
    return {
        "status": "UNKNOWN",
        "placements": [],
        "validation": {"passed": False, "errors": [], "warnings": []},
        "objective": None,
        "explanation": {
            "kind": "UNKNOWN",
            "sufficientCore": [],
            "elements": [],
            "summaryEn": (
                f"The solver hit its time limit without proving a solution "
                f"(last status {status_name}). No timetable is reported."
            ),
            "summaryAr": None,
            "note": "Increase the time limit or simplify the configuration.",
        },
        "datasetWarnings": [w.to_json() for w in warnings],
        "meta": _meta(options, t0, status_name, phase_statuses),
    }


def _meta(options: Options, t0: float, detail: str, phase_statuses: dict, hinted: int = 0, limits: dict | None = None) -> dict:
    return {
        "ortoolsVersion": ortools.__version__,
        "workers": options.workers,
        "seed": options.seed,
        "maxTimeSeconds": options.maxTimeSeconds,
        "phaseLimits": limits or {},
        "wallTimeMs": int((time.perf_counter() - t0) * 1000),
        "statusDetail": detail,
        "phaseStatuses": phase_statuses,
        "hintsAdded": hinted,
    }
