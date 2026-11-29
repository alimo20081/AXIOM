"""Contract parsing tests (Phase E2 acceptance)."""

from __future__ import annotations

import unittest

from solver.contract import ContractError, parse_dataset, parse_options, parse_request
from solver.tests.fixtures import base_school, parse


class TestContract(unittest.TestCase):
    def test_valid_dataset_parses(self):
        ds = parse(base_school())
        self.assertEqual(len(ds.assignments), 6)
        self.assertEqual(ds.schoolDays, [0, 1, 2, 3, 4])
        self.assertEqual(ds.regenScope.kind, "FULL")
        self.assertEqual(ds.class_by_id["c1"].code, "4/1")

    def test_unsupported_version_rejected(self):
        raw = base_school()
        raw["meta"]["datasetVersion"] = 99
        with self.assertRaises(ContractError):
            parse(raw)

    def test_unknown_class_reference_rejected(self):
        raw = base_school()
        raw["assignments"][0]["classId"] = "nope"
        with self.assertRaises(ContractError):
            parse(raw)

    def test_block_policy_cross_check_rejected(self):
        raw = base_school()
        # science subject caps blocks at 1; assignment claims 2
        raw["assignments"][2]["maxBlockLength"] = 2
        with self.assertRaises(ContractError):
            parse(raw)

    def test_required_room_mode_without_candidates_rejected(self):
        raw = base_school()
        raw["assignments"][0]["roomMode"] = "REQUIRED"
        raw["assignments"][0]["roomCandidates"] = []
        with self.assertRaises(ContractError):
            parse(raw)

    def test_unknown_room_mode_rejected(self):
        raw = base_school()
        raw["assignments"][0]["roomMode"] = "SOMETIMES"
        with self.assertRaises(ContractError):
            parse(raw)

    def test_preferred_room_must_be_candidate(self):
        raw = base_school()
        raw["assignments"][0]["preferredRoomId"] = "r2"
        with self.assertRaises(ContractError):
            parse(raw)

    def test_unknown_preference_kind_rejected(self):
        raw = base_school()
        raw["preferences"].append({"teacherId": "t1", "kind": "TELEPATHY", "weight": 5})
        with self.assertRaises(ContractError):
            parse(raw)

    def test_unknown_constraint_type_rejected(self):
        raw = base_school()
        raw["constraints"].append({
            "id": "x", "nameAr": "x", "nameEn": None, "type": "NO_SCHOOL_ON_SUNDAY",
            "isHard": True, "weight": None, "params": {},
            "appliesToTeachers": [], "appliesToClasses": [], "appliesToSubjects": [],
            "appliesToRooms": [],
        })
        with self.assertRaises(ContractError):
            parse(raw)

    def test_soft_constraint_requires_weight(self):
        raw = base_school()
        raw["constraints"].append({
            "id": "cs", "nameAr": "سعة", "nameEn": "soft cap", "type": "MAX_WEEKLY_LOAD",
            "isHard": False, "weight": None, "params": {"maxLessons": 10},
            "appliesToTeachers": ["t1"], "appliesToClasses": [], "appliesToSubjects": [],
            "appliesToRooms": [],
        })
        with self.assertRaises(ContractError):
            parse(raw)

    def test_unknown_lock_assignment_rejected(self):
        raw = base_school()
        raw["locks"].append({
            "assignmentId": "ghost", "dayIndex": 0, "periodIndex": 1,
            "length": 1, "roomId": None,
        })
        with self.assertRaises(ContractError):
            parse(raw)

    def test_options_defaults_and_bounds(self):
        opts = parse_options(None)
        self.assertEqual(opts.workers, 8)
        self.assertEqual(opts.seed, 1)
        self.assertEqual(opts.maxTimeSeconds, 60.0)
        with self.assertRaises(ContractError):
            parse_options({"workers": 0})
        with self.assertRaises(ContractError):
            parse_options({"maxTimeSeconds": 0})

    def test_request_parse(self):
        raw = base_school()
        req = parse_request({"dataset": raw, "options": {"workers": 4, "seed": 7, "maxTimeSeconds": 30}})
        self.assertEqual(req.options.workers, 4)
        self.assertEqual(req.options.seed, 7)
        self.assertEqual(len(req.dataset.assignments), 6)


if __name__ == "__main__":
    unittest.main()
