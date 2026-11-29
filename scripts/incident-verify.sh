#!/bin/bash
# AXIOM — 2026-11-28 incident verification (v2, corrected contracts) through
# the DEPLOYED PREVIEW URL. Evidence log: download/incident-verification.log
set -uo pipefail

BASE="https://preview-chat-bfc30c49-bfa9-4ce7-9696-ff99fbca2d4f.space-z.ai"
ORIGIN="$BASE"
source /tmp/axiom-test-sessions.env

LOG="download/incident-verification.log"
echo "=== re-run v2 — $(date -u +%FT%TZ) ===" >> "$LOG"
PASS=0; FAIL=0
declare -a FAILURES

req() { # req <label> <cookie-var> <method> <path> [json-body]
  local label="$1"; local cookie="$2"; local method="$3"; local path="$4"
  local body="${5:-}"
  local args=(-s --max-time 120 -X "$method" "$BASE$path" -H "Origin: $ORIGIN" -w $'\n__HTTP__%{http_code}')
  if [ -n "$cookie" ]; then args+=(-H "Cookie: axiom_session=${!cookie}"); fi
  if [ -n "$body" ]; then args+=(-H 'Content-Type: application/json' -d "$body"); fi
  local out; out="$(curl "${args[@]}" 2>&1)"
  local status="${out##*__HTTP__}"; local rbody="${out%$'\n'__HTTP__*}"
  local short; short="$(echo "$rbody" | head -c 200 | tr '\n' ' ')"
  echo "[$(date -u +%T)] $label → HTTP $status  ${short:0:180}" | tee -a "$LOG"
  LAST_STATUS="$status"; LAST_BODY="$rbody"
  if [[ "$status" =~ ^2 ]]; then PASS=$((PASS+1)); else FAIL=$((FAIL+1)); FAILURES+=("$label → $status"); fi
}

expect_status() { # expect_status <label> <cookie-var> <method> <path> <want> [body]
  local label="$1"; local cookie="$2"; local method="$3"; local path="$4"; local want="$5"; local body="${6:-}"
  local args=(-s --max-time 120 -o /dev/null -w '%{http_code}' -X "$method" "$BASE$path" -H "Origin: $ORIGIN")
  [ -n "$cookie" ] && args+=(-H "Cookie: axiom_session=${!cookie}")
  [ -n "$body" ] && args+=(-H 'Content-Type: application/json' -d "$body")
  local got; got="$(curl "${args[@]}")"
  if [ "$got" == "$want" ]; then PASS=$((PASS+1)); echo "[$(date -u +%T)] OK   $label (HTTP $got as expected)" | tee -a "$LOG"
  else FAIL=$((FAIL+1)); FAILURES+=("$label: expected $want got $got"); echo "[$(date -u +%T)] FAIL $label (expected $want got $got)" | tee -a "$LOG"; fi
}

jsonval() { echo "$LAST_BODY" | python3 -c "import sys,json;d=json.load(sys.stdin);print(eval(\"d$1\"))" 2>/dev/null; }

# IDs from the overview aggregate (lists are served there, not per-resource GET)
OVERVIEW_JSON="$(curl -s --max-time 60 "$BASE/api/overview" -H "Origin: $ORIGIN" -H "Cookie: axiom_session=$SESSION_PRINCIPAL")"
GRADE_ID="$(echo "$OVERVIEW_JSON" | python3 -c "import sys,json;print(json.load(sys.stdin)['grades'][0]['id'])")"
CLASS_ID="$(echo "$OVERVIEW_JSON" | python3 -c "import sys,json;print(json.load(sys.stdin)['grades'][0]['classes'][0]['id'])")"
N_TEACHERS="$(echo "$OVERVIEW_JSON" | python3 -c "import sys,json;print(len(json.load(sys.stdin)['teachers']))")"
N_SUBJECTS="$(echo "$OVERVIEW_JSON" | python3 -c "import sys,json;print(len(json.load(sys.stdin)['subjects']))")"
N_ROOMS="$(echo "$OVERVIEW_JSON" | python3 -c "import sys,json;print(len(json.load(sys.stdin)['rooms']))")"
N_ASSIGN="$(echo "$OVERVIEW_JSON" | python3 -c "import sys,json;print(len(json.load(sys.stdin)['assignments']))")"
echo "[$(date -u +%T)] D0 overview aggregate: teachers=$N_TEACHERS subjects=$N_SUBJECTS rooms=$N_ROOMS assignments=$N_ASSIGN grade=$GRADE_ID class=$CLASS_ID" | tee -a "$LOG"

