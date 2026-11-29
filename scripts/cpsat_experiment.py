#!/usr/bin/env python3
"""AXIOM research verification: OR-Tools CP-SAT experiments (Phase B corrected).

Regression-test contract (Phase B correctness pass):
  * EVERY required experiment has an explicit PASS/FAIL result; the script
    exits 1 if ANY of them fails, 0 only if all pass.
  * Every experiment inspects its solver status (OPTIMAL / FEASIBLE /
    INFEASIBLE / UNKNOWN / MODEL_INVALID) BEFORE reading any solution value;
    no value is ever read without a valid solution.
  * Failed solver runs are never hashed or treated as deterministic results.

Experiments:
  1   Solve a small Egyptian-style Sun–Thu timetable (single-period lessons,
      shared teachers) with HARD constraints; independent validation counts
      ROWS per class+subject (correct ONLY for single-period schedules).
  1b  Block-aware model: multi-period session blocks; weekly requirement is
      SUM of block lengths (never row counts); teacher UNAVAILABILITY is
      integrated into candidate generation, model construction and the
      independent validator (Ahmed can never receive a Sunday lesson); the
      independent validator checks valid class/subject/day/start, positive
      and capped length, covered teaching periods, contiguity, class and
      teacher collisions, availability and exact weekly totals, and must
      reject a battery of deliberately invalid placements for the expected
      reason.
  2   Determinism observation: repeated identical runs produce digests; the
      observed repeatability is reported exactly as observed (the experiment
      passes when every run solves and every solution validates — the number
      of distinct solutions is an honest observation, not a guarantee).
  3   Infeasibility explanation: the model must solve to INFEASIBLE, the
      returned sufficient-assumption core must be non-empty, every returned
      literal must correspond to a registered assumption, the literal->name
      mapping must be exact, and sufficiency is verified by re-solving the
      model constrained to the core alone. The core is described as a
      SUFFICIENT core — OR-Tools does not guarantee minimality.
  4   Fairness: naive total-penalty minimization vs a lexicographic
      hierarchy (L1 minimize the maximum NORMALIZED per-teacher penalty,
      L2 minimize total penalty while preserving L1's optimum), with EXACT
      integer normalization on a common scale = lcm(lesson counts) — the
      earlier 1000//n scaling was inexact for any n not dividing 1000.
      Cases include unequal teacher lesson counts and are cross-checked by
      brute-force enumeration.

This script demonstrates optimization principles for the AXIOM research
report, NOT the complete AXIOM fairness policy (see docs/ARCHITECTURE.md
ADR-011 for the production optimization hierarchy).
"""
import hashlib
import itertools
import math
import sys
import time
from fractions import Fraction

from ortools.sat.python import cp_model

DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu"]  # Egyptian default week
PERIODS = list(range(1, 8))                  # 7 teaching periods/day

TEACHERS = ["Ahmed", "Mona", "Sara", "Khaled"]
# Ahmed is unavailable on Sunday (day index 0) - hard unavailability
UNAVAILABLE = {("Ahmed", 0)}

# class -> subject -> (teacher, weekly lesson count)
CLASSES = {
    "4/1": {"Math": ("Ahmed", 5), "English": ("Mona", 4),
            "Science": ("Sara", 3), "Arabic": ("Khaled", 5)},
    "4/2": {"Math": ("Ahmed", 5), "English": ("Mona", 4),
            "Science": ("Sara", 3), "Arabic": ("Khaled", 5)},
    "5/1": {"Math": ("Ahmed", 4), "English": ("Mona", 4),
            "Science": ("Sara", 3), "Arabic": ("Khaled", 5)},
}

# Absolute domain cap (mirrors MAX_BLOCK_LENGTH in src/lib/validation.ts).
MAX_BLOCK_LENGTH = 4


def base_solver(time_limit_s: float = 30.0) -> cp_model.CpSolver:
    """Deterministic solver parameters (ADR-003): single worker, fixed seed."""
    s = cp_model.CpSolver()
    s.parameters.num_search_workers = 1
    s.parameters.random_seed = 1
    s.parameters.max_time_in_seconds = time_limit_s
    return s


def solved(status) -> bool:
    """A status under which reading solution values is legal."""
    return status in (cp_model.OPTIMAL, cp_model.FEASIBLE)


def report_unsolved(context: str, solver, status) -> None:
    name = solver.status_name(status)
    extra = ""
    if status == cp_model.MODEL_INVALID:
        # surface the model validation error when available
        extra = " (model validation error)"
    print(f"[{context}] FAIL: solver status is {name}{extra}; "
          "no solution values are read")


# ═══════════════════════════════════════════════════════════════════════════
# Experiment 1 — single-period model (weekly counts == row counts)
# ═══════════════════════════════════════════════════════════════════════════

