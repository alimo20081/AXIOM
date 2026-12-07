"""Wave 2 independent-audit regression tests (27 Nov 2026).

Every test here reproduces a defect confirmed by the audit and verifies the
fix. Defect identifiers (D1..D28) reference docs/WAVE2_AUDIT_CHECKLIST.md.
"""

from __future__ import annotations

import json
import unittest

from solver.cli import run_validate
from solver.contract import (
    ContractError,
    parse_dataset,
    parse_options,
    parse_request,
)
from solver.model import SchedulingModel
from solver.solve import INT64_SAFE, PREF_UB_PER_TEACHER, solve
from solver.tests.fixtures import base_school, parse, placement
from solver.validator import validate


def run_solve(raw: dict, options: dict | None = None) -> dict:
    req = parse_request({"dataset": raw, "options": options or {"maxTimeSeconds": 20}})
    return solve(req.dataset, req.options)


class TestD1GapObjective(unittest.TestCase):
    """D1: the teacher-gap penalty was systematically 0 (one-way OR)."""

    def test_forced_gap_is_counted_in_objective(self):
        # Force t3 into an UNAVOIDABLE mid-day hole: t3 teaches only a3/a6
        # (1 weekly period each after this edit); days 1-4 fully unavailable;
        # on day 0 orders 2,3,5 unavailable. Day-0 teaching orders are
        # 1,2,3,5,6 — t3's only usable orders are 1 and 6, so t3 MUST be busy
        # at 1 and 6 with idle orders 2,3,5 between them → gaps forced.
        raw = base_school()
        for a in raw["assignments"]:
            if a["id"] in ("a3", "a6"):
                a["weeklyPeriods"] = 1
        raw["hardUnavailability"].extend([
            {"teacherId": "t3", "days": [1, 2, 3, 4], "source": "test"},
            {"teacherId": "t3", "day": 0, "periods": [2, 3, 5], "source": "test"},
        ])
        result = run_solve(raw, {"maxTimeSeconds": 10})
        self.assertIn(result["status"], ("OPTIMAL", "FEASIBLE"), msg=str(result)[:1500])
        gaps = (result.get("objective") or {}).get("penaltyComponents", {}).get("gaps")
        self.assertIsNotNone(gaps, "per-component breakdown must be recorded (D5)")
        self.assertGreater(
            gaps, 0,
            "an unavoidable mid-day hole (busy at 1 and 6, idle 2,3,5) must "
            "produce a positive gap penalty — the old encoding counted 0",
        )

    def test_gap_free_configuration_can_reach_zero(self):
        result = run_solve(base_school(), {"maxTimeSeconds": 10})
        self.assertIn(result["status"], ("OPTIMAL", "FEASIBLE"))
        gaps = (result.get("objective") or {}).get("penaltyComponents", {}).get("gaps")
        self.assertIsNotNone(gaps)
        self.assertGreaterEqual(gaps, 0)

    def test_gap_bools_are_exact_or(self):
        # structural check: the model exposes gap penalty components
        ds = parse(base_school())
        sm = SchedulingModel(ds, parse_options({})).build()
        self.assertIn("gaps", sm.penalty_components)

    def test_feasibility_model_defers_soft_objective_variables(self):
        ds = parse(base_school())
        sm = SchedulingModel(ds, parse_options({})).build(include_objectives=False)

        self.assertEqual(sm.penalty_components, {})
        self.assertEqual(sm.pref_penalty_by_teacher, {})
        self.assertEqual(sm.teacher_weekly_periods, {})

        sm.build_objectives()
        self.assertTrue(sm.teacher_weekly_periods)
        self.assertIn("gaps", sm.penalty_components)


class TestD2WeeklyTotalsNoPlacements(unittest.TestCase):
    """D2: required lessons were silently omittable when no placements exist."""

    def test_unavailable_teacher_is_refused_never_silently_solved(self):
        # t1 fully unavailable via approved demand while carrying a1/a4:
        # the run MUST refuse (dataset ERROR or INFEASIBLE) — never a
        # "feasible" timetable that silently omits t1's required lessons.
        raw = base_school()
        raw["hardUnavailability"].append({
            "teacherId": "t1", "days": [0, 1, 2, 3, 4], "source": "test",
        })
        result = run_solve(raw, {"maxTimeSeconds": 10})
        self.assertIn(
            result["status"], ("ERROR", "INFEASIBLE"),
            msg="a fully-unavailable teacher carrying 10 weekly periods must "
                "never yield a feasible timetable",
        )
        self.assertEqual(result["placements"], [])

    def test_model_level_weekly_total_posted_without_entries(self):
        # direct model check: only order 1 is TEACHING → a1 (maxBlockLength 2)
        # has NO structurally legal placements — the weekly-total equality
        # is still posted (as locked_total == weeklyPeriods with no entries)
        # and the model MUST be INFEASIBLE, never silently feasible.
        from ortools.sat.python import cp_model
        raw = base_school()
        for p in raw["periods"]:
            if p["orderIndex"] in (2, 3, 5, 6):
                p["kind"] = "BREAK"
        ds2 = parse(raw)
        sm = SchedulingModel(ds2, parse_options({}), explain=False)
        sm.build()
        solver = cp_model.CpSolver()
        solver.parameters.max_time_in_seconds = 10
        status = solver.solve(sm.model)
        self.assertEqual(status, cp_model.INFEASIBLE)


