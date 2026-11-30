"""AXIOM — solver JSON contract (Phase E2; mirrors src/lib/scheduling/dataset.ts).

The dataset builder on the TypeScript side is the single normative producer
of this contract; this module parses and validates it STRICTLY — unknown
shapes are rejected with precise messages instead of guessed into place
(rule: never guess data into validity). Keep the field names in sync with
dataset.ts.

Payload summary (see dataset.ts for the normative documentation):

  request  = { dataset, options }
  dataset  = { meta, periods, classes, subjects, teachers, rooms,
               assignments, hardUnavailability, preferences, constraints,
               locks, notes }
  options  = { workers?, seed?, maxTimeSeconds?, hints? }
  result   = { status, placements?, validation, objective, explanation?,
               meta }

Semantics carried by the contract (ADR-011 / ADR-020):
  * weeklyPeriods      — REQUIRED TEACHING periods per week (not sessions)
  * session            — one placement row: periodIndex = orderIndex of the
                        FIRST covered teaching period; length = consecutive
                        teaching periods spanned (1..maxBlockLength)
  * locks              — fixed sessions (locked lessons / out-of-scope
                        lessons of a partial regeneration) that MUST reappear
                         verbatim
  * roomMode           — REQUIRED (must occupy a candidate room) |
                        PREFERRED (candidate or none; preferred is soft) | NONE
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Optional

DATASET_VERSION = 1
SUPPORTED_STATUSES = ("OPTIMAL", "FEASIBLE", "INFEASIBLE", "UNKNOWN", "ERROR")


class ContractError(ValueError):
    """A malformed or inconsistent request/dataset payload."""


# ── request options ─────────────────────────────────────────────────────────

DEFAULT_WORKERS = 8
DEFAULT_SEED = 1
DEFAULT_MAX_TIME_SECONDS = 60.0


@dataclass
class Hint:
    assignmentId: str
    dayIndex: int
    periodIndex: int
    length: int
    roomId: Optional[str] = None


@dataclass
class Options:
    workers: int = DEFAULT_WORKERS
    seed: int = DEFAULT_SEED
    maxTimeSeconds: float = DEFAULT_MAX_TIME_SECONDS
    hints: list[Hint] = field(default_factory=list)


# ── dataset entities ────────────────────────────────────────────────────────


@dataclass
class Period:
    orderIndex: int
    kind: str  # TEACHING | BREAK


@dataclass
class ClassEntity:
    id: str
    gradeId: str
    code: str
    nameAr: str
    nameEn: str
    defaultRoomId: Optional[str]


@dataclass
class Subject:
    id: str
    code: str
    nameAr: str
    nameEn: str
    maxBlockLength: int
    requiresSpecialRoom: bool


@dataclass
class Teacher:
    id: str
    code: str
    nameAr: str
    nameEn: str
    maxWeeklyLessons: Optional[int]
    maxConsecutivePeriods: Optional[int]
    unavailableDays: list[int]
    unavailablePeriods: list[dict]  # [{day, periods}]


@dataclass
class Room:
    id: str
    code: str
    nameAr: str
    nameEn: str
    unavailablePeriods: list[dict]


@dataclass
class Assignment:
    id: str
    classId: str
    subjectId: str
    teacherId: str
    weeklyPeriods: int
    maxBlockLength: int
    roomMode: str  # REQUIRED | PREFERRED | NONE
    roomCandidates: list[str]
    preferredRoomId: Optional[str]


@dataclass
class HardUnavailability:
    teacherId: str
    days: Optional[list[int]] = None
    day: Optional[int] = None
    periods: Optional[list[int]] = None
    source: str = ""


@dataclass
class Preference:
    teacherId: str
    kind: str  # AVOID_DAYS | AVOID_PERIODS | DAY | PERIOD | BLOCK
    weight: int
    days: Optional[list[int]] = None
    day: Optional[int] = None
    periods: Optional[list[int]] = None
    maxBlock: Optional[int] = None
    source: str = ""


@dataclass
class Constraint:
    id: str
    nameAr: str
    nameEn: Optional[str]
    type: str
    isHard: bool
    weight: Optional[int]
    params: dict
    appliesToTeachers: list[str]
    appliesToClasses: list[str]
    appliesToSubjects: list[str]
    appliesToRooms: list[str]


@dataclass
class Lock:
    assignmentId: str
    dayIndex: int
    periodIndex: int
    length: int
    roomId: Optional[str]


@dataclass
class Note:
    kind: str
    message: str
    teacherId: Optional[str] = None


@dataclass
class RegenScope:
    kind: str  # FULL | CLASSES | GRADES
    ids: list[str] = field(default_factory=list)


@dataclass
class Dataset:
    academicYearId: str
    schoolDays: list[int]
    datasetVersion: int
    regenScope: RegenScope
    requireFullCoverage: bool
    periods: list[Period]
    classes: list[ClassEntity]
    subjects: list[Subject]
    teachers: list[Teacher]
    rooms: list[Room]
    assignments: list[Assignment]
    hardUnavailability: list[HardUnavailability]
    preferences: list[Preference]
    constraints: list[Constraint]
    locks: list[Lock]
    notes: list[Note]

    # derived indexes (built by _index())
    def index(self) -> None:
        self.period_by_order = {p.orderIndex: p for p in self.periods}
        self.teaching_orders = sorted(
            p.orderIndex for p in self.periods if p.kind == "TEACHING"
        )
        self.class_by_id = {c.id: c for c in self.classes}
        self.subject_by_id = {s.id: s for s in self.subjects}
        self.teacher_by_id = {t.id: t for t in self.teachers}
        self.room_by_id = {r.id: r for r in self.rooms}
        self.assignment_by_id = {a.id: a for a in self.assignments}


# ── strict parsing helpers ──────────────────────────────────────────────────


def _obj(value: Any, where: str) -> dict:
    if not isinstance(value, dict):
        raise ContractError(f"{where}: expected object, got {type(value).__name__}")
    return value


def _list(value: Any, where: str) -> list:
    if not isinstance(value, list):
        raise ContractError(f"{where}: expected array, got {type(value).__name__}")
    return value


def _str(value: Any, where: str) -> str:
    if not isinstance(value, str) or not value:
        raise ContractError(f"{where}: expected non-empty string")
    return value


def _int(value: Any, where: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ContractError(f"{where}: expected integer, got {value!r}")
    return value


def _num(value: Any, where: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ContractError(f"{where}: expected number, got {value!r}")
    v = float(value)
    # NaN/Inf: NaN comparisons are always False, so bounds checks alone
    # would silently accept it (audit D7) — reject explicitly.
    if not math.isfinite(v):
        raise ContractError(f"{where}: expected a finite number, got {v!r}")
    return v


def _bool(value: Any, where: str, default: Optional[bool] = None) -> bool:
    """Strict boolean — arbitrary truthy values are NEVER coerced (audit D6)."""
    if value is None and default is not None:
        return default
    if not isinstance(value, bool):
        raise ContractError(f"{where}: expected boolean, got {value!r}")
    return value


def _opt(value: Any, where: str) -> Optional[str]:
    if value is None:
        return None
    return _str(value, where)


def _int_list(value: Any, where: str) -> list[int]:
    return [_int(v, where) for v in _list(value, where)]


def _str_list(value: Any, where: str) -> list[str]:
    return [_str(v, where) for v in _list(value, where)]


def _day_periods_list(value: Any, where: str) -> list[dict]:
    out: list[dict] = []
    for entry in _list(value, where):
        e = _obj(entry, where)
        out.append(
            {
                "day": _int(e.get("day"), f"{where}.day"),
                "periods": _int_list(e.get("periods"), f"{where}.periods"),
            }
        )
    return out


CONSTRAINT_TYPES = (
    "MAX_WEEKLY_LOAD",
    "MAX_DAILY_LESSONS",
    "MIN_DAILY_LESSONS",
    "MAX_CONSECUTIVE_PERIODS",
    "FORBIDDEN_SLOT",
    "MANDATORY_ROOM",
    "SUBJECT_DISTRIBUTION",
    "OTHER",
)
PREFERENCE_KINDS = ("AVOID_DAYS", "AVOID_PERIODS", "DAY", "PERIOD", "BLOCK")
ROOM_MODES = ("REQUIRED", "PREFERRED", "NONE")

# documented realistic bounds (audit D8/D9; keep in sync with the dataset
# builder and the CP-SAT variable bounds derived from them)
MAX_WEEKLY_PERIODS = 60      # per assignment (school week has far fewer)
MAX_TEACHER_WEEKLY = 400     # teacher weekly load cap field
MAX_CONSECUTIVE = 60         # consecutive-period cap (incl. constraint form)
MAX_PREFERENCE_WEIGHT = 100  # demand preference weight ceiling
MAX_SOFT_WEIGHT = 10_000     # soft admin constraint weight ceiling


def _check_constraint_params(c_raw: dict, where: str, ds: "Dataset") -> dict:
    """Per-type constraint parameter schema validation (audit D9).

    Malformed parameters are REJECTED here — never silently skipped inside
    the model or the validator (a hard constraint that quietly disappears is
    worse than a refused request).
    """
    ctype = c_raw["type"]
    params = c_raw["params"]

    def _need(cond: bool, msg: str) -> None:
        if not cond:
            raise ContractError(f"{where}: {msg}")

    def _int_param(name: str, lo: int, hi: int, required: bool = True) -> None:
        v = params.get(name)
        if v is None:
            _need(not required, f"missing required parameter '{name}'")
            return
        _need(
            isinstance(v, bool) is False and isinstance(v, int) and lo <= v <= hi,
            f"parameter '{name}' must be an integer in {lo}..{hi}, got {v!r}",
        )

    def _int_list_param(name: str, lo: int, hi: int, required: bool, min_len: int) -> None:
        v = params.get(name)
        if v is None:
            _need(not required, f"missing required parameter '{name}'")
            return
        _need(isinstance(v, list), f"parameter '{name}' must be an array, got {v!r}")
        _need(len(v) >= min_len, f"parameter '{name}' must have at least {min_len} entries")
        for x in v:
            _need(
                isinstance(x, bool) is False and isinstance(x, int) and lo <= x <= hi,
                f"parameter '{name}' entries must be integers in {lo}..{hi}, got {x!r}",
            )

    if ctype == "MAX_WEEKLY_LOAD":
        _int_param("maxLessons", 0, MAX_TEACHER_WEEKLY)
    elif ctype == "MAX_DAILY_LESSONS":
        _int_param("maxLessons", 0, MAX_WEEKLY_PERIODS)
    elif ctype == "MIN_DAILY_LESSONS":
        _int_param("minLessons", 0, MAX_WEEKLY_PERIODS)
    elif ctype == "MAX_CONSECUTIVE_PERIODS":
        _int_param("maxPeriods", 1, MAX_CONSECUTIVE)
    elif ctype == "FORBIDDEN_SLOT":
        _int_list_param("periods", 1, 60, required=True, min_len=1)
        _int_list_param("days", 0, 6, required=False, min_len=1)
    elif ctype == "MANDATORY_ROOM":
        v = params.get("roomIds")
        _need(v is not None, "missing required parameter 'roomIds'")
        _need(isinstance(v, list) and len(v) > 0, f"parameter 'roomIds' must be a non-empty array, got {v!r}")
        for r in v:
            _need(isinstance(r, str) and r != "", f"parameter 'roomIds' entries must be non-empty strings, got {r!r}")
            _need(r in ds.room_by_id, f"parameter 'roomIds' references unknown room {r}")
    elif ctype == "SUBJECT_DISTRIBUTION":
        _int_param("maxPerDay", 1, MAX_WEEKLY_PERIODS)
    return params


# ── parse request ───────────────────────────────────────────────────────────


def parse_options(raw: Any) -> Options:
    if raw is None:
        return Options()
    o = _obj(raw, "options")
    workers = _int(o.get("workers", DEFAULT_WORKERS), "options.workers")
    seed = _int(o.get("seed", DEFAULT_SEED), "options.seed")
    max_time = _num(o.get("maxTimeSeconds", DEFAULT_MAX_TIME_SECONDS), "options.maxTimeSeconds")
    if workers < 1 or workers > 64:
        raise ContractError(f"options.workers must be 1..64, got {workers}")
    if max_time <= 0 or max_time > 900:
        raise ContractError(f"options.maxTimeSeconds must be in (0, 900], got {max_time}")
    hints_raw = _list(o.get("hints", []), "options.hints")
    hints: list[Hint] = []
    for i, h in enumerate(hints_raw):
        ho = _obj(h, f"options.hints[{i}]")
        hints.append(
            Hint(
                assignmentId=_str(ho.get("assignmentId"), f"options.hints[{i}].assignmentId"),
                dayIndex=_int(ho.get("dayIndex"), f"options.hints[{i}].dayIndex"),
                periodIndex=_int(ho.get("periodIndex"), f"options.hints[{i}].periodIndex"),
                length=_int(ho.get("length"), f"options.hints[{i}].length"),
                roomId=_opt(ho.get("roomId"), f"options.hints[{i}].roomId"),
            )
        )
    return Options(workers=workers, seed=seed, maxTimeSeconds=max_time, hints=hints)


def parse_dataset(raw: Any) -> Dataset:
    d = _obj(raw, "dataset")
    meta = _obj(d.get("meta"), "dataset.meta")
    version = _int(meta.get("datasetVersion"), "dataset.meta.datasetVersion")
    if version != DATASET_VERSION:
        raise ContractError(
            f"dataset.meta.datasetVersion: unsupported {version} (expected {DATASET_VERSION})"
        )
    school_days = _int_list(meta.get("schoolDays"), "dataset.meta.schoolDays")

    regen_raw = meta.get("regenScope", {"kind": "FULL"})
    regen = _obj(regen_raw, "dataset.meta.regenScope")
    regen_kind = _str(regen.get("kind", "FULL"), "dataset.meta.regenScope.kind")
    if regen_kind not in ("FULL", "CLASSES", "GRADES"):
        raise ContractError(f"dataset.meta.regenScope.kind: unknown {regen_kind}")
    regen_scope = RegenScope(
        kind=regen_kind,
        ids=_str_list(regen.get("ids", []), "dataset.meta.regenScope.ids"),
    )
    require_full_coverage = _bool(meta.get("requireFullCoverage", True), "dataset.meta.requireFullCoverage", default=True)

    periods: list[Period] = []
    for i, p in enumerate(_list(d.get("periods"), "dataset.periods")):
        po = _obj(p, f"dataset.periods[{i}]")
        kind = _str(po.get("kind"), f"dataset.periods[{i}].kind")
        if kind not in ("TEACHING", "BREAK"):
            raise ContractError(f"dataset.periods[{i}].kind: unknown {kind}")
        periods.append(
            Period(
                orderIndex=_int(po.get("orderIndex"), f"dataset.periods[{i}].orderIndex"),
                kind=kind,
            )
        )

    def _entity(raw_list: Any, key: str, build) -> list:
        out = []
        for i, item in enumerate(_list(raw_list, f"dataset.{key}")):
            out.append(build(_obj(item, f"dataset.{key}[{i}]"), f"dataset.{key}[{i}]"))
        return out

    classes = _entity(d.get("classes"), "classes",
        lambda o, w: ClassEntity(
            id=_str(o.get("id"), f"{w}.id"),
            gradeId=_str(o.get("gradeId"), f"{w}.gradeId"),
            code=_str(o.get("code"), f"{w}.code"),
            nameAr=_str(o.get("nameAr"), f"{w}.nameAr"),
            nameEn=_str(o.get("nameEn"), f"{w}.nameEn"),
            defaultRoomId=_opt(o.get("defaultRoomId"), f"{w}.defaultRoomId"),
        ))
    subjects = _entity(d.get("subjects"), "subjects",
        lambda o, w: Subject(
            id=_str(o.get("id"), f"{w}.id"),
            code=_str(o.get("code"), f"{w}.code"),
            nameAr=_str(o.get("nameAr"), f"{w}.nameAr"),
            nameEn=_str(o.get("nameEn"), f"{w}.nameEn"),
            maxBlockLength=_int(o.get("maxBlockLength"), f"{w}.maxBlockLength"),
            requiresSpecialRoom=_bool(o.get("requiresSpecialRoom", False), f"{w}.requiresSpecialRoom", default=False),
        ))
    teachers = _entity(d.get("teachers"), "teachers",
        lambda o, w: Teacher(
            id=_str(o.get("id"), f"{w}.id"),
            code=_str(o.get("code"), f"{w}.code"),
            nameAr=_str(o.get("nameAr"), f"{w}.nameAr"),
            nameEn=_str(o.get("nameEn"), f"{w}.nameEn"),
            maxWeeklyLessons=(None if o.get("maxWeeklyLessons") is None
                              else _int(o.get("maxWeeklyLessons"), f"{w}.maxWeeklyLessons")),
            maxConsecutivePeriods=(None if o.get("maxConsecutivePeriods") is None
                                   else _int(o.get("maxConsecutivePeriods"), f"{w}.maxConsecutivePeriods")),
            unavailableDays=_int_list(o.get("unavailableDays", []), f"{w}.unavailableDays"),
            unavailablePeriods=_day_periods_list(o.get("unavailablePeriods", []), f"{w}.unavailablePeriods"),
        ))
    rooms = _entity(d.get("rooms"), "rooms",
        lambda o, w: Room(
            id=_str(o.get("id"), f"{w}.id"),
            code=_str(o.get("code"), f"{w}.code"),
            nameAr=_str(o.get("nameAr"), f"{w}.nameAr"),
            nameEn=_str(o.get("nameEn"), f"{w}.nameEn"),
            unavailablePeriods=_day_periods_list(o.get("unavailablePeriods", []), f"{w}.unavailablePeriods"),
        ))
    assignments = _entity(d.get("assignments"), "assignments",
        lambda o, w: Assignment(
            id=_str(o.get("id"), f"{w}.id"),
            classId=_str(o.get("classId"), f"{w}.classId"),
            subjectId=_str(o.get("subjectId"), f"{w}.subjectId"),
            teacherId=_str(o.get("teacherId"), f"{w}.teacherId"),
            weeklyPeriods=_int(o.get("weeklyPeriods"), f"{w}.weeklyPeriods"),
            maxBlockLength=_int(o.get("maxBlockLength"), f"{w}.maxBlockLength"),
            roomMode=_str(o.get("roomMode"), f"{w}.roomMode"),
            roomCandidates=_str_list(o.get("roomCandidates", []), f"{w}.roomCandidates"),
            preferredRoomId=_opt(o.get("preferredRoomId"), f"{w}.preferredRoomId"),
        ))
    for a in assignments:
        if a.roomMode not in ROOM_MODES:
            raise ContractError(f"assignments[{a.id}].roomMode: unknown {a.roomMode}")

    # uniqueness of entity/assignment ids (audit D8): duplicates would silently
    # overwrite the by-id indexes and mis-associate constraints
    for label, ids in (
        ("classes", [c.id for c in classes]),
        ("subjects", [s.id for s in subjects]),
        ("teachers", [t.id for t in teachers]),
        ("rooms", [r.id for r in rooms]),
        ("assignments", [a.id for a in assignments]),
    ):
        dup = {x for x in ids if ids.count(x) > 1}
        if dup:
            raise ContractError(f"dataset.{label}: duplicate ids {sorted(dup)}")

    hard_unavailability: list[HardUnavailability] = []
    for i, h in enumerate(_list(d.get("hardUnavailability", []), "dataset.hardUnavailability")):
        ho = _obj(h, f"dataset.hardUnavailability[{i}]")
        hard_unavailability.append(
            HardUnavailability(
                teacherId=_str(ho.get("teacherId"), f"dataset.hardUnavailability[{i}].teacherId"),
                days=(None if ho.get("days") is None
                      else _int_list(ho.get("days"), f"dataset.hardUnavailability[{i}].days")),
                day=(None if ho.get("day") is None
                     else _int(ho.get("day"), f"dataset.hardUnavailability[{i}].day")),
                periods=(None if ho.get("periods") is None
                         else _int_list(ho.get("periods"), f"dataset.hardUnavailability[{i}].periods")),
                source=_str(ho.get("source", ""), f"dataset.hardUnavailability[{i}].source"),
            )
        )

    preferences: list[Preference] = []
    for i, p in enumerate(_list(d.get("preferences", []), "dataset.preferences")):
        po = _obj(p, f"dataset.preferences[{i}]")
        kind = _str(po.get("kind"), f"dataset.preferences[{i}].kind")
        if kind not in PREFERENCE_KINDS:
            raise ContractError(f"dataset.preferences[{i}].kind: unknown {kind}")
        preferences.append(
            Preference(
                teacherId=_str(po.get("teacherId"), f"dataset.preferences[{i}].teacherId"),
                kind=kind,
                weight=_int(po.get("weight"), f"dataset.preferences[{i}].weight"),
                days=(None if po.get("days") is None
                      else _int_list(po.get("days"), f"dataset.preferences[{i}].days")),
                day=(None if po.get("day") is None
                     else _int(po.get("day"), f"dataset.preferences[{i}].day")),
                periods=(None if po.get("periods") is None
                         else _int_list(po.get("periods"), f"dataset.preferences[{i}].periods")),
                maxBlock=(None if po.get("maxBlock") is None
                          else _int(po.get("maxBlock"), f"dataset.preferences[{i}].maxBlock")),
                source=_str(po.get("source", ""), f"dataset.preferences[{i}].source"),
            )
        )

    constraints: list[Constraint] = []
    for i, c in enumerate(_list(d.get("constraints", []), "dataset.constraints")):
        co = _obj(c, f"dataset.constraints[{i}]")
        ctype = _str(co.get("type"), f"dataset.constraints[{i}].type")
        if ctype not in CONSTRAINT_TYPES:
            raise ContractError(f"dataset.constraints[{i}].type: unknown {ctype}")
        params = co.get("params")
        if not isinstance(params, dict):
            raise ContractError(f"dataset.constraints[{i}].params: expected object")
        is_hard = _bool(co.get("isHard"), f"dataset.constraints[{i}].isHard", default=True)
        weight = co.get("weight")
        if not is_hard:
            if isinstance(weight, bool) or not isinstance(weight, int):
                raise ContractError(
                    f"dataset.constraints[{i}]: soft constraints require an integer weight"
                )
            if not 1 <= weight <= MAX_SOFT_WEIGHT:
                raise ContractError(
                    f"dataset.constraints[{i}]: soft weight must be 1..{MAX_SOFT_WEIGHT}, got {weight}"
                )
        elif weight is not None and (isinstance(weight, bool) or not isinstance(weight, int) or not 1 <= weight <= MAX_SOFT_WEIGHT):
            raise ContractError(
                f"dataset.constraints[{i}]: weight must be an integer in 1..{MAX_SOFT_WEIGHT} when present, got {weight!r}"
            )
        constraints.append(
            Constraint(
                id=_str(co.get("id"), f"dataset.constraints[{i}].id"),
                nameAr=_str(co.get("nameAr"), f"dataset.constraints[{i}].nameAr"),
                nameEn=_opt(co.get("nameEn"), f"dataset.constraints[{i}].nameEn"),
                type=ctype,
                isHard=is_hard,
                weight=(int(weight) if isinstance(weight, int) else None),
                params=params,
                appliesToTeachers=_str_list(co.get("appliesToTeachers", []), f"dataset.constraints[{i}].appliesToTeachers"),
                appliesToClasses=_str_list(co.get("appliesToClasses", []), f"dataset.constraints[{i}].appliesToClasses"),
                appliesToSubjects=_str_list(co.get("appliesToSubjects", []), f"dataset.constraints[{i}].appliesToSubjects"),
                appliesToRooms=_str_list(co.get("appliesToRooms", []), f"dataset.constraints[{i}].appliesToRooms"),
            )
        )

    locks: list[Lock] = []
    for i, l in enumerate(_list(d.get("locks", []), "dataset.locks")):
        lo = _obj(l, f"dataset.locks[{i}]")
        locks.append(
            Lock(
                assignmentId=_str(lo.get("assignmentId"), f"dataset.locks[{i}].assignmentId"),
                dayIndex=_int(lo.get("dayIndex"), f"dataset.locks[{i}].dayIndex"),
                periodIndex=_int(lo.get("periodIndex"), f"dataset.locks[{i}].periodIndex"),
                length=_int(lo.get("length"), f"dataset.locks[{i}].length"),
                roomId=_opt(lo.get("roomId"), f"dataset.locks[{i}].roomId"),
            )
        )
    # duplicate locks (same assignment, position, length, room) would be
    # double-counted against the weekly total
    lock_keys = [(l.assignmentId, l.dayIndex, l.periodIndex, l.length, l.roomId) for l in locks]
    dup_locks = {k for k in lock_keys if lock_keys.count(k) > 1}
    if dup_locks:
        raise ContractError(f"dataset.locks: duplicate lock entries {sorted(dup_locks)}")

    notes: list[Note] = []
    for i, n in enumerate(_list(d.get("notes", []), "dataset.notes")):
        no = _obj(n, f"dataset.notes[{i}]")
        notes.append(
            Note(
                kind=_str(no.get("kind"), f"dataset.notes[{i}].kind"),
                message=_str(no.get("message"), f"dataset.notes[{i}].message"),
                teacherId=_opt(no.get("teacherId"), f"dataset.notes[{i}].teacherId"),
            )
        )

    ds = Dataset(
        academicYearId=_str(meta.get("academicYearId"), "dataset.meta.academicYearId"),
        schoolDays=school_days,
        datasetVersion=version,
        regenScope=regen_scope,
        requireFullCoverage=require_full_coverage,
        periods=periods,
        classes=classes,
        subjects=subjects,
        teachers=teachers,
        rooms=rooms,
        assignments=assignments,
        hardUnavailability=hard_unavailability,
        preferences=preferences,
        constraints=constraints,
        locks=locks,
        notes=notes,
    )
    ds.index()
    # per-type constraint parameter schemas (audit D9) before referential checks
    for i, c in enumerate(constraints):
        _check_constraint_params(
            {"type": c.type, "params": c.params}, f"dataset.constraints[{i}]", ds
        )
    _cross_check(ds)
    return ds


def _cross_check(ds: Dataset) -> None:
    """Referential + structural checks the contract guarantees (audit D8/D9)."""
    # period structure: unique orderIndex, 1..60
    seen_orders: set[int] = set()
    for p in ds.periods:
        if p.orderIndex in seen_orders:
            raise ContractError(f"dataset.periods: duplicate orderIndex {p.orderIndex}")
        seen_orders.add(p.orderIndex)
        if not 1 <= p.orderIndex <= 60:
            raise ContractError(
                f"dataset.periods: orderIndex must be 1..60, got {p.orderIndex}"
            )
    # school days: unique, within 0..6
    if len(set(ds.schoolDays)) != len(ds.schoolDays):
        raise ContractError(
            f"dataset.meta.schoolDays: duplicate day values {sorted(ds.schoolDays)}"
        )
    for d_ in ds.schoolDays:
        if not 0 <= d_ <= 6:
            raise ContractError(
                f"dataset.meta.schoolDays: day must be 0..6 (Sunday..Saturday), got {d_}"
            )
    # entity cross-references
    for a in ds.assignments:
        if a.classId not in ds.class_by_id:
            raise ContractError(f"assignment {a.id}: unknown class {a.classId}")
        if a.subjectId not in ds.subject_by_id:
            raise ContractError(f"assignment {a.id}: unknown subject {a.subjectId}")
        if a.teacherId not in ds.teacher_by_id:
            raise ContractError(f"assignment {a.id}: unknown teacher {a.teacherId}")
        if a.weeklyPeriods < 1:
            raise ContractError(f"assignment {a.id}: weeklyPeriods must be >= 1")
        if a.weeklyPeriods > MAX_WEEKLY_PERIODS:
            raise ContractError(
                f"assignment {a.id}: weeklyPeriods must be <= {MAX_WEEKLY_PERIODS}, "
                f"got {a.weeklyPeriods}"
            )
        if not 1 <= a.maxBlockLength <= 4:
            raise ContractError(f"assignment {a.id}: maxBlockLength must be 1..4")
        subject_cap = ds.subject_by_id[a.subjectId].maxBlockLength
        if a.maxBlockLength > subject_cap:
            raise ContractError(
                f"assignment {a.id}: maxBlockLength {a.maxBlockLength} exceeds "
                f"subject cap {subject_cap}"
            )
        if len(set(a.roomCandidates)) != len(a.roomCandidates):
            raise ContractError(f"assignment {a.id}: duplicate room candidates")
        for r in a.roomCandidates:
            if r not in ds.room_by_id:
                raise ContractError(f"assignment {a.id}: unknown room candidate {r}")
        if a.preferredRoomId is not None and a.preferredRoomId not in a.roomCandidates:
            raise ContractError(
                f"assignment {a.id}: preferredRoomId not among roomCandidates"
            )
        if a.roomMode == "REQUIRED" and not a.roomCandidates:
            raise ContractError(f"assignment {a.id}: REQUIRED room mode with no candidates")
        # per-week capacity sanity (necessary condition, cheap)
        if len(ds.schoolDays) > 0 and len(ds.teaching_orders) > 0:
            if a.weeklyPeriods > len(ds.teaching_orders) * len(ds.schoolDays):
                raise ContractError(
                    f"assignment {a.id}: weeklyPeriods {a.weeklyPeriods} exceeds the "
                    f"school week capacity ({len(ds.schoolDays)} days x "
                    f"{len(ds.teaching_orders)} teaching periods)"
                )
    # teacher field bounds + day indexes
    for t in ds.teachers:
        if t.maxWeeklyLessons is not None and not 1 <= t.maxWeeklyLessons <= MAX_TEACHER_WEEKLY:
            raise ContractError(
                f"teacher {t.id}: maxWeeklyLessons must be 1..{MAX_TEACHER_WEEKLY}, "
                f"got {t.maxWeeklyLessons}"
            )
        if t.maxConsecutivePeriods is not None and not 1 <= t.maxConsecutivePeriods <= MAX_CONSECUTIVE:
            raise ContractError(
                f"teacher {t.id}: maxConsecutivePeriods must be 1..{MAX_CONSECUTIVE}, "
                f"got {t.maxConsecutivePeriods}"
            )
        for d_ in t.unavailableDays:
            if not 0 <= d_ <= 6:
                raise ContractError(f"teacher {t.id}: unavailableDays must be 0..6, got {d_}")
        for entry in t.unavailablePeriods:
            if not 0 <= entry["day"] <= 6:
                raise ContractError(
                    f"teacher {t.id}: unavailablePeriods day must be 0..6, got {entry['day']}"
                )
    for r in ds.rooms:
        for entry in r.unavailablePeriods:
            if not 0 <= entry["day"] <= 6:
                raise ContractError(
                    f"room {r.id}: unavailablePeriods day must be 0..6, got {entry['day']}"
                )
    # constraint target cross-references (unknown targets previously made
    # constraints silently disappear inside the model — audit D9)
    for c in ds.constraints:
        for tid in c.appliesToTeachers:
            if tid not in ds.teacher_by_id:
                raise ContractError(
                    f"constraint {c.id}: appliesToTeachers references unknown teacher {tid}"
                )
        for cid in c.appliesToClasses:
            if cid not in ds.class_by_id:
                raise ContractError(
                    f"constraint {c.id}: appliesToClasses references unknown class {cid}"
                )
        for sid in c.appliesToSubjects:
            if sid not in ds.subject_by_id:
                raise ContractError(
                    f"constraint {c.id}: appliesToSubjects references unknown subject {sid}"
                )
        for rid in c.appliesToRooms:
            if rid not in ds.room_by_id:
                raise ContractError(
                    f"constraint {c.id}: appliesToRooms references unknown room {rid}"
                )
    # locks, unavailability, preferences
    for l in ds.locks:
        if l.assignmentId not in ds.assignment_by_id:
            raise ContractError(f"lock: unknown assignment {l.assignmentId}")
        if not 0 <= l.dayIndex <= 6:
            raise ContractError(
                f"lock of {l.assignmentId}: dayIndex must be 0..6, got {l.dayIndex}"
            )
        if l.roomId is not None and l.roomId not in ds.room_by_id:
            raise ContractError(f"lock of {l.assignmentId}: unknown room {l.roomId}")
    for h in ds.hardUnavailability:
        if h.teacherId not in ds.teacher_by_id:
            raise ContractError(f"hardUnavailability: unknown teacher {h.teacherId}")
        for d_ in h.days or []:
            if not 0 <= d_ <= 6:
                raise ContractError(
                    f"hardUnavailability of {h.teacherId}: days must be 0..6, got {d_}"
                )
        if h.day is not None and not 0 <= h.day <= 6:
            raise ContractError(
                f"hardUnavailability of {h.teacherId}: day must be 0..6, got {h.day}"
            )
    for p in ds.preferences:
        if p.teacherId not in ds.teacher_by_id:
            raise ContractError(f"preference: unknown teacher {p.teacherId}")
        if not 1 <= p.weight <= MAX_PREFERENCE_WEIGHT:
            raise ContractError(
                f"preference of {p.teacherId}: weight must be 1..{MAX_PREFERENCE_WEIGHT}, "
                f"got {p.weight}"
            )
        for d_ in p.days or []:
            if not 0 <= d_ <= 6:
                raise ContractError(
                    f"preference of {p.teacherId}: days must be 0..6, got {d_}"
                )
        if p.day is not None and not 0 <= p.day <= 6:
            raise ContractError(
                f"preference of {p.teacherId}: day must be 0..6, got {p.day}"
            )
    # regeneration scope ids must reference existing entities
    if ds.regenScope.kind == "CLASSES":
        for cid in ds.regenScope.ids:
            if cid not in ds.class_by_id:
                raise ContractError(f"regenScope: unknown class {cid}")
    if ds.regenScope.kind == "GRADES":
        known_grades = {c.gradeId for c in ds.classes}
        for gid in ds.regenScope.ids:
            if gid not in known_grades:
                raise ContractError(f"regenScope: unknown grade {gid}")


@dataclass
class Request:
    dataset: Dataset
    options: Options


def parse_request(raw: Any) -> Request:
    r = _obj(raw, "request")
    return Request(dataset=parse_dataset(r.get("dataset")), options=parse_options(r.get("options")))


def validate_option_hints(options: Options, ds: Dataset) -> list[str]:
    """Cross-check hint references against the dataset (audit §5).

    Unknown assignment references or structurally impossible hint placements
    are REPORTED (never silently honored as valid hints); warm-start hints are
    advisory, so the caller records the diagnostics and drops bad entries.
    Returns the list of diagnostic messages (empty = all hints valid).
    """
    issues: list[str] = []
    for i, h in enumerate(options.hints):
        a = ds.assignment_by_id.get(h.assignmentId)
        if a is None:
            issues.append(
                f"options.hints[{i}]: unknown assignment {h.assignmentId} (hint ignored)"
            )
            continue
        if not 0 <= h.dayIndex <= 6:
            issues.append(f"options.hints[{i}]: dayIndex must be 0..6, got {h.dayIndex}")
            continue
        if not 1 <= h.length <= a.maxBlockLength:
            issues.append(
                f"options.hints[{i}]: length {h.length} outside policy 1..{a.maxBlockLength}"
            )
            continue
        if h.roomId is not None and h.roomId not in ds.room_by_id:
            issues.append(f"options.hints[{i}]: unknown room {h.roomId}")
    return issues


# ── placement (result session row) ──────────────────────────────────────────


@dataclass
class Placement:
    assignmentId: str
    dayIndex: int
    periodIndex: int
    length: int
    roomId: Optional[str] = None

    def to_json(self) -> dict:
        return {
            "assignmentId": self.assignmentId,
            "dayIndex": self.dayIndex,
            "periodIndex": self.periodIndex,
            "length": self.length,
            "roomId": self.roomId,
        }


def parse_placement(raw: Any, where: str) -> Placement:
    o = _obj(raw, where)
    pl = Placement(
        assignmentId=_str(o.get("assignmentId"), f"{where}.assignmentId"),
        dayIndex=_int(o.get("dayIndex"), f"{where}.dayIndex"),
        periodIndex=_int(o.get("periodIndex"), f"{where}.periodIndex"),
        length=_int(o.get("length"), f"{where}.length"),
        roomId=_opt(o.get("roomId"), f"{where}.roomId"),
    )
    # placement-level shape bounds (audit D10; strict — never coerce/truncate)
    if not 0 <= pl.dayIndex <= 6:
        raise ContractError(f"{where}.dayIndex: must be 0..6, got {pl.dayIndex}")
    if not 1 <= pl.length <= 4:
        raise ContractError(f"{where}.length: must be 1..4, got {pl.length}")
    if pl.periodIndex < 1:
        raise ContractError(f"{where}.periodIndex: must be >= 1, got {pl.periodIndex}")
    return pl