def build_model() -> tuple[cp_model.CpModel, dict]:
    """Build the CP-SAT model. Returns (model, variables)."""
    m = cp_model.CpModel()
    x = {}  # (cls, subj, lesson_idx, day, period) -> BoolVar
    for cls, subs in CLASSES.items():
        for subj, (teacher, count) in subs.items():
            for li in range(count):
                choices = []
                for d in range(len(DAYS)):
                    if (teacher, d) in UNAVAILABLE:
                        continue  # hard unavailability: var not even created
                    for p in PERIODS:
                        v = m.NewBoolVar(f"x_{cls}_{subj}_{li}_{d}_{p}")
                        x[(cls, subj, li, d, p)] = v
                        choices.append(v)
                # HARD: each lesson is placed exactly once a week
                m.AddExactlyOne(choices)

    # HARD: a class cannot attend two lessons at the same (day, period)
    for cls in CLASSES:
        for d in range(len(DAYS)):
            for p in PERIODS:
                same_slot = [v for (c, s, li, dd, pp), v in x.items()
                             if c == cls and dd == d and pp == p]
                if len(same_slot) > 1:
                    m.AddAtMostOne(same_slot)

    # HARD: a teacher cannot teach two lessons at the same (day, period)
    for t in TEACHERS:
        for d in range(len(DAYS)):
            for p in PERIODS:
                same_slot = [v for (c, s, li, dd, pp), v in x.items()
                             if CLASSES[c][s][0] == t and dd == d and pp == p]
                if len(same_slot) > 1:
                    m.AddAtMostOne(same_slot)

    # SOFT objective (illustrative): mildly discourage last-period lessons;
    # ties exist so multiple optima exist -> useful for determinism testing.
    m.Minimize(sum(v for (c, s, li, d, p), v in x.items() if p == 7))
    return m, x


def solve(num_workers: int, seed: int, time_limit_s: float = 10.0):
    """Solve the Experiment 1 model. Returns (placements|None, status, elapsed).

    placements is None unless the status is OPTIMAL/FEASIBLE — callers must
    check before hashing or validating."""
    m, x = build_model()
    solver = cp_model.CpSolver()
    solver.parameters.num_search_workers = num_workers
    solver.parameters.random_seed = seed
    solver.parameters.max_time_in_seconds = time_limit_s
    t0 = time.perf_counter()
    status = solver.solve(m)
    elapsed = time.perf_counter() - t0
    if not solved(status):
        return None, solver.status_name(status), elapsed
    placements = sorted(
        (cls, subj, li, d, p)
        for (cls, subj, li, d, p), v in x.items() if solver.value(v)
    )
    return placements, solver.status_name(status), elapsed


def digest(placements) -> str:
    return hashlib.sha256(repr(placements).encode()).hexdigest()[:16]


def validate_single_period_solution(placements) -> list:
    """Independent validator for SINGLE-PERIOD schedules (Experiment 1 only).

    Re-checks every hard constraint WITHOUT the solver. Under single-period
    semantics one lesson = one row, so counting rows per (class, subject) is
    the correct weekly check.

    DO NOT use this for block-based schedules (Experiment 1b): there the
    weekly requirement is the SUM of block lengths, and this row-counting
    validator would accept block solutions that violate weekly totals. Use
    validate_block_solution() instead.
    """
    errors = []
    # 1) exact weekly counts per class+subject (row counting is correct here)
    got = {}
    for cls, subj, li, d, p in placements:
        got[(cls, subj)] = got.get((cls, subj), 0) + 1
    for cls, subs in CLASSES.items():
        for subj, (t, count) in subs.items():
            if got.get((cls, subj), 0) != count:
                errors.append(f"count mismatch {cls}/{subj}: "
                              f"want {count} got {got.get((cls, subj), 0)}")
    # 2) each lesson index used at most once
    seen = set()
    for cls, subj, li, d, p in placements:
        key = (cls, subj, li)
        if key in seen:
            errors.append(f"duplicate lesson index {key}")
        seen.add(key)
    # 3) class collisions
    per_slot = {}
    for cls, subj, li, d, p in placements:
        per_slot.setdefault((cls, d, p), []).append((cls, subj))
    for k, v in per_slot.items():
        if len(v) > 1:
            errors.append(f"class collision {k}: {v}")
    # 4) teacher collisions
    tslot = {}
    for cls, subj, li, d, p in placements:
        t = CLASSES[cls][subj][0]
        tslot.setdefault((t, d, p), []).append((cls, subj))
    for k, v in tslot.items():
        if len(v) > 1:
            errors.append(f"teacher collision {k}: {v}")
    # 5) unavailability
    for cls, subj, li, d, p in placements:
        if (CLASSES[cls][subj][0], d) in UNAVAILABLE:
            errors.append(f"unavailability violated: {CLASSES[cls][subj][0]} "
                          f"day {DAYS[d]} ({cls}/{subj})")
    return errors


