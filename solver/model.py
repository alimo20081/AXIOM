"""AXIOM — CP-SAT model construction (Phase E2; ADR-003/011/020).

Architecture note (scalability): every placement variable is indexed ONCE
into (class|teacher|room, day, orderIndex) buckets at build time; all
constraint construction walks the buckets instead of rescanning the full
placement set, so model construction stays near-linear in the number of
placement variables (the 24-class benchmark builds in well under a second).

Formulation summary:
  * one SESSION SLOT per assignment per possible session (max = remaining
    weekly periods; unused slots take EMPTY — session COUNT is variable);
  * a PLACEMENT bool per (assignment, session, day, start, length, room?)
    where room is None when the assignment has no room policy or the room
    mode allows no-room; placements exist for every structurally legal
    block (consecutive TEACHING periods, length within policy) — hard
    availability rules are posted as CONSTRAINTS, not filtered away, so the
    same builder produces the switchable explanation model;
  * EXACT weekly totals: Σ length×placement + Σ lock lengths == weeklyPeriods;
  * collision-freedom (class / teacher / room) at (day, orderIndex) — these
    are PHYSICAL constraints and are never switchable in the explanation
    model (rule 28: no exception ever bypasses a physical collision);
  * administrative constraints (hard = model constraints, soft = penalties);
  * teacher demand preferences (MANDATORY already became hard
    unavailability in the dataset; STRONG/FLEXIBLE are penalties);
  * lexicographic hooks: per-teacher preference penalties feed L1 (max-min
    fairness, exact integer normalization on the lcm scale), everything
    feeds L2 (total penalty).

Hard constraints are NEVER demoted into the objective (ADR-011): an
infeasible model stays infeasible and gets an explanation (explain.py).

Penalty weights (documented constants; per PERIOD unless stated):
  demand STRONG = 10, FLEXIBLE = 3 (dataset.ts is the source of truth)
  gaps in teacher day            = 2 per idle teaching period between lessons
  daily-load imbalance           = 1 per pairwise |load_d - load_d'| unit
  same class+subject twice a day = 3 per extra session
  preferred room not used        = 5 per period
  soft admin constraints         = their configured weight per violation unit
"""

from __future__ import annotations

from dataclasses import dataclass, field
from math import gcd

from ortools.sat.python import cp_model

from .contract import Dataset, Lock, Options, Preference

# documented penalty weights (module constants — do not inline magic numbers)
W_GAP = 2
W_BALANCE = 1
W_SAME_DAY_DUP = 3
W_ROOM_PREF = 5


class BuildError(Exception):
    """A hard configuration conflict found while constructing the model."""


@dataclass
class Element:
    """A switchable hard-constraint element (explanation granularity)."""

    id: str
    type: str
    message_en: str
    message_ar: str
    entity_ids: list[str]


@dataclass
class Entry:
    """One indexed placement variable with parsed coordinates."""

    assignment_id: str
    slot_index: int
    day: int
    start: int
    length: int
    room: str | None
    var: object


@dataclass
class SessionSlot:
    assignment_id: str
    index: int  # slot index within the assignment
    pinned: Lock | None
    vars: dict = field(default_factory=dict)  # placement key -> BoolVar
    empty_var: object = None


def _is_zero(expr) -> bool:
    """True when an expression helper returned the literal int 0 (no terms)."""
    return isinstance(expr, int) and expr == 0


