/**
 * EduTrack — Firestore Security Rules test suite (Stage 1 + Stage 2B).
 *
 * Run against the local Firebase Firestore Emulator (requires Java / JRE):
 *   firebase emulators:exec --only firestore "node --test tests/firestore.rules.test.mjs"
 */
import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} from "@firebase/rules-unit-testing";
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getCountFromServer,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RULES_PATH = path.resolve(__dirname, "../firestore.rules");
const PROJECT_ID =
  process.env.GCLOUD_PROJECT || "demo-edutrack-rules-test";

const TEACHER_1 = { uid: "teacher_uid_001", email: "grace@school.edu" };
const TEACHER_2 = { uid: "oidc.google|teacher:002", email: "david@school.edu" };
const DISABLED_TEACHER = { uid: "disabled_teacher_003", email: "former@school.edu" };
const ADMIN_1 = { uid: "admin_uid_001", email: "principal@school.edu" };
const ADMIN_2 = { uid: "admin_uid_002", email: "vice.principal@school.edu" };

const CLASS_1_ID = "classAlpha01";
const CLASS_2_ID = "classBeta02";
const ARCHIVED_CLASS_ID = "classOld03";
const TODAY_KEY = "2026-05-15";

let testEnv;

function makeStudentIds(count, prefix = "stu") {
  return Array.from({ length: count }, (_, idx) => `${prefix}${String(idx + 1).padStart(2, "0")}`);
}

function futureDateKey(daysAhead = 5) {
  const dt = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

async function seedBaseFixtures() {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const now = Timestamp.now();

    // Stage 1 user accounts
    await setDoc(doc(db, "users", TEACHER_1.uid), {
      uid: TEACHER_1.uid,
      fullName: "Grace Adeyemi",
      email: TEACHER_1.email,
      role: "teacher",
      status: "active",
      phone: "+234 800 123 4567",
      subject: "Mathematics",
      createdAt: now,
    });

    await setDoc(doc(db, "users", DISABLED_TEACHER.uid), {
      uid: DISABLED_TEACHER.uid,
      fullName: "Disabled Teacher",
      email: DISABLED_TEACHER.email,
      role: "teacher",
      status: "disabled",
      createdAt: now,
    });

    await setDoc(doc(db, "users", ADMIN_1.uid), {
      uid: ADMIN_1.uid,
      fullName: "Dr. Samuel Okafor",
      email: ADMIN_1.email,
      role: "admin",
      status: "active",
      createdAt: now,
    });

    await setDoc(doc(db, "users", ADMIN_2.uid), {
      uid: ADMIN_2.uid,
      fullName: "Mrs. Aminat Bello",
      email: ADMIN_2.email,
      role: "admin",
      status: "active",
      createdAt: now,
    });

    // Stage 2B seeded classes for TEACHER_1
    await setDoc(doc(db, "classes", CLASS_1_ID), {
      classId: CLASS_1_ID,
      teacherId: TEACHER_1.uid,
      name: "JSS 2A",
      subject: "Mathematics",
      isArchived: false,
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, "classes", CLASS_2_ID), {
      classId: CLASS_2_ID,
      teacherId: TEACHER_1.uid,
      name: "JSS 2B",
      isArchived: false,
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, "classes", ARCHIVED_CLASS_ID), {
      classId: ARCHIVED_CLASS_ID,
      teacherId: TEACHER_1.uid,
      name: "2024 Archived Class",
      isArchived: true,
      createdAt: now,
      updatedAt: now,
    });

    // Seed 22 active students in CLASS_1_ID + 1 inactive student + 1 student in CLASS_2_ID
    for (const sid of makeStudentIds(22)) {
      await setDoc(doc(db, "classes", CLASS_1_ID, "students", sid), {
        studentId: sid,
        classId: CLASS_1_ID,
        teacherId: TEACHER_1.uid,
        fullName: `Student ${sid}`,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
    }

    await setDoc(doc(db, "classes", CLASS_1_ID, "students", "stuInactive01"), {
      studentId: "stuInactive01",
      classId: CLASS_1_ID,
      teacherId: TEACHER_1.uid,
      fullName: "Inactive Student",
      status: "inactive",
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, "classes", CLASS_2_ID, "students", "stuOtherClass01"), {
      studentId: "stuOtherClass01",
      classId: CLASS_2_ID,
      teacherId: TEACHER_1.uid,
      fullName: "Other Class Student",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  });
}

async function seedTeacher2Profile() {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const now = Timestamp.now();
    await setDoc(doc(db, "users", TEACHER_2.uid), {
      uid: TEACHER_2.uid,
      fullName: "David Mensah",
      email: TEACHER_2.email,
      role: "teacher",
      status: "active",
      createdAt: now,
    });
  });
}

before(async () => {
  const hostAndPort = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
  const [host, portStr] = hostAndPort.split(":");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      host,
      port: Number(portStr),
      rules: readFileSync(RULES_PATH, "utf8"),
    },
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await seedBaseFixtures();
});

after(async () => {
  if (testEnv) await testEnv.cleanup();
});

// ==========================================================
// Stage 1: users/{uid} Security Tests (Preserved)
// ==========================================================

test("1. Unauthenticated users cannot read, list, create, update, or delete profiles", async () => {
  const db = testEnv.unauthenticatedContext().firestore();

  await assertFails(getDoc(doc(db, "users", TEACHER_1.uid)));
  await assertFails(getDocs(collection(db, "users")));
  await assertFails(
    setDoc(doc(db, "users", "anon_uid"), {
      uid: "anon_uid",
      fullName: "Anon User",
      email: "anon@school.edu",
      role: "teacher",
      status: "active",
      createdAt: serverTimestamp(),
    })
  );
  await assertFails(updateDoc(doc(db, "users", TEACHER_1.uid), { fullName: "Hacked" }));
  await assertFails(deleteDoc(doc(db, "users", TEACHER_1.uid)));
});

test("2. Teacher self-registration succeeds with serverTimestamp() and valid Firebase Auth UIDs", async () => {
  const db = testEnv
    .authenticatedContext(TEACHER_2.uid, { email: TEACHER_2.email })
    .firestore();

  await assertSucceeds(
    setDoc(doc(db, "users", TEACHER_2.uid), {
      uid: TEACHER_2.uid,
      fullName: "David Mensah",
      email: TEACHER_2.email,
      role: "teacher",
      status: "active",
      phone: "+233 20 123 4567",
      subject: "Physics",
      createdAt: serverTimestamp(),
    })
  );
});

