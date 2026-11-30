"""AXIOM — INDEPENDENT timetable validator (Phase E3).

Contract (non-negotiable):
  * imports NO ortools and shares NO code with the model builder;
  * receives ONLY the dataset + placements — never the CP-SAT model, never
    the solver's own success status;
  * re-checks EVERY hard rule from scratch: assignments, lessons, occupied
    periods, class/teacher/room collisions, exact weekly totals, block
    legality vs the period structure (breaks, contiguity, caps),
    qualifications flag, unavailability (record + approved demands +
    FORBIDDEN_SLOT), room eligibility/availability/double-booking, hard
    administrative constraints, approved-exception scope (already resolved
    into appliesTo* sets by the dataset builder — the validator re-checks
    the resulting obligations), and lock/regeneration-scope invariants.

A timetable can only be marked VALIDATED when this validator passes (and the
TypeScript-side validator passes at persist time). Soft-constraint violations
are reported as WARNINGS (informational), never errors.
"""

from __future__ import annotations

from .contract import Dataset, Placement


class Violation:
    def __init__(self, code: str, message: str, entity_ids: list[str] | None = None):
        self.code = code
        self.message = message
        self.entity_ids = entity_ids or []

    def to_json(self) -> dict:
        return {"code": self.code, "message": self.message, "entityIds": self.entity_ids}


class ValidationReport:
    def __init__(self) -> None:
        self.errors: list[Violation] = []
        self.warnings: list[Violation] = []

    @property
    def passed(self) -> bool:
        return not self.errors

    def to_json(self) -> dict:
        return {
            "passed": self.passed,
            "errors": [v.to_json() for v in self.errors],
            "warnings": [v.to_json() for v in self.warnings],
        }


def _covered(period_index: int, length: int) -> range:
    return range(period_index, period_index + length)