class SchedulingModel:
    def __init__(self, ds: Dataset, options: Options, explain: bool = False):
        self.ds = ds
        self.options = options
        self.explain = explain
        self.model = cp_model.CpModel()
        self.slots: list[SessionSlot] = []
        self.slots_by_assignment: dict[str, list[SessionSlot]] = {}
        self.elements: list[Element] = []
        self.switch_vars: dict[str, object] = {}  # element id -> BoolVar
        self.entries: list[Entry] = []
        # penalty bookkeeping
        self.penalty_components: dict[str, object] = {}
        self.pref_penalty_by_teacher: dict[str, object] = {}
        self.teacher_weekly_periods: dict[str, int] = {}
        self.locks_by_assignment: dict[str, list[Lock]] = {}
        self.pref_vars: dict = {}  # teacher id -> preference-penalty IntVar (L1)
        self._objectives_built = False
        # structural helpers
        self._teaching_orders: list[int] = sorted(
            p.orderIndex for p in ds.periods if p.kind == "TEACHING"
        )
        self._teaching_runs = self._consecutive_runs(self._teaching_orders)
        self._school_days: list[int] = sorted(ds.schoolDays)

    # ── structure helpers ──────────────────────────────────────────────────

    @staticmethod
    def _consecutive_runs(orders: list[int]) -> list[list[int]]:
        """Maximal runs of +1-consecutive order indexes (breaks split runs)."""
        runs: list[list[int]] = []
        for o in orders:
            if runs and o == runs[-1][-1] + 1:
                runs[-1].append(o)
            else:
                runs.append([o])
        return runs

    def _valid_starts(self, length: int) -> list[tuple[int, list[int]]]:
        """(start, covered orders) for blocks of `length` that fit a run."""
        out = []
        for run in self._teaching_runs:
            if len(run) >= length:
                for i in range(len(run) - length + 1):
                    out.append((run[i], run[i:i + length]))
        return out

    def _switch(self, elem: Element):
        """Register a switchable element; returns the literal to enforce with
        (None in normal mode = enforce unconditionally)."""
        self.elements.append(elem)
        if self.explain:
            b = self.model.NewBoolVar(f"sw_{elem.id}")
            self.switch_vars[elem.id] = b
            return b
        return None

    # ── main build ─────────────────────────────────────────────────────────

    def build(self, include_objectives: bool = True) -> "SchedulingModel":
        ds = self.ds
        self._build_lock_index()
        self._build_sessions()
        self._build_index()
        self._weekly_totals()
        self._collision_freedom()
        self._teacher_availability()
        self._room_availability()
        self._admin_constraints()
        if include_objectives:
            self.build_objectives()
        return self

    def build_objectives(self) -> "SchedulingModel":
        """Attach soft-penalty auxiliaries after a feasibility-only solve.

        These variables do not affect hard feasibility. Deferring them keeps
        the first-solution search focused on the placement model instead of
        spending propagation/search effort on optimization bookkeeping.
        """
        if self._objectives_built:
            return self
        self._demand_preferences()
        self._quality_penalties()
        self._record_teacher_scales()
        self._objectives_built = True
        return self

    def _build_lock_index(self) -> None:
        for l in self.ds.locks:
            self.locks_by_assignment.setdefault(l.assignmentId, []).append(l)
        for aid, locks in self.locks_by_assignment.items():
            a = self.ds.assignment_by_id.get(aid)
            if a is None:
                continue
            total_lock = sum(l.length for l in locks)
            if total_lock > a.weeklyPeriods:
                raise BuildError(
                    f"assignment {a.id}: locked lessons consume {total_lock} periods "
                    f"but only {a.weeklyPeriods} are required"
                )
            locks.sort(key=lambda l: (l.dayIndex, l.periodIndex))

    # ── session slots, placements, and the placement index ────────────────

    def _room_choices(self, a) -> list:
        if a.roomMode == "REQUIRED":
            return list(a.roomCandidates)
        if a.roomMode == "PREFERRED":
            return list(a.roomCandidates) + [None]
        return [None]

    def _all_placements(self, a) -> list[tuple[int, int, int, object]]:
        """(day, start, length, room) for every structurally legal placement."""
        out = []
        for length in range(1, a.maxBlockLength + 1):
            for start, _covered in self._valid_starts(length):
                for d in self._school_days:
                    for r in self._room_choices(a):
                        out.append((d, start, length, r))
        return out

    def _build_sessions(self) -> None:
        ds = self.ds
        for a in ds.assignments:
            locks = self.locks_by_assignment.get(a.id, [])
            locked_total = sum(l.length for l in locks)
            n_pinned = len(locks)
            n_free = a.weeklyPeriods - locked_total
            placements = self._all_placements(a)
            slots: list[SessionSlot] = []

            for j, lock in enumerate(locks):
                slot = SessionSlot(assignment_id=a.id, index=j, pinned=lock)
                wanted = (lock.dayIndex, lock.periodIndex, lock.length, lock.roomId)
                if wanted not in placements:
                    raise BuildError(
                        f"assignment {a.id}: locked lesson (day {lock.dayIndex}, start "
                        f"{lock.periodIndex}, length {lock.length}, room {lock.roomId}) "
                        f"is not a legal placement under the current configuration "
                        f"(LOCK_UNPLACEABLE)"
                    )
                for p in placements:
                    key = self._key(p)
                    slot.vars[key] = self.model.NewBoolVar(f"x_{a.id}_{j}_{key}")
                slot.empty_var = self.model.NewBoolVar(f"e_{a.id}_{j}")
                self.model.AddExactlyOne(list(slot.vars.values()) + [slot.empty_var])
                # pin to the lock placement
                self.model.Add(slot.vars[self._key(wanted)] == 1)
                slots.append(slot)

            for j in range(n_free):
                slot = SessionSlot(assignment_id=a.id, index=n_pinned + j, pinned=None)
                for p in placements:
                    key = self._key(p)
                    slot.vars[key] = self.model.NewBoolVar(
                        f"x_{a.id}_{n_pinned + j}_{key}"
                    )
                slot.empty_var = self.model.NewBoolVar(f"e_{a.id}_{n_pinned + j}")
                self.model.AddExactlyOne(list(slot.vars.values()) + [slot.empty_var])
                slots.append(slot)

            # symmetry breaking among FREE slots: key-value ordering with
            # EMPTY as the largest key (pinned slots are excluded — locks are
            # fixed payload and must not constrain free sessions' order)
            free = [s for s in slots if s.pinned is None]
            for prev, cur in zip(free, free[1:]):
                self.model.Add(self._kv_expr(cur) >= self._kv_expr(prev))

            self.slots.extend(slots)
            self.slots_by_assignment[a.id] = slots

            # index entries once (with parsed coordinates)
            for slot in slots:
                for key, var in slot.vars.items():
                    d, s, L, r = self._parse_key(key)
                    self.entries.append(
                        Entry(a.id, slot.index, d, s, L, r, var)
                    )

    def _build_index(self) -> None:
        """Bucket the placement entries by every key the constraints need."""
        self.by_assignment: dict[str, list[Entry]] = {}
        self.by_teacher: dict[str, list[Entry]] = {}
        self.by_class: dict[str, list[Entry]] = {}
        self.by_class_day_order: dict[tuple, list[Entry]] = {}
        self.by_teacher_day_order: dict[tuple, list[Entry]] = {}
        self.by_room_day_order: dict[tuple, list[Entry]] = {}
        self.by_teacher_day: dict[tuple, list[Entry]] = {}
        self.by_class_day: dict[tuple, list[Entry]] = {}
        self.by_class_subject_day: dict[tuple, list[Entry]] = {}
        assignment_by_id = self.ds.assignment_by_id
        for e in self.entries:
            a = assignment_by_id[e.assignment_id]
            self.by_assignment.setdefault(e.assignment_id, []).append(e)
            self.by_teacher.setdefault(a.teacherId, []).append(e)
            self.by_class.setdefault(a.classId, []).append(e)
            for o in range(e.start, e.start + e.length):
                self.by_class_day_order.setdefault((a.classId, e.day, o), []).append(e)
                self.by_teacher_day_order.setdefault((a.teacherId, e.day, o), []).append(e)
                if e.room is not None:
                    self.by_room_day_order.setdefault((e.room, e.day, o), []).append(e)
            self.by_teacher_day.setdefault((a.teacherId, e.day), []).append(e)
            self.by_class_day.setdefault((a.classId, e.day), []).append(e)
            self.by_class_subject_day.setdefault((a.classId, a.subjectId, e.day), []).append(e)

    def _key(self, key: tuple) -> str:
        d, s, L, r = key
        return f"{d}|{s}|{L}|{r if r is not None else '-'}"

    def _kv_expr(self, slot: SessionSlot):
        """Integer key of a slot: day*1000 + start for placements, 10**6 for
        EMPTY (empty slots sort last)."""
        terms = []
        for key_str, var in slot.vars.items():
            d, s = key_str.split("|")[0], key_str.split("|")[1]
            terms.append((int(d) * 1000 + int(s), var))
        return cp_model.LinearExpr.WeightedSum(
            [v for _, v in terms] + [slot.empty_var],
            [w for w, _ in terms] + [10**6],
        )

    def _parse_key(self, key_str: str) -> tuple[int, int, int, str | None]:
        d, s, L, r = key_str.split("|")
        return int(d), int(s), int(L), (None if r == "-" else r)

    # ── exact weekly totals ─────────────────────────────────────────────────

    def _weekly_totals(self) -> None:
        for a in self.ds.assignments:
            locks = self.locks_by_assignment.get(a.id, [])
            locked_total = sum(l.length for l in locks)
            cls = self.ds.class_by_id.get(a.classId)
            subj = self.ds.subject_by_id.get(a.subjectId)
            elem = Element(
                id=f"weekly:{a.id}",
                type="WEEKLY_TOTAL",
                message_en=(
                    f"Class {cls.code if cls else a.classId} requires "
                    f"{a.weeklyPeriods} weekly teaching periods of "
                    f"{subj.nameEn if subj else a.subjectId}"
                ),
                message_ar=(
                    f"الصف {cls.code if cls else a.classId} يحتاج "
                    f"{a.weeklyPeriods} حصة أسبوعية من "
                    f"{subj.nameAr if subj else a.subjectId}"
                ),
                entity_ids=[a.id, a.classId, a.subjectId],
            )
            lit = self._switch(elem)
            entries = [
                e for e in self.by_assignment.get(a.id, [])
                if e.slot_index >= len(locks)
            ]
            # The exact equality is ALWAYS posted (audit D2): when an
            # assignment has NO structurally legal placements, `entries` is
            # empty and the constraint degenerates to
            # locked_total == weeklyPeriods — INFEASIBLE (correctly) when
            # required lessons remain unplaced. Required lessons can never
            # be silently omitted from a "feasible" timetable.
            if entries:
                total = cp_model.LinearExpr.WeightedSum(
                    [e.var for e in entries], [e.length for e in entries]
                )
                cstr = self.model.Add(total + locked_total == a.weeklyPeriods)
            else:
                cstr = self.model.Add(locked_total == a.weeklyPeriods)
            if lit is not None:
                cstr.OnlyEnforceIf(lit)

    # ── collision-freedom (physical — NEVER switchable, rule 28) ──────────

    def _collision_freedom(self) -> None:
        # Under requireFullCoverage the per-cell AtMostOne for CLASS cells is
        # mathematically an ExactlyOne: diagnostics guarantee each class's
        # weekly lesson periods equal its teaching-slot capacity, weekly
        # totals place exactly that many periods, and placements only cover
        # valid teaching cells — so every cell is covered exactly once.
        # Posting the implied equality explicitly is redundant but gives
        # CP-SAT a direct channeling constraint; without it the first-solution
        # search on tight full-coverage schools (24-class benchmark) could not
        # propagate occupancy and returned UNKNOWN long before finding a
        # feasible timetable.
        full_coverage = self.ds.requireFullCoverage
        for _key_, entries in self.by_class_day_order.items():
            if full_coverage:
                self.model.AddExactlyOne([e.var for e in entries])
            elif len(entries) > 1:
                self.model.AddAtMostOne([e.var for e in entries])
        for _key_, entries in self.by_teacher_day_order.items():
            if len(entries) > 1:
                self.model.AddAtMostOne([e.var for e in entries])
        for _key_, entries in self.by_room_day_order.items():
            if len(entries) > 1:
                self.model.AddAtMostOne([e.var for e in entries])
        self._coverage_redundant_daily_totals()

    def _coverage_redundant_daily_totals(self) -> None:
        """Implied per-(class, day) exact occupancy under full coverage.

        Weekly totals (== capacity), per-cell AtMostOne, and the daily cell
        count (teaching periods are a per-day template) imply that each class
        occupies EXACTLY len(teaching_orders) periods every school day.
        Posting the implied equality gives the LP relaxation a strong daily
        channeling constraint; it costs nothing (0 new variables) and is
        skipped entirely for non-full-coverage datasets.
        """
        if not self.ds.requireFullCoverage:
            return
        per_day = len(self._teaching_orders)
        if per_day == 0:
            return
        by_class_day: dict[tuple[str, int], list[Entry]] = {}
        for e in self.entries:
            cid = self.ds.assignment_by_id[e.assignment_id].classId
            by_class_day.setdefault((cid, e.day), []).append(e)
        for (_cid, _day), entries in by_class_day.items():
            self.model.Add(
                cp_model.LinearExpr.WeightedSum(
                    [e.var for e in entries], [e.length for e in entries]
                )
                == per_day
            )

    # ── teacher availability (record + approved demands + FORBIDDEN_SLOT) ──

    def _teacher_availability(self) -> None:
        ds = self.ds
        for t in ds.teachers:
            if t.unavailableDays or t.unavailablePeriods:
                elem = Element(
                    id=f"avail_record:{t.id}",
                    type="TEACHER_AVAILABILITY_RECORD",
                    message_en=(
                        f"Teacher {t.nameEn} is unavailable "
                        f"{self._describe_unavailability(t.unavailableDays, t.unavailablePeriods, 'en')}"
                    ),
                    message_ar=(
                        f"المعلم {t.nameAr} غير متاح "
                        f"{self._describe_unavailability(t.unavailableDays, t.unavailablePeriods, 'ar')}"
                    ),
                    entity_ids=[t.id],
                )
                lit = self._switch(elem)
                blocked = self._blocked_slots_from_availability(
                    t.unavailableDays, t.unavailablePeriods
                )
                self._forbid_teacher_slots(t.id, blocked, lit)

        for i, h in enumerate(ds.hardUnavailability):
            t = ds.teacher_by_id.get(h.teacherId)
            name = t.nameEn if t else h.teacherId
            name_ar = t.nameAr if t else h.teacherId
            elem = Element(
                id=f"avail_demand:{h.teacherId}:{i}",
                type="TEACHER_DEMAND_UNAVAILABILITY",
                message_en=(
                    f"Teacher {name} has an APPROVED demand making them unavailable "
                    f"{self._describe_unavailability(h.days or [], [{'day': h.day, 'periods': h.periods}] if h.day is not None else [], 'en')}"
                ),
                message_ar=(
                    f"المعلم {name_ar} لديه طلب معتمد يجعله غير متاح "
                    f"{self._describe_unavailability(h.days or [], [{'day': h.day, 'periods': h.periods}] if h.day is not None else [], 'ar')}"
                ),
                entity_ids=[h.teacherId],
            )
            lit = self._switch(elem)
            days = h.days or []
            entries_spec = [{"day": h.day, "periods": h.periods}] if h.day is not None else []
            blocked = self._blocked_slots_from_availability(days, entries_spec)
            self._forbid_teacher_slots(h.teacherId, blocked, lit)

        for c in ds.constraints:
            if c.type != "FORBIDDEN_SLOT" or not c.isHard:
                continue
            periods = [p for p in c.params.get("periods", []) if isinstance(p, int)]
            if not periods:
                continue
            days = [d for d in c.params.get("days", []) if isinstance(d, int)] or self._school_days
            blocked = {(d, o) for d in days for o in periods}
            elem = Element(
                id=f"forbidden:{c.id}",
                type="FORBIDDEN_SLOT",
                message_en=f"Constraint '{c.nameEn or c.nameAr}' forbids period(s) {periods} on day(s) {days}",
                message_ar=f"قيد «{c.nameAr}» يمنع الحصص {periods} في الأيام {days}",
                entity_ids=[c.id],
            )
            lit = self._switch(elem)

            # Applicability = OR over ALL target lists — EXACTLY the
            # independent validator's semantics (audit D3): no targets =
            # school-wide (every placement); a placement is affected when
            # its assignment's class/teacher/subject is targeted OR its own
            # room is targeted. Mixed target lists accumulate.
            assignment_by_id = ds.assignment_by_id
            no_targets = not (
                c.appliesToTeachers or c.appliesToClasses
                or c.appliesToSubjects or c.appliesToRooms
            )
            affected_classes = set(c.appliesToClasses)
            affected_subjects = set(c.appliesToSubjects)
            affected_teachers = set(c.appliesToTeachers)
            affected_rooms = set(c.appliesToRooms)
            vs = []
            for e in self.entries:
                a = assignment_by_id[e.assignment_id]
                affected = (
                    no_targets
                    or a.classId in affected_classes
                    or a.teacherId in affected_teachers
                    or a.subjectId in affected_subjects
                    or (e.room is not None and e.room in affected_rooms)
                )
                if not affected:
                    continue
                if any((e.day, o) in blocked for o in range(e.start, e.start + e.length)):
                    vs.append(e.var)
            if vs:
                cstr = self.model.Add(sum(vs) == 0)
                if lit is not None:
                    cstr.OnlyEnforceIf(lit)

    def _describe_unavailability(self, days: list[int], entries: list[dict], lang: str) -> str:
        day_names_en = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
        day_names_ar = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"]
        parts_en: list[str] = []
        parts_ar: list[str] = []
        for d in days:
            parts_en.append(f"all {day_names_en[d] if 0 <= d <= 6 else d}")
            parts_ar.append(f"كل {day_names_ar[d] if 0 <= d <= 6 else d}")
        for e in entries:
            day = e.get("day")
            periods = e.get("periods", [])
            if day is not None:
                parts_en.append(f"period(s) {periods} on {day_names_en[day] if 0 <= day <= 6 else day}")
                parts_ar.append(f"الحصة/الحصص {periods} يوم {day_names_ar[day] if 0 <= day <= 6 else day}")
        return "; ".join(parts_en) if lang == "en" else "; ".join(parts_ar)

    def _blocked_slots_from_availability(
        self, days: list[int], entries: list[dict]
    ) -> set[tuple[int, int]]:
        blocked: set[tuple[int, int]] = set()
        for d in days:
            if d in self.ds.schoolDays:
                for o in self._teaching_orders:
                    blocked.add((d, o))
        for e in entries:
            day = e.get("day")
            periods = e.get("periods", [])
            if day is not None and day in self.ds.schoolDays:
                for o in periods:
                    if o in self._teaching_orders:
                        blocked.add((day, o))
        return blocked

    def _forbid_teacher_slots(self, teacher_id: str, blocked: set[tuple[int, int]], lit) -> None:
        if not blocked:
            return
        vs = []
        for e in self.by_teacher.get(teacher_id, []):
            if any((e.day, o) in blocked for o in range(e.start, e.start + e.length)):
                vs.append(e.var)
        if vs:
            cstr = self.model.Add(sum(vs) == 0)
            if lit is not None:
                cstr.OnlyEnforceIf(lit)

    # ── room availability ───────────────────────────────────────────────────

    def _room_availability(self) -> None:
        for r in self.ds.rooms:
            if not r.unavailablePeriods:
                continue
            blocked = self._blocked_slots_from_availability([], r.unavailablePeriods)
            if not blocked:
                continue
            elem = Element(
                id=f"room_avail:{r.id}",
                type="ROOM_AVAILABILITY",
                message_en=f"Room {r.code} is unavailable {self._describe_unavailability([], r.unavailablePeriods, 'en')}",
                message_ar=f"القاعة {r.code} غير متاحة {self._describe_unavailability([], r.unavailablePeriods, 'ar')}",
                entity_ids=[r.id],
            )
            lit = self._switch(elem)
            vs = []
            for e in self.entries:
                if e.room != r.id:
                    continue
                if any((e.day, o) in blocked for o in range(e.start, e.start + e.length)):
                    vs.append(e.var)
            if vs:
                cstr = self.model.Add(sum(vs) == 0)
                if lit is not None:
                    cstr.OnlyEnforceIf(lit)

    # ── administrative constraints ──────────────────────────────────────────

    def _load_expr(self, teacher_or_class: str, kind: str, day: int | None = None):
        """Linear expression: periods taught (teacher) or hosted (class),
        optionally on one day."""
        if kind == "teacher":
            if day is not None:
                entries = self.by_teacher_day.get((teacher_or_class, day), [])
            else:
                entries = self.by_teacher.get(teacher_or_class, [])
        else:
            if day is not None:
                entries = self.by_class_day.get((teacher_or_class, day), [])
            else:
                entries = self.by_class.get(teacher_or_class, [])
        if not entries:
            return 0
        return cp_model.LinearExpr.WeightedSum(
            [e.var for e in entries], [e.length for e in entries]
        )

    def _session_count_expr(self, class_id: str, subject_id: str, day: int):
        """Count of SESSIONS of (class, subject) on a day (not periods)."""
        entries = self.by_class_subject_day.get((class_id, subject_id, day), [])
        if not entries:
            return 0
        return cp_model.LinearExpr.WeightedSum(
            [e.var for e in entries], [1] * len(entries)
        )

    def _admin_constraints(self) -> None:
        ds = self.ds
        for t in ds.teachers:
            if t.maxWeeklyLessons is None:
                continue
            elem = Element(
                id=f"cap_field:{t.id}",
                type="MAX_WEEKLY_LOAD",
                message_en=f"Teacher {t.nameEn} has a hard weekly cap of {t.maxWeeklyLessons} periods",
                message_ar=f"المعلم {t.nameAr} له حد أقصى {t.maxWeeklyLessons} حصة أسبوعياً",
                entity_ids=[t.id],
            )
            lit = self._switch(elem)
            cstr = self.model.Add(self._load_expr(t.id, "teacher") <= t.maxWeeklyLessons)
            if lit is not None:
                cstr.OnlyEnforceIf(lit)
        for c in ds.constraints:
            if not c.isHard:
                continue
            if c.type == "MAX_WEEKLY_LOAD":
                limit = c.params.get("maxLessons")
                if not isinstance(limit, int):
                    continue
                elem = Element(
                    id=f"cap:{c.id}",
                    type="MAX_WEEKLY_LOAD",
                    message_en=f"Constraint '{c.nameEn or c.nameAr}' caps weekly teaching at {limit} periods",
                    message_ar=f"قيد «{c.nameAr}» يحدد الحد الأقصى {limit} حصة أسبوعياً",
                    entity_ids=[c.id],
                )
                lit = self._switch(elem)
                for tid in c.appliesToTeachers:
                    cstr = self.model.Add(self._load_expr(tid, "teacher") <= limit)
                    if lit is not None:
                        cstr.OnlyEnforceIf(lit)
            elif c.type == "MAX_DAILY_LESSONS":
                limit = c.params.get("maxLessons")
                if not isinstance(limit, int):
                    continue
                elem = Element(
                    id=f"admin:{c.id}",
                    type="MAX_DAILY_LESSONS",
                    message_en=f"Constraint '{c.nameEn or c.nameAr}' caps daily lessons at {limit} periods",
                    message_ar=f"قيد «{c.nameAr}» يحدد {limit} حصة كحد أقصى يومياً",
                    entity_ids=[c.id],
                )
                lit = self._switch(elem)
                for tid in c.appliesToTeachers:
                    for d in self._school_days:
                        cstr = self.model.Add(self._load_expr(tid, "teacher", d) <= limit)
                        if lit is not None:
                            cstr.OnlyEnforceIf(lit)
                for cid in c.appliesToClasses:
                    for d in self._school_days:
                        cstr = self.model.Add(self._load_expr(cid, "class", d) <= limit)
                        if lit is not None:
                            cstr.OnlyEnforceIf(lit)
            elif c.type == "MIN_DAILY_LESSONS":
                mn = c.params.get("minLessons")
                if not isinstance(mn, int):
                    continue
                elem = Element(
                    id=f"admin:{c.id}",
                    type="MIN_DAILY_LESSONS",
                    message_en=f"Constraint '{c.nameEn or c.nameAr}' requires at least {mn} periods each school day",
                    message_ar=f"قيد «{c.nameAr}» يتطلب {mn} حصة على الأقل كل يوم دراسي",
                    entity_ids=[c.id],
                )
                lit = self._switch(elem)
                for tid in c.appliesToTeachers:
                    for d in self._school_days:
                        cstr = self.model.Add(self._load_expr(tid, "teacher", d) >= mn)
                        if lit is not None:
                            cstr.OnlyEnforceIf(lit)
                for cid in c.appliesToClasses:
                    for d in self._school_days:
                        cstr = self.model.Add(self._load_expr(cid, "class", d) >= mn)
                        if lit is not None:
                            cstr.OnlyEnforceIf(lit)
            elif c.type == "MAX_CONSECUTIVE_PERIODS":
                limit = c.params.get("maxPeriods")
                if not isinstance(limit, int):
                    continue
                elem = Element(
                    id=f"admin:{c.id}",
                    type="MAX_CONSECUTIVE_PERIODS",
                    message_en=f"Constraint '{c.nameEn or c.nameAr}' allows at most {limit} consecutive periods",
                    message_ar=f"قيد «{c.nameAr}» يسمح بحد أقصى {limit} حصة متتالية",
                    entity_ids=[c.id],
                )
                lit = self._switch(elem)
                for tid in c.appliesToTeachers:
                    self._consecutive_limit(tid, limit, lit)
            elif c.type == "SUBJECT_DISTRIBUTION":
                limit = c.params.get("maxPerDay")
                if not isinstance(limit, int):
                    continue
                elem = Element(
                    id=f"admin:{c.id}",
                    type="SUBJECT_DISTRIBUTION",
                    message_en=f"Constraint '{c.nameEn or c.nameAr}' spreads the subject to at most {limit} periods per day per class",
                    message_ar=f"قيد «{c.nameAr}» يوزع المادة بحد أقصى {limit} حصة يومياً لكل صف",
                    entity_ids=[c.id],
                )
                lit = self._switch(elem)
                for (cid, sid, d), entries in self.by_class_subject_day.items():
                    affected = (cid in c.appliesToClasses) or (sid in c.appliesToSubjects) or (
                        not c.appliesToClasses and not c.appliesToSubjects
                    )
                    if not affected:
                        continue
                    expr = cp_model.LinearExpr.WeightedSum(
                        [e.var for e in entries], [e.length for e in entries]
                    )
                    cstr = self.model.Add(expr <= limit)
                    if lit is not None:
                        cstr.OnlyEnforceIf(lit)
            else:
                # FORBIDDEN_SLOT handled in _teacher_availability; MANDATORY_ROOM
                # is carried by roomCandidates (dataset builder); OTHER has no
                # solver semantics
                continue

        # Teacher.maxConsecutivePeriods FIELD
        for t in ds.teachers:
            if t.maxConsecutivePeriods is None:
                continue
            elem = Element(
                id=f"consec_field:{t.id}",
                type="MAX_CONSECUTIVE_PERIODS",
                message_en=f"Teacher {t.nameEn} may teach at most {t.maxConsecutivePeriods} consecutive periods",
                message_ar=f"المعلم {t.nameAr} يدرّس {t.maxConsecutivePeriods} حصص متتالية كحد أقصى",
                entity_ids=[t.id],
            )
            lit = self._switch(elem)
            self._consecutive_limit(t.id, t.maxConsecutivePeriods, lit)

    def _consecutive_limit(self, teacher_id: str, limit: int, lit) -> None:
        """At most `limit` consecutive busy teaching periods: for every window
        of limit+1 consecutive teaching periods, not all may be busy. Windows
        do not cross breaks (runs of consecutive order indexes)."""
        busy = self._teacher_busy_vars(teacher_id)
        for d in self._school_days:
            for run in self._teaching_runs:
                if len(run) <= limit:
                    continue
                for i in range(len(run) - limit):
                    window = run[i:i + limit + 1]
                    vs = [busy[(d, o)] for o in window]
                    cstr = self.model.Add(sum(vs) <= limit)
                    if lit is not None:
                        cstr.OnlyEnforceIf(lit)

    def _teacher_busy_vars(self, teacher_id: str) -> dict[tuple[int, int], object]:
        """BoolVar per (day, teaching order) == teacher occupies that slot."""
        cache = getattr(self, "_busy_cache", None)
        if cache is None:
            cache = self._busy_cache = {}
        key = teacher_id
        if key in cache:
            return cache[key]
        out: dict[tuple[int, int], object] = {}
        for d in self._school_days:
            for o in self._teaching_orders:
                b = self.model.NewBoolVar(f"busy_{teacher_id}_{d}_{o}")
                entries = self.by_teacher_day_order.get((teacher_id, d, o), [])
                if entries:
                    self.model.Add(
                        cp_model.LinearExpr.WeightedSum(
                            [e.var for e in entries], [1] * len(entries)
                        )
                        == b
                    )
                else:
                    self.model.Add(b == 0)
                out[(d, o)] = b
        cache[key] = out
        return out

    # ── demand preferences (SOFT — L1 fairness input) ──────────────────────

    def _demand_preferences(self) -> None:
        for p in self.ds.preferences:
            expr = self._preference_penalty(p)
            if expr is None:
                continue
            current = self.pref_penalty_by_teacher.get(p.teacherId)
            self.pref_penalty_by_teacher[p.teacherId] = (
                expr if current is None else current + expr
            )

    def _preference_penalty(self, p: Preference):
        """Linear penalty expression for one preference item (per covered
        PERIOD, weighted)."""
        terms: list[tuple[int, object]] = []
        for e in self.by_teacher.get(p.teacherId, []):
            covered = range(e.start, e.start + e.length)
            if p.kind == "AVOID_DAYS":
                if p.days and e.day not in p.days:
                    terms.append((p.weight * e.length, e.var))
            elif p.kind == "AVOID_PERIODS":
                if p.day is None or p.day == e.day:
                    overlap = [o for o in covered if o in (p.periods or [])]
                    if overlap:
                        terms.append((p.weight * len(overlap), e.var))
            elif p.kind == "DAY":
                if p.days and e.day not in p.days:
                    terms.append((p.weight * e.length, e.var))
            elif p.kind == "PERIOD":
                outside = [o for o in covered if o not in (p.periods or [])]
                if outside:
                    terms.append((p.weight * len(outside), e.var))
            elif p.kind == "BLOCK":
                if e.length > (p.maxBlock or 4):
                    terms.append((p.weight * e.length, e.var))
        if not terms:
            return None
        return cp_model.LinearExpr.WeightedSum(
            [v for _, v in terms], [w for w, _ in terms]
        )

    # ── school-quality penalties (SOFT — L2 input) ──────────────────────────

    def _quality_penalties(self) -> None:
        ds = self.ds
        # gaps in teacher days
        gap_terms: list[object] = []
        for t in ds.teachers:
            busy = self._teacher_busy_vars(t.id)
            for d in self._school_days:
                orders = self._teaching_orders
                n = len(orders)
                if n < 2:
                    continue
                before: list[object] = [None] * n
                after: list[object] = [None] * n
                for i in range(n):
                    b = self.model.NewBoolVar(f"b4_{t.id}_{d}_{i}")
                    earlier = [busy[(d, o)] for o in orders[:i]]
                    if earlier:
                        # EXACT OR (audit D1): the old code only had
                        # b <= sum(earlier) (posted twice), so the solver
                        # could leave `before` false with busy earlier
                        # periods — gaps were never forced and the penalty
                        # component was systematically 0.
                        for v in earlier:
                            self.model.Add(b >= v)
                        self.model.Add(b <= sum(earlier))
                    else:
                        self.model.Add(b == 0)
                    before[i] = b
                for i in range(n):
                    a = self.model.NewBoolVar(f"aft_{t.id}_{d}_{i}")
                    later = [busy[(d, o)] for o in orders[i + 1:]]
                    if later:
                        for v in later:
                            self.model.Add(a >= v)
                        self.model.Add(a <= sum(later))
                    else:
                        self.model.Add(a == 0)
                    after[i] = a
                for i, o in enumerate(orders):
                    g = self.model.NewBoolVar(f"gap_{t.id}_{d}_{o}")
                    # gap = before[i] AND NOT busy[i] AND after[i]
                    self.model.Add(g >= before[i] + (1 - busy[(d, o)]) + after[i] - 2)
                    gap_terms.append(g)
        if gap_terms:
            self.penalty_components["gaps"] = W_GAP * sum(gap_terms)

        # balanced daily teacher load: pairwise |load_d - load_d'|
        load_ub = max(1, len(self._teaching_orders))  # daily load cannot exceed teaching orders per day
        balance_terms: list[object] = []
        for t in ds.teachers:
            loads = []
            for d in self._school_days:
                ld = self.model.NewIntVar(0, load_ub, f"load_{t.id}_{d}")
                self.model.Add(ld == self._load_expr(t.id, "teacher", d))
                loads.append(ld)
            for i in range(len(loads)):
                for j in range(i + 1, len(loads)):
                    diff = self.model.NewIntVar(0, load_ub, f"diff_{t.id}_{i}_{j}")
                    self.model.AddAbsEquality(diff, loads[i] - loads[j])
                    balance_terms.append(diff)
        if balance_terms:
            self.penalty_components["balance"] = W_BALANCE * sum(balance_terms)

        # same class+subject with more than one session on one day
        dup_ub = max(
            20,
            max((a.weeklyPeriods for a in ds.assignments), default=20),
        )
        dup_terms: list[object] = []
        for (cid, sid, d), entries in self.by_class_subject_day.items():
            cnt = self._session_count_expr(cid, sid, d)
            if _is_zero(cnt):
                continue
            extra = self.model.NewIntVar(0, dup_ub, f"dup_{cid}_{sid}_{d}")
            self.model.Add(extra >= cnt - 1)
            self.model.Add(extra >= 0)
            dup_terms.append(extra)
        if dup_terms:
            self.penalty_components["sameDayDup"] = W_SAME_DAY_DUP * sum(dup_terms)

        # preferred room not used
        room_terms: list[object] = []
        for a in ds.assignments:
            if a.preferredRoomId is None or a.roomMode != "PREFERRED":
                continue
            for e in self.by_assignment.get(a.id, []):
                if e.room != a.preferredRoomId:
                    room_terms.append(e.length * e.var)
        if room_terms:
            self.penalty_components["roomPref"] = W_ROOM_PREF * sum(room_terms)

        # soft admin constraints
        for c in ds.constraints:
            if c.isHard:
                continue
            expr = self._soft_admin_constraint(c)
            if expr is not None:
                self.penalty_components[f"admin:{c.id}"] = expr

    def _soft_admin_constraint(self, c, register: bool = True):
        """Penalty expression for a SOFT admin constraint (per configured
        weight per violation unit)."""
        ds = self.ds
        weight = c.weight or 0
        if weight <= 0:
            return None
        # derived bounds (audit D4): DAILY loads/excesses cannot exceed the
        # number of teaching orders in a day; WEEKLY load excesses cannot
        # exceed the weekly slot capacity (orders x school days);
        # subject-day loads cannot exceed the largest weekly requirement
        load_ub_w = max(1, len(self._teaching_orders))
        weekly_ub_w = load_ub_w * max(1, len(self._school_days))
        dup_ub_w = max(
            20,
            max((a.weeklyPeriods for a in ds.assignments), default=20),
        )
        terms: list[object] = []
        if c.type == "MAX_WEEKLY_LOAD":
            limit = c.params.get("maxLessons")
            if isinstance(limit, int):
                for tid in c.appliesToTeachers:
                    load = self._load_expr(tid, "teacher")
                    if _is_zero(load):
                        continue
                    excess = self.model.NewIntVar(0, weekly_ub_w, f"excw_{c.id}_{tid}")
                    self.model.Add(excess >= load - limit)
                    terms.append(excess)
        elif c.type == "MAX_DAILY_LESSONS":
            limit = c.params.get("maxLessons")
            if isinstance(limit, int):
                for tid in c.appliesToTeachers:
                    for d in self._school_days:
                        load = self._load_expr(tid, "teacher", d)
                        if _is_zero(load):
                            continue
                        excess = self.model.NewIntVar(0, load_ub_w, f"excd_{c.id}_{tid}_{d}")
                        self.model.Add(excess >= load - limit)
                        terms.append(excess)
                for cid in c.appliesToClasses:
                    for d in self._school_days:
                        load = self._load_expr(cid, "class", d)
                        if _is_zero(load):
                            continue
                        excess = self.model.NewIntVar(0, load_ub_w, f"excd_{c.id}_{cid}_{d}")
                        self.model.Add(excess >= load - limit)
                        terms.append(excess)
        elif c.type == "MIN_DAILY_LESSONS":
            mn = c.params.get("minLessons")
            if isinstance(mn, int):
                for tid in c.appliesToTeachers:
                    for d in self._school_days:
                        load = self._load_expr(tid, "teacher", d)
                        if _is_zero(load):
                            continue
                        deficit = self.model.NewIntVar(0, load_ub_w, f"defd_{c.id}_{tid}_{d}")
                        self.model.Add(deficit >= mn - load)
                        terms.append(deficit)
                for cid in c.appliesToClasses:
                    for d in self._school_days:
                        load = self._load_expr(cid, "class", d)
                        if _is_zero(load):
                            continue
                        deficit = self.model.NewIntVar(0, load_ub_w, f"defd_{c.id}_{cid}_{d}")
                        self.model.Add(deficit >= mn - load)
                        terms.append(deficit)
        elif c.type == "MAX_CONSECUTIVE_PERIODS":
            limit = c.params.get("maxPeriods")
            if isinstance(limit, int):
                for tid in c.appliesToTeachers:
                    busy = self._teacher_busy_vars(tid)
                    for d in self._school_days:
                        for run in self._teaching_runs:
                            if len(run) <= limit:
                                continue
                            for i in range(len(run) - limit):
                                window = run[i:i + limit + 1]
                                z = self.model.NewBoolVar(f"cw_{c.id}_{tid}_{d}_{i}")
                                self.model.Add(sum(busy[(d, o)] for o in window) >= (limit + 1) * z)
                                terms.append(z)
        elif c.type == "FORBIDDEN_SLOT":
            periods = [p for p in c.params.get("periods", []) if isinstance(p, int)]
            days = [d for d in c.params.get("days", []) if isinstance(d, int)] or self._school_days
            if periods:
                # OR over ALL target lists — same semantics as the hard
                # branch and the validator (audit D3)
                no_targets = not (
                    c.appliesToClasses or c.appliesToTeachers
                    or c.appliesToSubjects or c.appliesToRooms
                )
                affected_classes = set(c.appliesToClasses)
                affected_teachers = set(c.appliesToTeachers)
                affected_subjects = set(c.appliesToSubjects)
                affected_rooms = set(c.appliesToRooms)
                for e in self.entries:
                    a = ds.assignment_by_id[e.assignment_id]
                    affected = (
                        no_targets
                        or a.classId in affected_classes
                        or a.teacherId in affected_teachers
                        or a.subjectId in affected_subjects
                        or (e.room is not None and e.room in affected_rooms)
                    )
                    if not affected:
                        continue
                    if e.day in days:
                        overlap = [o for o in range(e.start, e.start + e.length) if o in periods]
                        if overlap:
                            terms.append(len(overlap) * e.var)
        elif c.type == "SUBJECT_DISTRIBUTION":
            limit = c.params.get("maxPerDay")
            if isinstance(limit, int):
                for (cid, sid, d), entries in self.by_class_subject_day.items():
                    affected = (cid in c.appliesToClasses) or (sid in c.appliesToSubjects) or (
                        not c.appliesToClasses and not c.appliesToSubjects
                    )
                    if not affected:
                        continue
                    load = cp_model.LinearExpr.WeightedSum(
                        [e.var for e in entries], [e.length for e in entries]
                    )
                    excess = self.model.NewIntVar(0, dup_ub_w, f"excs_{c.id}_{cid}_{sid}_{d}")
                    self.model.Add(excess >= load - limit)
                    terms.append(excess)
        elif c.type == "MANDATORY_ROOM":
            allowed = set(c.params.get("roomIds", []))
            if allowed:
                for e in self.entries:
                    a = ds.assignment_by_id[e.assignment_id]
                    affected = (
                        (not c.appliesToClasses and not c.appliesToTeachers
                         and not c.appliesToSubjects)
                        or a.classId in c.appliesToClasses
                        or a.teacherId in c.appliesToTeachers
                        or a.subjectId in c.appliesToSubjects
                    )
                    if not affected:
                        continue
                    if e.room is None or e.room not in allowed:
                        terms.append(e.length * e.var)
        if not terms:
            return None
        return weight * sum(terms)

    # ── fairness scaling (ADR-011 exact integer arithmetic) ────────────────

    def _record_teacher_scales(self) -> None:
        for a in self.ds.assignments:
            self.teacher_weekly_periods[a.teacherId] = (
                self.teacher_weekly_periods.get(a.teacherId, 0) + a.weeklyPeriods
            )

    def fairness_terms(self) -> tuple[object, int] | None:
        """(M expression parts, SCALE): exact integer normalization on the
        lcm scale. Returns None when no teacher has preferences."""
        parts = [
            (t, expr) for t, expr in self.pref_penalty_by_teacher.items()
            if self.teacher_weekly_periods.get(t, 0) > 0
        ]
        if not parts:
            return None
        counts = [self.teacher_weekly_periods[t] for t, _ in parts]
        scale = 1
        for n in counts:
            scale = scale * n // gcd(scale, n)
        return parts, scale

    def total_penalty_expr(self):
        exprs = list(self.penalty_components.values())
        exprs.extend(self.pref_penalty_by_teacher.values())
        if not exprs:
            return 0
        return sum(exprs)