test("2b. Teacher self-registration rejects client-supplied timestamps and shadow fields", async () => {
  const db = testEnv
    .authenticatedContext(TEACHER_2.uid, { email: TEACHER_2.email })
    .firestore();

  await assertFails(
    setDoc(doc(db, "users", TEACHER_2.uid), {
      uid: TEACHER_2.uid,
      fullName: "David Mensah",
      email: TEACHER_2.email,
      role: "teacher",
      status: "active",
      createdAt: Timestamp.fromDate(new Date("2020-01-01T00:00:00Z")),
    })
  );

  await assertFails(
    setDoc(doc(db, "users", TEACHER_2.uid), {
      uid: TEACHER_2.uid,
      fullName: "David Mensah",
      email: TEACHER_2.email,
      role: "teacher",
      status: "active",
      isAdmin: true,
      createdAt: serverTimestamp(),
    })
  );

  await assertFails(
    setDoc(doc(db, "users", TEACHER_2.uid), {
      uid: "bad/uid",
      fullName: "David Mensah",
      email: TEACHER_2.email,
      role: "teacher",
      status: "active",
      createdAt: serverTimestamp(),
    })
  );
});

test("3. Teacher cannot create an admin profile during self-registration", async () => {
  const db = testEnv
    .authenticatedContext(TEACHER_2.uid, { email: TEACHER_2.email })
    .firestore();

  await assertFails(
    setDoc(doc(db, "users", TEACHER_2.uid), {
      uid: TEACHER_2.uid,
      fullName: "David Mensah",
      email: TEACHER_2.email,
      role: "admin",
      status: "active",
      createdAt: serverTimestamp(),
    })
  );
});

test("4. Teacher cannot change their own role to admin", async () => {
  const db = testEnv
    .authenticatedContext(TEACHER_1.uid, { email: TEACHER_1.email })
    .firestore();

  await assertFails(updateDoc(doc(db, "users", TEACHER_1.uid), { role: "admin" }));
});

test("5. Teacher cannot disable their own account (but can edit basic profile fields)", async () => {
  const db = testEnv
    .authenticatedContext(TEACHER_1.uid, { email: TEACHER_1.email })
    .firestore();

  await assertFails(updateDoc(doc(db, "users", TEACHER_1.uid), { status: "disabled" }));
  await assertSucceeds(
    updateDoc(doc(db, "users", TEACHER_1.uid), {
      fullName: "Grace A. Adeyemi",
      subject: "Further Mathematics",
    })
  );
});

test("6. Active administrator can read and list teacher profiles", async () => {
  const db = testEnv
    .authenticatedContext(ADMIN_1.uid, { email: ADMIN_1.email })
    .firestore();

  await assertSucceeds(getDoc(doc(db, "users", TEACHER_1.uid)));
  await assertSucceeds(getDocs(collection(db, "users")));
});

test("7. Active administrator can disable and re-enable a teacher (but cannot promote them to admin)", async () => {
  const db = testEnv
    .authenticatedContext(ADMIN_1.uid, { email: ADMIN_1.email })
    .firestore();

  await assertSucceeds(updateDoc(doc(db, "users", TEACHER_1.uid), { status: "disabled" }));
  await assertSucceeds(updateDoc(doc(db, "users", TEACHER_1.uid), { status: "active" }));
  await assertFails(updateDoc(doc(db, "users", TEACHER_1.uid), { role: "admin" }));
});

test("8. Ordinary administrator cannot disable or modify another administrator account", async () => {
  const db = testEnv
    .authenticatedContext(ADMIN_1.uid, { email: ADMIN_1.email })
    .firestore();

  await assertFails(updateDoc(doc(db, "users", ADMIN_2.uid), { status: "disabled" }));
  await assertFails(updateDoc(doc(db, "users", ADMIN_2.uid), { fullName: "Tampered Admin" }));
  await assertFails(updateDoc(doc(db, "users", ADMIN_1.uid), { status: "disabled" }));
});

test("9. User can read their own profile but cannot read or list another user's profile", async () => {
  const db = testEnv
    .authenticatedContext(TEACHER_1.uid, { email: TEACHER_1.email })
    .firestore();

  await assertSucceeds(getDoc(doc(db, "users", TEACHER_1.uid)));
  await assertFails(getDoc(doc(db, "users", ADMIN_1.uid)));
  await assertFails(getDocs(collection(db, "users")));
});

// ==========================================================
// Stage 2B: Classes, Students, Attendance Sessions & Entries
// ==========================================================

test("10. Unauthenticated, disabled teachers, and admins are blocked from teacher class, student count, and attendance records", async () => {
  const anonDb = testEnv.unauthenticatedContext().firestore();
  const disabledDb = testEnv
    .authenticatedContext(DISABLED_TEACHER.uid, { email: DISABLED_TEACHER.email })
    .firestore();
  const adminDb = testEnv
    .authenticatedContext(ADMIN_1.uid, { email: ADMIN_1.email })
    .firestore();

  for (const db of [anonDb, disabledDb, adminDb]) {
    await assertFails(getDoc(doc(db, "classes", CLASS_1_ID)));
    await assertFails(getDocs(query(collection(db, "classes"), where("teacherId", "==", TEACHER_1.uid))));
    await assertFails(getDoc(doc(db, "classes", CLASS_1_ID, "students", "stu01")));
    await assertFails(
      getCountFromServer(
        query(
          collection(db, "classes", CLASS_1_ID, "students"),
          where("teacherId", "==", TEACHER_1.uid),
          where("status", "==", "active")
        )
      )
    );
    await assertFails(getDoc(doc(db, "attendanceSessions", `${CLASS_1_ID}_2026-05-20`)));
  }
});