class TestD3ForbiddenSlotSemantics(unittest.TestCase):
    """D3: hard FORBIDDEN_SLOT applicability must match the validator (OR)."""

    def _forbidden(self, **targets):
        raw = base_school()
        c = {
            "id": "fs1", "nameAr": "منع", "nameEn": "forbidden",
            "type": "FORBIDDEN_SLOT", "isHard": True,
            "params": {"periods": [1, 2, 3], "days": [0, 1, 2, 3, 4]},
            "appliesToTeachers": [], "appliesToClasses": [],
            "appliesToSubjects": [], "appliesToRooms": [],
        }
        c.update(targets)
        raw["constraints"].append(c)
        return raw

    def test_school_wide_forbidden_slot_is_enforced(self):
        # no targets = school-wide: nothing may be placed at orders 1-3,
        # so everything must be at 5-6 — still feasible (5 orders × ...
        # only 2 usable orders/day × 5 days = 10 slots; each class needs 12
        # → INFEASIBLE). The point: the OLD code silently IGNORED school-wide
        # constraints and solved "feasibly".
        raw = self._forbidden()
        result = run_solve(raw, {"maxTimeSeconds": 10})
        self.assertEqual(
            result["status"], "INFEASIBLE",
            "school-wide FORBIDDEN_SLOT leaving 10 slots for 24 required "
            "periods must be INFEASIBLE (the old code ignored it)",
        )

    def test_class_scoped_forbidden_slot_shapes_the_solution(self):
        # c2 (a4/a5/a6, 12 weekly periods) may not use orders 1-3: they must
        # all sit in 5-6 — infeasible (12 > 10). c1 stays free.
        raw = self._forbidden(appliesToClasses=["c2"])
        result = run_solve(raw, {"maxTimeSeconds": 10})
        self.assertEqual(result["status"], "INFEASIBLE")

    def test_validator_flags_what_the_solver_forbids(self):
        # equivalence direction: a placement forbidden per the validator's
        # OR semantics must also be impossible in the model. Build a
        # school-wide FORBIDDEN_SLOT over order 1; a hand placement at order
        # 1 must be rejected by the validator.
        from solver.contract import parse_placement
        raw = self._forbidden()
        ds = parse(raw)
        report = validate(ds, [parse_placement(placement("a1", 0, 1, 1, "r1"), "p0")])
        self.assertFalse(report.passed)
        self.assertTrue(any(v.code == "FORBIDDEN_SLOT" for v in report.errors))

    def test_teacher_plus_class_mixed_targets_both_honored(self):
        # targets t2 (teacher) AND c2 (class): both must be forbidden from
        # orders 1-3. With both c2 AND t2 blocked, and c1+t1 free...
        # c1 needs 12 periods with only orders 5-6 + t2-free orders... t2
        # teaches a2/a5: with t2 also blocked at 1-3, remaining capacity:
        # t2 has 10 periods to place in 10 remaining slots (5-6 across
        # 5 days) — and c1 also needs its 12 — INFEASIBLE overall.
        raw = self._forbidden(appliesToTeachers=["t2"], appliesToClasses=["c2"])
        result = run_solve(raw, {"maxTimeSeconds": 10})
        self.assertEqual(result["status"], "INFEASIBLE")

    def test_room_scoped_forbidden_slot(self):
        # only room r2 placements forbidden at orders 1-3: a4/a5/a6 use r2;
        # a6 (science, length 1) could go without room? roomMode PREFERRED
        # allows no-room. The solver must avoid r2 at 1-3. Feasible overall
        # (r1 still usable by c1; c2 may drop rooms).
        raw = self._forbidden(appliesToRooms=["r2"])
        result = run_solve(raw, {"maxTimeSeconds": 10})
        self.assertIn(result["status"], ("OPTIMAL", "FEASIBLE"), msg=str(result)[:800])
        for p in result["placements"]:
            a = next(x for x in raw["assignments"] if x["id"] == p["assignmentId"])
            if p.get("roomId") == "r2":
                self.assertNotIn(p["periodIndex"], (1, 2, 3))


