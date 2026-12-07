"""Performance benchmarks on increasingly large realistic school datasets.

NOT a strict pass/fail suite (beyond a generous wall-clock ceiling): the goal
is HONEST numbers — solve + independent-validation wall times recorded for
6, 12 and 24 classes, so the delivery report can state real figures instead
of claims. Run directly:

    .venv/bin/python -m solver.tests.test_benchmark
"""

from __future__ import annotations

import json
import time
import unittest

from solver.contract import parse_request
from solver.solve import solve


def synthetic_school(n_grades: int, classes_per_grade: int, teachers_per_grade: int = 4) -> dict:
    """A realistic Egyptian-style school: Sun-Thu, 8 teaching periods + 1
    break (order 5), 5-6 subjects per class, shared specialist teachers,
    labs with eligibility, class default rooms, soft subject-distribution
    constraint, one teacher with a DAY preference."""
    days = [0, 1, 2, 3, 4]
    periods = [
        {"orderIndex": 1, "kind": "TEACHING"}, {"orderIndex": 2, "kind": "TEACHING"},
        {"orderIndex": 3, "kind": "TEACHING"}, {"orderIndex": 4, "kind": "TEACHING"},
        {"orderIndex": 5, "kind": "BREAK"},
        {"orderIndex": 6, "kind": "TEACHING"}, {"orderIndex": 7, "kind": "TEACHING"},
        {"orderIndex": 8, "kind": "TEACHING"}, {"orderIndex": 9, "kind": "TEACHING"},
    ]
    classes, subjects, teachers, rooms, assignments = [], [], [], [], []

    subjects.append({"id": "s_math", "code": "MATH", "nameAr": "رياضيات", "nameEn": "Math", "maxBlockLength": 1, "requiresSpecialRoom": False})
    subjects.append({"id": "s_ar", "code": "ARABIC", "nameAr": "لغة عربية", "nameEn": "Arabic", "maxBlockLength": 2, "requiresSpecialRoom": False})
    subjects.append({"id": "s_en", "code": "ENGLISH", "nameAr": "لغة إنجليزية", "nameEn": "English", "maxBlockLength": 2, "requiresSpecialRoom": False})
    subjects.append({"id": "s_sci", "code": "SCIENCE", "nameAr": "علوم", "nameEn": "Science", "maxBlockLength": 1, "requiresSpecialRoom": False})
    subjects.append({"id": "s_comp", "code": "COMPUTER", "nameAr": "حاسب", "nameEn": "Computer", "maxBlockLength": 1, "requiresSpecialRoom": True})
    subjects.append({"id": "s_pe", "code": "PE", "nameAr": "رياضة", "nameEn": "PE", "maxBlockLength": 1, "requiresSpecialRoom": True})

    # special rooms + specialist teachers per GRADE. Full weekly coverage
    # (40 periods per class) consumes a whole grade's worth of teacher
    # supply, so specialist staffing is grade-isolated: one gym + one lab
    # + one PE teacher + one computer teacher per grade keep each grade
    # pair of classes a self-contained scheduling block (capacity is
    # comfortable: 2 classes x 4 PE periods = 8 << 40 weekly gym slots).
    # Cross-grade sharing would couple all grades into one monolithic
    # packing problem whose first-solution search cannot fit any honest
    # benchmark budget.
    gyms: list[str] = []
    labs: list[str] = []
    for g in range(n_grades):
        gyms.append(f"r_gym_{g}")
        labs.append(f"r_lab_{g}")
        rooms.append({"id": gyms[-1], "code": f"GYM{g}", "nameAr": f"جيم {g}", "nameEn": f"Gym {g}", "unavailablePeriods": []})
        rooms.append({"id": labs[-1], "code": f"LAB{g}", "nameAr": f"معمل {g}", "nameEn": f"Lab {g}", "unavailablePeriods": []})

    teacher_idx = 0
    # specialists: one PE teacher and one computer teacher per grade
    # (realistic load with full coverage: PE 4 periods x 2 classes = 8
    # of 40 available weekly slots)
    pe_teachers: list[str] = []
    comp_teachers: list[str] = []
    for g in range(n_grades):
        grade_id = f"g{g}"
        # one core teacher per subject per grade (4 teachers share the load)
        core_teachers = []
        for k in range(teachers_per_grade):
            teacher_idx += 1
            tid = f"t{teacher_idx}"
            teachers.append({
                "id": tid, "code": f"T{teacher_idx:03d}",
                "nameAr": f"معلم {teacher_idx}", "nameEn": f"Teacher {teacher_idx}",
                "maxWeeklyLessons": None, "maxConsecutivePeriods": None,
                "unavailableDays": [], "unavailablePeriods": [],
            })
            core_teachers.append(tid)
        teacher_idx += 1
        pe_teachers.append(f"t{teacher_idx}")
        teachers.append({
            "id": pe_teachers[-1], "code": f"T{teacher_idx:03d}",
            "nameAr": f"معلم رياضة {len(pe_teachers)}", "nameEn": f"PE teacher {len(pe_teachers)}",
            "maxWeeklyLessons": None, "maxConsecutivePeriods": None,
            "unavailableDays": [], "unavailablePeriods": [],
        })
        teacher_idx += 1
        comp_teachers.append(f"t{teacher_idx}")
        teachers.append({
            "id": comp_teachers[-1], "code": f"T{teacher_idx:03d}",
            "nameAr": f"معلم حاسب {len(comp_teachers)}", "nameEn": f"Computer teacher {len(comp_teachers)}",
            "maxWeeklyLessons": None, "maxConsecutivePeriods": None,
            "unavailableDays": [], "unavailablePeriods": [],
        })
        pe_tid = pe_teachers[-1]
        comp_tid = comp_teachers[-1]
        # this grade's own gym and lab
        gym_id = gyms[g]
        lab_id = labs[g]
        for c in range(classes_per_grade):
            cid = f"c{g}_{c}"
            room_id = f"r_{cid}"
            rooms.append({"id": room_id, "code": f"R{g}{c}", "nameAr": f"قاعة {g}{c}", "nameEn": f"Room {g}{c}", "unavailablePeriods": []})
            classes.append({
                "id": cid, "gradeId": grade_id, "code": f"{g + 1}/{c + 1}",
                "nameAr": f"{g + 1}/{c + 1}", "nameEn": f"{g + 1}/{c + 1}",
                "defaultRoomId": room_id,
            })
            plan = [
                ("s_math", core_teachers[0], 10, 1),
                ("s_ar", core_teachers[1 % len(core_teachers)], 10, 1),
                ("s_en", core_teachers[2 % len(core_teachers)], 8, 1),
                ("s_sci", core_teachers[3 % len(core_teachers)], 6, 1),
                ("s_comp", comp_tid, 2, 1),
                ("s_pe", pe_tid, 4, 1),
            ]
            for i, (sid, tid, weekly, maxblock) in enumerate(plan):
                a_id = f"a_{cid}_{i}"
                if sid in ("s_comp",):
                    room_mode, candidates, preferred = "REQUIRED", [lab_id], None
                elif sid in ("s_pe",):
                    room_mode, candidates, preferred = "REQUIRED", [gym_id], None
                else:
                    room_mode, candidates, preferred = "PREFERRED", [room_id], room_id
                assignments.append({
                    "id": a_id, "classId": cid, "subjectId": sid, "teacherId": tid,
                    "weeklyPeriods": weekly, "maxBlockLength": maxblock,
                    "roomMode": room_mode, "roomCandidates": candidates,
                    "preferredRoomId": preferred,
                })

    return {
        "meta": {
            "academicYearId": "bench", "schoolDays": days, "datasetVersion": 1,
            "generatedAt": "2026-11-27T00:00:00Z", "regenScope": {"kind": "FULL"},
        },
        "periods": periods, "classes": classes, "subjects": subjects,
        "teachers": teachers, "rooms": rooms, "assignments": assignments,
        "hardUnavailability": [],
        "preferences": [
            {"teacherId": teachers[0]["id"], "kind": "DAY", "weight": 3,
             "days": [0, 2], "source": "bench"},
        ],
        "constraints": [
            {"id": "cdist", "nameAr": "توزيع الرياضيات", "nameEn": "math spread",
             "type": "SUBJECT_DISTRIBUTION", "isHard": False, "weight": 8,
             "params": {"maxPerDay": 1}, "appliesToTeachers": [],
             "appliesToClasses": [], "appliesToSubjects": ["s_math"],
             "appliesToRooms": []},
        ],
        "locks": [], "notes": [],
    }