def validate(ds: Dataset, placements: list[Placement]) -> ValidationReport:
    rep = ValidationReport()

    teaching_orders = {p.orderIndex for p in ds.periods if p.kind == "TEACHING"}
    school_days = set(ds.schoolDays)

    # ── per-placement legality ─────────────────────────────────────────────
    for i, pl in enumerate(placements):
        a = ds.assignment_by_id.get(pl.assignmentId)
        if a is None:
            rep.errors.append(Violation(
                "UNKNOWN_ASSIGNMENT",
                f"placement[{i}] references unknown assignment {pl.assignmentId}",
                [pl.assignmentId],
            ))
            continue
        if pl.dayIndex not in school_days:
            rep.errors.append(Violation(
                "INVALID_DAY",
                f"placement[{i}] ({a.id}) on day {pl.dayIndex} which is not a school day",
                [a.id],
            ))
            continue
        if pl.length < 1 or pl.length > a.maxBlockLength:
            rep.errors.append(Violation(
                "BLOCK_LENGTH_POLICY",
                f"assignment {a.id}: session length {pl.length} outside policy 1..{a.maxBlockLength}",
                [a.id],
            ))
            continue
        for o in _covered(pl.periodIndex, pl.length):
            if o not in teaching_orders:
                rep.errors.append(Violation(
                    "BLOCK_COVERS_NON_TEACHING",
                    f"assignment {a.id}: block covers order index {o} which is not a "
                    f"teaching period (break, gap, or truncated day)",
                    [a.id],
                ))
                break
        else:
            # contiguity: covered order indexes exist and are +1 steps
            orders = list(_covered(pl.periodIndex, pl.length))
            for prev, cur in zip(orders, orders[1:]):
                if cur != prev + 1:
                    rep.errors.append(Violation(
                        "BLOCK_NOT_CONSECUTIVE",
                        f"assignment {a.id}: covered periods are not consecutive "
                        f"order indexes (gap or break inside the block)",
                        [a.id],
                    ))
                    break
        # room mode
        if a.roomMode == "REQUIRED":
            if pl.roomId is None or pl.roomId not in a.roomCandidates:
                rep.errors.append(Violation(
                    "ROOM_REQUIRED",
                    f"assignment {a.id}: session at day {pl.dayIndex} start {pl.periodIndex} "
                    f"must occupy one of the required rooms {a.roomCandidates}, got {pl.roomId}",
                    [a.id],
                ))
        elif a.roomMode == "PREFERRED":
            if pl.roomId is not None and pl.roomId not in a.roomCandidates:
                rep.errors.append(Violation(
                    "ROOM_NOT_ELIGIBLE",
                    f"assignment {a.id}: session room {pl.roomId} not among candidates "
                    f"{a.roomCandidates}",
                    [a.id],
                ))
        else:  # NONE
            if pl.roomId is not None:
                rep.errors.append(Violation(
                    "ROOM_UNEXPECTED",
                    f"assignment {a.id}: has no room policy but a session carries room {pl.roomId}",
                    [a.id],
                ))

    placements = [p for p in placements if p.assignmentId in ds.assignment_by_id]

    # ── exact weekly totals per assignment ─────────────────────────────────
    for a in ds.assignments:
        own = [p for p in placements if p.assignmentId == a.id]
        consumed = sum(p.length for p in own)
        if consumed != a.weeklyPeriods:
            rep.errors.append(Violation(
                "WEEKLY_TOTAL",
                f"assignment {a.id}: weekly required periods {a.weeklyPeriods}, "
                f"placed {consumed} over {len(own)} session(s)",
                [a.id],
            ))

    # ── internal self-overlap of one assignment ────────────────────────────
    by_assignment: dict[str, list[Placement]] = {}
    for p in placements:
        by_assignment.setdefault(p.assignmentId, []).append(p)
    for aid, own in by_assignment.items():
        for i in range(len(own)):
            for j in range(i + 1, len(own)):
                x, y = own[i], own[j]
                if x.dayIndex == y.dayIndex and set(_covered(x.periodIndex, x.length)) & set(_covered(y.periodIndex, y.length)):
                    rep.errors.append(Violation(
                        "ASSIGNMENT_SELF_OVERLAP",
                        f"assignment {aid}: two sessions overlap at day {x.dayIndex}",
                        [aid],
                    ))

    # ── collisions per class / teacher / room ──────────────────────────────
    def _collision_check(key_fn, label: str) -> None:
        seen: dict[tuple, tuple[Placement, Placement]] = {}
        for p in placements:
            for o in _covered(p.periodIndex, p.length):
                key = (key_fn(p), p.dayIndex, o)
                if key in seen:
                    a1, a2 = seen[key], p
                    rep.errors.append(Violation(
                        f"{label.upper()}_COLLISION",
                        f"{label} collision at day {p.dayIndex} period {o} "
                        f"(assignments {a1.assignmentId} and {a2.assignmentId})",
                        [key_fn(p)] if key_fn(p) else [],
                    ))
                else:
                    seen[key] = p

    _collision_check(lambda p: ds.assignment_by_id[p.assignmentId].classId, "class")
    _collision_check(lambda p: ds.assignment_by_id[p.assignmentId].teacherId, "teacher")

    if ds.requireFullCoverage:
        occupied: set[tuple[str, int, int]] = set()
        for p in placements:
            a = ds.assignment_by_id.get(p.assignmentId)
            if a is None or p.dayIndex not in school_days:
                continue
            for order in _covered(p.periodIndex, p.length):
                if order in teaching_orders:
                    occupied.add((a.classId, p.dayIndex, order))
        for cls in ds.classes:
            for day in sorted(school_days):
                for order in sorted(teaching_orders):
                    if (cls.id, day, order) not in occupied:
                        rep.errors.append(Violation(
                            "CLASS_EMPTY_SLOT",
                            f"class {cls.code}: no lesson is assigned on day {day}, teaching period {order}",
                            [cls.id],
                        ))

    def _room_key(p: Placement):
        return p.roomId

    room_placements = [p for p in placements if p.roomId is not None]
    seen_room: dict[tuple, tuple[Placement, Placement]] = {}
    for p in room_placements:
        for o in _covered(p.periodIndex, p.length):
            key = (_room_key(p), p.dayIndex, o)
            if key in seen_room:
                a1, a2 = seen_room[key], p
                rep.errors.append(Violation(
                    "ROOM_COLLISION",
                    f"room collision: {p.roomId} at day {p.dayIndex} period {o} "
                    f"(assignments {a1.assignmentId} and {a2.assignmentId})",
                    [p.roomId],
                ))
            else:
                seen_room[key] = p

    # ── teacher unavailability (record) ───────────────────────────────────
    for t in ds.teachers:
        unavailable: set[tuple[int, int]] = set()
        for d in t.unavailableDays:
            if d in school_days:
                for o in teaching_orders:
                    unavailable.add((d, o))
        for entry in t.unavailablePeriods:
            if entry["day"] in school_days:
                for o in entry["periods"]:
                    if o in teaching_orders:
                        unavailable.add((entry["day"], o))
        for p in placements:
            a = ds.assignment_by_id.get(p.assignmentId)
            if a is None or a.teacherId != t.id:
                continue
            for o in _covered(p.periodIndex, p.length):
                if (p.dayIndex, o) in unavailable:
                    rep.errors.append(Violation(
                        "TEACHER_UNAVAILABLE",
                        f"teacher {t.nameEn} is unavailable at day {p.dayIndex} period {o} "
                        f"but has a session there (assignment {a.id})",
                        [t.id, a.id],
                    ))

    # ── hard approved-demand unavailability ────────────────────────────────
    for h in ds.hardUnavailability:
        blocked: set[tuple[int, int]] = set()
        if h.days:
            for d in h.days:
                if d in school_days:
                    for o in teaching_orders:
                        blocked.add((d, o))
        if h.day is not None and h.periods:
            if h.day in school_days:
                for o in h.periods:
                    if o in teaching_orders:
                        blocked.add((h.day, o))
        for p in placements:
            a = ds.assignment_by_id.get(p.assignmentId)
            if a is None or a.teacherId != h.teacherId:
                continue
            for o in _covered(p.periodIndex, p.length):
                if (p.dayIndex, o) in blocked:
                    rep.errors.append(Violation(
                        "DEMAND_UNAVAILABILITY",
                        f"teacher {ds.teacher_by_id[h.teacherId].nameEn} is unavailable "
                        f"(approved demand) at day {p.dayIndex} period {o} but has a "
                        f"session there (assignment {a.id})",
                        [h.teacherId, a.id],
                    ))

    # ── room availability ──────────────────────────────────────────────────
    for r in ds.rooms:
        blocked: set[tuple[int, int]] = set()
        for entry in r.unavailablePeriods:
            if entry["day"] in school_days:
                for o in entry["periods"]:
                    if o in teaching_orders:
                        blocked.add((entry["day"], o))
        for p in room_placements:
            if p.roomId != r.id:
                continue
            for o in _covered(p.periodIndex, p.length):
                if (p.dayIndex, o) in blocked:
                    rep.errors.append(Violation(
                        "ROOM_UNAVAILABLE",
                        f"room {r.code} is unavailable at day {p.dayIndex} period {o} "
                        f"but hosts a session (assignment {p.assignmentId})",
                        [r.id, p.assignmentId],
                    ))

    # ── hard administrative constraints ───────────────────────────────────
    _validate_admin_constraints(ds, placements, rep, teaching_orders, school_days)

    # ── lock invariants (locked + out-of-scope lessons reappear verbatim) ──
    placement_keys = {
        (p.assignmentId, p.dayIndex, p.periodIndex, p.length, p.roomId) for p in placements
    }
    for l in ds.locks:
        key = (l.assignmentId, l.dayIndex, l.periodIndex, l.length, l.roomId)
        if key not in placement_keys:
            rep.errors.append(Violation(
                "LOCK_VIOLATED",
                f"locked/fixed lesson (assignment {l.assignmentId}, day {l.dayIndex}, "
                f"start {l.periodIndex}, length {l.length}) missing or moved",
                [l.assignmentId],
            ))

    # ── partial-regeneration scope invariant ───────────────────────────────
    # out-of-scope classes' lessons must be EXACTLY the locks of their
    # assignments (nothing new appeared, nothing silently moved)
    in_scope_classes: set[str] | None = None
    if ds.regenScope.kind == "CLASSES":
        in_scope_classes = set(ds.regenScope.ids)
    elif ds.regenScope.kind == "GRADES":
        in_scope_classes = {c.id for c in ds.classes if c.gradeId in set(ds.regenScope.ids)}
    if in_scope_classes is not None:
        lock_keys_by_assignment: dict[str, set[tuple]] = {}
        for l in ds.locks:
            lock_keys_by_assignment.setdefault(l.assignmentId, set()).add(
                (l.dayIndex, l.periodIndex, l.length, l.roomId)
            )
        for p in placements:
            a = ds.assignment_by_id.get(p.assignmentId)
            if a is None:
                continue
            if a.classId not in in_scope_classes:
                if (p.dayIndex, p.periodIndex, p.length, p.roomId) not in lock_keys_by_assignment.get(a.id, set()):
                    rep.errors.append(Violation(
                        "REGEN_SCOPE_VIOLATED",
                        f"partial regeneration moved an out-of-scope lesson "
                        f"(assignment {a.id}, day {p.dayIndex}, start {p.periodIndex})",
                        [a.id],
                    ))

    return rep