def run_experiment_1() -> bool:
    print("=" * 70)
    print("EXPERIMENT 1: solve + independent validation (single-period)")
    print("=" * 70)
    placements, status, elapsed = solve(num_workers=1, seed=1)
    print(f"status={status}  time={elapsed:.3f}s  "
          f"lessons={len(placements) if placements is not None else 0}")
    if placements is None:
        print("RESULT experiment_1=FAIL (no valid solution)")
        return False
    errs = validate_single_period_solution(placements)
    print(f"independent validation: "
          f"{'PASS' if not errs else 'FAIL: ' + str(errs)}")
    print(f"solution digest: {digest(placements)}")
    by_class = {}
    for cls, subj, li, d, p in placements:
        by_class.setdefault(cls, {}).setdefault((d, p), subj)
    cls = "4/1"
    print(f"\nTimetable preview for class {cls}:")
    print("        " + "  ".join(f"{d:^9}" for d in DAYS))
    for p in PERIODS:
        row = []
        for d in range(len(DAYS)):
            subj = by_class.get(cls, {}).get((d, p), "-")
            row.append(f"{subj[:9]:^9}")
        print(f"P{p}      " + "  ".join(row))
    ok = not errs
    print(f"RESULT experiment_1={'PASS' if ok else 'FAIL'}")
    return ok


# ═══════════════════════════════════════════════════════════════════════════
# Experiment 1b — block-aware scheduling (Phase B review verification)
# ═══════════════════════════════════════════════════════════════════════════

# School day mirroring the seed: orderIndexes 1-4 TEACHING, 5 BREAK, 6-9 TEACHING
BLOCK_PERIODS = [
    {"order": 1, "kind": "TEACHING"}, {"order": 2, "kind": "TEACHING"},
    {"order": 3, "kind": "TEACHING"}, {"order": 4, "kind": "TEACHING"},
    {"order": 5, "kind": "BREAK"},
    {"order": 6, "kind": "TEACHING"}, {"order": 7, "kind": "TEACHING"},
    {"order": 8, "kind": "TEACHING"}, {"order": 9, "kind": "TEACHING"},
]
TEACHING_ORDERS = [p["order"] for p in BLOCK_PERIODS if p["kind"] == "TEACHING"]

# class -> subject -> (teacher, weekly PERIODS required, max block length)
BLOCK_CLASSES = {
    "4/1": {"Math": ("Ahmed", 6, 2), "Science": ("Sara", 4, 2),
            "Arabic": ("Khaled", 2, 1)},
    "4/2": {"Math": ("Mona", 6, 2), "Science": ("Sara", 4, 2),
            "Arabic": ("Khaled", 2, 1)},
}


def block_option_is_legal(teacher: str, day: int, start: int, length: int) -> bool:
    """A block placement is legal only when the teacher is AVAILABLE on that
    day, every covered orderIndex exists, is TEACHING, and the covered orders
    are strictly consecutive (=> a block can never cross the BREAK at order 5,
    and an unavailable teacher can never receive a placement)."""
    if (teacher, day) in UNAVAILABLE:
        return False
    covered = [start + i for i in range(length)]
    kinds = {p["order"]: p["kind"] for p in BLOCK_PERIODS}
    if any(o not in kinds for o in covered):
        return False
    if any(kinds[o] != "TEACHING" for o in covered):
        return False
    if any(covered[i] != covered[i - 1] + 1 for i in range(1, len(covered))):
        return False
    return True


