"""AXIOM — infeasibility explanation (Phase E4).

When the REAL model is INFEASIBLE, this module rebuilds the model in
EXPLANATION mode: every switchable hard-constraint element (weekly totals,
availability records, approved-demand unavailability, load caps, daily
minimums, consecutive limits, forbidden slots, room requirements, locks...)
is enforced behind its own assumption literal; physical collisions are NOT
switchable (rule 28 — no exception ever bypasses teacher/room double
booking).

OR-Tools' `sufficient_assumptions_for_infeasibility` then returns a SUFFICIENT
core of conflicting elements (minimality is explicitly NOT claimed — the
returned subset is sufficient, not necessarily the smallest). Each core
element carries a bilingual human message naming the teachers, classes,
subjects, or rooms involved.

Soft preferences NEVER cause infeasibility (they are penalties, not
constraints) — the summary says so explicitly.
"""

from __future__ import annotations

from ortools.sat.python import cp_model

from .contract import Dataset, Options
from .model import Element, SchedulingModel


class ExplanationElement:
    def __init__(self, element: Element, kind: str = "HARD_CONFLICT"):
        self.element = element
        self.kind = kind

    def to_json(self) -> dict:
        return {
            "id": self.element.id,
            "type": self.element.type,
            "kind": self.kind,
            "messageEn": self.element.message_en,
            "messageAr": self.element.message_ar,
            "entityIds": self.element.entity_ids,
        }


def explain_infeasibility(ds: Dataset, options: Options) -> dict | None:
    """Build the explanation model and return the conflict report, or None
    when the explanation model itself does not return INFEASIBLE (an honest
    UNKNOWN is reported as such by the caller)."""
    sm = SchedulingModel(ds, options, explain=True)
    sm.build()

    for elem_id, var in sm.switch_vars.items():
        sm.model.AddAssumptions([var])

    solver = cp_model.CpSolver()
    solver.parameters.num_search_workers = options.workers
    solver.parameters.random_seed = options.seed
    solver.parameters.max_time_in_seconds = min(options.maxTimeSeconds, 30.0)
    status = solver.solve(sm.model)

    if status != cp_model.INFEASIBLE:
        if status == cp_model.MODEL_INVALID:
            return {
                "kind": "EXPLANATION_MODEL_INVALID",
                "elements": [],
                "summaryEn": "The explanation model itself was invalid.",
                "summaryAr": "كان نموذج التفسير نفسه غير صالح.",
                "sufficientCore": [],
                "note": "The sufficient core is not claimed to be minimal.",
            }
        return None  # UNKNOWN etc. — caller reports honestly

    core_literals = solver.sufficient_assumptions_for_infeasibility()
    element_by_switch = {var.Index(): elem_id for elem_id, var in sm.switch_vars.items()}
    core_ids: list[str] = []
    for lit in core_literals:
        # assumptions were added as positive literals on switch vars; OR-Tools
        # returns those same literal indices (a negated literal would not map
        # to an assumption we made and is safely skipped)
        elem_id = element_by_switch.get(lit)
        if elem_id is None:
            continue
        core_ids.append(elem_id)

    elements = [e for e in sm.elements if e.id in set(core_ids)]
    core_ids = [e.id for e in elements]  # preserve element order

    en = "; ".join(e.message_en for e in elements) or "no conflicting elements identified"
    ar = "؛ ".join(e.message_ar for e in elements) or "لم يتم تحديد تعارضات"

    return {
        "kind": "INFEASIBLE",
        "sufficientCore": core_ids,
        "elements": [ExplanationElement(e).to_json() for e in elements],
        "summaryEn": (
            "A valid timetable is impossible with the current configuration. "
            "The following hard requirements conflict (a sufficient set, not "
            "necessarily the smallest): " + en + ". Soft preferences never cause "
            "infeasibility — they are penalties, not constraints."
        ),
        "summaryAr": (
            "لا يمكن إنتاج جدول صحيح بالإعدادات الحالية. المتطلبات الصارمة "
            "التالية متعارضة (مجموعة كافية وليست بالضرورة الأصغر): " + ar +
            ". التفضيلات المرنة لا تسبب استحالة الجدول لأنها عقوبات وليست قيوداً."
        ),
        "note": (
            "The returned core is SUFFICIENT (removing any listed element makes "
            "the remaining set satisfiable together); it is NOT claimed to be minimal."
        ),
    }