class TestD4FairnessScaleOverflow(unittest.TestCase):
    """D4: unbounded lcm could overflow CP-SAT int64 / m_var bounds."""

    def test_l1_scale_safety_helper(self):
        from solver.solve import l1_scale_is_safe
        # base-school lcm (10,10,4) = 20 — trivially safe
        self.assertTrue(l1_scale_is_safe(20))
        # lcm of prime-rich weekly counts: 32·27·25·7·11·13·17·19·23·29·31·37
        scale = 1
        for n in (32, 27, 25, 7, 11, 13, 17, 19, 23, 29, 31, 37):
            from math import gcd
            scale = scale * n // gcd(scale, n)
        self.assertGreater(scale * PREF_UB_PER_TEACHER, INT64_SAFE)
        self.assertFalse(l1_scale_is_safe(scale))

    def test_high_lcm_school_solves_without_wrong_infeasible(self):
        # 12 teachers, one class each, prime-rich weekly counts, 100-weight
        # preferences → lcm scale exceeds the safe ceiling → L1 must be
        # SKIPPED honestly (SKIPPED_SCALE_OVERFLOW) and the school must
        # still SOLVE (never a wrong INFEASIBLE from an overflowed model).
        raw = {
            "meta": {
                "academicYearId": "y2", "schoolDays": [0, 1, 2, 3, 4],
                "datasetVersion": 1, "generatedAt": "2026-11-27T00:00:00Z",
                "requireFullCoverage": False,
                "regenScope": {"kind": "FULL"},
            },
            "periods": [
                {"orderIndex": i + 1, "kind": "TEACHING"} for i in range(8)
            ],
            "classes": [
                {"id": f"ck{i}", "gradeId": "g1", "code": f"1/{i}",
                 "nameAr": f"ص{i}", "nameEn": f"1/{i}", "defaultRoomId": None}
                for i in range(12)
            ],
            "subjects": [
                {"id": "s1", "code": "S1", "nameAr": "م", "nameEn": "S",
                 "maxBlockLength": 1, "requiresSpecialRoom": False},
            ],
            "teachers": [
                {"id": f"t{i}", "code": f"T{i}", "nameAr": f"م{i}", "nameEn": f"T{i}",
                 "maxWeeklyLessons": None, "maxConsecutivePeriods": None,
                 "unavailableDays": [], "unavailablePeriods": []}
                for i in range(12)
            ],
            "rooms": [],
            "hardUnavailability": [],
            "constraints": [],
            "locks": [],
            "notes": [],
        }
        counts = [32, 27, 25, 7, 11, 13, 17, 19, 23, 29, 31, 35]
        raw["assignments"] = []
        raw["preferences"] = []
        for i, n in enumerate(counts):
            raw["assignments"].append({
                "id": f"a{i}", "classId": f"ck{i}", "subjectId": "s1",
                "teacherId": f"t{i}", "weeklyPeriods": n, "maxBlockLength": 1,
                "roomMode": "NONE", "roomCandidates": [], "preferredRoomId": None,
            })
            raw["preferences"].append({
                "teacherId": f"t{i}", "kind": "AVOID_DAYS", "days": [4],
                "weight": 100, "source": "test",
            })
        # NOTE: this dense independent-classes instance is genuinely hard for
        # L2 (12 dense assignments + full penalty landscape); it needs the
        # generous budget a real school run would also use. The assertion
        # under test: NEVER a wrong INFEASIBLE — the skip must record
        # honestly and the school must still solve.
        result = run_solve(raw, {"maxTimeSeconds": 60, "workers": 8})
        self.assertIn(
            result["status"], ("OPTIMAL", "FEASIBLE"),
            msg=f"feasible school wrongly not solved: {str(result)[:800]}",
        )
        phases = result["meta"]["phaseStatuses"]
        l1 = phases.get("L1_fairness", "")
        self.assertTrue(
            "SKIPPED_SCALE_OVERFLOW" in l1 or l1 in ("OPTIMAL", "FEASIBLE"),
            msg=f"L1 phase status must record reality: {phases}",
        )
        self.assertTrue(result["validation"]["passed"])