def solve_block_model():
    """Build and solve the block-aware model; returns (placements|None, status).

    Weekly requirement = SUM of chosen block lengths == weekly periods (not
    session rows), so 4-period blocks can never distort weekly counts.
    Teacher unavailability is integrated into the MODEL ITSELF: no decision
    variable exists for an (unavailable teacher, day) placement, which is the
    strongest form of a hard constraint."""
    m = cp_model.CpModel()
    y = {}  # (cls, subj, day, startOrder, L) -> BoolVar
    per_requirement: dict = {}
    for cls, subs in BLOCK_CLASSES.items():
        for subj, (teacher, weekly, maxlen) in subs.items():
            for d in range(len(DAYS)):
                for start in TEACHING_ORDERS:
                    for L in range(1, maxlen + 1):
                        if not block_option_is_legal(teacher, d, start, L):
                            continue
                        y[(cls, subj, d, start, L)] = m.NewBoolVar(
                            f"y_{cls}_{subj}_{d}_{start}_{L}")
            per_requirement.setdefault((cls, subj), []).extend(
                (L, v) for (c, s, dd, st, L), v in y.items()
                if c == cls and s == subj)
            # HARD (rule 3): weekly required PERIODS == sum of chosen lengths
            m.Add(sum(L * v for L, v in per_requirement[(cls, subj)]) == weekly)

    # HARD (rule 6): class collision-freedom over covered teaching periods
    for cls in BLOCK_CLASSES:
        for d in range(len(DAYS)):
            for o in TEACHING_ORDERS:
                covering = [v for (c, s, dd, st, L), v in y.items()
                            if c == cls and dd == d and st <= o < st + L]
                if len(covering) > 1:
                    m.AddAtMostOne(covering)

    # HARD (rule 6): teacher collision-freedom
    all_teachers = {info[0] for s in BLOCK_CLASSES.values() for info in s.values()}
    for t in all_teachers:
        for d in range(len(DAYS)):
            for o in TEACHING_ORDERS:
                covering = [v for (c, s, dd, st, L), v in y.items()
                            if BLOCK_CLASSES[c][s][0] == t and dd == d
                            and st <= o < st + L]
                if len(covering) > 1:
                    m.AddAtMostOne(covering)

    solver = base_solver()
    status = solver.solve(m)
    if not solved(status):
        return None, solver.status_name(status)
    placements = sorted(
        (c, s, dd, st, L) for (c, s, dd, st, L), v in y.items() if solver.value(v)
    )
    return placements, solver.status_name(status)


def validate_block_solution(placements) -> list:
    """Independent validator for BLOCK schedules (Experiment 1b).

    Re-checks every hard rule from RAW placements only — no CP-SAT variable,
    solver object or solver state is consulted — so it stays valid as a
    regression gate even if the model builder changes. It checks:
      * valid class and subject;
      * valid day index (0..len(DAYS)-1);
      * valid teaching-period starting position (existing TEACHING order);
      * positive block length, and length <= subject policy <= hard cap 4;
      * every covered period exists and is a TEACHING period (a block can
        never cross a BREAK or a gap — covered orderIndexes are consecutive);
      * no class collisions and no teacher collisions over covered periods;
      * teacher availability (UNAVAILABLE placements are errors);
      * exact weekly required period totals (SUM of block lengths).
    """
    errors = []
    kinds = {p["order"]: p["kind"] for p in BLOCK_PERIODS}
    weekly_got: dict = {}
    for cls, subj, d, st, L in placements:
        subs = BLOCK_CLASSES.get(cls)
        if subs is None:
            errors.append(f"unknown class {cls!r}")
            continue
        if subj not in subs:
            errors.append(f"unknown subject {subj!r} for class {cls!r}")
            continue
        weekly_got[(cls, subj)] = weekly_got.get((cls, subj), 0) + L
    for cls, subs in BLOCK_CLASSES.items():
        for subj, (t, weekly, maxlen) in subs.items():
            if weekly_got.get((cls, subj), 0) != weekly:
                errors.append(
                    f"weekly periods mismatch {cls}/{subj}: want {weekly} "
                    f"got {weekly_got.get((cls, subj), 0)}")
    for cls, subj, d, st, L in placements:
        subs = BLOCK_CLASSES.get(cls, {})
        if subj not in subs:
            continue  # already reported above
        t, weekly, maxlen = subs[subj]
        if not isinstance(d, int) or not (0 <= d < len(DAYS)):
            errors.append(f"invalid day index {d!r} ({cls}/{subj})")
            continue
        if not isinstance(L, int) or L < 1:
            errors.append(f"block length must be a positive integer, got "
                          f"{L!r} ({cls}/{subj})")
            continue
        if L > MAX_BLOCK_LENGTH:
            errors.append(f"block length {L} exceeds hard cap "
                          f"{MAX_BLOCK_LENGTH} ({cls}/{subj})")
        if L > maxlen:
            errors.append(f"block length {L} exceeds policy {maxlen} "
                          f"({cls}/{subj})")
        if st not in kinds:
            errors.append(f"start order {st!r} does not exist ({cls}/{subj})")
            continue
        if kinds[st] != "TEACHING":
            errors.append(f"start order {st} is a {kinds[st]}, not a teaching "
                          f"period ({cls}/{subj})")
            continue
        covered = [st + i for i in range(L)]
        for o in covered:
            if o not in kinds:
                errors.append(f"covered period {o} does not exist "
                              f"({cls}/{subj})")
            elif kinds[o] != "TEACHING":
                errors.append(f"block covers period {o} which is a "
                              f"{kinds[o]} — blocks can never cross a break "
                              f"({cls}/{subj})")
        # contiguity note: covered orderIndexes are consecutive by
        # construction (st + i); the REAL contiguity requirement is that
        # every covered order exists and is TEACHING, which is checked above.
        if (t, d) in UNAVAILABLE:
            errors.append(f"teacher {t} is UNAVAILABLE on {DAYS[d]} "
                          f"({cls}/{subj})")
    slot_cls: dict = {}
    slot_t: dict = {}
    for cls, subj, d, st, L in placements:
        subs = BLOCK_CLASSES.get(cls, {})
        if subj not in subs or not isinstance(d, int) or not (0 <= d < len(DAYS)):
            continue  # already reported
        if not isinstance(L, int) or L < 1 or st not in kinds \
                or kinds.get(st) != "TEACHING":
            continue  # already reported; cannot compute coverage safely
        t = subs[subj][0]
        for o in range(st, st + L):
            slot_cls.setdefault((cls, d, o), []).append(subj)
            slot_t.setdefault((t, d, o), []).append((cls, subj))
    for k, v in slot_cls.items():
        if len(v) > 1:
            errors.append(f"class collision {k}: {v}")
    for k, v in slot_t.items():
        if len(v) > 1:
            errors.append(f"teacher collision {k}: {v}")
    return errors