test("11. Classes enforce teacher isolation, soft-archiving, immutable ownership, and forbid mutable studentCount", async () => {
  await seedTeacher2Profile();
  const t1Db = testEnv.authenticatedContext(TEACHER_1.uid, { email: TEACHER_1.email }).firestore();
  const t2Db = testEnv.authenticatedContext(TEACHER_2.uid, { email: TEACHER_2.email }).firestore();

  // Valid class creation (no studentCount field)
  await assertSucceeds(
    setDoc(doc(t1Db, "classes", "clsNew01"), {
      classId: "clsNew01",
      teacherId: TEACHER_1.uid,
      name: "SS 1 Science",
      subject: "Physics",
      isArchived: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // Reject mutable studentCount field
  await assertFails(
    setDoc(doc(t1Db, "classes", "clsBadCount"), {
      classId: "clsBadCount",
      teacherId: TEACHER_1.uid,
      name: "Fake Count Class",
      studentCount: 40,
      isArchived: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // Reject classId containing underscore (reserved for {classId}_{dateKey})
  await assertFails(
    setDoc(doc(t1Db, "classes", "bad_class_id"), {
      classId: "bad_class_id",
      teacherId: TEACHER_1.uid,
      name: "Bad ID",
      isArchived: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // Soft-archive succeeds; changing teacherId or hard-deleting fails
  await assertSucceeds(
    updateDoc(doc(t1Db, "classes", "clsNew01"), {
      isArchived: true,
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(
    updateDoc(doc(t1Db, "classes", CLASS_1_ID), {
      teacherId: TEACHER_2.uid,
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(deleteDoc(doc(t1Db, "classes", CLASS_1_ID)));

  // Teacher 2 cannot read, list, or update Teacher 1's class
  await assertFails(getDoc(doc(t2Db, "classes", CLASS_1_ID)));
  await assertFails(getDocs(query(collection(t2Db, "classes"), where("teacherId", "==", TEACHER_1.uid))));
  await assertFails(updateDoc(doc(t2Db, "classes", CLASS_1_ID), { name: "Stolen", updatedAt: serverTimestamp() }));
});

test("12. Students enforce parent ownership, active-class creation, scoped list/count queries, immutable fields, and isolation", async () => {
  await seedTeacher2Profile();
  const t1Db = testEnv.authenticatedContext(TEACHER_1.uid, { email: TEACHER_1.email }).firestore();
  const t2Db = testEnv.authenticatedContext(TEACHER_2.uid, { email: TEACHER_2.email }).firestore();

  // Scoped active-student count (getCountFromServer) and list succeed for owner
  const countSnap = await assertSucceeds(
    getCountFromServer(
      query(
        collection(t1Db, "classes", CLASS_1_ID, "students"),
        where("teacherId", "==", TEACHER_1.uid),
        where("status", "==", "active")
      )
    )
  );
  assert.equal(countSnap.data().count, 22);
  await assertSucceeds(
    getDocs(query(collection(t1Db, "classes", CLASS_1_ID, "students"), where("teacherId", "==", TEACHER_1.uid)))
  );

  // Unscoped list fails even for owner; Teacher 2 count/list fail
  await assertFails(getDocs(collection(t1Db, "classes", CLASS_1_ID, "students")));
  await assertFails(
    getCountFromServer(
      query(
        collection(t2Db, "classes", CLASS_1_ID, "students"),
        where("teacherId", "==", TEACHER_1.uid),
        where("status", "==", "active")
      )
    )
  );
  await assertFails(
    getDocs(query(collection(t2Db, "classes", CLASS_1_ID, "students"), where("teacherId", "==", TEACHER_1.uid)))
  );

  // Add student to active owned class
  await assertSucceeds(
    setDoc(doc(t1Db, "classes", CLASS_1_ID, "students", "stuFresh01"), {
      studentId: "stuFresh01",
      classId: CLASS_1_ID,
      teacherId: TEACHER_1.uid,
      fullName: "Adaeze Nwosu",
      guardianPhone: "+234 803 555 0199",
      status: "active",
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // Cannot add student to archived class
  await assertFails(
    setDoc(doc(t1Db, "classes", ARCHIVED_CLASS_ID, "students", "stuArch01"), {
      studentId: "stuArch01",
      classId: ARCHIVED_CLASS_ID,
      teacherId: TEACHER_1.uid,
      fullName: "Blocked Student",
      status: "active",
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // Soft-deactivate succeeds; immutable ownership tampering and hard-delete fail
  await assertSucceeds(
    updateDoc(doc(t1Db, "classes", CLASS_1_ID, "students", "stuFresh01"), {
      status: "inactive",
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(
    updateDoc(doc(t1Db, "classes", CLASS_1_ID, "students", "stuFresh01"), {
      teacherId: TEACHER_2.uid,
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(
    updateDoc(doc(t1Db, "classes", CLASS_1_ID, "students", "stuFresh01"), {
      classId: CLASS_2_ID,
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(deleteDoc(doc(t1Db, "classes", CLASS_1_ID, "students", "stuFresh01")));

  // Teacher 2 cannot read or add students under Teacher 1's class
  await assertFails(getDoc(doc(t2Db, "classes", CLASS_1_ID, "students", "stu01")));
  await assertFails(
    setDoc(doc(t2Db, "classes", CLASS_1_ID, "students", "stuHack01"), {
      studentId: "stuHack01",
      classId: CLASS_1_ID,
      teacherId: TEACHER_2.uid,
      fullName: "Intruder Student",
      status: "active",
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );
});

test("13. Date validation rejects impossible calendar dates, bad leap years, and future dates; accepts valid leap & leading-zero 08/09 dates", async () => {
  const t1Db = testEnv.authenticatedContext(TEACHER_1.uid, { email: TEACHER_1.email }).firestore();

  for (const badDate of ["2026-02-31", "2026-02-29", "2100-02-29", "2026-04-31", futureDateKey(5)]) {
    const sid = `${CLASS_1_ID}_${badDate}`;
    await assertFails(
      setDoc(doc(t1Db, "attendanceSessions", sid), {
        sessionId: sid,
        teacherId: TEACHER_1.uid,
        classId: CLASS_1_ID,
        className: "JSS 2A",
        dateKey: badDate,
        totalStudents: 1,
        presentCount: 1,
        lateCount: 0,
        absentCount: 0,
        submissionStatus: "completed",
        revision: 1,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
  }

  // Valid historical leap day and leading-zero 08/09 date succeed
  for (const goodDate of ["2024-02-29", "2025-08-09"]) {
    const sid = `${CLASS_1_ID}_${goodDate}`;
    await assertSucceeds(
      setDoc(doc(t1Db, "attendanceSessions", sid), {
        sessionId: sid,
        teacherId: TEACHER_1.uid,
        classId: CLASS_1_ID,
        className: "JSS 2A",
        dateKey: goodDate,
        totalStudents: 1,
        presentCount: 1,
        lateCount: 0,
        absentCount: 0,
        submissionStatus: "completed",
        revision: 1,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
  }
});

test("14. Initial atomic batch <= 4 students succeeds (18 worst-case calls), while oversized 20-student single batch fails", async () => {
  const t1Db = testEnv.authenticatedContext(TEACHER_1.uid, { email: TEACHER_1.email }).firestore();

  // 4 students in 1 atomic batch -> 2 + (4 * 4) = 18 worst-case calls <= 20 (8 with batch-wide cache) -> SUCCEEDS
  const sid4 = `${CLASS_1_ID}_2026-05-10`;
  const batch4 = writeBatch(t1Db);
  batch4.set(doc(t1Db, "attendanceSessions", sid4), {
    sessionId: sid4,
    teacherId: TEACHER_1.uid,
    classId: CLASS_1_ID,
    className: "JSS 2A",
    dateKey: "2026-05-10",
    totalStudents: 4,
    presentCount: 4,
    lateCount: 0,
    absentCount: 0,
    submissionStatus: "completed",
    revision: 1,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  for (const stuId of makeStudentIds(4)) {
    batch4.set(doc(t1Db, "attendanceSessions", sid4, "entries", stuId), {
      studentId: stuId,
      sessionId: sid4,
      classId: CLASS_1_ID,
      teacherId: TEACHER_1.uid,
      dateKey: "2026-05-10",
      studentName: `Student ${stuId}`,
      status: "present",
      markedAt: serverTimestamp(),
    });
  }
  await assertSucceeds(batch4.commit());

  // 20 students in 1 atomic batch -> exceeds 20-call limit even with batch-wide caching (1 user + 1 class + 1 session + 20 students = 23 > 20) -> FAILS
  const sid20 = `${CLASS_1_ID}_2026-05-11`;
  const batch20 = writeBatch(t1Db);
  batch20.set(doc(t1Db, "attendanceSessions", sid20), {
    sessionId: sid20,
    teacherId: TEACHER_1.uid,
    classId: CLASS_1_ID,
    className: "JSS 2A",
    dateKey: "2026-05-11",
    totalStudents: 20,
    presentCount: 20,
    lateCount: 0,
    absentCount: 0,
    submissionStatus: "completed",
    revision: 1,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  for (const stuId of makeStudentIds(20)) {
    batch20.set(doc(t1Db, "attendanceSessions", sid20, "entries", stuId), {
      studentId: stuId,
      sessionId: sid20,
      classId: CLASS_1_ID,
      teacherId: TEACHER_1.uid,
      dateKey: "2026-05-11",
      studentName: `Student ${stuId}`,
      status: "present",
      markedAt: serverTimestamp(),
    });
  }
  await assertFails(batch20.commit());
});

test("15. Entries reject non-existent, inactive, and other-class students, and standalone creates without a parent session", async () => {
  const t1Db = testEnv.authenticatedContext(TEACHER_1.uid, { email: TEACHER_1.email }).firestore();

  // Standalone entry creation for a non-existent session fails (matchesPostBatchSession)
  const ghostSid = `${CLASS_1_ID}_2026-05-09`;
  await assertFails(
    setDoc(doc(t1Db, "attendanceSessions", ghostSid, "entries", "stu01"), {
      studentId: "stu01",
      sessionId: ghostSid,
      classId: CLASS_1_ID,
      teacherId: TEACHER_1.uid,
      dateKey: "2026-05-09",
      studentName: "Student stu01",
      status: "present",
      markedAt: serverTimestamp(),
    })
  );

  // Create zero-count in_progress parent session (rev 1)
  const sid = `${CLASS_1_ID}_2026-05-12`;
  await assertSucceeds(
    setDoc(doc(t1Db, "attendanceSessions", sid), {
      sessionId: sid,
      teacherId: TEACHER_1.uid,
      classId: CLASS_1_ID,
      className: "JSS 2A",
      dateKey: "2026-05-12",
      totalStudents: 0,
      presentCount: 0,
      lateCount: 0,
      absentCount: 0,
      submissionStatus: "in_progress",
      revision: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // Even inside a valid revision-coupled batch, invalid student targets fail
  for (const invalidStuId of ["stuDoesNotExist", "stuInactive01", "stuOtherClass01"]) {
    const badBatch = writeBatch(t1Db);
    badBatch.update(doc(t1Db, "attendanceSessions", sid), {
      totalStudents: 1,
      presentCount: 1,
      lateCount: 0,
      absentCount: 0,
      submissionStatus: "in_progress",
      revision: 2,
      updatedAt: serverTimestamp(),
    });
    badBatch.set(doc(t1Db, "attendanceSessions", sid, "entries", invalidStuId), {
      studentId: invalidStuId,
      sessionId: sid,
      classId: CLASS_1_ID,
      teacherId: TEACHER_1.uid,
      dateKey: "2026-05-12",
      studentName: "Invalid Target",
      status: "present",
      markedAt: serverTimestamp(),
    });
    await assertFails(badBatch.commit());
  }
});

test("16. Zero-count initial in_progress, revision-coupled chunk writes, zero-entry completion block, and concurrent revision conflict protection", async () => {
  const t1Db = testEnv.authenticatedContext(TEACHER_1.uid, { email: TEACHER_1.email }).firestore();
  const sid = `${CLASS_1_ID}_2026-05-13`;
  const all20 = makeStudentIds(20);

  // Cannot create a completed session with 0 totalStudents
  await assertFails(
    setDoc(doc(t1Db, "attendanceSessions", `${CLASS_1_ID}_2026-05-08`), {
      sessionId: `${CLASS_1_ID}_2026-05-08`,
      teacherId: TEACHER_1.uid,
      classId: CLASS_1_ID,
      className: "JSS 2A",
      dateKey: "2026-05-08",
      totalStudents: 0,
      presentCount: 0,
      lateCount: 0,
      absentCount: 0,
      submissionStatus: "completed",
      revision: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // Step 1: create zero-count in_progress session (revision 1) -> SUCCEEDS
  await assertSucceeds(
    setDoc(doc(t1Db, "attendanceSessions", sid), {
      sessionId: sid,
      teacherId: TEACHER_1.uid,
      classId: CLASS_1_ID,
      className: "JSS 2A",
      dateKey: "2026-05-13",
      totalStudents: 0,
      presentCount: 0,
      lateCount: 0,
      absentCount: 0,
      submissionStatus: "in_progress",
      revision: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // Cannot transition 0-count in_progress session to completed with totalStudents: 0
  await assertFails(
    updateDoc(doc(t1Db, "attendanceSessions", sid), {
      submissionStatus: "completed",
      revision: 2,
      updatedAt: serverTimestamp(),
    })
  );

  // Standalone entry create against in_progress session WITHOUT parent revision + 1 -> FAILS
  await assertFails(
    setDoc(doc(t1Db, "attendanceSessions", sid, "entries", "stu01"), {
      studentId: "stu01",
      sessionId: sid,
      classId: CLASS_1_ID,
      teacherId: TEACHER_1.uid,
      dateKey: "2026-05-13",
      studentName: "Student stu01",
      status: "present",
      markedAt: serverTimestamp(),
    })
  );

  // Oversized 20-entry revision-coupled in_progress chunk (1 user + 1 class + 1 session + 20 students = 23 > 20) -> FAILS
  const tooBigInProg = writeBatch(t1Db);
  tooBigInProg.update(doc(t1Db, "attendanceSessions", sid), {
    totalStudents: 20,
    presentCount: 20,
    lateCount: 0,
    absentCount: 0,
    submissionStatus: "in_progress",
    revision: 2,
    updatedAt: serverTimestamp(),
  });
  for (const stuId of all20) {
    tooBigInProg.set(doc(t1Db, "attendanceSessions", sid, "entries", stuId), {
      studentId: stuId,
      sessionId: sid,
      classId: CLASS_1_ID,
      teacherId: TEACHER_1.uid,
      dateKey: "2026-05-13",
      studentName: `Student ${stuId}`,
      status: "present",
      markedAt: serverTimestamp(),
    });
  }
  await assertFails(tooBigInProg.commit());

  // Step 2: Revision-coupled Chunk 1 (4 entries + rev 1 -> 2, totalStudents: 4 -> 2 + 4*4 = 18 worst-case calls) -> SUCCEEDS
  const chunk1 = writeBatch(t1Db);
  chunk1.update(doc(t1Db, "attendanceSessions", sid), {
    totalStudents: 4,
    presentCount: 4,
    lateCount: 0,
    absentCount: 0,
    submissionStatus: "in_progress",
    revision: 2,
    updatedAt: serverTimestamp(),
  });
  for (const stuId of all20.slice(0, 4)) {
    chunk1.set(doc(t1Db, "attendanceSessions", sid, "entries", stuId), {
      studentId: stuId,
      sessionId: sid,
      classId: CLASS_1_ID,
      teacherId: TEACHER_1.uid,
      dateKey: "2026-05-13",
      studentName: `Student ${stuId}`,
      status: "present",
      markedAt: serverTimestamp(),
    });
  }
  await assertSucceeds(chunk1.commit());

  // Standalone entry update against in_progress session WITHOUT parent revision + 1 -> FAILS
  await assertFails(
    updateDoc(doc(t1Db, "attendanceSessions", sid, "entries", "stu01"), {
      status: "late",
      markedAt: serverTimestamp(),
    })
  );

  // Step 3: Revision-coupled Chunk 2 (4 entries + rev 2 -> 3, totalStudents: 8 -> 18 worst-case calls) -> SUCCEEDS
  const chunk2 = writeBatch(t1Db);
  chunk2.update(doc(t1Db, "attendanceSessions", sid), {
    totalStudents: 8,
    presentCount: 8,
    lateCount: 0,
    absentCount: 0,
    submissionStatus: "in_progress",
    revision: 3,
    updatedAt: serverTimestamp(),
  });
  for (const stuId of all20.slice(4, 8)) {
    chunk2.set(doc(t1Db, "attendanceSessions", sid, "entries", stuId), {
      studentId: stuId,
      sessionId: sid,
      classId: CLASS_1_ID,
      teacherId: TEACHER_1.uid,
      dateKey: "2026-05-13",
      studentName: `Student ${stuId}`,
      status: "present",
      markedAt: serverTimestamp(),
    });
  }
  await assertSucceeds(chunk2.commit());

  // Step 4: Simulated concurrent finalization — two competing batches both target revision 3 -> 4 (3 entry ops <= 4)
  const winningFinal = writeBatch(t1Db);
  winningFinal.update(doc(t1Db, "attendanceSessions", sid), {
    totalStudents: 10,
    presentCount: 9,
    lateCount: 1,
    absentCount: 0,
    submissionStatus: "completed",
    revision: 4,
    updatedAt: serverTimestamp(),
  });
  winningFinal.update(doc(t1Db, "attendanceSessions", sid, "entries", "stu01"), {
    status: "late",
    markedAt: serverTimestamp(),
  });
  for (const stuId of all20.slice(8, 10)) {
    winningFinal.set(doc(t1Db, "attendanceSessions", sid, "entries", stuId), {
      studentId: stuId,
      sessionId: sid,
      classId: CLASS_1_ID,
      teacherId: TEACHER_1.uid,
      dateKey: "2026-05-13",
      studentName: `Student ${stuId}`,
      status: "present",
      markedAt: serverTimestamp(),
    });
  }

  const losingConcurrent = writeBatch(t1Db);
  losingConcurrent.update(doc(t1Db, "attendanceSessions", sid), {
    totalStudents: 10,
    presentCount: 10,
    lateCount: 0,
    absentCount: 0,
    submissionStatus: "completed",
    revision: 4,
    updatedAt: serverTimestamp(),
  });
  losingConcurrent.update(doc(t1Db, "attendanceSessions", sid, "entries", "stu01"), {
    status: "absent",
    markedAt: serverTimestamp(),
  });

  await assertSucceeds(winningFinal.commit());
  await assertFails(losingConcurrent.commit());
});

test("17. Completed sessions block duplicates, downgrades, standalone writes, stale/skipped revisions, cross-teacher writes, and inactive adds; atomic edits & deactivated-student updates succeed", async () => {
  await seedTeacher2Profile();
  const t1Db = testEnv.authenticatedContext(TEACHER_1.uid, { email: TEACHER_1.email }).firestore();
  const t2Db = testEnv.authenticatedContext(TEACHER_2.uid, { email: TEACHER_2.email }).firestore();
  const sid = `${CLASS_1_ID}_${TODAY_KEY}`;

  // Initial completed atomic submission for 2 students (stu01, stu02)
  const initBatch = writeBatch(t1Db);
  initBatch.set(doc(t1Db, "attendanceSessions", sid), {
    sessionId: sid,
    teacherId: TEACHER_1.uid,
    classId: CLASS_1_ID,
    className: "JSS 2A",
    dateKey: TODAY_KEY,
    totalStudents: 2,
    presentCount: 2,
    lateCount: 0,
    absentCount: 0,
    submissionStatus: "completed",
    revision: 1,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  for (const stuId of ["stu01", "stu02"]) {
    initBatch.set(doc(t1Db, "attendanceSessions", sid, "entries", stuId), {
      studentId: stuId,
      sessionId: sid,
      classId: CLASS_1_ID,
      teacherId: TEACHER_1.uid,
      dateKey: TODAY_KEY,
      studentName: `Student ${stuId}`,
      status: "present",
      markedAt: serverTimestamp(),
    });
  }
  await assertSucceeds(initBatch.commit());

  // 1. Accidental duplicate creation (setDoc with revision: 1) -> FAILS
  await assertFails(
    setDoc(doc(t1Db, "attendanceSessions", sid), {
      sessionId: sid,
      teacherId: TEACHER_1.uid,
      classId: CLASS_1_ID,
      className: "JSS 2A",
      dateKey: TODAY_KEY,
      totalStudents: 2,
      presentCount: 2,
      lateCount: 0,
      absentCount: 0,
      submissionStatus: "completed",
      revision: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // 2. Downgrading completed -> in_progress -> FAILS
  await assertFails(
    updateDoc(doc(t1Db, "attendanceSessions", sid), {
      submissionStatus: "in_progress",
      revision: 2,
      updatedAt: serverTimestamp(),
    })
  );

  // 3. Standalone entry UPDATE and CREATE against completed session -> FAIL
  await assertFails(
    updateDoc(doc(t1Db, "attendanceSessions", sid, "entries", "stu01"), {
      status: "late",
      markedAt: serverTimestamp(),
    })
  );
  await assertFails(
    setDoc(doc(t1Db, "attendanceSessions", sid, "entries", "stu03"), {
      studentId: "stu03",
      sessionId: sid,
      classId: CLASS_1_ID,
      teacherId: TEACHER_1.uid,
      dateKey: TODAY_KEY,
      studentName: "Student stu03",
      status: "present",
      markedAt: serverTimestamp(),
    })
  );

  // 4. Skipped revision (+2) and client-forged updatedAt in edit batch -> FAIL
  const badRevBatch = writeBatch(t1Db);
  badRevBatch.update(doc(t1Db, "attendanceSessions", sid), {
    presentCount: 1,
    lateCount: 1,
    revision: 3,
    updatedAt: serverTimestamp(),
  });
  badRevBatch.update(doc(t1Db, "attendanceSessions", sid, "entries", "stu01"), {
    status: "late",
    markedAt: serverTimestamp(),
  });
  await assertFails(badRevBatch.commit());

  const forgedTsBatch = writeBatch(t1Db);
  forgedTsBatch.update(doc(t1Db, "attendanceSessions", sid), {
    presentCount: 1,
    lateCount: 1,
    revision: 2,
    updatedAt: Timestamp.fromDate(new Date("2025-01-01T00:00:00Z")),
  });
  forgedTsBatch.update(doc(t1Db, "attendanceSessions", sid, "entries", "stu01"), {
    status: "late",
    markedAt: serverTimestamp(),
  });
  await assertFails(forgedTsBatch.commit());

  // 5. Adding an inactive student during a completed-session atomic edit -> FAILS (isOwnedActiveStudent)
  const inactiveAddBatch = writeBatch(t1Db);
  inactiveAddBatch.update(doc(t1Db, "attendanceSessions", sid), {
    totalStudents: 3,
    presentCount: 3,
    lateCount: 0,
    absentCount: 0,
    revision: 2,
    updatedAt: serverTimestamp(),
  });
  inactiveAddBatch.set(doc(t1Db, "attendanceSessions", sid, "entries", "stuInactive01"), {
    studentId: "stuInactive01",
    sessionId: sid,
    classId: CLASS_1_ID,
    teacherId: TEACHER_1.uid,
    dateKey: TODAY_KEY,
    studentName: "Inactive Student",
    status: "present",
    markedAt: serverTimestamp(),
  });
  await assertFails(inactiveAddBatch.commit());

  // 6a. Creating missing active student stu03 in a completed session MUST FAIL even with revision + 1
  const addActiveToCompletedBatch = writeBatch(t1Db);
  addActiveToCompletedBatch.update(doc(t1Db, "attendanceSessions", sid), {
    totalStudents: 3,
    presentCount: 3,
    lateCount: 0,
    absentCount: 0,
    submissionStatus: "completed",
    revision: 2,
    updatedAt: serverTimestamp(),
  });
  addActiveToCompletedBatch.set(doc(t1Db, "attendanceSessions", sid, "entries", "stu03"), {
    studentId: "stu03",
    sessionId: sid,
    classId: CLASS_1_ID,
    teacherId: TEACHER_1.uid,
    dateKey: TODAY_KEY,
    studentName: "Student stu03",
    status: "present",
    markedAt: serverTimestamp(),
  });
  await assertFails(addActiveToCompletedBatch.commit());

  // Mixed update (stu01) + create (stu03) on completed session MUST also fail atomically
  const mixedCompletedBatch = writeBatch(t1Db);
  mixedCompletedBatch.update(doc(t1Db, "attendanceSessions", sid), {
    totalStudents: 3,
    presentCount: 2,
    lateCount: 1,
    absentCount: 0,
    submissionStatus: "completed",
    revision: 2,
    updatedAt: serverTimestamp(),
  });
  mixedCompletedBatch.update(doc(t1Db, "attendanceSessions", sid, "entries", "stu01"), {
    status: "late",
    note: "Arrived 10m late",
    markedAt: serverTimestamp(),
  });
  mixedCompletedBatch.set(doc(t1Db, "attendanceSessions", sid, "entries", "stu03"), {
    studentId: "stu03",
    sessionId: sid,
    classId: CLASS_1_ID,
    teacherId: TEACHER_1.uid,
    dateKey: TODAY_KEY,
    studentName: "Student stu03",
    status: "present",
    markedAt: serverTimestamp(),
  });
  await assertFails(mixedCompletedBatch.commit());

  // 6b. Valid ATOMIC EDIT batch: update existing stu01 -> late + bump revision 1 -> 2 -> SUCCEEDS
  const editBatch = writeBatch(t1Db);
  editBatch.update(doc(t1Db, "attendanceSessions", sid), {
    totalStudents: 2,
    presentCount: 1,
    lateCount: 1,
    absentCount: 0,
    submissionStatus: "completed",
    revision: 2,
    updatedAt: serverTimestamp(),
  });
  editBatch.update(doc(t1Db, "attendanceSessions", sid, "entries", "stu01"), {
    status: "late",
    note: "Arrived 10m late",
    markedAt: serverTimestamp(),
  });
  await assertSucceeds(editBatch.commit());

  // 7. Deactivate stu02, then update stu02's existing historical entry in rev 2 -> 3 -> SUCCEEDS (isOwnedStudent)
  await assertSucceeds(
    updateDoc(doc(t1Db, "classes", CLASS_1_ID, "students", "stu02"), {
      status: "inactive",
      updatedAt: serverTimestamp(),
    })
  );
  const deactivatedUpdateBatch = writeBatch(t1Db);
  deactivatedUpdateBatch.update(doc(t1Db, "attendanceSessions", sid), {
    totalStudents: 2,
    presentCount: 0,
    lateCount: 1,
    absentCount: 1,
    revision: 3,
    updatedAt: serverTimestamp(),
  });
  deactivatedUpdateBatch.update(doc(t1Db, "attendanceSessions", sid, "entries", "stu02"), {
    status: "absent",
    markedAt: serverTimestamp(),
  });
  await assertSucceeds(deactivatedUpdateBatch.commit());

  // 8. Stale revision (retrying revision 2 when server is at 3) and immutable field tampering -> FAIL
  await assertFails(
    updateDoc(doc(t1Db, "attendanceSessions", sid), {
      notes: "Stale write",
      revision: 2,
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(
    updateDoc(doc(t1Db, "attendanceSessions", sid), {
      teacherId: TEACHER_2.uid,
      revision: 4,
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(
    updateDoc(doc(t1Db, "attendanceSessions", sid), {
      dateKey: "2026-05-14",
      revision: 4,
      updatedAt: serverTimestamp(),
    })
  );

  // 9. Teacher 2 cannot read, update, create against Teacher 1's class, or delete Teacher 1's session/entries
  await assertFails(getDoc(doc(t2Db, "attendanceSessions", sid)));
  await assertFails(getDoc(doc(t2Db, "attendanceSessions", sid, "entries", "stu01")));
  await assertFails(
    updateDoc(doc(t2Db, "attendanceSessions", sid), {
      notes: "Tampered",
      revision: 4,
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(
    setDoc(doc(t2Db, "attendanceSessions", `${CLASS_1_ID}_2026-05-07`), {
      sessionId: `${CLASS_1_ID}_2026-05-07`,
      teacherId: TEACHER_2.uid,
      classId: CLASS_1_ID,
      className: "Hijacked",
      dateKey: "2026-05-07",
      totalStudents: 1,
      presentCount: 1,
      lateCount: 0,
      absentCount: 0,
      submissionStatus: "completed",
      revision: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(deleteDoc(doc(t1Db, "attendanceSessions", sid)));
  await assertFails(deleteDoc(doc(t1Db, "attendanceSessions", sid, "entries", "stu01")));
});

test("18. Bulk atomic edit of 20 completed entries tracks editInProgress cleanly and respects 20-call batch limit", async () => {
  const t1Db = testEnv.authenticatedContext(TEACHER_1.uid, { email: TEACHER_1.email }).firestore();
  const sid = `${CLASS_1_ID}_2026-05-14`;
  const all20 = makeStudentIds(20);

  // Creating a brand-new session with editInProgress: true -> FAILS
  await assertFails(
    setDoc(doc(t1Db, "attendanceSessions", `${CLASS_1_ID}_2026-05-06`), {
      sessionId: `${CLASS_1_ID}_2026-05-06`,
      teacherId: TEACHER_1.uid,
      classId: CLASS_1_ID,
      className: "JSS 2A",
      dateKey: "2026-05-06",
      totalStudents: 1,
      presentCount: 1,
      lateCount: 0,
      absentCount: 0,
      submissionStatus: "completed",
      editInProgress: true,
      revision: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // Seed completed 20-student session via rules-disabled helper
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const now = Timestamp.now();
    await setDoc(doc(db, "attendanceSessions", sid), {
      sessionId: sid,
      teacherId: TEACHER_1.uid,
      classId: CLASS_1_ID,
      className: "JSS 2A",
      dateKey: "2026-05-14",
      totalStudents: 20,
      presentCount: 20,
      lateCount: 0,
      absentCount: 0,
      submissionStatus: "completed",
      revision: 2,
      createdAt: now,
      updatedAt: now,
    });
    for (const stuId of all20) {
      await setDoc(doc(db, "attendanceSessions", sid, "entries", stuId), {
        studentId: stuId,
        sessionId: sid,
        classId: CLASS_1_ID,
        teacherId: TEACHER_1.uid,
        dateKey: "2026-05-14",
        studentName: `Student ${stuId}`,
        status: "present",
        markedAt: now,
      });
    }
  });

  // Non-boolean editInProgress -> FAILS
  await assertFails(
    updateDoc(doc(t1Db, "attendanceSessions", sid), {
      editInProgress: "yes",
      revision: 3,
      updatedAt: serverTimestamp(),
    })
  );

  // Attempting all 20 edits in 1 batch -> exceeds 20-call limit under every caching model -> FAILS
  const tooBigBatch = writeBatch(t1Db);
  tooBigBatch.update(doc(t1Db, "attendanceSessions", sid), {
    presentCount: 0,
    lateCount: 20,
    absentCount: 0,
    revision: 3,
    updatedAt: serverTimestamp(),
  });
  for (const stuId of all20) {
    tooBigBatch.update(doc(t1Db, "attendanceSessions", sid, "entries", stuId), {
      status: "late",
      markedAt: serverTimestamp(),
    });
  }
  await assertFails(tooBigBatch.commit());

  // Chunked Edit Batch 1 (4 entries + revision 3 + editInProgress: true -> 2 + 4*4 = 18 worst-case calls <= 20) -> SUCCEEDS
  const editChunk1 = writeBatch(t1Db);
  editChunk1.update(doc(t1Db, "attendanceSessions", sid), {
    presentCount: 16,
    lateCount: 4,
    absentCount: 0,
    editInProgress: true,
    revision: 3,
    updatedAt: serverTimestamp(),
  });
  for (const stuId of all20.slice(0, 4)) {
    editChunk1.update(doc(t1Db, "attendanceSessions", sid, "entries", stuId), {
      status: "late",
      markedAt: serverTimestamp(),
    });
  }
  await assertSucceeds(editChunk1.commit());

  // Chunked Edit Batch 2 (2 entries + revision 4 + editInProgress: deleteField() -> 2 + 2*4 = 10 worst-case calls <= 20) -> SUCCEEDS
  const editChunk2 = writeBatch(t1Db);
  editChunk2.update(doc(t1Db, "attendanceSessions", sid), {
    presentCount: 14,
    lateCount: 6,
    absentCount: 0,
    editInProgress: deleteField(),
    revision: 4,
    updatedAt: serverTimestamp(),
  });
  for (const stuId of all20.slice(4, 6)) {
    editChunk2.update(doc(t1Db, "attendanceSessions", sid, "entries", stuId), {
      status: "late",
      markedAt: serverTimestamp(),
    });
  }
  await assertSucceeds(editChunk2.commit());
});

test("19. Non-existent attendanceSessions reads succeed for owner without cross-teacher existence oracle, and list queries remain scoped", async () => {
  await seedTeacher2Profile();
  const t1Db = testEnv.authenticatedContext(TEACHER_1.uid, { email: TEACHER_1.email }).firestore();
  const t2Db = testEnv.authenticatedContext(TEACHER_2.uid, { email: TEACHER_2.email }).firestore();

  const missingSid = `${CLASS_1_ID}_2026-05-20`;
  const existingSid = `${CLASS_1_ID}_2026-05-19`;

  // Seed one existing session for Teacher 1
  const initBatch = writeBatch(t1Db);
  initBatch.set(doc(t1Db, "attendanceSessions", existingSid), {
    sessionId: existingSid,
    teacherId: TEACHER_1.uid,
    classId: CLASS_1_ID,
    className: "JSS 2A",
    dateKey: "2026-05-19",
    totalStudents: 1,
    presentCount: 1,
    lateCount: 0,
    absentCount: 0,
    submissionStatus: "completed",
    revision: 1,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  initBatch.set(doc(t1Db, "attendanceSessions", existingSid, "entries", "stu01"), {
    studentId: "stu01",
    sessionId: existingSid,
    classId: CLASS_1_ID,
    teacherId: TEACHER_1.uid,
    dateKey: "2026-05-19",
    studentName: "Student stu01",
    status: "present",
    markedAt: serverTimestamp(),
  });
  await assertSucceeds(initBatch.commit());

  // Teacher 1 getDoc and tx.get on non-existent owned-class session -> SUCCEEDS (exists === false)
  const missingSnap = await assertSucceeds(getDoc(doc(t1Db, "attendanceSessions", missingSid)));
  assert.equal(missingSnap.exists(), false);

  const txExisted = await assertSucceeds(
    runTransaction(t1Db, async (tx) => {
      const snap = await tx.get(doc(t1Db, "attendanceSessions", missingSid));
      return snap.exists();
    })
  );
  assert.equal(txExisted, false);

  // Teacher 2 getDoc on BOTH existing and non-existent Teacher 1 sessions -> FAILS (zero existence oracle)
  await assertFails(getDoc(doc(t2Db, "attendanceSessions", existingSid)));
  await assertFails(getDoc(doc(t2Db, "attendanceSessions", missingSid)));

  // Malformed or unknown-class session IDs -> FAIL even for Teacher 1
  await assertFails(getDoc(doc(t1Db, "attendanceSessions", "unknownClass_2026-05-20")));
  await assertFails(getDoc(doc(t1Db, "attendanceSessions", `${CLASS_1_ID}_extra_2026-05-20`)));

  // Scoped list queries on attendanceSessions and entries succeed for owner; fail unscoped or for Teacher 2
  await assertSucceeds(
    getDocs(query(collection(t1Db, "attendanceSessions"), where("teacherId", "==", TEACHER_1.uid)))
  );
  await assertSucceeds(
    getDocs(
      query(
        collection(t1Db, "attendanceSessions", existingSid, "entries"),
        where("teacherId", "==", TEACHER_1.uid)
      )
    )
  );
  await assertFails(getDocs(collection(t1Db, "attendanceSessions")));
  await assertFails(
    getDocs(query(collection(t2Db, "attendanceSessions"), where("teacherId", "==", TEACHER_1.uid)))
  );
  await assertFails(
    getDocs(
      query(
        collection(t2Db, "attendanceSessions", existingSid, "entries"),
        where("teacherId", "==", TEACHER_1.uid)
      )
    )
  );
});

test("20. Optional lastBatchId validation, legacy docs, clear_only 4-field update, preserving editInProgress, and cross-teacher denial", async () => {
  await seedTeacher2Profile();
  const t1Db = testEnv.authenticatedContext(TEACHER_1.uid, { email: TEACHER_1.email }).firestore();
  const t2Db = testEnv.authenticatedContext(TEACHER_2.uid, { email: TEACHER_2.email }).firestore();

  const sid = `${CLASS_1_ID}_2026-05-18`;
  const now = Timestamp.now();

  // Seed legacy completed session WITHOUT lastBatchId and WITH editInProgress: true, notes, className
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "attendanceSessions", sid), {
      sessionId: sid,
      teacherId: TEACHER_1.uid,
      classId: CLASS_1_ID,
      className: "JSS 2A",
      dateKey: "2026-05-18",
      notes: "Original note",
      totalStudents: 1,
      presentCount: 1,
      lateCount: 0,
      absentCount: 0,
      submissionStatus: "completed",
      editInProgress: true,
      revision: 1,
      createdAt: now,
      updatedAt: now,
    });
    await setDoc(doc(db, "attendanceSessions", sid, "entries", "stu01"), {
      studentId: "stu01",
      sessionId: sid,
      classId: CLASS_1_ID,
      teacherId: TEACHER_1.uid,
      dateKey: "2026-05-18",
      studentName: "Student stu01",
      status: "present",
      markedAt: now,
    });
  });

  // Invalid lastBatchId lengths and characters -> FAIL
  for (const badId of [
    "a".repeat(7), // below min 8
    "a".repeat(65), // above max 64
    "bad_underscore",
    "bad/slash",
    "bad space",
  ]) {
    await assertFails(
      updateDoc(doc(t1Db, "attendanceSessions", sid), {
        lastBatchId: badId,
        revision: 2,
        updatedAt: serverTimestamp(),
      })
    );
  }

  // Min 8 chars -> SUCCEEDS while omitting editInProgress keeps editInProgress === true
  await assertSucceeds(
    updateDoc(doc(t1Db, "attendanceSessions", sid), {
      notes: "Updated note",
      lastBatchId: "a".repeat(8),
      revision: 2,
      updatedAt: serverTimestamp(),
    })
  );
  const afterMeta = await getDoc(doc(t1Db, "attendanceSessions", sid));
  assert.equal(afterMeta.data().editInProgress, true);
  assert.equal(afterMeta.data().notes, "Updated note");

  // Teacher 2 cannot clear or update Teacher 1's session
  await assertFails(
    updateDoc(doc(t2Db, "attendanceSessions", sid), {
      editInProgress: deleteField(),
      lastBatchId: "b".repeat(35),
      revision: 3,
      updatedAt: serverTimestamp(),
    })
  );

  // Max 64 chars + Option A clear_only 4-field update preserves notes and className
  await assertSucceeds(
    updateDoc(doc(t1Db, "attendanceSessions", sid), {
      editInProgress: deleteField(),
      lastBatchId: "c".repeat(64),
      revision: 3,
      updatedAt: serverTimestamp(),
    })
  );
  const afterClear = await getDoc(doc(t1Db, "attendanceSessions", sid));
  assert.equal(afterClear.data().editInProgress, undefined);
  assert.equal(afterClear.data().notes, "Updated note");
  assert.equal(afterClear.data().className, "JSS 2A");
  assert.equal(afterClear.data().lastBatchId, "c".repeat(64));
  assert.equal(afterClear.data().revision, 3);
});

