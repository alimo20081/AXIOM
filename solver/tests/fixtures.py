"""Shared test fixtures: a small but realistic school dataset builder.

Pure-python fixtures (no database) — the same shapes the TypeScript dataset
builder emits. Tests mutate the base school to construct solvable,
infeasible, and partial-regeneration scenarios.
"""

from __future__ import annotations

from solver.contract import Dataset, parse_dataset


def base_school() -> dict:
    """2 classes, 3 teachers, 3 subjects, 4 teaching periods/day + break,
    Sun-Thu, single default room per class. Solvable and small (<1s)."""
    return {
        "meta": {
            "academicYearId": "year1",
            "schoolDays": [0, 1, 2, 3, 4],
            "datasetVersion": 1,
            "requireFullCoverage": False,  # focused unit tests; production builder always requires full coverage
            "generatedAt": "2026-11-27T00:00:00Z",
            "regenScope": {"kind": "FULL"},
        },
        "periods": [
            {"orderIndex": 1, "kind": "TEACHING"},
            {"orderIndex": 2, "kind": "TEACHING"},
            {"orderIndex": 3, "kind": "TEACHING"},
            {"orderIndex": 4, "kind": "BREAK"},
            {"orderIndex": 5, "kind": "TEACHING"},
            {"orderIndex": 6, "kind": "TEACHING"},
        ],
        "classes": [
            {"id": "c1", "gradeId": "g1", "code": "4/1", "nameAr": "٤/١", "nameEn": "4/1", "defaultRoomId": "r1"},
            {"id": "c2", "gradeId": "g1", "code": "4/2", "nameAr": "٤/٢", "nameEn": "4/2", "defaultRoomId": "r2"},
        ],
        "subjects": [
            {"id": "s_math", "code": "MATH", "nameAr": "رياضيات", "nameEn": "Math", "maxBlockLength": 2, "requiresSpecialRoom": False},
            {"id": "s_ar", "code": "ARABIC", "nameAr": "لغة عربية", "nameEn": "Arabic", "maxBlockLength": 2, "requiresSpecialRoom": False},
            {"id": "s_sci", "code": "SCIENCE", "nameAr": "علوم", "nameEn": "Science", "maxBlockLength": 1, "requiresSpecialRoom": False},
        ],
        "teachers": [
            {"id": "t1", "code": "T1", "nameAr": "أحمد", "nameEn": "Ahmed", "maxWeeklyLessons": None, "maxConsecutivePeriods": None, "unavailableDays": [], "unavailablePeriods": []},
            {"id": "t2", "code": "T2", "nameAr": "سارة", "nameEn": "Sara", "maxWeeklyLessons": None, "maxConsecutivePeriods": None, "unavailableDays": [], "unavailablePeriods": []},
            {"id": "t3", "code": "T3", "nameAr": "منى", "nameEn": "Mona", "maxWeeklyLessons": None, "maxConsecutivePeriods": None, "unavailableDays": [], "unavailablePeriods": []},
        ],
        "rooms": [
            {"id": "r1", "code": "R101", "nameAr": "قاعة ١", "nameEn": "Room 101", "unavailablePeriods": []},
            {"id": "r2", "code": "R102", "nameAr": "قاعة ٢", "nameEn": "Room 102", "unavailablePeriods": []},
        ],
        "assignments": [
            {"id": "a1", "classId": "c1", "subjectId": "s_math", "teacherId": "t1", "weeklyPeriods": 5, "maxBlockLength": 2, "roomMode": "PREFERRED", "roomCandidates": ["r1"], "preferredRoomId": "r1"},
            {"id": "a2", "classId": "c1", "subjectId": "s_ar", "teacherId": "t2", "weeklyPeriods": 5, "maxBlockLength": 2, "roomMode": "PREFERRED", "roomCandidates": ["r1"], "preferredRoomId": "r1"},
            {"id": "a3", "classId": "c1", "subjectId": "s_sci", "teacherId": "t3", "weeklyPeriods": 2, "maxBlockLength": 1, "roomMode": "PREFERRED", "roomCandidates": ["r1"], "preferredRoomId": "r1"},
            {"id": "a4", "classId": "c2", "subjectId": "s_math", "teacherId": "t1", "weeklyPeriods": 5, "maxBlockLength": 2, "roomMode": "PREFERRED", "roomCandidates": ["r2"], "preferredRoomId": "r2"},
            {"id": "a5", "classId": "c2", "subjectId": "s_ar", "teacherId": "t2", "weeklyPeriods": 5, "maxBlockLength": 2, "roomMode": "PREFERRED", "roomCandidates": ["r2"], "preferredRoomId": "r2"},
            {"id": "a6", "classId": "c2", "subjectId": "s_sci", "teacherId": "t3", "weeklyPeriods": 2, "maxBlockLength": 1, "roomMode": "PREFERRED", "roomCandidates": ["r2"], "preferredRoomId": "r2"},
        ],
        "hardUnavailability": [],
        "preferences": [],
        "constraints": [],
        "locks": [],
        "notes": [],
    }