def negative_validator_cases(placements) -> list:
    """Deliberately invalid placements; each must be rejected for its
    EXPECTED reason. Collision cases are anchored on the real solved
    placements so they genuinely collide."""
    cases = [
        ("break crossing (covers order 5)",
         ("4/1", "Math", 1, 4, 2), "which is a BREAK"),
        ("teacher unavailability (Ahmed on Sunday)",
         ("4/1", "Math", 0, 1, 1), "UNAVAILABLE"),
        ("invalid day index", ("4/1", "Math", 5, 1, 1), "invalid day index"),
        ("invalid starting order (does not exist)",
         ("4/1", "Math", 1, 0, 1), "does not exist"),
        ("invalid starting order (is a break)",
         ("4/1", "Math", 1, 5, 1), "not a teaching period"),
        ("excessive block length (above subject policy)",
         ("4/1", "Math", 1, 1, 3), "exceeds policy"),
        ("excessive block length (above hard cap)",
         ("4/1", "Math", 1, 1, 5), "exceeds hard cap"),
        ("non-positive block length", ("4/1", "Math", 1, 1, 0), "positive"),
        ("unknown class", ("9/9", "Math", 1, 1, 1), "unknown class"),
        ("unknown subject", ("4/1", "History", 1, 1, 1), "unknown subject"),
        ("incorrect weekly period total",
         ("4/1", "Arabic", 4, 1, 1), "weekly periods mismatch"),
    ]
    anchored = []
    # class collision: duplicate a real solved placement of class 4/1
    dup = next(p for p in placements if p[0] == "4/1")
    anchored.append(("class collision (same class, same slot)",
                     dup, "class collision"))
    # teacher collision: Sara teaches Science in both classes; place 4/2
    # Science exactly on top of Sara's solved 4/1 Science placement
    sara = next(p for p in placements
                if p[0] == "4/1" and p[1] == "Science")
    anchored.append(("teacher collision (Sara in two classes, same slot)",
                     ("4/2", "Science", sara[2], sara[3], sara[4]),
                     "teacher collision"))
    return cases + anchored


def run_experiment_1b() -> bool:
    print("=" * 70)
    print("EXPERIMENT 1b: block-aware model (break inside the day)")
    print("=" * 70)
    ok = True
    placements, status = solve_block_model()
    print(f"status={status}  sessions={len(placements) if placements is not None else 0}")
    if placements is None:
        print("RESULT experiment_1b=FAIL (no valid solution)")
        return False
    errs = validate_block_solution(placements)
    print(f"independent validation: {'PASS' if not errs else 'FAIL: ' + str(errs)}")
    ok = ok and not errs
    periods_total = sum(L for _, _, _, _, L in placements)
    print(f"weekly periods placed={periods_total} (Σ block lengths)")

    # hard unavailability respected in the SOLUTION: Ahmed has no Sunday block
    ahmed_sunday = [p for p in placements
                    if BLOCK_CLASSES[p[0]][p[1]][0] == "Ahmed" and p[2] == 0]
    print(f"Ahmed Sunday blocks in solution: {len(ahmed_sunday)} "
          f"({'PASS — unavailability respected' if not ahmed_sunday else 'FAIL'})")
    ok = ok and not ahmed_sunday

    # the independent validator must ALSO detect an illegal Sunday placement
    # for an unavailable teacher (not just rely on candidate generation)
    sunday_probe = [("4/1", "Math", 0, 1, 1)]
    sunday_errs = validate_block_solution(placements + sunday_probe)
    detected = any("UNAVAILABLE" in e for e in sunday_errs)
    print(f"validator rejects Ahmed-on-Sunday placement: "
          f"{'YES' if detected else 'NO — FAIL'}")
    ok = ok and detected

    # deliberately invalid placements must each be rejected for the expected
    # reason (the reason must appear among the validator's errors)
    print("\nnegative validator cases:")
    for name, bad, expected in negative_validator_cases(placements):
        bad_errs = validate_block_solution(placements + [bad])
        hit = any(expected in e for e in bad_errs)
        print(f"  {'PASS' if hit else 'FAIL'}: {name} "
              f"(expected reason containing {expected!r})")
        ok = ok and hit

    for cls in BLOCK_CLASSES:
        rows = {d: {} for d in range(len(DAYS))}
        for c, s, d, st, L in placements:
            if c == cls:
                for o in range(st, st + L):
                    rows[d][o] = f"{s[:7]}" + ("" if L == 1 else f"x{L}")
        print(f"\nClass {cls} grid (orders 1-9, order 5 = BREAK '#'):")
        print("        " + "  ".join(f"{d:^9}" for d in DAYS))
        for o in range(1, 10):
            cells = []
            for d in range(len(DAYS)):
                mark = rows[d].get(o, "-" if o != 5 else "#")
                cells.append(f"{mark[:9]:^9}")
            print(f"P{o}      " + "  ".join(cells))
    print(f"RESULT experiment_1b={'PASS' if ok else 'FAIL'}")
    return ok


