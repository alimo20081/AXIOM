"""AXIOM — pre-solve dataset diagnostics (Phase E2/E4).

The TypeScript dataset builder (src/lib/scheduling/dataset.ts) runs the same
class of checks when the dataset is built; this module re-checks them on the
PYTHON side of the service boundary — defense in depth, and the explanation
entry point for structurally impossible inputs (a CP-SAT core cannot explain
what it was never given).

All diagnostics carry stable codes and human-readable bilingual messages so
the caller can surface them without parsing.
"""

from __future__ import annotations

from .contract import Dataset


class Diagnostic:
    def __init__(self, code: str, message: str, entity_ids: list[str]):
        self.code = code
        self.message = message
        self.entity_ids = entity_ids

    def to_json(self) -> dict:
        return {"code": self.code, "message": self.message, "entityIds": self.entity_ids}


def run_diagnostics(ds: Dataset) -> tuple[list[Diagnostic], list[Diagnostic]]:
    """Return (errors, warnings). Errors make solving meaningless."""
    errors: list[Diagnostic] = []
    warnings: list[Diagnostic] = []

    teaching = [p for p in ds.periods if p.kind == "TEACHING"]
    slots_per_day = len(teaching)
    slots_per_week = slots_per_day * len(ds.schoolDays)

    if not teaching:
        errors.append(Diagnostic(
            "NO_TEACHING_PERIODS",
            "No TEACHING periods in the academic year — nowhere to place lessons",
            [ds.academicYearId],
        ))
    if not ds.schoolDays:
        errors.append(Diagnostic(
            "NO_SCHOOL_DAYS", "No school days configured", [],
        ))
    if not ds.assignments:
        errors.append(Diagnostic(
            "NO_ASSIGNMENTS", "No active assignments to schedule", [ds.academicYearId],
        ))

    if slots_per_week > 0:
        # per-class capacity
        load_by_class: dict[str, int] = {}
        load_by_teacher: dict[str, int] = {}
        for a in ds.assignments:
            load_by_class[a.classId] = load_by_class.get(a.classId, 0) + a.weeklyPeriods
            load_by_teacher[a.teacherId] = load_by_teacher.get(a.teacherId, 0) + a.weeklyPeriods
        class_ids = [c.id for c in ds.classes] if ds.requireFullCoverage else list(load_by_class)
        for cid in class_ids:
            load = load_by_class.get(cid, 0)
            cls = ds.class_by_id.get(cid)
            if load > slots_per_week:
                errors.append(Diagnostic(
                    "CLASS_WEEKLY_OVERLOAD",
                    f"Class {cls.code if cls else cid} requires {load} weekly teaching "
                    f"periods but only {slots_per_week} exist "
                    f"({len(ds.schoolDays)} days × {slots_per_day} teaching periods)",
                    [cid],
                ))
            elif ds.requireFullCoverage and load < slots_per_week:
                errors.append(Diagnostic(
                    "CLASS_WEEKLY_UNDERLOAD",
                    f"Class {cls.code if cls else cid} has only {load} assigned weekly teaching "
                    f"periods but requires exactly {slots_per_week} to fill every teaching slot "
                    f"({len(ds.schoolDays)} days × {slots_per_day} teaching periods)",
                    [cid],
                ))
        # per-teacher effective hard weekly cap
        for t in ds.teachers:
            load = load_by_teacher.get(t.id, 0)
            if load == 0:
                continue
            caps: list[int] = []
            if t.maxWeeklyLessons is not None:
                caps.append(t.maxWeeklyLessons)
            for c in ds.constraints:
                if (c.type == "MAX_WEEKLY_LOAD" and c.isHard
                        and t.id in c.appliesToTeachers):
                    ml = c.params.get("maxLessons")
                    if isinstance(ml, int):
                        caps.append(ml)
            cap = min(caps) if caps else None
            if cap is not None and load > cap:
                errors.append(Diagnostic(
                    "TEACHER_WEEKLY_OVERLOAD",
                    f"Teacher {t.nameEn} has {load} approved weekly periods but the "
                    f"effective hard cap is {cap} (teacher cap / MAX_WEEKLY_LOAD constraints)",
                    [t.id],
                ))
            elif cap is None and load > slots_per_week:
                errors.append(Diagnostic(
                    "TEACHER_WEEKLY_OVERLOAD",
                    f"Teacher {t.nameEn} has {load} approved weekly periods but only "
                    f"{slots_per_week} exist",
                    [t.id],
                ))

    # hard unavailability covering every school day — from the availability
    # RECORD or from approved MANDATORY demands (a teacher with assignments
    # who can receive no lessons at all cannot be scheduled; no CP-SAT core
    # can say it more clearly than this)
    covered: dict[str, set[int]] = {}
    for t in ds.teachers:
        available_days = [d for d in ds.schoolDays if d not in set(t.unavailableDays)]
        if ds.schoolDays and not available_days and any(
            a.teacherId == t.id for a in ds.assignments
        ):
            errors.append(Diagnostic(
                "ALL_DAYS_UNAVAILABLE",
                f"Teacher {t.nameEn} is unavailable on every school day "
                f"(availability record) but carries assignments",
                [t.id],
            ))
    for h in ds.hardUnavailability:
        s = covered.setdefault(h.teacherId, set())
        if h.days:
            s.update(h.days)
    for tid, days in covered.items():
        has_assignments = any(a.teacherId == tid for a in ds.assignments)
        if ds.schoolDays and has_assignments and all(d in days for d in ds.schoolDays):
            t = ds.teacher_by_id.get(tid)
            errors.append(Diagnostic(
                "ALL_DAYS_UNAVAILABLE",
                f"Teacher {t.nameEn if t else tid} is unavailable on every school day "
                f"(approved demand) but carries assignments",
                [tid],
            ))

    # hard MIN_DAILY_LESSONS vs availability (cheap sanity: min × days > capacity)
    for c in ds.constraints:
        if c.type != "MIN_DAILY_LESSONS" or not c.isHard:
            continue
        mn = c.params.get("minLessons")
        if not isinstance(mn, int):
            continue
        for tid in c.appliesToTeachers:
            t = ds.teacher_by_id.get(tid)
            if t is None:
                continue
            available_days = [d for d in ds.schoolDays if d not in set(t.unavailableDays)]
            if len(available_days) * slots_per_day < mn * len(ds.schoolDays):
                errors.append(Diagnostic(
                    "MIN_DAILY_LESSONS_IMPOSSIBLE",
                    f"Constraint '{c.nameAr}' requires teacher {t.nameEn} to teach at "
                    f"least {mn} periods every school day, but the teacher is "
                    f"unavailable too often to satisfy it",
                    [c.id, tid],
                ))

    # lock consistency (the TS builder already enforces this; re-check here)
    for l in ds.locks:
        a = ds.assignment_by_id.get(l.assignmentId)
        if a is None:
            errors.append(Diagnostic(
                "LOCK_UNKNOWN_ASSIGNMENT",
                f"Locked lesson references unknown assignment {l.assignmentId}",
                [l.assignmentId],
            ))
            continue
        issues: list[str] = []
        if l.length < 1 or l.length > a.maxBlockLength:
            issues.append(f"length {l.length} outside policy 1..{a.maxBlockLength}")
        if l.dayIndex not in ds.schoolDays:
            issues.append(f"day {l.dayIndex} is not a school day")
        for i in range(l.length):
            o = l.periodIndex + i
            p = ds.period_by_order.get(o)
            if p is None or p.kind != "TEACHING":
                issues.append(f"period {o} is not a teaching period")
                break
        if a.roomMode == "REQUIRED" and (l.roomId is None or l.roomId not in a.roomCandidates):
            issues.append("locked room not among required room candidates")
        if a.roomMode == "PREFERRED" and l.roomId is not None and l.roomId not in a.roomCandidates:
            issues.append("locked room not among room candidates")
        if a.roomMode == "NONE" and l.roomId is not None:
            issues.append("assignment has no room policy but the lock carries a room")
        if issues:
            errors.append(Diagnostic(
                "LOCK_INVALID",
                f"Locked lesson of assignment {a.id} is inconsistent: "
                + "; ".join(issues),
                [a.id],
            ))

    # regen scope sanity
    if ds.regenScope.kind == "CLASSES":
        for cid in ds.regenScope.ids:
            if cid not in ds.class_by_id:
                errors.append(Diagnostic(
                    "REGEN_SCOPE_CLASS_INVALID",
                    f"Regeneration scope references unknown class {cid}",
                    [cid],
                ))
    if ds.regenScope.kind == "GRADES":
        known = {c.gradeId for c in ds.classes}
        for gid in ds.regenScope.ids:
            if gid not in known:
                errors.append(Diagnostic(
                    "REGEN_SCOPE_GRADE_INVALID",
                    f"Regeneration scope references unknown grade {gid}",
                    [gid],
                ))

    return errors, warnings