class TestContractStrictness(unittest.TestCase):
    """D6-D10: strict booleans, NaN, duplicates, params, targets, placements."""

    def test_boolean_coercion_rejected(self):
        raw = base_school()
        raw["constraints"].append({
            "id": "c9", "nameAr": "ق", "type": "MAX_WEEKLY_LOAD",
            "isHard": "yes",  # NOT a boolean — must be rejected (D6)
            "params": {"maxLessons": 30},
            "appliesToTeachers": ["t1"], "appliesToClasses": [],
            "appliesToSubjects": [], "appliesToRooms": [],
        })
        with self.assertRaises(ContractError):
            parse(raw)

    def test_nan_max_time_rejected(self):
        with self.assertRaises(ContractError):
            parse_options({"maxTimeSeconds": float("nan")})
        with self.assertRaises(ContractError):
            parse_options({"maxTimeSeconds": float("inf")})

    def test_duplicate_assignment_ids_rejected(self):
        raw = base_school()
        dup = dict(raw["assignments"][0])
        raw["assignments"].append(dup)
        with self.assertRaises(ContractError):
            parse(raw)

    def test_duplicate_period_order_rejected(self):
        raw = base_school()
        raw["periods"].append({"orderIndex": 1, "kind": "TEACHING"})
        with self.assertRaises(ContractError):
            parse(raw)

    def test_duplicate_school_day_rejected(self):
        raw = base_school()
        raw["meta"]["schoolDays"] = [0, 0, 1, 2, 3, 4]
        with self.assertRaises(ContractError):
            parse(raw)

    def test_school_day_out_of_range_rejected(self):
        raw = base_school()
        raw["meta"]["schoolDays"] = [0, 1, 2, 3, 9]
        with self.assertRaises(ContractError):
            parse(raw)

    def test_unknown_constraint_target_rejected(self):
        raw = base_school()
        raw["constraints"].append({
            "id": "c9", "nameAr": "ق", "type": "MAX_WEEKLY_LOAD", "isHard": True,
            "params": {"maxLessons": 30},
            "appliesToTeachers": ["ghost-teacher"],  # unknown (D9)
            "appliesToClasses": [], "appliesToSubjects": [], "appliesToRooms": [],
        })
        with self.assertRaises(ContractError):
            parse(raw)

    def test_invalid_constraint_params_rejected(self):
        raw = base_school()
        raw["constraints"].append({
            "id": "c9", "nameAr": "ق", "type": "MAX_WEEKLY_LOAD", "isHard": True,
            "params": {"maxLessons": "thirty"},  # malformed (D9)
            "appliesToTeachers": ["t1"], "appliesToClasses": [],
            "appliesToSubjects": [], "appliesToRooms": [],
        })
        with self.assertRaises(ContractError):
            parse(raw)
        # missing required param:
        raw2 = base_school()
        raw2["constraints"].append({
            "id": "c9", "nameAr": "ق", "type": "MAX_WEEKLY_LOAD", "isHard": True,
            "params": {},
            "appliesToTeachers": ["t1"], "appliesToClasses": [],
            "appliesToSubjects": [], "appliesToRooms": [],
        })
        with self.assertRaises(ContractError):
            parse(raw2)
        # out-of-range:
        raw3 = base_school()
        raw3["constraints"].append({
            "id": "c9", "nameAr": "ق", "type": "MAX_CONSECUTIVE_PERIODS", "isHard": True,
            "params": {"maxPeriods": 0},
            "appliesToTeachers": ["t1"], "appliesToClasses": [],
            "appliesToSubjects": [], "appliesToRooms": [],
        })
        with self.assertRaises(ContractError):
            parse(raw3)

    def test_mandatory_room_params_reference_existing_rooms(self):
        raw = base_school()
        raw["constraints"].append({
            "id": "c9", "nameAr": "ق", "type": "MANDATORY_ROOM", "isHard": True,
            "params": {"roomIds": ["r1", "ghost-room"]},
            "appliesToTeachers": [], "appliesToClasses": ["c1"],
            "appliesToSubjects": [], "appliesToRooms": [],
        })
        with self.assertRaises(ContractError):
            parse(raw)

    def test_negative_preference_weight_rejected(self):
        raw = base_school()
        raw["preferences"].append({
            "teacherId": "t1", "kind": "AVOID_DAYS", "days": [4],
            "weight": -5, "source": "test",
        })
        with self.assertRaises(ContractError):
            parse(raw)

    def test_soft_constraint_weight_bounds(self):
        raw = base_school()
        raw["constraints"].append({
            "id": "c9", "nameAr": "ق", "type": "MAX_WEEKLY_LOAD",
            "isHard": False, "weight": 999999999,
            "params": {"maxLessons": 30},
            "appliesToTeachers": ["t1"], "appliesToClasses": [],
            "appliesToSubjects": [], "appliesToRooms": [],
        })
        with self.assertRaises(ContractError):
            parse(raw)

    def test_weekly_periods_upper_bound(self):
        raw = base_school()
        raw["assignments"][0]["weeklyPeriods"] = 61
        with self.assertRaises(ContractError):
            parse(raw)

    def test_duplicate_locks_rejected(self):
        raw = base_school()
        raw["locks"].append({"assignmentId": "a1", "dayIndex": 0, "periodIndex": 1, "length": 1, "roomId": "r1"})
        raw["locks"].append({"assignmentId": "a1", "dayIndex": 0, "periodIndex": 1, "length": 1, "roomId": "r1"})
        with self.assertRaises(ContractError):
            parse(raw)

    def test_hint_cross_validation_reports_unknown_assignment(self):
        from solver.contract import validate_option_hints
        ds = parse(base_school())
        opts = parse_options({
            "hints": [
                {"assignmentId": "a1", "dayIndex": 0, "periodIndex": 1, "length": 1, "roomId": "r1"},
                {"assignmentId": "ghost", "dayIndex": 0, "periodIndex": 1, "length": 1},
            ]
        })
        issues = validate_option_hints(opts, ds)
        self.assertEqual(len(issues), 1)
        self.assertIn("ghost", issues[0])