# ── B. Super Admin: solver → validate → publish ────────────────────────────
req "B2 solver run (30s budget)" SESSION_SYSADMIN POST /api/solver/runs '{"scope":{"kind":"FULL"},"maxTimeSeconds":30}'
TT_ID=""; if [ "$LAST_STATUS" == "200" ]; then
  TT_ID="$(jsonval "['timetableId']")"; META_BUDGET="$(jsonval "['meta']['maxTimeSeconds']")"
  echo "    → result $(jsonval "['status']") tt=$TT_ID effectiveBudget=${META_BUDGET}s" | tee -a "$LOG"
fi
req "B2b solver run (600s request → must clamp to 20)" SESSION_SYSADMIN POST /api/solver/runs '{"scope":{"kind":"FULL"},"maxTimeSeconds":600}'
if [ "$LAST_STATUS" == "200" ]; then
  CLAMPED="$(jsonval "['meta']['maxTimeSeconds']")"
  echo "    → effectiveBudget=${CLAMPED}s (cap working)" | tee -a "$LOG"
  if [ "$CLAMPED" == "20" ]; then PASS=$((PASS+1)); echo "[$(date -u +%T)] OK   B2b clamp 600→20" | tee -a "$LOG"; else FAIL=$((FAIL+1)); FAILURES+=("B2b clamp: got $CLAMPED"); fi
  [ -n "$(jsonval "['timetableId']")" ] && TT_ID="$(jsonval "['timetableId']")"
fi
req "B3 solver run history"     SESSION_SYSADMIN GET  /api/solver/runs
if [ -n "$TT_ID" ]; then
  req "B4 validate draft"      SESSION_SYSADMIN POST "/api/timetables/$TT_ID/validate"
  req "B5 publish (SCHOOL)"    SESSION_SYSADMIN POST "/api/timetables/$TT_ID/publish" '{"mode":"SCHOOL"}'
fi
req "B6 timetables list"       SESSION_SYSADMIN GET  /api/timetables

# ── C. Teacher mutations (previously all 403) ───────────────────────────────
req "C3 teacher submits demand" SESSION_AHMED_T POST /api/demands '{"originalText":"أرجو عدم جدول حصصي في الحصة الأخيرة يوم الخميس."}'
DEMAND_ID="$(jsonval "['demand']['id']" 2>/dev/null || jsonval "['id']")"
echo "    → demand id: $DEMAND_ID" | tee -a "$LOG"
req "C9 mark-all-read"         SESSION_AHMED_T POST /api/notifications/mark-read '{"all":true}'
req "C6 prefs PUT"              SESSION_AHMED_T PUT /api/notifications/preferences '{"category":"ANNOUNCEMENT","enabled":true}'
req "C7 device register"       SESSION_AHMED_T POST /api/devices '{"provider":"fcm","token":"incident-verification-device-token-0123456789abcdef","platform":"android"}'
req "C8 device unregister"     SESSION_AHMED_T DELETE /api/devices '{"provider":"fcm","token":"incident-verification-device-token-0123456789abcdef"}'
req "C10 my-timetable (published only)" SESSION_AHMED_T GET /api/my-timetable
req "C11 notifications list"  SESSION_AHMED_T GET /api/notifications

# ── D. Admin mutations (previously all 403) ─────────────────────────────────
req "D11 create teacher"       SESSION_PRINCIPAL POST /api/teachers '{"code":"INCDNT1","fullNameAr":"مدرس تحقق","fullNameEn":"Incident Verify Teacher","status":"ACTIVE"}'
NEW_TEACHER_ID="$(jsonval "['teacher']['id']" 2>/dev/null || jsonval "['id']")"
if [ -n "$NEW_TEACHER_ID" ]; then
  req "D11b update teacher"   SESSION_PRINCIPAL PATCH "/api/teachers/$NEW_TEACHER_ID" '{"fullNameAr":"مدرس تحقق محدث","maxWeeklyLessons":25}'
  req "D12 delete teacher"    SESSION_PRINCIPAL DELETE "/api/teachers/$NEW_TEACHER_ID"
