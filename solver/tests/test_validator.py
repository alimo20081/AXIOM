"""Independent validator tests (Phase E3 acceptance).

The validator re-checks placements WITHOUT the solver; the battery below
deliberately breaks each hard rule and asserts the right violation code.
The module imports NO ortools (asserted structurally by repo-hygiene tests).
"""

from __future__ import annotations

import unittest

from solver.contract import parse_dataset, parse_placement
from solver.tests.fixtures import base_school, full_valid_solution
from solver import validator


def validate(ds_raw: dict, placements: list[dict]) -> validator.ValidationReport:
    ds = parse_dataset(ds_raw)
    return validator.validate(ds, [parse_placement(p, f"p[{i}]") for i, p in enumerate(placements)])


class TestValidatorHappyPath(unittest.TestCase):
    def test_valid_solution_passes(self):
        rep = validate(base_school(), full_valid_solution(base_school()))
        self.assertTrue(
            rep.passed,
            msg="; ".join(v.message for v in rep.errors),
        )

    def test_empty_solution_fails_weekly_totals_only(self):
        rep = validate(base_school(), [])
        self.assertFalse(rep.passed)
        self.assertTrue(all(v.code == "WEEKLY_TOTAL" for v in rep.errors))
        self.assertEqual(len(rep.errors), 6)  # one per assignment