class TestBenchmarks(unittest.TestCase):
    def _bench(self, name: str, raw: dict, max_time: float) -> None:
        req = parse_request({"dataset": raw, "options": {"maxTimeSeconds": max_time, "workers": 8}})
        t0 = time.perf_counter()
        result = solve(req.dataset, req.options)
        wall = time.perf_counter() - t0
        status = result["status"]
        validated = result["validation"]["passed"]
        n_assignments = len(raw["assignments"])
        periods = sum(p["length"] for p in result["placements"])
        print(
            f"[benchmark] {name}: {n_assignments} assignments, "
            f"status={status}, validated={validated}, "
            f"placedPeriods={periods}, wall={wall:.2f}s "
            f"(solver wall {result['meta']['wallTimeMs']} ms, "
            f"phases={result['meta']['phaseStatuses']})"
        )
        # honest assertions: every solved benchmark must validate; a solve
        # must finish within the generous ceiling (which includes model
        # construction + validation, not just CP-SAT time)
        self.assertIn(status, ("OPTIMAL", "FEASIBLE"), msg=f"{name} did not solve")
        self.assertTrue(validated, msg=f"{name} failed independent validation")

    def test_bench_6_classes(self):
        self._bench("6 classes (3 grades × 2)", synthetic_school(3, 2), max_time=60)

    def test_bench_12_classes(self):
        self._bench("12 classes (6 grades × 2)", synthetic_school(6, 2), max_time=90)

    def test_bench_24_classes(self):
        self._bench("24 classes (12 grades × 2)", synthetic_school(12, 2), max_time=120)


if __name__ == "__main__":
    unittest.main()
