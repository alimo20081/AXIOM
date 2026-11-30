"""Solver pipeline tests (E2 solve + E4 explanation + E5 fairness + E6 regen).

These tests run the REAL CP-SAT pipeline (model → lexicographic solve →
independent validation) on small fixture schools, plus the infeasibility
explanation path and partial-regeneration semantics.
"""

from __future__ import annotations

import unittest

from solver.contract import parse_dataset, parse_options, parse_request, Placement
from solver.solve import solve
from solver.tests.fixtures import base_school, full_coverage_school


def run_solve(raw: dict, options: dict | None = None) -> dict:
    req = parse_request({"dataset": raw, "options": options or {"maxTimeSeconds": 20}})
    return solve(req.dataset, req.options)


class TestSolveHappyPath(unittest.TestCase):
    def test_base_school_solves_and_validates(self):
        result = run_solve(base_school())
        self.assertIn(result["status"], ("OPTIMAL", "FEASIBLE"), msg=str(result)[:2000])
        self.assertTrue(
            result["validation"]["passed"],
            msg="; ".join(v["message"] for v in result["validation"]["errors"]),
        )
        # exact weekly totals: 5+5+2 per class pair = 24 periods over the week
        total = sum(p["length"] for p in result["placements"])
        self.assertEqual(total, 24)
        # every placement legal: validator already asserted; also no break (4)
        for p in result["placements"]:
            self.assertNotIn(4, range(p["periodIndex"], p["periodIndex"] + p["length"]))
            self.assertIn(p["dayIndex"], (0, 1, 2, 3, 4))
        # meta recorded (no preferences → no L1 phase; fairness tests cover L1)
        self.assertEqual(result["meta"]["workers"], 8)
        self.assertEqual(result["meta"]["seed"], 1)
        self.assertIn("ortoolsVersion", result["meta"])
        self.assertIn("feasibility", result["meta"]["phaseStatuses"])
        self.assertIn("L2_total", result["meta"]["phaseStatuses"])

    def test_rooms_follow_required_mode(self):
        raw = base_school()
        for a in raw["assignments"]:
            a["roomMode"] = "REQUIRED"
        result = run_solve(raw)
        self.assertTrue(result["validation"]["passed"])
        for p in result["placements"]:
            self.assertIsNotNone(p["roomId"])

    def test_blocks_used_when_requested(self):
        # math maxBlock 4 with weekly 4 → a 4-period single-session solution exists
        raw = base_school()
        raw["subjects"][0]["maxBlockLength"] = 4  # MATH
        for a in raw["assignments"]:
            if a["subjectId"] == "s_math":
                a["weeklyPeriods"] = 4
                a["maxBlockLength"] = 4
        result = run_solve(raw)
        self.assertTrue(result["validation"]["passed"])
        lengths = [p["length"] for p in result["placements"] if p["assignmentId"] in ("a1", "a4")]
        self.assertTrue(any(l >= 2 for l in lengths), msg=f"lengths: {lengths}")


class TestFullCoverage(unittest.TestCase):
    def test_every_teaching_slot_is_filled(self):
        raw = full_coverage_school()
        result = run_solve(raw)
        self.assertIn(result["status"], ("OPTIMAL", "FEASIBLE"), msg=str(result)[:2000])
        self.assertTrue(result["validation"]["passed"], msg=str(result["validation"])[:1000])
        assignment_by_id = {a["id"]: a for a in raw["assignments"]}
        occupied = set()
        for p in result["placements"]:
            assignment = assignment_by_id[p["assignmentId"]]
            for order in range(p["periodIndex"], p["periodIndex"] + p["length"]):
                occupied.add((assignment["classId"], p["dayIndex"], order))
        expected = {(cid, day, period) for cid in ("c1", "c2") for day in range(5) for period in (1, 2, 3, 5, 6)}
        self.assertEqual(occupied, expected)

    def test_underfilled_class_is_rejected_before_solving(self):
        raw = base_school()
        raw["meta"]["requireFullCoverage"] = True
        result = run_solve(raw)
        self.assertEqual(result["status"], "ERROR")
        self.assertIn("CLASS_WEEKLY_UNDERLOAD", {e["code"] for e in result["validation"]["errors"]})