fi
if [ -n "$DEMAND_ID" ]; then
  expect_status "D14 review demand (PATCH APPROVE)" SESSION_PRINCIPAL PATCH "/api/demands/$DEMAND_ID/review" 200 \
    '{"action":"APPROVE","items":[{"category":"NOTE","severity":"INFO","confidence":1,"payload":{"text":"تحقق الحادث"},"explanation":"incident verification"}]}'
fi
req "D15 create announcement"  SESSION_PRINCIPAL POST /api/announcements '{"titleAr":"إشعار تحقق","titleEn":"Verification Notice","bodyAr":"تم إصلاح الأعطال.","bodyEn":"Incident fixes verified."}'
req "D16 notification deliveries" SESSION_PRINCIPAL GET /api/admin/notification-deliveries
req "D17 public links"         SESSION_PRINCIPAL GET /api/public-links

# ── E. Authorization boundaries stay enforced ──────────────────────────────
expect_status "E1 teacher→solver still 403"      SESSION_AHMED_T POST /api/solver/runs 403 '{"scope":{"kind":"FULL"}}'
expect_status "E2 teacher→admin API still 403"    SESSION_AHMED_T GET  /api/admin/notification-deliveries 403
expect_status "E3 anonymous POST preview-origin 401" "" POST /api/solver/runs 401 '{}'
expect_status "E5 teacher→create teacher still 403" SESSION_AHMED_T POST /api/teachers 403 '{"code":"HACK","fullNameAr":"x","fullNameEn":"x"}'

# ── F. Exports (PDF needs the self-healed python runtime) ───────────────────
mkdir -p download/incident-exports
exp() {
  local label="$1" cookie="$2" path="$3" file="$4"
  local code; code=$(curl -s --max-time 120 -o "download/incident-exports/$file" -w '%{http_code}' "$BASE$path" -H "Origin: $ORIGIN" -H "Cookie: axiom_session=${!cookie}")
  local magic; magic="$(head -c 4 "download/incident-exports/$file" 2>/dev/null | od -An -c | head -1 | tr -d ' ')"
  local size; size=$(stat -c%s "download/incident-exports/$file" 2>/dev/null || echo 0)
  echo "[$(date -u +%T)] $label → HTTP $code, ${size}B, magic=${magic:0:12}" | tee -a "$LOG"
  if [[ "$code" == 200 && "$size" -gt 100 ]]; then PASS=$((PASS+1)); else FAIL=$((FAIL+1)); FAILURES+=("$label → $code ${size}B"); fi
}
exp "F1 school XLSX" SESSION_PRINCIPAL "/api/exports/school?format=xlsx" school.xlsx
exp "F2 school PDF"  SESSION_PRINCIPAL "/api/exports/school?format=pdf"  school.pdf
exp "F3 school ICS"  SESSION_PRINCIPAL "/api/exports/school?format=ics"  school.ics
exp "F4 grade PDF"   SESSION_PRINCIPAL "/api/exports/grade/$GRADE_ID?format=pdf" grade.pdf
exp "F5 class XLSX"  SESSION_PRINCIPAL "/api/exports/class/$CLASS_ID?format=xlsx" class.xlsx
exp "F6 teacher PDF (mine)" SESSION_AHMED_T "/api/exports/my-timetable?format=pdf" my.pdf
exp "F7 teacher XLSX (mine)" SESSION_AHMED_T "/api/exports/my-timetable?format=xlsx" my.xlsx
exp "F8 teacher ICS (mine)"  SESSION_AHMED_T "/api/exports/my-timetable?format=ics" my.ics

# E4 needs the evil origin — redo properly (expect_status above used no origin)
EVIL_CODE=$(curl -s --max-time 30 -o /dev/null -w '%{http_code}' -X POST "$BASE/api/solver/runs" -H 'Content-Type: application/json' -H 'Origin: https://evil.example' -d '{}')
if [ "$EVIL_CODE" == "403" ]; then PASS=$((PASS+1)); echo "[$(date -u +%T)] OK   E4b evil Origin 403" | tee -a "$LOG"; else FAIL=$((FAIL+1)); FAILURES+=("E4b evil origin: $EVIL_CODE"); fi

echo "" | tee -a "$LOG"
echo "=== SUMMARY v2: PASS=$PASS FAIL=$FAIL ===" | tee -a "$LOG"
if [ "$FAIL" -gt 0 ]; then printf ' - %s\n' "${FAILURES[@]}" | tee -a "$LOG"; fi
echo "TT_ID=$TT_ID" > /tmp/incident-tt-id