def full_coverage_school() -> dict:
    """A complete school fixture with supervised study filling the remaining cells."""
    raw = base_school()
    raw["meta"]["requireFullCoverage"] = True
    raw["subjects"].append({"id": "s_study", "code": "STUDY", "nameAr": "دراسة موجهة", "nameEn": "Guided Study", "maxBlockLength": 1, "requiresSpecialRoom": False})
    raw["teachers"].extend([
        {"id": "t4", "code": "T4", "nameAr": "معلم دراسة ١", "nameEn": "Study Teacher 1", "maxWeeklyLessons": 25, "maxConsecutivePeriods": None, "unavailableDays": [], "unavailablePeriods": []},
        {"id": "t5", "code": "T5", "nameAr": "معلم دراسة ٢", "nameEn": "Study Teacher 2", "maxWeeklyLessons": 25, "maxConsecutivePeriods": None, "unavailableDays": [], "unavailablePeriods": []},
    ])
    for class_id, teacher_id, room_id in (("c1", "t4", "r1"), ("c2", "t5", "r2")):
        raw["assignments"].append({"id": f"study_{class_id}", "classId": class_id, "subjectId": "s_study", "teacherId": teacher_id, "weeklyPeriods": 13, "maxBlockLength": 1, "roomMode": "PREFERRED", "roomCandidates": [room_id], "preferredRoomId": room_id})
    return raw


def parse(raw: dict) -> Dataset:
    return parse_dataset(raw)


def placement(aid: str, day: int, start: int, length: int, room: str | None = None) -> dict:
    return {"assignmentId": aid, "dayIndex": day, "periodIndex": start, "length": length, "roomId": room}


def full_valid_solution(ds_raw: dict) -> list[dict]:
    """A hand-built valid solution for base_school(): every assignment's
    weekly periods placed, no collisions, no break crossing (order index 4 is
    the BREAK; teaching runs are [1,2,3] and [5,6])."""
    # 5 teaching periods per class per week; spread over 5 days, one per day
    out = []
    for day in range(5):
        # class 1: math (t1), arabic (t2) — alternate across days
        out.append(placement("a1", day, (1 if day % 2 == 0 else 5), 1, "r1"))
        out.append(placement("a2", day, (5 if day % 2 == 0 else 1), 1, "r1"))
        out.append(placement("a4", day, (2 if day % 2 == 0 else 6), 1, "r2"))
        out.append(placement("a5", day, (6 if day % 2 == 0 else 2), 1, "r2"))
    # science: 2 periods each; teacher t3 avoids the t1/t2 patterns above
    out.append(placement("a3", 0, 2, 1, "r1"))
    out.append(placement("a3", 2, 2, 1, "r1"))
    out.append(placement("a6", 1, 1, 1, "r2"))
    out.append(placement("a6", 3, 1, 1, "r2"))
    return out