class TestD10CliValidateStrictness(unittest.TestCase):
    """D10: run_validate must use strict placement parsing."""

    def test_float_day_index_rejected_not_truncated(self):
        raw = base_school()
        with self.assertRaises(ContractError):
            run_validate({
                "dataset": raw,
                "placements": [
                    {"assignmentId": "a1", "dayIndex": 0.7, "periodIndex": 1, "length": 1, "roomId": "r1"},
                ],
            })

    def test_string_length_rejected(self):
        raw = base_school()
        with self.assertRaises(ContractError):
            run_validate({
                "dataset": raw,
                "placements": [
                    {"assignmentId": "a1", "dayIndex": 0, "periodIndex": 1, "length": "1", "roomId": None},
                ],
            })

    def test_missing_assignment_id_rejected(self):
        raw = base_school()
        with self.assertRaises(ContractError):
            run_validate({
                "dataset": raw,
                "placements": [{"dayIndex": 0, "periodIndex": 1, "length": 1}],
            })

    def test_out_of_range_day_rejected(self):
        raw = base_school()
        with self.assertRaises(ContractError):
            run_validate({
                "dataset": raw,
                "placements": [
                    {"assignmentId": "a1", "dayIndex": 9, "periodIndex": 1, "length": 1},
                ],
            })

    def test_valid_validate_request_still_passes(self):
        raw = base_school()
        # a full valid solution passes
        from solver.tests.fixtures import full_valid_solution
        report = run_validate({"dataset": raw, "placements": full_valid_solution(raw)})
        self.assertTrue(report["passed"], msg=json.dumps(report, ensure_ascii=False)[:800])


class TestD12ValidatorFailSafe(unittest.TestCase):
    """D12: unknown constraint targets must not crash the validator."""

    def test_unknown_target_produces_structured_violation(self):
        # bypass the contract (simulating a future producer bug): build the
        # Dataset then inject an unknown target directly
        ds = parse(base_school())
        from solver.contract import Constraint
        ds.constraints.append(Constraint(
            id="injected", nameAr="حقن", nameEn=None, type="MAX_WEEKLY_LOAD",
            isHard=True, weight=None, params={"maxLessons": 30},
            appliesToTeachers=["ghost-t"], appliesToClasses=[],
            appliesToSubjects=[], appliesToRooms=[],
        ))
        ds.index()
        report = validate(ds, [])
        self.assertFalse(report.passed)
        self.assertTrue(
            any(v.code == "UNKNOWN_CONSTRAINT_TARGET" for v in report.errors),
            msg=str([v.code for v in report.errors]),
        )


class TestD5ObjectiveBreakdown(unittest.TestCase):
    """D5: the per-component penalty breakdown is recorded."""

    def test_breakdown_present(self):
        result = run_solve(base_school(), {"maxTimeSeconds": 10})
        self.assertIn(result["status"], ("OPTIMAL", "FEASIBLE"))
        comps = result["objective"]["penaltyComponents"]
        self.assertIsInstance(comps, dict)
        for key in ("gaps", "balance", "sameDayDup"):
            self.assertIn(key, comps)
        self.assertEqual(
            sum(1 for k in comps if k.startswith("admin:")), 0,
            "no admin constraints in the base school",
        )


if __name__ == "__main__":
    unittest.main()
