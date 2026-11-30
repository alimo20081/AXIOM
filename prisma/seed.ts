// AXIOM — database seed: one Egyptian school, Arabic-first, Sun–Thu,
// 8 teaching periods with one break after the 4th (per assignment defaults).
// Run: bun run db:seed
// Review correction SEC1: demo users are created only outside production,
// or when AXIOM_DEMO_SEED=1 is set explicitly. In production without the
// override the seed refuses so fixed passwords never become defaults.
import { PrismaClient } from "@prisma/client";
import { hashPassword } from "../src/lib/auth/password";
import { shouldSeedDemoUsers, demoSeedPassword } from "../src/lib/demo-accounts";

const db = new PrismaClient();

async function main() {
  console.log("Seeding AXIOM demo school…");

  // ── School ───────────────────────────────────────────────────────────────
  const school = await db.school.create({
    data: {
      nameAr: "مدرسة أكسيوم التجريبية للتعليم الابتدائي",
      nameEn: "AXIOM Experimental Primary School",
      code: "AXIOM-EG-01",
      timezone: "Africa/Cairo",
      defaultLocale: "ar",
      localesJson: '["ar","en"]',
      weekdaysJson: "[0,1,2,3,4]", // Sunday–Thursday (Egyptian default)
      contactEmail: "info@axiom-school.example",
      contactPhone: "+20 2 0000 0000",
      addressAr: "القاهرة، مصر",
      addressEn: "Cairo, Egypt",
    },
  });

  // ── Academic year 2026–2027 ──────────────────────────────────────────────
  const ay = await db.academicYear.create({
    data: {
      schoolId: school.id,
      name: "2026–2027",
      startDate: new Date("2026-09-20"),
      endDate: new Date("2027-06-10"),
      status: "ACTIVE",
      isCurrent: true,
    },
  });

  // ── Period structure: 8 teaching periods + one break after the 4th ──────
  const periodRows: [string, string, string, string, string, string][] = [
    ["1", "الفترة الأولى", "Period 1", "07:45", "08:30", "TEACHING"],
    ["2", "الفترة الثانية", "Period 2", "08:30", "09:15", "TEACHING"],
    ["3", "الفترة الثالثة", "Period 3", "09:15", "10:00", "TEACHING"],
    ["4", "الفترة الرابعة", "Period 4", "10:00", "10:45", "TEACHING"],
    ["5", "الفسحة", "Break", "10:45", "11:05", "BREAK"],
    ["6", "الفترة الخامسة", "Period 5", "11:05", "11:50", "TEACHING"],
    ["7", "الفترة السادسة", "Period 6", "11:50", "12:35", "TEACHING"],
    ["8", "الفترة السابعة", "Period 7", "12:35", "13:20", "TEACHING"],
    ["9", "الفترة الثامنة", "Period 8", "13:20", "14:05", "TEACHING"],
  ];
  for (const [order, nameAr, nameEn, start, end, kind] of periodRows) {
    await db.period.create({
      data: {
        academicYearId: ay.id,
        orderIndex: Number(order),
        nameAr,
        nameEn,
        startTime: start,
        endTime: end,
        kind,
      },
    });
  }

  // ── Grades and classes ───────────────────────────────────────────────────
  const gradeDefs: [number, string, string, [string, string][]][] = [
    [4, "الصف الرابع الابتدائي", "Grade 4",
      [["4/1", "الرابع - فصل ١"], ["4/2", "الرابع - فصل ٢"]]],
    [5, "الصف الخامس الابتدائي", "Grade 5",
      [["5/1", "الخامس - فصل ١"], ["5/2", "الخامس - فصل ٢"]]],
    [6, "الصف السادس الابتدائي", "Grade 6",
      [["6/1", "السادس - فصل ١"], ["6/2", "السادس - فصل ٢"]]],
  ];
  const classIds: Record<string, string> = {};
  const gradeIds: Record<number, string> = {}; // by level — constraint targets reference ids
  for (const [level, gradeAr, gradeEn, classes] of gradeDefs) {
    const grade = await db.grade.create({
      data: {
        academicYearId: ay.id, level, nameAr: gradeAr, nameEn: gradeEn,
        orderIndex: level,
      },
    });
    gradeIds[level] = grade.id;
    let idx = 1;
    for (const [code, nameAr] of classes) {
      const cls = await db.classGroup.create({
        data: {
          gradeId: grade.id, code, nameAr, nameEn: `Grade ${level} - Class ${idx}`,
          // ADR-014: denormalized year kept DB-consistent with the grade
          // via the composite FK (gradeId, academicYearId) -> Grade(id, academicYearId)
          academicYearId: ay.id,
          capacity: 38, orderIndex: idx,
        },
      });
      classIds[code] = cls.id;
      idx++;
    }
  }

  // ── Subjects (grade-level catalog; weekly counts are per-class defaults) ──
  const subjectDefs: [string, string, string, string, number, number, boolean][] = [
    ["ARABIC", "اللغة العربية", "Arabic Language", "#8B5CF6", 5, 2, false],
    ["MATH", "الرياضيات", "Mathematics", "#3B82F6", 5, 2, false],
    ["ENGLISH", "اللغة الإنجليزية", "English Language", "#22D3EE", 4, 2, false],
    ["SCIENCE", "العلوم", "Science", "#10B981", 3, 2, false], // lab preferred, not mandatory
    ["SOCIAL", "الدراسات الاجتماعية", "Social Studies", "#F59E0B", 2, 1, false],
    ["RELIGION", "التربية الدينية", "Religious Education", "#A3A3A3", 2, 1, false],
    ["COMPUTER", "الحاسب الآلي", "Computer Science", "#EC4899", 2, 1, true],
    ["PE", "التربية الرياضية", "Physical Education", "#14B8A6", 2, 1, true],
    ["ART", "التربية الفنية", "Art", "#F97316", 1, 1, false],
    ["STUDY", "دراسة وأنشطة موجهة", "Guided Study & Activities", "#64748B", 14, 1, false],
  ];
  const subjectIds: Record<string, string> = {};
  for (const [code, nameAr, nameEn, color, weekly, block, special] of subjectDefs) {
    const s = await db.subject.create({
      data: {
        academicYearId: ay.id, code, nameAr, nameEn, color,
        maxBlockLength: block, requiresSpecialRoom: special,
      },
    });
    subjectIds[code] = s.id;
  }

  // ── Rooms ────────────────────────────────────────────────────────────────
  const roomDefs: [string, string, string, string, number][] = [
    ["R101", "قاعة ١٠١", "Room 101", "CLASSROOM", 40],
    ["R102", "قاعة ١٠٢", "Room 102", "CLASSROOM", 40],
    ["R103", "قاعة ١٠٣", "Room 103", "CLASSROOM", 40],
    ["R104", "قاعة ١٠٤", "Room 104", "CLASSROOM", 40],
    ["R105", "قاعة ١٠٥", "Room 105", "CLASSROOM", 40],
    ["R106", "قاعة ١٠٦", "Room 106", "CLASSROOM", 40],
    ["LAB-SCI1", "معمل العلوم ١", "Science Lab 1", "SCIENCE_LAB", 32],
    ["LAB-COMP1", "معمل الحاسب ١", "Computer Lab 1", "COMPUTER_LAB", 30],
    ["GYM", "الصالة الرياضية", "Sports Hall", "SPORTS", 60],
  ];
  const roomIds: Record<string, string> = {};
  for (const [code, nameAr, nameEn, type, capacity] of roomDefs) {
    const r = await db.room.create({ data: { schoolId: school.id, code, nameAr, nameEn, type, capacity } });
    roomIds[code] = r.id;
  }
  // room–subject eligibility (labs serve their subjects)
  await db.roomSubjectEligibility.createMany({
    data: [
      { roomId: roomIds["LAB-SCI1"], subjectId: subjectIds["SCIENCE"] },
      { roomId: roomIds["LAB-COMP1"], subjectId: subjectIds["COMPUTER"] },
      { roomId: roomIds["GYM"], subjectId: subjectIds["PE"] },
    ],
  });

  // ── Teachers ─────────────────────────────────────────────────────────────
  const teacherDefs: [string, string, string, number][] = [
    ["T01", "أحمد محمود عبد الله", "Ahmed Mahmoud Abdullah", 25],
    ["T02", "سارة عبد الرحمن حسن", "Sara Abdelrahman Hassan", 25],
    ["T03", "منى حسن عادل", "Mona Hassan Adel", 25],
    ["T04", "هالة فؤاد سليم", "Hala Fouad Salim", 25],
    ["T05", "خالد سليم رمضان", "Khaled Salim Ramadan", 25],
    ["T06", "نهى عادل مصطفى", "Noha Adel Mostafa", 25],
    ["T07", "عبد الفتاح رجب إبراهيم", "Abdel Fattah Ragab Ibrahim", 25],
    ["T08", "فاطمة الزهراء مرسي", "Fatimah Al-Zahraa Morsi", 25],
    ["T09", "مصطفى كامل زكي", "Mostafa Kamel Zaki", 25],
    ["T10", "عمر ياسر فؤاد", "Omar Yasser Fouad", 25],
    ["T11", "رانيا صابر حسين", "Rania Saber Hussein", 25],
    ["T12", "ليلى ثابت مرعي", "Layla Thabet Maraie", 25],
    ["T13", "مريم عادل", "Mariam Adel", 25],
    ["T14", "يوسف محمود", "Youssef Mahmoud", 25],
    ["T15", "ندى إبراهيم", "Nada Ibrahim", 25],
    ["T16", "كريم سامح", "Karim Sameh", 25],
    ["T17", "ملك أحمد", "Malak Ahmed", 25],
    ["T18", "زياد حسن", "Ziad Hassan", 25],
  ];
  const teacherIds: Record<string, string> = {};
  for (const [code, nameAr, nameEn, maxLoad] of teacherDefs) {
    const t = await db.teacher.create({
      data: {
        code, fullNameAr: nameAr, fullNameEn: nameEn,
        maxWeeklyLessons: maxLoad,
        qualificationsJson: JSON.stringify([
          { degree: "بكالوريوس تربية", field: "تعليم أساسي" },
        ]),
      },
    });
    teacherIds[code] = t.id;
  }

  // qualifications (VERIFIED) for each teacher's subjects
  const qualDefs: Record<string, string[]> = {
    T01: ["MATH"], T02: ["MATH"], T03: ["ENGLISH"], T04: ["ENGLISH"],
    T05: ["SCIENCE"], T06: ["SCIENCE"], T07: ["ARABIC"], T08: ["ARABIC"],
    T09: ["SOCIAL", "RELIGION"], T10: ["COMPUTER"], T11: ["PE"], T12: ["ART"],
    T13: ["STUDY"], T14: ["STUDY"], T15: ["STUDY"], T16: ["STUDY"], T17: ["STUDY"], T18: ["STUDY"],
  };
  const qualRows = Object.entries(qualDefs).flatMap(([code, subs]) =>
    subs.map((sub) => ({
      teacherId: teacherIds[code], subjectId: subjectIds[sub], status: "VERIFIED",
    })),
  );
  await db.teacherQualification.createMany({ data: qualRows });

  // ── Assignments (class × subject × teacher × weekly count) ────────────────
  // grade 4 → teachers A; grade 5 → teachers B; grade 6 → teachers C
  // (subjectCode, teacherCode, weeklyApproved)
  type AssignRow = [string, string, number];
  const perClass: Record<string, AssignRow[]> = {
    "4/1": [["ARABIC", "T07", 5], ["MATH", "T01", 5], ["ENGLISH", "T03", 4],
            ["SCIENCE", "T05", 3], ["SOCIAL", "T09", 2], ["RELIGION", "T09", 2],
            ["COMPUTER", "T10", 2], ["PE", "T11", 2], ["ART", "T12", 1], ["STUDY", "T13", 14]],
    "4/2": [["ARABIC", "T07", 5], ["MATH", "T01", 5], ["ENGLISH", "T03", 4],
            ["SCIENCE", "T05", 3], ["SOCIAL", "T09", 2], ["RELIGION", "T09", 2],
            ["COMPUTER", "T10", 2], ["PE", "T11", 2], ["ART", "T12", 1], ["STUDY", "T14", 14]],
    "5/1": [["ARABIC", "T08", 5], ["MATH", "T02", 5], ["ENGLISH", "T04", 4],
            ["SCIENCE", "T05", 3], ["SOCIAL", "T09", 2], ["RELIGION", "T09", 2],
            ["COMPUTER", "T10", 2], ["PE", "T11", 2], ["ART", "T12", 1], ["STUDY", "T15", 14]],
    "5/2": [["ARABIC", "T08", 5], ["MATH", "T02", 5], ["ENGLISH", "T04", 4],
            ["SCIENCE", "T05", 3], ["SOCIAL", "T09", 2], ["RELIGION", "T09", 2],
            ["COMPUTER", "T10", 2], ["PE", "T11", 2], ["ART", "T12", 1], ["STUDY", "T16", 14]],
    "6/1": [["ARABIC", "T07", 5], ["MATH", "T01", 5], ["ENGLISH", "T04", 4],
            ["SCIENCE", "T06", 3], ["SOCIAL", "T09", 2], ["RELIGION", "T09", 2],
            ["COMPUTER", "T10", 2], ["PE", "T11", 2], ["ART", "T12", 1], ["STUDY", "T17", 14]],
    "6/2": [["ARABIC", "T07", 5], ["MATH", "T01", 5], ["ENGLISH", "T04", 4],
            ["SCIENCE", "T06", 3], ["SOCIAL", "T09", 2], ["RELIGION", "T09", 2],
            ["COMPUTER", "T10", 2], ["PE", "T11", 2], ["ART", "T12", 1], ["STUDY", "T18", 14]],
  };
  const defaultRooms: Record<string, string> = {
    "4/1": "R101", "4/2": "R102", "5/1": "R103",
    "5/2": "R104", "6/1": "R105", "6/2": "R106",
  };
  let assignCount = 0;
  for (const [classCode, rows] of Object.entries(perClass)) {
    for (const [subCode, teacherCode, weekly] of rows) {
      await db.assignment.create({
        data: {
          academicYearId: ay.id,
          classGroupId: classIds[classCode],
          subjectId: subjectIds[subCode],
          teacherId: teacherIds[teacherCode],
          weeklyLessonsApproved: weekly,
          maxBlockLength: subCode === "SCIENCE" ? 2 : 1,
          requiredRoomId:
            subCode === "COMPUTER" ? roomIds["LAB-COMP1"] :
            subCode === "PE" ? roomIds["GYM"] : null,
          notes: null,
        },
      });
      assignCount++;
    }
    // give each class its default classroom
    await db.classGroup.update({
      where: { id: classIds[classCode] },
      data: { defaultRoomId: roomIds[defaultRooms[classCode]] },
    });
  }

  // ── Users ────────────────────────────────────────────────────────────
  // Review correction SEC1: fixed-password demo users never seed into a
  // production environment without an explicit, audited override.
  if (!shouldSeedDemoUsers()) {
    throw new Error(
      "Refusing to seed fixed-password demo users in production. " +
        "Set AXIOM_DEMO_SEED=1 to override explicitly, or create the first " +
        "administrator through the user-management APIs with a real password.",
    );
  }
  // Showcase accounts share the public demo password by default. Operators
  // can override each account with AXIOM_SEED_PASSWORD_<USERNAME>.
  const mkUser = async (
    username: string, email: string, role: string,
  ) => {
    const pass = demoSeedPassword(username);
    return db.user.create({
      data: { username, email, role, locale: "ar", passwordHash: await hashPassword(pass) },
    });
  };

  const su = await mkUser("sysadmin", "sysadmin@axiom-school.example", "SUPER_ADMIN");
  await mkUser("principal", "principal@axiom-school.example", "ADMIN");
  const ahmedUser = await mkUser("ahmed.t", "ahmed.t@axiom-school.example", "TEACHER");
  const saraUser = await mkUser("sara.t", "sara.t@axiom-school.example", "TEACHER");
  void su;
  await db.teacher.update({ where: { id: teacherIds["T01"] }, data: { userId: ahmedUser.id } });
  await db.teacher.update({ where: { id: teacherIds["T02"] }, data: { userId: saraUser.id } });

  // ── Sample teacher demands (original text preserved verbatim) ────────────
  const t01Demand = await db.teacherDemand.create({
    data: {
      teacherId: teacherIds["T01"],
      academicYearId: ay.id,
      originalText:
        "لا أستطيع التدريس يوم الأحد نهائيًا بسبب ظروف عائلية، وأفضّل الحصص المتتالية في أول اليوم. أرجو عدم جدولة آخر حصة لي يوم الخميس.",
      language: "ar",
      aiStatus: "NOT_PROCESSED",
      reviewStatus: "APPROVED",
    },
  });
  // Representative, already-reviewed structured interpretations. These are
  // demo fixtures for the dataset builder: two soft preferences and one
  // informational lesson-count request (never sent to the solver).
  await db.demandItem.createMany({
    data: [
      {
        demandId: t01Demand.id,
        category: "UNAVAILABILITY",
        severity: "FLEXIBLE",
        payloadJson: JSON.stringify({ day: 2, periods: [4, 5, 6, 7, 8] }),
        active: true,
      },
      {
        demandId: t01Demand.id,
        category: "PERIOD_PREFERENCE",
        severity: "FLEXIBLE",
        payloadJson: JSON.stringify({ periods: [1] }),
        active: true,
      },
      {
        demandId: t01Demand.id,
        category: "LESSON_COUNT_REQUEST",
        severity: "MANDATORY",
        payloadJson: JSON.stringify({ delta: 1, subjectCode: "ENGLISH" }),
        active: true,
      },
    ],
  });
  await db.teacherDemand.create({
    data: {
      teacherId: teacherIds["T02"],
      academicYearId: ay.id,
      originalText:
        "I prefer teaching في الفترة الأولى أو الثانية، وأفضّل يوم الأربعاء خاليًا لو أمكن. Can I get one more Math lesson for Grade 5?",
      language: "mixed",
      aiStatus: "NOT_PROCESSED",
      reviewStatus: "PENDING",
    },
  });

  // ── Admin constraint examples ────────────────────────────────────────────
  await db.adminConstraint.createMany({
    data: [
      {
        academicYearId: ay.id,
        nameAr: "الحد الأقصى للحمل التدريسي الأسبوعي",
        nameEn: "Maximum weekly teaching load",
        scope: "SCHOOL", type: "MAX_WEEKLY_LOAD",
        paramsJson: JSON.stringify({ maxLessons: 25 }), isHard: true, active: true,
      },
      {
        academicYearId: ay.id,
        nameAr: "تفضيل تجنب الحصص في الفترة الأخيرة للصفوف الأولى",
        nameEn: "Prefer avoiding last-period lessons for lower grades",
        scope: "GRADE", type: "FORBIDDEN_SLOT",
        // target carries DB IDS (Phase C canonical format — same shape the
        // write API validates); the earlier seed wrongly stored the LEVEL
        targetJson: JSON.stringify({ grades: [gradeIds[4]] }),
        paramsJson: JSON.stringify({ periods: [8] }), isHard: false, weight: 4, active: true,
      },
      {
        academicYearId: ay.id,
        nameAr: "تفضيل توزيع الرياضيات على أيام متفرقة",
        nameEn: "Spread Mathematics across days",
        scope: "SUBJECT", type: "SUBJECT_DISTRIBUTION",
        // DB ID (not the subject code) — Phase C canonical target format
        targetJson: JSON.stringify({ subjects: [subjectIds["MATH"]] }),
        paramsJson: JSON.stringify({ maxPerDay: 1 }), isHard: false, weight: 8, active: true,
      },
    ],
  });

  // ── Bootstrap audit entry ────────────────────────────────────────────────
  await db.auditLog.create({
    data: {
      actorUserId: su.id,
      actorRole: "SUPER_ADMIN",
      action: "system.bootstrap",
      entityType: "school",
      entityId: school.id,
      afterJson: JSON.stringify({ school: school.nameEn, academicYear: ay.name }),
    },
  });

  const counts = {
    users: await db.user.count(),
    teachers: await db.teacher.count(),
    subjects: await db.subject.count(),
    classes: await db.classGroup.count(),
    assignments: assignCount,
    demands: await db.teacherDemand.count(),
  };
  console.log("Seed complete:", counts);
}

main()
  .then(() => db.$disconnect())
  .catch(async (e) => {
    console.error(e);
    await db.$disconnect();
    process.exit(1);
  });
