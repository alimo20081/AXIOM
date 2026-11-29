# AXIOM — Product Specification (persistent)

Condensed requirement inventory from the master assignment, mapped to design
decisions. Status legend: ✅ done · 🔬 verified in sandbox · 📐 designed · ⏳ future phase.

## 1. School & configuration
- Single school per installation; multi-tenancy-ready schema (schoolId on all
  top-level tables) — 📐
- Configurable school days (default Sun–Thu for Egypt), periods, breaks,
  timings, academic years, grades, classes, subjects, teachers, rooms —
  📐 (schema) / ⏳ Phase C (write APIs)
- Independent academic years with copy-from-previous — 📐 (copiedFromId) / ⏳
- Free periods ≠ unassigned lessons — 📐 (Period.kind BREAK + absence of
  TimetableLesson rows)

## 2. Teachers, subjects, assignments
- Teacher ↔ many grades/classes/subjects; multiple teachers per class-subject
  (Assignment unique on class+subject+teacher) — 📐
- Qualification gate before scheduling (TeacherQualification status) — 📐
- Requested vs approved weekly lesson counts (weeklyLessonsRequested vs
  Approved) — 📐
- Lesson blocks up to 4 consecutive periods (TimetableLesson.length ≤ 4,
  subject.maxBlockLength policy) — 📐

## 3. Rooms & resources
- Room types incl. labs/sports; supported subjects per room; capacity,
  equipment, availability — 📐 (Room + RoomSubjectEligibility)
- Mandatory vs preferred rooms (Assignment.requiredRoomId/preferredRoomId) —
  📐; solver hard/soft constraints respectively — ⏳ Phase E

## 4. Teacher demand management (differentiator)
- Submission in Arabic/English/mixed; original text stored verbatim — ✅
  (seeded samples) / ⏳ Phase D (submission UI)
- AI interpretation → structured DemandItems with category + severity
  (MANDATORY/STRONG/FLEXIBLE/INFO) — 📐 schema / ⏳ Phase D
- Teachers cannot edit after submission (no such route exists by design) — 📐
- Admin review/approve/reject/edit, search/filter, destructive confirmations,
  audit trail — 📐 / ⏳ Phase D

## 5. Administrative constraints & exceptions
- AdminConstraint hard/soft with scope + weights — 📐 (3 seeded examples)
- Conflict with teacher demand → explain + explicit exception record
  (ConstraintException: who/when/why/affects) — 📐
- Exceptions never bypass unrelated hard constraints — 📐 solver design

## 6. AI & MCP
- AI responsibilities: interpretation, conflict explanation, suggestions;
  never timetable construction or silent overrides — 📐
- MCP server with whitelisted tools (read/compute class separated from
  consequential); backend authorization per tool — 📐 (report §6)
- Provider-independent adapter; OpenCode integration via its documented MCP
  client config — 📐

## 7. Scheduling engine (Phase E)
- Deterministic CP-SAT service — 🔬 verified suitability in sandbox
- Hard constraints (no teacher/class/room double-booking, counts,
  unavailability, blocks, mandatory rooms) — 📐
- Soft constraints with configurable weights + fairness (min-max normalized
  teacher penalty) — 📐
- Independent validator gates VALIDATED status; publish only after validation —
  📐
- Infeasibility explanation via assumption cores — 🔬 verified mechanism
- Partial regeneration with locked lessons + solution hints — 📐 / ⏳

## 8. Manual editor (Phase F)
- Class/teacher/grade/room views; drag & drop; swap; lock; undo/redo
  (command pattern); live validation with explanations — 📐

## 9. Versions & publishing (Phase F/H)
- Draft → validated → published → archived; explicit publish operation; per
  class/grade/school scope — 📐 (Timetable model)
- QR public pages (opaque token, configurable visible fields) — 📐
  (PublicLink model) / ⏳

## 10. Teacher portal & Android (Phase H)
- Simple portal: timetable, demands, notifications, settings — ✅ (shell)
- Capacitor APK + FCM (categories, muting) — 📐

## 11. Reports & exports (Phase H)
- PDF (HTML→Chromium pipeline for correct Arabic shaping), Excel (RTL sheet
  view), calendar export, workload/conflict reports — 📐

## 12. Security & privacy
- Backend RBAC (role matrix in src/lib/rbac.ts) — ✅ 🔬
- Sessions + scrypt + rate limiting — ✅
- Audit log append-only — ✅ 🔬
- PII minimization on public pages; Egypt PDPL 151/2020 noted in report — 📐