# ═══════════════════════════════════════════════════════════════════════════
# Experiment 2 — determinism observation
# ═══════════════════════════════════════════════════════════════════════════

def run_experiment_2() -> bool:
    print("=" * 70)
    print("EXPERIMENT 2: determinism (same model, repeated runs)")
    print("=" * 70)
    ok = True
    plan = [(1, 1, 3), (8, 1, 3), (8, 42, 3)]
    for workers, seed, runs in plan:
        digests = set()
        run_ok = True
        for _ in range(runs):
            pl, st, el = solve(num_workers=workers, seed=seed)
            if pl is None:
                print(f"num_search_workers={workers}, seed={seed}: "
                      f"run FAILED with status {st} — not hashed, not a result")
                run_ok = False
                break
            errs = validate_single_period_solution(pl)
            if errs:
                print(f"num_search_workers={workers}, seed={seed}: "
                      f"validation FAILED: {errs}")
                run_ok = False
                break
            digests.add(digest(pl))
        if not run_ok:
            ok = False
            continue
        observed = len(digests)
        verdict = "DETERMINISTIC" if observed == 1 else "NON-DETERMINISTIC"
        # observed repeatability is reported EXACTLY as observed
        print(f"num_search_workers={workers}, seed={seed}: {observed} distinct "
              f"solutions over {runs} runs -> {verdict} (observed)")
    print(f"RESULT experiment_2={'PASS' if ok else 'FAIL'} "
          f"(pass = every run solved and validated; distinct counts above "
          f"are honest observations, not a determinism guarantee)")
    return ok


# ═══════════════════════════════════════════════════════════════════════════
# Experiment 3 — infeasibility explanation (assumption literals)
# ═══════════════════════════════════════════════════════════════════════════

def _build_experiment3(assume_indices: set[int]):
    m = cp_model.CpModel()
    assumes = []
    placed = []
    for i in range(3):
        a = m.NewBoolVar(f"lesson_{i}_required")
        v = m.NewBoolVar(f"placed_{i}")
        m.AddImplication(a, v)
        if i in assume_indices:
            m.AddAssumption(a)
        assumes.append(a)
        placed.append(v)
    # every placed lesson occupies Sunday period 1 and the teacher can teach
    # at most one lesson per slot -> at most one placed lesson
    m.AddAtMostOne(placed)
    return m, assumes


def literal_display_name(model, lit: int) -> str:
    """Map a literal (positive = variable index, negative = NOT -lit-1) to a
    human-readable name. This replaces the previous incorrect code that
    treated the returned values as lesson indices — they are LITERAL values
    (variable indices), so 'lesson_2_required' was reported where the actual
    literal was lesson_1_required."""
    if lit >= 0:
        return model.Proto().variables[lit].name
    vi = -lit - 1
    return "not " + model.Proto().variables[vi].name


