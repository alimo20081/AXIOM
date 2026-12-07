"""Decomposed feasibility search — regression tests.

The first-solution phase partitions assignments into scheduling-independent
components (shared class / teacher / room) and solves each separately when
the dataset splits; the merged schedule is validated against the FULL
dataset and hinted into the monolithic optimization phases.
"""

from __future__ import annotations

import unittest

from solver.contract import parse_request
from solver.solve import _assignment_components, solve
from solver.tests.fixtures import base_school, parse


def independent_school() -> dict:
    """base_school with class 2 staffed by its own teachers: two components
    (no shared class, teacher, or room between the classes)."""
    raw = base_school()
    raw["teachers"].extend([
        {"id": "t4", "code": "T4", "nameAr": "دina", "nameEn": "Dina", "maxWeeklyLessons": None, "maxConsecutivePeriods": None, "unavailableDays": [], "unavailablePeriods": []},
        {"id": "t5", "code": "T5", "nameAr": "هالة", "nameEn": "Hala", "maxWeeklyLessons": None, "maxConsecutivePeriods": None, "unavailableDays": [], "unavailablePeriods": []},
        {"id": "t6", "code": "T6", "nameAr": "وليد", "nameEn": "Waleed", "maxWeeklyLessons": None, "maxConsecutivePeriods": None, "unavailableDays": [], "unavailablePeriods": []},
    ])
    for a, tid in zip(raw["assignments"][3:], ("t4", "t5", "t6")):
        a["teacherId"] = tid
    return raw


class TestComponentPartition(unittest.TestCase):
    def test_shared_class_teacher_room_couple_assignments(self):
        ds = parse(base_school())
        # base_school: both classes share t1/t2/t3 -> one component
        comps = _assignment_components(ds)
        self.assertEqual(len(comps), 1)
        self.assertEqual(len(comps[0]), 6)

    def test_disjoint_staffing_splits_components(self):
        ds = parse(independent_school())
        comps = _assignment_components(ds)
        self.assertEqual(len(comps), 2)
        ids = {frozenset(a.id for a in comp) for comp in comps}
        self.assertIn(frozenset({"a1", "a2", "a3"}), ids)
        self.assertIn(frozenset({"a4", "a5", "a6"}), ids)

    def test_shared_room_couples_otherwise_disjoint_assignments(self):
        raw = independent_school()
        # both classes' math lessons REQUIRED into the SAME special room
        for i in (0, 3):
            a = raw["assignments"][i]
            a["roomMode"] = "REQUIRED"
            a["roomCandidates"] = ["r_lab"]
            a["preferredRoomId"] = None
        raw["rooms"].append({"id": "r_lab", "code": "LAB", "nameAr": "معمل", "nameEn": "Lab", "unavailablePeriods": []})
        ds = parse(raw)
        self.assertEqual(len(_assignment_components(ds)), 1)

    def test_preferred_none_rooms_never_couple(self):
        raw = independent_school()
        for a in raw["assignments"]:
            a["roomMode"] = "NONE"
            a["roomCandidates"] = []
            a["preferredRoomId"] = None
        ds = parse(raw)
        self.assertEqual(len(_assignment_components(ds)), 2)


class TestDecomposedSolve(unittest.TestCase):
    def test_multi_component_school_solves_with_decomposed_first_solution(self):
        raw = independent_school()
        # a school-wide SOFT constraint must not block decomposition
        raw["constraints"].append({
            "id": "csoft", "nameAr": "توزيع", "nameEn": "spread",
            "type": "SUBJECT_DISTRIBUTION", "isHard": False, "weight": 5,
            "params": {"maxPerDay": 1}, "appliesToTeachers": [],
            "appliesToClasses": [], "appliesToSubjects": ["s_math"],
            "appliesToRooms": [],
        })
        req = parse_request({"dataset": raw, "options": {"maxTimeSeconds": 10, "workers": 2}})
        result = solve(req.dataset, req.options)
        self.assertIn(result["status"], ("OPTIMAL", "FEASIBLE"))
        self.assertTrue(result["validation"]["passed"])
        self.assertIn("DECOMPOSED(2 components", result["meta"]["phaseStatuses"]["feasibility"])
        # merged schedule covers BOTH classes
        placed_classes = {
            req.dataset.assignment_by_id[p["assignmentId"]].classId
            for p in result["placements"]
        }
        self.assertEqual(placed_classes, {"c1", "c2"})

    def test_single_component_school_keeps_monolithic_path(self):
        raw = base_school()
        req = parse_request({"dataset": raw, "options": {"maxTimeSeconds": 10, "workers": 2}})
        result = solve(req.dataset, req.options)
        self.assertIn(result["status"], ("OPTIMAL", "FEASIBLE"))
        feas = result["meta"]["phaseStatuses"]["feasibility"]
        self.assertNotIn("DECOMPOSED", feas)

    def test_infeasible_component_reports_infeasible(self):
        raw = independent_school()
        # component 2 impossible in isolation WITHOUT tripping dataset
        # diagnostics: a hard FORBIDDEN_SLOT blocks every teaching slot of
        # component 2's math teacher, whose 5 weekly periods then have no
        # legal placement (diagnostics count load caps and whole-day
        # unavailability, not admin slot bans).
        raw["constraints"].append({
            "id": "fs_comp2", "nameAr": "منع", "nameEn": "forbid",
            "type": "FORBIDDEN_SLOT", "isHard": True,
            "params": {"periods": [1, 2, 3, 5, 6], "days": [0, 1, 2, 3, 4]},
            "appliesToTeachers": ["t4"], "appliesToClasses": [],
            "appliesToSubjects": [], "appliesToRooms": [],
        })
        req = parse_request({"dataset": raw, "options": {"maxTimeSeconds": 10, "workers": 2}})
        result = solve(req.dataset, req.options)
        self.assertEqual(result["status"], "INFEASIBLE")
        self.assertIsNotNone(result["explanation"])
        feas = result["meta"]["phaseStatuses"].get("feasibility", "")
        self.assertTrue(
            "infeasible" in feas.lower() or feas == "INFEASIBLE",
            f"unexpected feasibility phase status: {feas}",
        )

    def test_decomposed_result_matches_validator_semantics(self):
        """The merged+hinted schedule must satisfy the same strict validator
        as a monolithic solve (this is the merge gate, re-checked here)."""
        raw = independent_school()
        req = parse_request({"dataset": raw, "options": {"maxTimeSeconds": 10, "workers": 2}})
        result = solve(req.dataset, req.options)
        self.assertIn(result["status"], ("OPTIMAL", "FEASIBLE"))
        # weekly totals exact for every assignment
        from collections import Counter
        lengths = Counter()
        for p in result["placements"]:
            lengths[p["assignmentId"]] += p["length"]
        for a in req.dataset.assignments:
            self.assertEqual(lengths[a.id], a.weeklyPeriods)


if __name__ == "__main__":
    unittest.main()