class TestInfeasibility(unittest.TestCase):
    def test_dataset_error_overloaded_teacher(self):
        raw = base_school()
        for t in raw["teachers"]:
            if t["id"] == "t1":
                t["maxWeeklyLessons"] = 5  # t1 teaches 10 (a1 + a4)
        result = run_solve(raw)
        self.assertEqual(result["status"], "ERROR")
        self.assertEqual(result["explanation"]["kind"], "DATASET_ERRORS")
        self.assertTrue("Ahmed" in result["explanation"]["summaryEn"])

    def test_dataset_error_class_overload(self):
        raw = base_school()
        # 12 + 12 + 5 = 29 weekly periods > 5 days × 5 teaching periods = 25
        for a in raw["assignments"]:
            if a["classId"] == "c1":
                a["weeklyPeriods"] = 12 if a["subjectId"] != "s_sci" else 5
        result = run_solve(raw)
        self.assertEqual(result["status"], "ERROR")
        self.assertEqual(result["explanation"]["kind"], "DATASET_ERRORS")

    def test_infeasible_with_explanation_naming_entities(self):
        # t1 is unavailable Mon–Thu (record) → only day 0 (5 teaching
        # periods) can host t1's 10 weekly periods → hard conflict
        raw = base_school()
        for t in raw["teachers"]:
            if t["id"] == "t1":
                t["unavailableDays"] = [1, 2, 3, 4]
        result = run_solve(raw)
        self.assertEqual(result["status"], "INFEASIBLE", msg=str(result)[:800])
        expl = result["explanation"]
        self.assertEqual(expl["kind"], "INFEASIBLE")
        self.assertTrue(len(expl["sufficientCore"]) > 0, "core must be non-empty")
        self.assertTrue(len(expl["elements"]) > 0)
        # messages name the teacher (Ahmed) and the weekly requirements
        joined = " ".join(e["messageEn"] for e in expl["elements"])
        self.assertIn("Ahmed", joined)
        self.assertIn("4/1", joined)  # class code appears via weekly totals
        self.assertIn("TEACHER_AVAILABILITY_RECORD", " ".join(e["type"] for e in expl["elements"]))
        # sufficient, minimality explicitly not claimed
        self.assertIn("not", expl["note"].lower())
        # soft preferences never cause infeasibility
        self.assertIn("Soft preferences", expl["summaryEn"])

    def test_infeasible_by_demand_unavailability(self):
        # ALL school days unavailable via an approved demand → dataset
        # error with a clear message (nothing for CP-SAT to explain)
        raw = base_school()
        raw["hardUnavailability"].append({
            "teacherId": "t1", "days": [0, 1, 2, 3, 4], "source": "demand-item:di1",
        })
        result = run_solve(raw)
        self.assertEqual(result["status"], "ERROR")
        self.assertEqual(result["explanation"]["kind"], "DATASET_ERRORS")
        self.assertIn("every school day", result["explanation"]["summaryEn"])

    def test_infeasible_by_hard_forbidden_slot(self):
        raw = base_school()
        # forbid every teaching period for class c1 → impossible weekly totals
        raw["constraints"].append({
            "id": "cf", "nameAr": "منع", "nameEn": "forbid all", "type": "FORBIDDEN_SLOT",
            "isHard": True, "weight": None, "params": {"periods": [1, 2, 3, 5, 6]},
            "appliesToTeachers": [], "appliesToClasses": ["c1"], "appliesToSubjects": [],
            "appliesToRooms": [],
        })
        result = run_solve(raw)
        self.assertEqual(result["status"], "INFEASIBLE")
        types = {e["type"] for e in result["explanation"]["elements"]}
        self.assertIn("FORBIDDEN_SLOT", types)
        self.assertIn("WEEKLY_TOTAL", types)

    def test_min_daily_impossible_is_dataset_error(self):
        raw = base_school()
        raw["constraints"].append({
            "id": "cm", "nameAr": "حد أدنى", "nameEn": "min daily", "type": "MIN_DAILY_LESSONS",
            "isHard": True, "weight": None, "params": {"minLessons": 5},
            "appliesToTeachers": ["t1"], "appliesToClasses": [], "appliesToSubjects": [],
            "appliesToRooms": [],
        })
        # t1 available only day 0 → cannot teach 5 periods on each of 5 days
        for t in raw["teachers"]:
            if t["id"] == "t1":
                t["unavailableDays"] = [1, 2, 3, 4]
        result = run_solve(raw)
        self.assertEqual(result["status"], "ERROR")
        self.assertEqual(result["explanation"]["kind"], "DATASET_ERRORS")