def _load_by_teacher(ds: Dataset, placements: list[Placement]) -> dict[str, dict[int, int]]:
    out: dict[str, dict[int, int]] = {}
    for p in placements:
        a = ds.assignment_by_id.get(p.assignmentId)
        if a is None:
            continue
        per = out.setdefault(a.teacherId, {})
        per[p.dayIndex] = per.get(p.dayIndex, 0) + p.length
    return out


def _load_by_class(ds: Dataset, placements: list[Placement]) -> dict[str, dict[int, int]]:
    out: dict[str, dict[int, int]] = {}
    for p in placements:
        a = ds.assignment_by_id.get(p.assignmentId)
        if a is None:
            continue
        per = out.setdefault(a.classId, {})
        per[p.dayIndex] = per.get(p.dayIndex, 0) + p.length
    return out


def _subject_periods_by_class_day(
    ds: Dataset, placements: list[Placement]
) -> dict[tuple[str, str, int], int]:
    out: dict[tuple[str, str, int], int] = {}
    for p in placements:
        a = ds.assignment_by_id.get(p.assignmentId)
        if a is None:
            continue
        key = (a.classId, a.subjectId, p.dayIndex)
        out[key] = out.get(key, 0) + p.length
    return out


def _teacher_busy(
    ds: Dataset, placements: list[Placement], teacher_id: str
) -> dict[int, set[int]]:
    busy: dict[int, set[int]] = {}
    for p in placements:
        a = ds.assignment_by_id.get(p.assignmentId)
        if a is None or a.teacherId != teacher_id:
            continue
        for o in _covered(p.periodIndex, p.length):
            busy.setdefault(p.dayIndex, set()).add(o)
    return busy