class TestValidatorBattery(unittest.TestCase):
    """Each test breaks ONE rule and asserts the exact violation code."""

    def setUp(self):
        self.raw = base_school()
        self.sol = full_valid_solution(base_school())

    def test_full_coverage_reports_empty_class_slots(self):
        self.raw["meta"]["requireFullCoverage"] = True
        rep = validate(self.raw, self.sol)
        self.assertIn("CLASS_EMPTY_SLOT", [v.code for v in rep.errors])

    def test_class_collision(self):
        # a3 (class c1 science) moves onto a1's slot (same class, day 0, period 1)
        for p in self.sol:
            if p["assignmentId"] == "a3" and p["dayIndex"] == 0:
                p["periodIndex"] = 1
        rep = validate(self.raw, self.sol)
        codes = [v.code for v in rep.errors]
        self.assertIn("CLASS_COLLISION", codes)

    def test_teacher_collision(self):
        # a4 (class c2, teacher t1) moves onto a1's slot (teacher t1, day 0, period 1)
        for p in self.sol:
            if p["assignmentId"] == "a4" and p["dayIndex"] == 0:
                p["periodIndex"] = 1
        rep = validate(self.raw, self.sol)
        self.assertIn("TEACHER_COLLISION", [v.code for v in rep.errors])

    def test_room_collision(self):
        # a2 (class c1, teacher t2) gains r2 as an eligible room, then moves
        # onto a5's slot in r2 (class c2, same teacher) → r2 double-booked
        for a in self.raw["assignments"]:
            if a["id"] == "a2":
                a["roomCandidates"] = ["r1", "r2"]
        for p in self.sol:
            if p["assignmentId"] == "a2" and p["dayIndex"] == 1:
                p["periodIndex"] = 2
                p["roomId"] = "r2"
        rep = validate(self.raw, self.sol)
        self.assertIn("ROOM_COLLISION", [v.code for v in rep.errors])

    def test_weekly_total_short(self):
        self.sol = [p for p in self.sol if not (p["assignmentId"] == "a1" and p["dayIndex"] == 4)]
        rep = validate(self.raw, self.sol)
        self.assertIn("WEEKLY_TOTAL", [v.code for v in rep.errors])

    def test_block_crosses_break(self):
        # order index 4 is the BREAK: a block 3..4 crosses it
        for p in self.sol:
            if p["assignmentId"] == "a1" and p["dayIndex"] == 0:
                p["periodIndex"] = 3
                p["length"] = 2
        rep = validate(self.raw, self.sol)
        self.assertIn("BLOCK_COVERS_NON_TEACHING", [v.code for v in rep.errors])

    def test_block_not_consecutive(self):
        # raise the policy so a 4-length block is legal, then place 1..4:
        # the BREAK (order 4) sits inside → non-teaching covered + not
        # consecutive (the validator's structural codes for a break inside)
        self.raw["subjects"][0]["maxBlockLength"] = 4  # MATH
        for a in self.raw["assignments"]:
            if a["subjectId"] == "s_math":
                a["maxBlockLength"] = 4
        for p in self.sol:
            if p["assignmentId"] == "a1" and p["dayIndex"] == 0:
                p["periodIndex"] = 1
                p["length"] = 4
        rep = validate(self.raw, self.sol)
        codes = [v.code for v in rep.errors]
        self.assertIn("BLOCK_COVERS_NON_TEACHING", codes)

    def test_block_length_policy(self):
        raw = base_school()
        # science blocks capped at 1 — a 2-period science session
        for p in self.sol:
            if p["assignmentId"] == "a3" and p["dayIndex"] == 0:
                p["length"] = 2
        rep = validate(raw, self.sol)
        self.assertIn("BLOCK_LENGTH_POLICY", [v.code for v in rep.errors])

    def test_invalid_day(self):
        for p in self.sol:
            if p["assignmentId"] == "a3" and p["dayIndex"] == 0:
                p["dayIndex"] = 5  # Saturday — not a school day
        rep = validate(self.raw, self.sol)
        self.assertIn("INVALID_DAY", [v.code for v in rep.errors])

    def test_teacher_record_unavailability(self):
        self.raw["teachers"][0]["unavailableDays"] = [0]
        rep = validate(self.raw, self.sol)
        self.assertIn("TEACHER_UNAVAILABLE", [v.code for v in rep.errors])

    def test_teacher_record_partial_day_unavailability(self):
        self.raw["teachers"][0]["unavailablePeriods"] = [{"day": 0, "periods": [1]}]
        rep = validate(self.raw, self.sol)
        self.assertIn("TEACHER_UNAVAILABLE", [v.code for v in rep.errors])

    def test_hard_demand_unavailability(self):
        self.raw["hardUnavailability"].append({
            "teacherId": "t1", "days": [1], "source": "demand-item:x",
        })
        rep = validate(self.raw, self.sol)
        self.assertIn("DEMAND_UNAVAILABILITY", [v.code for v in rep.errors])

    def test_room_unavailability(self):
        self.raw["rooms"][0]["unavailablePeriods"] = [{"day": 0, "periods": [1]}]
        rep = validate(self.raw, self.sol)
        self.assertIn("ROOM_UNAVAILABLE", [v.code for v in rep.errors])

    def test_required_room_mode_missing_room(self):
        for a in self.raw["assignments"]:
            a["roomMode"] = "REQUIRED"
        for p in self.sol:
            if p["assignmentId"] == "a3":
                p["roomId"] = None
        rep = validate(self.raw, self.sol)
        self.assertIn("ROOM_REQUIRED", [v.code for v in rep.errors])

    def test_none_room_mode_with_room(self):
        for a in self.raw["assignments"]:
            a["roomMode"] = "NONE"
            a["roomCandidates"] = []
            a["preferredRoomId"] = None
        rep = validate(self.raw, self.sol)
        self.assertIn("ROOM_UNEXPECTED", [v.code for v in rep.errors])

    def test_unknown_assignment(self):
        self.sol.append({"assignmentId": "ghost", "dayIndex": 0, "periodIndex": 3, "length": 1, "roomId": None})
        rep = validate(self.raw, self.sol)
        self.assertIn("UNKNOWN_ASSIGNMENT", [v.code for v in rep.errors])

    def test_assignment_self_overlap(self):
        # put a3 twice on the same covered slot (its other row moved onto it)
        for p in self.sol:
            if p["assignmentId"] == "a3" and p["dayIndex"] == 2:
                p["periodIndex"] = 2
                p["dayIndex"] = 0
        rep = validate(self.raw, self.sol)
        self.assertIn("ASSIGNMENT_SELF_OVERLAP", [v.code for v in rep.errors])

    # ── administrative constraints ─────────────────────────────────────────

    def _constraint(self, ctype: str, params: dict, teachers=None, classes=None, subjects=None, hard=True, weight=None):
        self.raw["constraints"].append({
            "id": f"c_{ctype}", "nameAr": f"قيد {ctype}", "nameEn": f"{ctype} test",
            "type": ctype, "isHard": hard, "weight": weight, "params": params,
            "appliesToTeachers": teachers or [], "appliesToClasses": classes or [],
            "appliesToSubjects": subjects or [], "appliesToRooms": [],
        })

    def test_max_weekly_load_hard(self):
        # t1 teaches 10 periods (a1 + a4); cap at 9
        self._constraint("MAX_WEEKLY_LOAD", {"maxLessons": 9}, teachers=["t1"])
        rep = validate(self.raw, self.sol)
        self.assertIn("MAX_WEEKLY_LOAD", [v.code for v in rep.errors])

    def test_max_weekly_load_soft_is_warning(self):
        self._constraint("MAX_WEEKLY_LOAD", {"maxLessons": 9}, teachers=["t1"], hard=False, weight=5)
        rep = validate(self.raw, self.sol)
        self.assertTrue(rep.passed)  # soft — not an error
        self.assertIn("MAX_WEEKLY_LOAD_SOFT", [v.code for v in rep.warnings])

    def test_max_daily_lessons_class(self):
        self._constraint("MAX_DAILY_LESSONS", {"maxLessons": 1}, classes=["c1"])
        rep = validate(self.raw, self.sol)
        self.assertIn("MAX_DAILY_LESSONS", [v.code for v in rep.errors])

    def test_min_daily_lessons_class(self):
        # c1 has 3 periods on days 0 and 2 but only 2 on days 1, 3, 4
        self._constraint("MIN_DAILY_LESSONS", {"minLessons": 3}, classes=["c1"])
        rep = validate(self.raw, self.sol)
        self.assertIn("MIN_DAILY_LESSONS", [v.code for v in rep.errors])

    def test_max_consecutive_periods_teacher(self):
        # build a run: t1 busy at 1,2,3 on day 0 (a1@1, a4@2, and move a4's
        # day-0 partner — actually t1 has a1@1 and a4@2 on day 0; put a
        # third via… t1 only teaches a1/a4; craft: a1 day0 @1 len 2? then
        # busy 1,2 plus a4@3 → run of 3 > limit 2
        for p in self.sol:
            if p["assignmentId"] == "a1" and p["dayIndex"] == 0:
                p["periodIndex"] = 1
                p["length"] = 2
            if p["assignmentId"] == "a4" and p["dayIndex"] == 0:
                p["periodIndex"] = 3
        self._constraint("MAX_CONSECUTIVE_PERIODS", {"maxPeriods": 2}, teachers=["t1"])
        rep = validate(self.raw, self.sol)
        self.assertIn("MAX_CONSECUTIVE_PERIODS", [v.code for v in rep.errors])

    def test_forbidden_slot_class(self):
        self._constraint("FORBIDDEN_SLOT", {"periods": [1], "days": [0]}, classes=["c1"])
        rep = validate(self.raw, self.sol)
        self.assertIn("FORBIDDEN_SLOT", [v.code for v in rep.errors])

    def test_forbidden_slot_teacher(self):
        self._constraint("FORBIDDEN_SLOT", {"periods": [1], "days": [0]}, teachers=["t1"])
        rep = validate(self.raw, self.sol)
        self.assertIn("FORBIDDEN_SLOT", [v.code for v in rep.errors])

    def test_forbidden_slot_room(self):
        self._constraint("FORBIDDEN_SLOT", {"periods": [1], "days": [0]})
        self.raw["constraints"][-1]["appliesToRooms"] = ["r1"]
        rep = validate(self.raw, self.sol)
        self.assertIn("FORBIDDEN_SLOT", [v.code for v in rep.errors])

    def test_subject_distribution_hard(self):
        # math already appears every day (1 period) — cap 1 per day passes;
        # arabic too. Make math have 2 periods on day 0 and cap at 1.
        for p in self.sol:
            if p["assignmentId"] == "a1" and p["dayIndex"] == 0:
                p["periodIndex"] = 2  # still 1 period — keep; instead cap 1 with a 2-block
                p["length"] = 2
        self._constraint("SUBJECT_DISTRIBUTION", {"maxPerDay": 1}, subjects=["s_math"])
        rep = validate(self.raw, self.sol)
        self.assertIn("SUBJECT_DISTRIBUTION", [v.code for v in rep.errors])

    def test_mandatory_room(self):
        self._constraint("MANDATORY_ROOM", {"roomIds": ["r2"]}, classes=["c1"])
        rep = validate(self.raw, self.sol)
        self.assertIn("MANDATORY_ROOM", [v.code for v in rep.errors])

    # ── locks and regeneration scope ───────────────────────────────────────

    def test_lock_violated_when_moved(self):
        self.raw["locks"] = [
            {"assignmentId": "a3", "dayIndex": 0, "periodIndex": 2, "length": 1, "roomId": "r1"},
        ]
        # solution moves a3's day-0 lesson
        for p in self.sol:
            if p["assignmentId"] == "a3" and p["dayIndex"] == 0:
                p["periodIndex"] = 3
        rep = validate(self.raw, self.sol)
        self.assertIn("LOCK_VIOLATED", [v.code for v in rep.errors])

    def test_lock_satisfied_verbatim(self):
        self.raw["locks"] = [
            {"assignmentId": "a3", "dayIndex": 0, "periodIndex": 2, "length": 1, "roomId": "r1"},
        ]
        rep = validate(self.raw, self.sol)
        self.assertTrue(rep.passed, msg="; ".join(v.message for v in rep.errors))

    def test_regen_scope_violated_when_out_of_scope_class_moves(self):
        # regenerate ONLY c2 → lessons of c1 must be exactly the locks
        self.raw["meta"]["regenScope"] = {"kind": "CLASSES", "ids": ["c2"]}
        self.raw["locks"] = [
            {"assignmentId": aid, "dayIndex": p["dayIndex"], "periodIndex": p["periodIndex"], "length": p["length"], "roomId": p["roomId"]}
            for aid in ("a1", "a2", "a3")
            for p in self.sol if p["assignmentId"] == aid
        ]
        # move one a1 lesson (out of scope) → violation
        for p in self.sol:
            if p["assignmentId"] == "a1" and p["dayIndex"] == 0:
                p["periodIndex"] = 3
        rep = validate(self.raw, self.sol)
        self.assertIn("REGEN_SCOPE_VIOLATED", [v.code for v in rep.errors])

    def test_regen_scope_ok_when_out_of_scope_lessons_are_locked(self):
        self.raw["meta"]["regenScope"] = {"kind": "CLASSES", "ids": ["c2"]}
        self.raw["locks"] = [
            {"assignmentId": p["assignmentId"], "dayIndex": p["dayIndex"], "periodIndex": p["periodIndex"], "length": p["length"], "roomId": p["roomId"]}
            for p in self.sol if p["assignmentId"] in ("a1", "a2", "a3")
        ]
        rep = validate(self.raw, self.sol)
        self.assertTrue(rep.passed, msg="; ".join(v.message for v in rep.errors))


if __name__ == "__main__":
    unittest.main()