class TestPartialRegeneration(unittest.TestCase):
    def test_locked_lessons_reappear_verbatim(self):
        raw = base_school()
        # lock a1's day-0 period-1 single lesson (room r1)
        raw["locks"] = [{
            "assignmentId": "a1", "dayIndex": 0, "periodIndex": 1,
            "length": 1, "roomId": "r1",
        }]
        result = run_solve(raw)
        self.assertTrue(result["validation"]["passed"],
                        msg=str(result["validation"])[:600])
        found = [
            p for p in result["placements"]
            if p["assignmentId"] == "a1" and p["dayIndex"] == 0
            and p["periodIndex"] == 1 and p["length"] == 1 and p["roomId"] == "r1"
        ]
        self.assertEqual(len(found), 1, "locked lesson must reappear verbatim")

    def test_out_of_scope_classes_preserved_verbatim(self):
        raw = base_school()
        # first solve: FULL
        base = run_solve(raw)
        self.assertTrue(base["validation"]["passed"])
        # then regenerate ONLY c2 with c2's lessons locked (as the TS builder
        # would emit them) and regenScope CLASSES [c2]
        raw2 = base_school()
        raw2["meta"]["regenScope"] = {"kind": "CLASSES", "ids": ["c2"]}
        raw2["locks"] = [
            {"assignmentId": p["assignmentId"], "dayIndex": p["dayIndex"],
             "periodIndex": p["periodIndex"], "length": p["length"], "roomId": p["roomId"]}
            for p in base["placements"]
        ]  # all lessons locked → nothing may move at all
        result = run_solve(raw2)
        self.assertTrue(result["validation"]["passed"],
                        msg=str(result["validation"])[:600])
        # the out-of-scope lessons (c1's) reappear exactly as locked
        got = sorted(
            (p["assignmentId"], p["dayIndex"], p["periodIndex"], p["length"], p["roomId"])
            for p in result["placements"] if p["assignmentId"] in ("a1", "a2", "a3")
        )
        want = sorted(
            (p["assignmentId"], p["dayIndex"], p["periodIndex"], p["length"], p["roomId"])
            for p in raw2["locks"] if p["assignmentId"] in ("a1", "a2", "a3")
        )
        self.assertEqual(got, want)

    def test_lock_exceeding_weekly_is_build_error(self):
        raw = base_school()
        raw["locks"] = [
            {"assignmentId": "a1", "dayIndex": 0, "periodIndex": 1, "length": 2, "roomId": "r1"},
            {"assignmentId": "a1", "dayIndex": 0, "periodIndex": 5, "length": 2, "roomId": "r1"},
            {"assignmentId": "a1", "dayIndex": 1, "periodIndex": 1, "length": 2, "roomId": "r1"},
            {"assignmentId": "a1", "dayIndex": 1, "periodIndex": 5, "length": 2, "roomId": "r1"},
            # total 8 > weeklyPeriods 5 — but keep it to 6 via one more lesson:
        ]
        raw["locks"].pop()  # 3 locks × 2 = 6 > 5
        result = run_solve(raw)
        self.assertEqual(result["status"], "ERROR")

    def test_lock_at_break_is_invalid(self):
        raw = base_school()
        raw["locks"] = [{
            "assignmentId": "a1", "dayIndex": 0, "periodIndex": 3,
            "length": 2, "roomId": "r1",  # covers order 4 = BREAK
        }]
        result = run_solve(raw)
        self.assertEqual(result["status"], "ERROR")

    def test_hints_are_accepted_and_recorded(self):
        raw = base_school()
        result = run_solve(raw, {
            "maxTimeSeconds": 20,
            "hints": [{"assignmentId": "a3", "dayIndex": 0, "periodIndex": 2, "length": 1, "roomId": "r1"}],
        })
        self.assertTrue(result["validation"]["passed"])
        self.assertGreaterEqual(result["meta"]["hintsAdded"], 1)