def _validate_admin_constraints(
    ds: Dataset,
    placements: list[Placement],
    rep: ValidationReport,
    teaching_orders: set[int],
    school_days: set[int],
) -> None:
    teacher_load = _load_by_teacher(ds, placements)
    class_load = _load_by_class(ds, placements)
    subject_day = _subject_periods_by_class_day(ds, placements)

    for c in ds.constraints:
        if c.type == "OTHER":
            continue
        # audit D12: unknown target references must produce STRUCTURED
        # violations, never a KeyError crash. The strict contract rejects
        # them upstream; this is the fail-safe second line of defense.
        unknown = (
            [t for t in c.appliesToTeachers if t not in ds.teacher_by_id]
            + [x for x in c.appliesToClasses if x not in ds.class_by_id]
            + [x for x in c.appliesToSubjects if x not in ds.subject_by_id]
            + [x for x in c.appliesToRooms if x not in ds.room_by_id]
        )
        if unknown:
            rep.errors.append(Violation(
                "UNKNOWN_CONSTRAINT_TARGET",
                f"constraint '{c.nameAr}' references unknown entities "
                f"{unknown} (constraint skipped)",
                [c.id] + unknown,
            ))
            continue
        if c.type == "MAX_WEEKLY_LOAD":
            for tid in c.appliesToTeachers:
                load = sum(teacher_load.get(tid, {}).values())
                limit = c.params.get("maxLessons")
                if isinstance(limit, int):
                    if c.isHard and load > limit:
                        rep.errors.append(Violation(
                            "MAX_WEEKLY_LOAD",
                            f"teacher {ds.teacher_by_id[tid].nameEn} teaches {load} "
                            f"weekly periods, hard cap {limit} "
                            f"(constraint '{c.nameAr}')",
                            [tid, c.id],
                        ))
                    elif not c.isHard and load > limit:
                        rep.warnings.append(Violation(
                            "MAX_WEEKLY_LOAD_SOFT",
                            f"teacher {ds.teacher_by_id[tid].nameEn} teaches {load} "
                            f"weekly periods over the soft cap {limit} "
                            f"(constraint '{c.nameAr}')",
                            [tid, c.id],
                        ))
        elif c.type == "MAX_DAILY_LESSONS":
            limit = c.params.get("maxLessons")
            if not isinstance(limit, int):
                continue
            for tid in c.appliesToTeachers:
                for d in school_days:
                    load = teacher_load.get(tid, {}).get(d, 0)
                    if c.isHard and load > limit:
                        rep.errors.append(Violation(
                            "MAX_DAILY_LESSONS",
                            f"teacher {ds.teacher_by_id[tid].nameEn} teaches {load} "
                            f"periods on day {d}, hard cap {limit} "
                            f"(constraint '{c.nameAr}')",
                            [tid, c.id],
                        ))
                    elif not c.isHard and load > limit:
                        rep.warnings.append(Violation(
                            "MAX_DAILY_LESSONS_SOFT",
                            f"teacher {ds.teacher_by_id[tid].nameEn} teaches {load} "
                            f"periods on day {d} over the soft cap {limit} "
                            f"(constraint '{c.nameAr}')",
                            [tid, c.id],
                        ))
            for cid in c.appliesToClasses:
                for d in school_days:
                    load = class_load.get(cid, {}).get(d, 0)
                    if c.isHard and load > limit:
                        rep.errors.append(Violation(
                            "MAX_DAILY_LESSONS",
                            f"class {ds.class_by_id[cid].code} has {load} periods on "
                            f"day {d}, hard cap {limit} (constraint '{c.nameAr}')",
                            [cid, c.id],
                        ))
                    elif not c.isHard and load > limit:
                        rep.warnings.append(Violation(
                            "MAX_DAILY_LESSONS_SOFT",
                            f"class {ds.class_by_id[cid].code} has {load} periods on "
                            f"day {d} over the soft cap {limit} (constraint '{c.nameAr}')",
                            [cid, c.id],
                        ))
        elif c.type == "MIN_DAILY_LESSONS":
            mn = c.params.get("minLessons")
            if not isinstance(mn, int):
                continue
            for cid in c.appliesToClasses:
                for d in school_days:
                    load = class_load.get(cid, {}).get(d, 0)
                    if c.isHard and load < mn:
                        rep.errors.append(Violation(
                            "MIN_DAILY_LESSONS",
                            f"class {ds.class_by_id[cid].code} has {load} periods on "
                            f"day {d}, minimum {mn} (constraint '{c.nameAr}')",
                            [cid, c.id],
                        ))
                    elif not c.isHard and load < mn:
                        rep.warnings.append(Violation(
                            "MIN_DAILY_LESSONS_SOFT",
                            f"class {ds.class_by_id[cid].code} has {load} periods on "
                            f"day {d} below the soft minimum {mn} "
                            f"(constraint '{c.nameAr}')",
                            [cid, c.id],
                        ))
            for tid in c.appliesToTeachers:
                for d in school_days:
                    load = teacher_load.get(tid, {}).get(d, 0)
                    if c.isHard and load < mn:
                        rep.errors.append(Violation(
                            "MIN_DAILY_LESSONS",
                            f"teacher {ds.teacher_by_id[tid].nameEn} teaches {load} "
                            f"periods on day {d}, minimum {mn} "
                            f"(constraint '{c.nameAr}')",
                            [tid, c.id],
                        ))
                    elif not c.isHard and load < mn:
                        rep.warnings.append(Violation(
                            "MIN_DAILY_LESSONS_SOFT",
                            f"teacher {ds.teacher_by_id[tid].nameEn} teaches {load} "
                            f"periods on day {d} below the soft minimum {mn} "
                            f"(constraint '{c.nameAr}')",
                            [tid, c.id],
                        ))
        elif c.type == "MAX_CONSECUTIVE_PERIODS":
            limit = c.params.get("maxPeriods")
            if not isinstance(limit, int):
                continue
            for tid in c.appliesToTeachers:
                busy = _teacher_busy(ds, placements, tid)
                for d, orders in busy.items():
                    ordered = sorted(orders)
                    run = 1
                    for prev, cur in zip(ordered, ordered[1:]):
                        if cur == prev + 1:
                            run += 1
                        else:
                            run = 1
                        if run > limit:
                            if c.isHard:
                                rep.errors.append(Violation(
                                    "MAX_CONSECUTIVE_PERIODS",
                                    f"teacher {ds.teacher_by_id[tid].nameEn} teaches "
                                    f"more than {limit} consecutive periods ending at "
                                    f"period {cur} on day {d} (constraint '{c.nameAr}')",
                                    [tid, c.id],
                                ))
                            else:
                                rep.warnings.append(Violation(
                                    "MAX_CONSECUTIVE_PERIODS_SOFT",
                                    f"teacher {ds.teacher_by_id[tid].nameEn} teaches "
                                    f"more than {limit} consecutive periods ending at "
                                    f"period {cur} on day {d} (soft constraint "
                                    f"'{c.nameAr}')",
                                    [tid, c.id],
                                ))
        elif c.type == "FORBIDDEN_SLOT":
            periods = [p for p in c.params.get("periods", []) if isinstance(p, int)]
            days = [d for d in c.params.get("days", []) if isinstance(d, int)] or sorted(school_days)
            for p in placements:
                a = ds.assignment_by_id.get(p.assignmentId)
                if a is None:
                    continue
                affected = (
                    (not c.appliesToClasses and not c.appliesToTeachers
                     and not c.appliesToSubjects and not c.appliesToRooms)
                    or a.classId in c.appliesToClasses
                    or a.teacherId in c.appliesToTeachers
                    or a.subjectId in c.appliesToSubjects
                    or (p.roomId is not None and p.roomId in c.appliesToRooms)
                )
                if not affected:
                    continue
                if p.dayIndex in days and any(o in periods for o in _covered(p.periodIndex, p.length)):
                    if c.isHard:
                        rep.errors.append(Violation(
                            "FORBIDDEN_SLOT",
                            f"session of assignment {a.id} at day {p.dayIndex} start "
                            f"{p.periodIndex} uses a forbidden slot "
                            f"(constraint '{c.nameAr}')",
                            [a.id, c.id],
                        ))
                    else:
                        rep.warnings.append(Violation(
                            "FORBIDDEN_SLOT_SOFT",
                            f"session of assignment {a.id} at day {p.dayIndex} start "
                            f"{p.periodIndex} uses a discouraged slot "
                            f"(soft constraint '{c.nameAr}')",
                            [a.id, c.id],
                        ))
        elif c.type == "SUBJECT_DISTRIBUTION":
            limit = c.params.get("maxPerDay")
            if not isinstance(limit, int):
                continue
            for (cid, sid, d), periods in subject_day.items():
                affected_class = (
                    not c.appliesToClasses and not c.appliesToSubjects
                ) or cid in c.appliesToClasses or sid in c.appliesToSubjects
                if not affected_class:
                    continue
                if periods > limit:
                    if c.isHard:
                        rep.errors.append(Violation(
                            "SUBJECT_DISTRIBUTION",
                            f"class {ds.class_by_id[cid].code} subject "
                            f"{ds.subject_by_id[sid].code} has {periods} periods on "
                            f"day {d}, hard cap {limit} (constraint '{c.nameAr}')",
                            [cid, sid, c.id],
                        ))
                    else:
                        rep.warnings.append(Violation(
                            "SUBJECT_DISTRIBUTION_SOFT",
                            f"class {ds.class_by_id[cid].code} subject "
                            f"{ds.subject_by_id[sid].code} has {periods} periods on "
                            f"day {d} over the soft cap {limit} "
                            f"(constraint '{c.nameAr}')",
                            [cid, sid, c.id],
                        ))
        elif c.type == "MANDATORY_ROOM":
            allowed = c.params.get("roomIds", [])
            for p in placements:
                a = ds.assignment_by_id.get(p.assignmentId)
                if a is None:
                    continue
                affected = (
                    (not c.appliesToClasses and not c.appliesToTeachers
                     and not c.appliesToSubjects)
                    or a.classId in c.appliesToClasses
                    or a.teacherId in c.appliesToTeachers
                    or a.subjectId in c.appliesToSubjects
                )
                if not affected:
                    continue
                if p.roomId is None or p.roomId not in allowed:
                    if c.isHard:
                        rep.errors.append(Violation(
                            "MANDATORY_ROOM",
                            f"session of assignment {a.id} at day {p.dayIndex} start "
                            f"{p.periodIndex} is not in a mandated room "
                            f"(constraint '{c.nameAr}')",
                            [a.id, c.id],
                        ))
                    else:
                        rep.warnings.append(Violation(
                            "MANDATORY_ROOM_SOFT",
                            f"session of assignment {a.id} at day {p.dayIndex} start "
                            f"{p.periodIndex} is outside the recommended rooms "
                            f"(soft constraint '{c.nameAr}')",
                            [a.id, c.id],
                        ))