def run_experiment_3() -> bool:
    print("=" * 70)
    print("EXPERIMENT 3: infeasibility explanation (assumptions)")
    print("=" * 70)
    m, assumes = _build_experiment3({0, 1, 2})
    solver = base_solver(time_limit_s=5.0)
    status = solver.solve(m)
    status_name = solver.status_name(status)
    print(f"status={status_name}")
    if status != cp_model.INFEASIBLE:
        print(f"RESULT experiment_3=FAIL (expected INFEASIBLE, got {status_name})")
        return False
    core_lits = solver.sufficient_assumptions_for_infeasibility()
    if not core_lits:
        print("RESULT experiment_3=FAIL (empty assumption core)")
        return False
    registered = set(m.Proto().assumptions)
    unknown = [lit for lit in core_lits if lit not in registered]
    if unknown:
        print(f"RESULT experiment_3=FAIL (returned literals not registered as "
              f"assumptions: {unknown})")
        return False
    core_names = [literal_display_name(m, lit) for lit in core_lits]
    print(f"sufficient assumption core (correctly mapped by literal value): "
          f"{core_names}")
    # verify the core really is SUFFICIENT: the model constrained to the
    # core assumptions alone must still be INFEASIBLE
    core_idx = {i for i in range(3)
                if any(f"lesson_{i}_required" == n for n in core_names)}
    m2, _ = _build_experiment3(core_idx)
    s2 = base_solver(time_limit_s=5.0)
    status2 = s2.solve(m2)
    name2 = s2.status_name(status2)
    print(f"re-solve with core assumptions only: status={name2} "
          f"({'PASS' if name2 == 'INFEASIBLE' else 'FAIL — core not sufficient'})")
    if name2 != "INFEASIBLE":
        print("RESULT experiment_3=FAIL")
        return False
    # NOTE: OR-Tools returns a SUFFICIENT core, not necessarily a MINIMAL one
    # — this experiment does not (and must not) claim minimality.
    print("NOTE: the core above is SUFFICIENT (verified by re-solve); "
          "OR-Tools does not guarantee it is minimal.")
    print("RESULT experiment_3=PASS")
    return True


# ═══════════════════════════════════════════════════════════════════════════
# Experiment 4 — fairness: lexicographic hierarchy vs naive weighted sum
# ═══════════════════════════════════════════════════════════════════════════