class TestFairness(unittest.TestCase):
    def test_lexicographic_fairness_beats_naive_total(self):
        # two teachers; t1 has 2 periods, t2 has 4 periods. Both want day 0
        # (DAY preference, weight 3). Naive total-penalty lets one teacher
        # absorb everything; L1 minimizes the worst NORMALIZED penalty, so
        # the dissatisfaction spreads proportionally.
        raw = base_school()
        # shrink: a1/a2/a4/a5 weekly 2; drop science; t1: a1(c1)+a4(c2) = 4;
        # t2: a2(c1)+a5(c2) = 4 — equal loads for a sharp fairness check.
        raw["assignments"] = [a for a in raw["assignments"] if a["id"] in ("a1", "a2", "a4", "a5")]
        for a in raw["assignments"]:
            a["weeklyPeriods"] = 2
        raw["preferences"] = [
            # both teachers STRONGLY prefer teaching only on day 0
            {"teacherId": "t1", "kind": "DAY", "weight": 10, "days": [0], "source": "x"},
            {"teacherId": "t2", "kind": "DAY", "weight": 10, "days": [0], "source": "x"},
        ]
        # single worker: deterministic search on a tiny fixture that proves
        # optimality instantly (8-worker incumbents may vary between runs —
        # an honest observation, not a guarantee; ADR-003)
        result = run_solve(raw, {"maxTimeSeconds": 20, "workers": 1})
        self.assertTrue(result["validation"]["passed"])
        self.assertEqual(result["status"], "OPTIMAL")
        # t1 and t2 each teach 4 periods; both can have at most 2 on day 0
        # (two classes × 1 slot each... they teach 2 classes, both can use
        # period 1 and 5 on day 0). Fairness (L1) drives both to the SAME
        # per-teacher penalty; a naive solution would give day 0 wholly to
        # one teacher. Assert both teachers' penalties are equal.
        per_teacher = result["objective"]["prefPenaltyByTeacher"]
        self.assertEqual(per_teacher["t1"], per_teacher["t2"])

    def test_fairness_scale_is_exact_lcm(self):
        raw = base_school()
        # all three teachers carry preferences: t1/t2 teach 10 periods each,
        # t3 teaches 4 → SCALE = lcm(10, 10, 4) = 20
        raw["preferences"] = [
            {"teacherId": "t1", "kind": "DAY", "weight": 3, "days": [0], "source": "x"},
            {"teacherId": "t2", "kind": "DAY", "weight": 3, "days": [0], "source": "x"},
            {"teacherId": "t3", "kind": "DAY", "weight": 3, "days": [0], "source": "x"},
        ]
        result = run_solve(raw, {"maxTimeSeconds": 20, "workers": 1})
        self.assertTrue(result["validation"]["passed"])
        self.assertEqual(result["objective"]["fairnessScale"], 20)  # lcm(10, 10, 4)
        # exactness: 20 % n_t == 0 for every n_t (10, 10, 4)
        for n in (10, 10, 4):
            self.assertEqual(20 % n, 0)


class TestSoftConstraints(unittest.TestCase):
    def test_soft_admin_constraint_violation_is_reported_not_fatal(self):
        raw = base_school()
        raw["constraints"].append({
            "id": "cs", "nameAr": "سعة ناعمة", "nameEn": "soft weekly cap",
            "type": "MAX_WEEKLY_LOAD", "isHard": False, "weight": 5,
            "params": {"maxLessons": 3},
            "appliesToTeachers": ["t1"], "appliesToClasses": [], "appliesToSubjects": [],
            "appliesToRooms": [],
        })
        result = run_solve(raw, {"maxTimeSeconds": 20})
        self.assertIn(result["status"], ("OPTIMAL", "FEASIBLE"))
        self.assertTrue(result["validation"]["passed"])
        self.assertGreaterEqual(result["objective"]["totalPenalty"], 0)
        self.assertIn("L2_total", result["meta"]["phaseStatuses"])


if __name__ == "__main__":
    unittest.main()
