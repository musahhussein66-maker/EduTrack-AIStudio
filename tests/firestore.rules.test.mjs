/**
 * EduTrack — Firestore Security Rules test suite (Stage 1 + Stage 2B).
 *
 * Run against the local Firebase Firestore Emulator (requires Java / JRE):
 *   firebase emulators:exec --only firestore "node --test tests/firestore.rules.test.mjs"
 */
import test, { before, after, beforeEach } from "node:test";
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
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RULES_PATH = path.resolve(__dirname, "../firestore.rules");
const PROJECT_ID = "edutrack-rules-test";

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

test("10. Unauthenticated, disabled teachers, and admins are blocked from teacher class/attendance records", async () => {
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

test("12. Students enforce parent class ownership, active-class creation, soft deactivation, and isolation", async () => {
  await seedTeacher2Profile();
  const t1Db = testEnv.authenticatedContext(TEACHER_1.uid, { email: TEACHER_1.email }).firestore();
  const t2Db = testEnv.authenticatedContext(TEACHER_2.uid, { email: TEACHER_2.email }).firestore();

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

  // Soft-deactivate succeeds; hard-delete fails
  await assertSucceeds(
    updateDoc(doc(t1Db, "classes", CLASS_1_ID, "students", "stuFresh01"), {
      status: "inactive",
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

test("13. Date validation rejects impossible calendar dates, bad leap years, and future dates", async () => {
  const t1Db = testEnv.authenticatedContext(TEACHER_1.uid, { email: TEACHER_1.email }).firestore();

  for (const badDate of ["2026-02-31", "2026-02-29", "2100-02-29", "2026-04-31", "2029-01-01"]) {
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

  // Valid historical leap day succeeds
  const leapSid = `${CLASS_1_ID}_2024-02-29`;
  await assertSucceeds(
    setDoc(doc(t1Db, "attendanceSessions", leapSid), {
      sessionId: leapSid,
      teacherId: TEACHER_1.uid,
      classId: CLASS_1_ID,
      className: "JSS 2A",
      dateKey: "2024-02-29",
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
});

test("14. Initial atomic batch <= 15 students succeeds (19 calls), while 17+ single batch fails 20-call limit", async () => {
  const t1Db = testEnv.authenticatedContext(TEACHER_1.uid, { email: TEACHER_1.email }).firestore();

  // 15 students in 1 atomic batch -> 4 + 15 = 19 calls <= 20 -> SUCCEEDS
  const sid15 = `${CLASS_1_ID}_2026-05-10`;
  const batch15 = writeBatch(t1Db);
  batch15.set(doc(t1Db, "attendanceSessions", sid15), {
    sessionId: sid15,
    teacherId: TEACHER_1.uid,
    classId: CLASS_1_ID,
    className: "JSS 2A",
    dateKey: "2026-05-10",
    totalStudents: 15,
    presentCount: 15,
    lateCount: 0,
    absentCount: 0,
    submissionStatus: "completed",
    revision: 1,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  for (const stuId of makeStudentIds(15)) {
    batch15.set(doc(t1Db, "attendanceSessions", sid15, "entries", stuId), {
      studentId: stuId,
      sessionId: sid15,
      classId: CLASS_1_ID,
      teacherId: TEACHER_1.uid,
      dateKey: "2026-05-10",
      studentName: `Student ${stuId}`,
      status: "present",
      markedAt: serverTimestamp(),
    });
  }
  await assertSucceeds(batch15.commit());

  // 17 students in 1 atomic batch -> 4 + 17 = 21 calls > 20 -> FAILS
  const sid17 = `${CLASS_1_ID}_2026-05-11`;
  const batch17 = writeBatch(t1Db);
  batch17.set(doc(t1Db, "attendanceSessions", sid17), {
    sessionId: sid17,
    teacherId: TEACHER_1.uid,
    classId: CLASS_1_ID,
    className: "JSS 2A",
    dateKey: "2026-05-11",
    totalStudents: 17,
    presentCount: 17,
    lateCount: 0,
    absentCount: 0,
    submissionStatus: "completed",
    revision: 1,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  for (const stuId of makeStudentIds(17)) {
    batch17.set(doc(t1Db, "attendanceSessions", sid17, "entries", stuId), {
      studentId: stuId,
      sessionId: sid17,
      classId: CLASS_1_ID,
      teacherId: TEACHER_1.uid,
      dateKey: "2026-05-11",
      studentName: `Student ${stuId}`,
      status: "present",
      markedAt: serverTimestamp(),
    });
  }
  await assertFails(batch17.commit());
});

test("15. Entries reject non-existent, inactive, and other-class students", async () => {
  const t1Db = testEnv.authenticatedContext(TEACHER_1.uid, { email: TEACHER_1.email }).firestore();
  const sid = `${CLASS_1_ID}_2026-05-12`;

  await assertSucceeds(
    setDoc(doc(t1Db, "attendanceSessions", sid), {
      sessionId: sid,
      teacherId: TEACHER_1.uid,
      classId: CLASS_1_ID,
      className: "JSS 2A",
      dateKey: "2026-05-12",
      totalStudents: 1,
      presentCount: 1,
      lateCount: 0,
      absentCount: 0,
      submissionStatus: "in_progress",
      revision: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  for (const invalidStuId of ["stuDoesNotExist", "stuInactive01", "stuOtherClass01"]) {
    await assertFails(
      setDoc(doc(t1Db, "attendanceSessions", sid, "entries", invalidStuId), {
        studentId: invalidStuId,
        sessionId: sid,
        classId: CLASS_1_ID,
        teacherId: TEACHER_1.uid,
        dateKey: "2026-05-12",
        studentName: "Invalid Target",
        status: "present",
        markedAt: serverTimestamp(),
      })
    );
  }
});

test("16. Large-class (>15) chunked submission, interruption resumption, and finalization succeed", async () => {
  const t1Db = testEnv.authenticatedContext(TEACHER_1.uid, { email: TEACHER_1.email }).firestore();
  const sid = `${CLASS_1_ID}_2026-05-13`;
  const all20 = makeStudentIds(20);

  // Step 1: create in_progress session (2 calls)
  await assertSucceeds(
    setDoc(doc(t1Db, "attendanceSessions", sid), {
      sessionId: sid,
      teacherId: TEACHER_1.uid,
      classId: CLASS_1_ID,
      className: "JSS 2A",
      dateKey: "2026-05-13",
      totalStudents: 20,
      presentCount: 20,
      lateCount: 0,
      absentCount: 0,
      submissionStatus: "in_progress",
      revision: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // Step 2: Chunk 1 (15 entries -> 3 + 15 = 18 calls <= 20)
  const chunk1 = writeBatch(t1Db);
  for (const stuId of all20.slice(0, 15)) {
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

  // Step 3: Resume after interruption — Chunk 2 (5 remaining entries + 1 idempotent update while in_progress)
  const chunk2 = writeBatch(t1Db);
  chunk2.update(doc(t1Db, "attendanceSessions", sid, "entries", "stu01"), {
    status: "late",
    markedAt: serverTimestamp(),
  });
  for (const stuId of all20.slice(15)) {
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

  // Step 4: Finalize to completed (revision 2)
  await assertSucceeds(
    updateDoc(doc(t1Db, "attendanceSessions", sid), {
      presentCount: 19,
      lateCount: 1,
      absentCount: 0,
      submissionStatus: "completed",
      revision: 2,
      updatedAt: serverTimestamp(),
    })
  );
});

test("17. Completed sessions block duplicate creation, downgrade, and standalone entry creates/updates; atomic revision edits succeed", async () => {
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

  // 3. Standalone entry UPDATE against completed session (without parent session revision bump) -> FAILS
  await assertFails(
    updateDoc(doc(t1Db, "attendanceSessions", sid, "entries", "stu01"), {
      status: "late",
      markedAt: serverTimestamp(),
    })
  );

  // 4. Standalone entry CREATE (adding missing stu03) against completed session -> FAILS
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

  // 5. Valid ATOMIC EDIT batch: update stu01 -> late AND add missing stu03 + bump session revision 1 -> 2 -> SUCCEEDS
  const editBatch = writeBatch(t1Db);
  editBatch.update(doc(t1Db, "attendanceSessions", sid), {
    totalStudents: 3,
    presentCount: 2,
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
  editBatch.set(doc(t1Db, "attendanceSessions", sid, "entries", "stu03"), {
    studentId: "stu03",
    sessionId: sid,
    classId: CLASS_1_ID,
    teacherId: TEACHER_1.uid,
    dateKey: TODAY_KEY,
    studentName: "Student stu03",
    status: "present",
    markedAt: serverTimestamp(),
  });
  await assertSucceeds(editBatch.commit());

  // 6. Teacher 2 cannot read or tamper with Teacher 1's session or entries
  await assertFails(getDoc(doc(t2Db, "attendanceSessions", sid)));
  await assertFails(getDoc(doc(t2Db, "attendanceSessions", sid, "entries", "stu01")));
  await assertFails(deleteDoc(doc(t1Db, "attendanceSessions", sid)));
  await assertFails(deleteDoc(doc(t1Db, "attendanceSessions", sid, "entries", "stu01")));
});

test("18. Bulk atomic edit of 20 completed entries succeeds when chunked (15 + 5), fails in a single 20-entry batch", async () => {
  const t1Db = testEnv.authenticatedContext(TEACHER_1.uid, { email: TEACHER_1.email }).firestore();
  const sid = `${CLASS_1_ID}_2026-05-14`;
  const all20 = makeStudentIds(20);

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

  // Attempting all 20 edits in 1 batch -> 4 + 20 = 24 calls > 20 -> FAILS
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

  // Chunked Edit Batch 1 (15 entries + revision 3 -> 4 + 15 = 19 calls <= 20) -> SUCCEEDS
  const editChunk1 = writeBatch(t1Db);
  editChunk1.update(doc(t1Db, "attendanceSessions", sid), {
    presentCount: 5,
    lateCount: 15,
    absentCount: 0,
    revision: 3,
    updatedAt: serverTimestamp(),
  });
  for (const stuId of all20.slice(0, 15)) {
    editChunk1.update(doc(t1Db, "attendanceSessions", sid, "entries", stuId), {
      status: "late",
      markedAt: serverTimestamp(),
    });
  }
  await assertSucceeds(editChunk1.commit());

  // Chunked Edit Batch 2 (5 entries + revision 4 -> 4 + 5 = 9 calls <= 20) -> SUCCEEDS
  const editChunk2 = writeBatch(t1Db);
  editChunk2.update(doc(t1Db, "attendanceSessions", sid), {
    presentCount: 0,
    lateCount: 20,
    absentCount: 0,
    revision: 4,
    updatedAt: serverTimestamp(),
  });
  for (const stuId of all20.slice(15)) {
    editChunk2.update(doc(t1Db, "attendanceSessions", sid, "entries", stuId), {
      status: "late",
      markedAt: serverTimestamp(),
    });
  }
  await assertSucceeds(editChunk2.commit());
});