def brute_force_fairness(teachers: dict, capacity: int):
    """Independent ground truth by exhaustive enumeration over X-count
    distributions (penalty depends only on counts and feasibility only on
    Σx <= capacity, so enumerating counts is complete). Returns
    (naive_total_opt, min_max_norm, lex_total_at_opt)."""
    names = list(teachers)
    ranges = [range(teachers[t] + 1) for t in names]
    coeffs = {t: math.lcm(*teachers.values()) // teachers[t] for t in teachers}
    naive_total = None
    min_max_norm = None
    lex_total = None
    for xs in itertools.product(*ranges):
        if sum(xs) > capacity:
            continue
        ys = {t: teachers[t] - x for t, x in zip(names, xs)}
        total = sum(ys.values())
        mnorm = max(y * coeffs[t] for t, y in ys.items())
        if naive_total is None or total < naive_total:
            naive_total = total
        if min_max_norm is None or mnorm < min_max_norm:
            min_max_norm = mnorm
            lex_total = total
        elif mnorm == min_max_norm and total < lex_total:
            lex_total = total
    return naive_total, min_max_norm, lex_total


def fairness_case(teachers: dict, capacity: int) -> bool:
    """Demonstrate that minimizing total penalty alone is indifferent to WHO
    carries the penalty, while the lexicographic hierarchy
      L1: minimize M >= p(t) = penalty(t)/lessons(t) (max-min fairness),
      L2: minimize total penalty subject to M == M*,
    balances the outcome at NO extra total penalty.

    Normalization: p(t) is scaled by the common integer SCALE = lcm(lesson
    counts); coefficient c(t) = SCALE // lessons(t) is EXACT (SCALE % n_t ==
    0), so norm(t) = penalty(t) * c(t) equals p(t) * SCALE exactly for
    arbitrary positive lesson counts. (The earlier 1000 // n_t scaling was
    only exact for n_t dividing 1000.)"""
    scale = math.lcm(*teachers.values())
    coeff = {t: scale // teachers[t] for t in teachers}
    lessons = [(t, i) for t in teachers for i in range(teachers[t])]
    total_lessons = sum(teachers.values())

    def build():
        m = cp_model.CpModel()
        pick_x = {li: m.NewBoolVar(f"x_{li[0]}{li[1]}") for li in lessons}
        m.Add(sum(pick_x.values()) <= capacity)  # shared low-penalty capacity
        penalty = {
            t: teachers[t] - sum(pick_x[(t, i)] for i in range(teachers[t]))
            for t in teachers
        }
        norm = {t: penalty[t] * coeff[t] for t in teachers}  # p(t)*SCALE
        M = m.NewIntVar(0, scale, "M")
        for t in teachers:
            m.Add(M >= norm[t])  # fairness epigraph
        return m, pick_x, M, norm, penalty

    # L1: minimize the maximum normalized penalty
    m1, _, M1, norm1, _ = build()
    m1.Minimize(M1)
    s1 = base_solver()
    st1 = s1.solve(m1)
    if not solved(st1):
        report_unsolved("experiment_4/L1", s1, st1)
        return False
    m_star = s1.value(M1)

    # L2: fix M == M*, minimize total penalty (tie-break)
    m2, _, M2, norm2, penalty2 = build()
    m2.Add(M2 == m_star)
    m2.Minimize(sum(penalty2.values()))
    s2 = base_solver()
    st2 = s2.solve(m2)
    if not solved(st2):
        report_unsolved("experiment_4/L2", s2, st2)
        return False
    lex_total = s2.value(sum(penalty2.values()))
    lex_norms = {t: s2.value(norm2[t]) for t in teachers}

    # naive: exhibit an UNFAIR yet sum-optimal solution — the LAST teacher
    # consumes the entire low-penalty capacity, so every other teacher takes
    # full penalty (p = 1.0)
    m3, pick3, _, norm3, penalty3 = build()
    last = list(teachers)[-1]
    m3.Add(sum(pick3[(last, i)] for i in range(teachers[last]))
           == min(capacity, teachers[last]))
    m3.Minimize(sum(penalty3.values()))
    s3 = base_solver()
    st3 = s3.solve(m3)
    if not solved(st3):
        report_unsolved("experiment_4/naive", s3, st3)
        return False
    naive_total = s3.value(sum(penalty3.values()))
    naive_norms = {t: s3.value(norm3[t]) for t in teachers}

    # independent ground truth
    bf_total, bf_max_norm, bf_lex_total = brute_force_fairness(teachers, capacity)

    def fmt(norms):
        return {t: f"{v}/{scale}={Fraction(v, scale)!s}" for t, v in norms.items()}

    print(f"scale=lcm{tuple(teachers.values())}={scale}, "
          f"coefficients={coeff}, capacity={capacity}, "
          f"total lessons={total_lessons}")
    print(f"  naive total-penalty optimum (exhibited): p(t)={fmt(naive_norms)}, "
          f"max={max(naive_norms.values())}, total={naive_total}")
    print(f"  lexicographic L1 optimum:                M*={m_star}")
    print(f"  lexicographic L1+L2 (tie-break):         p(t)={fmt(lex_norms)}, "
          f"max={max(lex_norms.values())}, total={lex_total}")
    checks = [
        (m_star == bf_max_norm, f"L1 optimum M* == brute-force min max-norm "
         f"({m_star} == {bf_max_norm})"),
        (lex_total == bf_lex_total,
         f"L2 total == brute-force lex total ({lex_total} == {bf_lex_total})"),
        (naive_total == bf_total,
         f"exhibited naive total == brute-force min total "
         f"({naive_total} == {bf_total})"),
        (max(lex_norms.values()) < max(naive_norms.values()),
         "lexicographic max normalized penalty strictly below the unfair "
         "sum-optimum's"),
        (max(lex_norms.values()) == m_star,
         "L2 preserves L1's optimum"),
        (lex_total == naive_total,
         "fairness costs nothing in total penalty (lex total == naive total)"),
    ]
    ok = True
    for good, label in checks:
        print(f"    {'PASS' if good else 'FAIL'}: {label}")
        ok = ok and good
    return ok


def run_experiment_4() -> bool:
    print("=" * 70)
    print("EXPERIMENT 4: fairness — lexicographic hierarchy (ADR-011)")
    print("=" * 70)
    print("Demonstrates an OPTIMIZATION PRINCIPLE (naive total minimization "
          "is indifferent to distribution; a lexicographic max-min hierarchy "
          "is not), NOT the complete AXIOM fairness policy.")
    ok = True
    for teachers, capacity in [
        ({"A": 2, "B": 2}, 2),          # equal counts (classic case)
        ({"A": 2, "B": 3}, 2),          # unequal counts
        ({"A": 2, "B": 4}, 3),          # unequal counts
        ({"A": 2, "B": 3, "C": 4}, 3),  # three teachers, unequal counts
    ]:
        print(f"\ncase: teachers={teachers}, capacity={capacity}")
        ok = ok and fairness_case(teachers, capacity)
    print(f"\nRESULT experiment_4={'PASS' if ok else 'FAIL'}")
    return ok


# ═══════════════════════════════════════════════════════════════════════════
# Main — every required experiment has an explicit result; exit 1 on any FAIL
# ═══════════════════════════════════════════════════════════════════════════

def main() -> int:
    results = {}
    results["experiment_1"] = run_experiment_1()
    print()
    results["experiment_1b"] = run_experiment_1b()
    print()
    results["experiment_2"] = run_experiment_2()
    print()
    results["experiment_3"] = run_experiment_3()
    print()
    results["experiment_4"] = run_experiment_4()

    print()
    print("=" * 70)
    print("REGRESSION SUMMARY (all required experiments)")
    print("=" * 70)
    for name, ok in results.items():
        print(f"  {name:<14} {'PASS' if ok else 'FAIL'}")
    if all(results.values()):
        print("ALL REQUIRED EXPERIMENTS PASSED")
        return 0
    print("AT LEAST ONE REQUIRED EXPERIMENT FAILED")
    return 1


if __name__ == "__main__":
    sys.exit(main())
