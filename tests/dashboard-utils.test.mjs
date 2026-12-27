import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_ENTRIES_PER_BATCH,
  BATCH_STEPS,
  COMPLETION_STATUS,
  makeOpId,
  makeBatchId,
  normalizeSessionNote,
  normalizeAttendanceEntry,
  entriesMatch,
  getGreeting,
  formatLocalDateKey,
  formatReadableDate,
  formatDateKeyLabel,
  getInitials,
  formatFirestoreDate,
  isLeapYear,
  daysInMonth,
  isValidCalendarDateKey,
  buildSessionId,
  partitionSessionsByStatus,
  partitionCompletedSessionRows,
  computeEntryCounts,
  chunkArray,
  assertUniqueStudentEntries,
  mergeEntriesWithExisting,
  planInProgressChunks,
  planAtomicEditBatches,
  detectSessionCountMismatch,
  summarizeTodayAttendance,
  cloneRecoverySnapshot,
  isValidRecoverySnapshot,
  resolveRecoverySnapshotUpdate,
  deriveRecoveryCounts,
  reconcilePendingEditChanges,
  runEditCompletedAttendance,
  runClearInterruptedEditFlag,
  runContinueInterruptedEdit,
} from "../js/utils/attendance-stats.js";
import {
  validateProfileUpdate,
  validateClassForm,
  validateStudentForm,
  validateAttendanceSubmission,
} from "../js/utils/validators.js";
import {
  profileErrorMessage,
  classErrorMessage,
  attendanceErrorMessage,
} from "../js/utils/errors.js";

test("getGreeting returns time-of-day greetings accurately", () => {
  assert.equal(getGreeting(new Date(2026, 4, 15, 7, 30)), "Good morning");
  assert.equal(getGreeting(new Date(2026, 4, 15, 11, 59)), "Good morning");
  assert.equal(getGreeting(new Date(2026, 4, 15, 12, 0)), "Good afternoon");
  assert.equal(getGreeting(new Date(2026, 4, 15, 16, 59)), "Good afternoon");
  assert.equal(getGreeting(new Date(2026, 4, 15, 17, 0)), "Good evening");
  assert.equal(getGreeting(new Date(2026, 4, 15, 22, 15)), "Good evening");
});

test("formatLocalDateKey and buildSessionId produce deterministic keys", () => {
  assert.equal(formatLocalDateKey(new Date(2026, 0, 5, 0, 15)), "2026-01-05");
  assert.equal(formatLocalDateKey(new Date(2026, 11, 31, 23, 45)), "2026-12-31");
  assert.equal(buildSessionId("cls123", "2026-05-15"), "cls123_2026-05-15");
});

test("formatReadableDate and formatDateKeyLabel format calendar dates cleanly", () => {
  const formatted = formatReadableDate(new Date(2026, 4, 15, 9, 0));
  assert.match(formatted, /Friday/);
  assert.match(formatted, /15/);
  assert.match(formatted, /May/);
  assert.match(formatted, /2026/);

  assert.match(formatDateKeyLabel("2026-05-15"), /15 May 2026/);
  assert.equal(formatDateKeyLabel("bad-date"), "—");
});

test("isValidCalendarDateKey rejects impossible calendar dates, bad leap years, and future dates", () => {
  const refNow = new Date("2026-05-15T12:00:00Z");

  assert.equal(isLeapYear(2024), true);
  assert.equal(isLeapYear(2026), false);
  assert.equal(isLeapYear(2100), false);
  assert.equal(isLeapYear(2000), true);
  assert.equal(daysInMonth(2024, 2), 29);
  assert.equal(daysInMonth(2026, 2), 28);
  assert.equal(daysInMonth(2026, 4), 30);

  // Valid dates (including leading-zero 08/09)
  assert.equal(isValidCalendarDateKey("2026-05-15", refNow), true);
  assert.equal(isValidCalendarDateKey("2026-05-16", refNow), true); // within +1d timezone tolerance
  assert.equal(isValidCalendarDateKey("2024-02-29", refNow), true); // valid leap day
  assert.equal(isValidCalendarDateKey("2025-08-09", refNow), true);

  // Invalid / impossible calendar dates
  assert.equal(isValidCalendarDateKey("2026-02-31", refNow), false);
  assert.equal(isValidCalendarDateKey("2026-02-29", refNow), false); // non-leap year
  assert.equal(isValidCalendarDateKey("2100-02-29", new Date("2100-06-01T00:00:00Z")), false); // century non-leap
  assert.equal(isValidCalendarDateKey("2026-04-31", refNow), false);
  assert.equal(isValidCalendarDateKey("2026-06-31", refNow), false);
  assert.equal(isValidCalendarDateKey("2026-09-31", refNow), false);
  assert.equal(isValidCalendarDateKey("2026-11-31", refNow), false);
  assert.equal(isValidCalendarDateKey("2026-13-01", refNow), false);
  assert.equal(isValidCalendarDateKey("2026-00-10", refNow), false);
  assert.equal(isValidCalendarDateKey("2026-05-00", refNow), false);
  assert.equal(isValidCalendarDateKey("2026-05-18", refNow), false); // > 1 day in future
  assert.equal(isValidCalendarDateKey("2019-12-31", refNow), false); // below min year 2020
});

test("getInitials derives 1-2 uppercase initials safely", () => {
  assert.equal(getInitials("Ada Lovelace"), "AL");
  assert.equal(getInitials("  Grace   Brewster  Hopper "), "GH");
  assert.equal(getInitials("Cher"), "CH");
  assert.equal(getInitials("A"), "A");
  assert.equal(getInitials(""), "ET");
  assert.equal(getInitials(null), "ET");
});

test("formatFirestoreDate handles Firestore Timestamp, Date, ISO string, and missing values", () => {
  assert.equal(formatFirestoreDate(null), "—");
  assert.equal(formatFirestoreDate(undefined), "—");
  assert.equal(formatFirestoreDate("not-a-date"), "—");

  const fakeTimestamp = { toDate: () => new Date(2026, 2, 10, 12, 0) };
  assert.match(formatFirestoreDate(fakeTimestamp), /10 Mar 2026/);
  assert.match(formatFirestoreDate(new Date(2026, 8, 1, 12, 0)), /1 Sept? 2026/);
});

test("summarizeTodayAttendance returns honest zeros when empty and excludes in_progress sessions", () => {
  assert.deepEqual(summarizeTodayAttendance([]), {
    classesRecorded: 0,
    presentCount: 0,
    lateCount: 0,
    absentCount: 0,
    totalStudents: 0,
    attendanceRate: null,
  });

  const mixed = [
    { submissionStatus: "completed", presentCount: 18, lateCount: 2, absentCount: 0 },
    { submissionStatus: "in_progress", presentCount: 0, lateCount: 0, absentCount: 0, totalStudents: 0 },
    { submissionStatus: "in_progress", presentCount: 15, lateCount: 0, absentCount: 0, totalStudents: 15 },
  ];

  const partitioned = partitionSessionsByStatus(mixed);
  assert.equal(partitioned.completed.length, 1);
  assert.equal(partitioned.inProgress.length, 2);

  // Finalized summary MUST exclude all in_progress sessions (both 0-entry and partial)!
  assert.deepEqual(summarizeTodayAttendance(mixed), {
    classesRecorded: 1,
    presentCount: 18,
    lateCount: 2,
    absentCount: 0,
    totalStudents: 20,
    attendanceRate: 100,
  });
});

test("summarizeTodayAttendance aggregates multiple finalized attendance sessions accurately", () => {
  const summary = summarizeTodayAttendance([
    { submissionStatus: "completed", presentCount: 18, lateCount: 2, absentCount: 0 },
    { submissionStatus: "completed", presentCount: 15, lateCount: 1, absentCount: 4 },
  ]);

  assert.deepEqual(summary, {
    classesRecorded: 2,
    presentCount: 33,
    lateCount: 3,
    absentCount: 4,
    totalStudents: 40,
    attendanceRate: 90,
  });
});

test("assertUniqueStudentEntries rejects duplicate or missing studentId values", () => {
  assert.doesNotThrow(() =>
    assertUniqueStudentEntries([
      { studentId: "stu-1", status: "present" },
      { studentId: "stu-2", status: "late" },
    ])
  );

  assert.throws(
    () =>
      assertUniqueStudentEntries([
        { studentId: "stu-1", status: "present" },
        { studentId: "stu-1", status: "absent" },
      ]),
    (err) => err?.code === "edutrack/duplicate-student-entry" && err?.duplicateStudentId === "stu-1"
  );

  assert.throws(
    () => assertUniqueStudentEntries([{ studentId: "  ", status: "present" }]),
    (err) => err?.code === "edutrack/duplicate-student-entry"
  );
});

test("mergeEntriesWithExisting and planInProgressChunks compute cumulative union counts and reject zero-entry finalization", () => {
  // Path B starting from 0 saved entries -> 10 students with default MAX_ENTRIES_PER_BATCH = 4 (4 + 4 + 2)
  const roll10 = Array.from({ length: 10 }, (_, i) => ({
    studentId: `stu-${i + 1}`,
    studentName: `Student ${i + 1}`,
    status: i < 6 ? "present" : i < 8 ? "late" : "absent",
    note: "",
  }));

  const pathB = planInProgressChunks([], roll10, 1);
  assert.equal(pathB.batches.length, 3);
  assert.equal(pathB.totalUnionCount, 10);

  // Chunk 1: rev 1 -> 2, in_progress, union count = 4 (first 4 present)
  assert.equal(pathB.batches[0].revision, 2);
  assert.equal(pathB.batches[0].changes.length, 4);
  assert.equal(pathB.batches[0].submissionStatus, "in_progress");
  assert.equal(pathB.batches[0].isIntermediate, true);
  assert.equal(pathB.batches[0].isFinal, false);
  assert.deepEqual(pathB.batches[0].counts, {
    presentCount: 4,
    lateCount: 0,
    absentCount: 0,
    totalStudents: 4,
  });

  // Chunk 2: rev 2 -> 3, in_progress, union count = 8 (6 present + 2 late)
  assert.equal(pathB.batches[1].revision, 3);
  assert.equal(pathB.batches[1].changes.length, 4);
  assert.equal(pathB.batches[1].submissionStatus, "in_progress");
  assert.equal(pathB.batches[1].isIntermediate, true);
  assert.equal(pathB.batches[1].isFinal, false);
  assert.deepEqual(pathB.batches[1].counts, {
    presentCount: 6,
    lateCount: 2,
    absentCount: 0,
    totalStudents: 8,
  });

  // Chunk 3 (final): rev 3 -> 4, completed, union count = 10 (6 present + 2 late + 2 absent)
  assert.equal(pathB.batches[2].revision, 4);
  assert.equal(pathB.batches[2].changes.length, 2);
  assert.equal(pathB.batches[2].submissionStatus, "completed");
  assert.equal(pathB.batches[2].isIntermediate, false);
  assert.equal(pathB.batches[2].isFinal, true);
  assert.deepEqual(pathB.batches[2].counts, {
    presentCount: 6,
    lateCount: 2,
    absentCount: 2,
    totalStudents: 10,
  });

  // Resume when 4 entries are already saved and caller omits stu-1 while editing stu-2 and adding stu-5..9
  const saved4 = roll10.slice(0, 4);
  const callerSubset = [
    { ...roll10[1], status: "late" }, // stu-2 changed present -> late
    ...roll10.slice(4, 9), // stu-5..9 new (2 present, 2 late, 1 absent)
  ];
  const merged = mergeEntriesWithExisting(saved4, callerSubset);
  // stu-1 (omitted from callerSubset) MUST still be preserved in the 9-student union!
  assert.equal(merged.unionEntries.length, 9);
  assert.equal(merged.pendingOps.length, 6); // 1 update + 5 creates
  assert.deepEqual(merged.finalCounts, {
    presentCount: 5,
    lateCount: 3,
    absentCount: 1,
    totalStudents: 9,
  });

  const resumed = planInProgressChunks(saved4, callerSubset, 2);
  assert.equal(resumed.batches.length, 2); // 4 + 2 with MAX_ENTRIES_PER_BATCH = 4
  assert.equal(resumed.batches[0].revision, 3);
  assert.equal(resumed.batches[0].submissionStatus, "in_progress");
  assert.equal(resumed.batches[1].revision, 4);
  assert.equal(resumed.batches[1].submissionStatus, "completed");
  assert.deepEqual(resumed.batches[1].counts, merged.finalCounts);

  // Zero union entries MUST be rejected before finalization
  assert.throws(
    () => planInProgressChunks([], [], 1),
    (err) => err?.code === "edutrack/no-active-students"
  );
});

test("chunkArray and planAtomicEditBatches chunk >4 edits with coherent running counts, revisions, and editInProgress flags", () => {
  assert.equal(MAX_ENTRIES_PER_BATCH, 4);
  assert.equal(chunkArray(Array.from({ length: 10 }, (_, i) => i)).length, 3);
  assert.equal(chunkArray(Array.from({ length: 17 }, (_, i) => i)).length, 5);

  const existing = Array.from({ length: 8 }, (_, i) => ({
    studentId: `stu-${i + 1}`,
    studentName: `Student ${i + 1}`,
    status: "present",
    note: "",
  }));

  // Modify 6 existing students (4 -> absent, 2 -> late => 4 + 2 with MAX_ENTRIES_PER_BATCH = 4)
  const next = existing.map((e, i) => ({
    ...e,
    status: i < 4 ? "absent" : i < 6 ? "late" : "present",
  }));

  const batches = planAtomicEditBatches(existing, next, 2);
  assert.equal(batches.length, 2);

  // Batch 1 (intermediate): rev 3, editInProgress = true, 4 absent + 4 still present = 8 total
  assert.equal(batches[0].revision, 3);
  assert.equal(batches[0].changes.length, 4);
  assert.equal(batches[0].isIntermediate, true);
  assert.equal(batches[0].isFinal, false);
  assert.equal(batches[0].editInProgress, true);
  assert.deepEqual(batches[0].counts, {
    presentCount: 4,
    lateCount: 0,
    absentCount: 4,
    totalStudents: 8,
  });

  // Batch 2 (final): rev 4, editInProgress = false, 2 present + 2 late + 4 absent = 8 total
  assert.equal(batches[1].revision, 4);
  assert.equal(batches[1].changes.length, 2);
  assert.equal(batches[1].changes.every((c) => c.op === "update"), true);
  assert.equal(batches[1].isIntermediate, false);
  assert.equal(batches[1].isFinal, true);
  assert.equal(batches[1].editInProgress, false);
  assert.deepEqual(batches[1].counts, {
    presentCount: 2,
    lateCount: 2,
    absentCount: 4,
    totalStudents: 8,
  });

  // Adding a brand-new student entry to a completed session MUST be rejected
  assert.throws(
    () =>
      planAtomicEditBatches(
        existing,
        [...existing, { studentId: "stu-9", studentName: "Student 9", status: "present", note: "New" }],
        2
      ),
    (err) => err?.code === "permission-denied"
  );

  // Single-batch edit (<= 4 changes) never sets editInProgress = true
  const singleEdit = planAtomicEditBatches(
    existing,
    existing.map((e, i) => (i < 4 ? { ...e, status: "late" } : e)),
    2
  );
  assert.equal(singleEdit.length, 1);
  assert.equal(singleEdit[0].changes.length, 4);
  assert.equal(singleEdit[0].isIntermediate, false);
  assert.equal(singleEdit[0].isFinal, true);
  assert.equal(singleEdit[0].editInProgress, false);

  // Duplicate studentId rejected before batching
  assert.throws(
    () => planAtomicEditBatches(existing, [...existing, existing[0]], 2),
    (err) => err?.code === "edutrack/duplicate-student-entry"
  );

  // No-op edit returns 0 batches
  assert.deepEqual(planAtomicEditBatches(existing, existing, 2), []);
});

test("detectSessionCountMismatch flags drifted completed counts and ignores in_progress sessions", () => {
  const entries = [
    { studentId: "s1", status: "present" },
    { studentId: "s2", status: "late" },
  ];
  assert.equal(
    detectSessionCountMismatch(
      { submissionStatus: "completed", presentCount: 1, lateCount: 1, absentCount: 0, totalStudents: 2 },
      entries
    ).hasMismatch,
    false
  );
  assert.equal(
    detectSessionCountMismatch(
      { submissionStatus: "completed", presentCount: 2, lateCount: 0, absentCount: 0, totalStudents: 2 },
      entries
    ).hasMismatch,
    true
  );
  assert.equal(
    detectSessionCountMismatch(
      { submissionStatus: "in_progress", presentCount: 0, lateCount: 0, absentCount: 0, totalStudents: 0 },
      entries
    ).hasMismatch,
    false
  );
});

test("computeEntryCounts tallies present, late, and absent accurately", () => {
  assert.deepEqual(
    computeEntryCounts([
      { status: "present" },
      { status: "present" },
      { status: "late" },
      { status: "absent" },
    ]),
    { presentCount: 2, lateCount: 1, absentCount: 1, totalStudents: 4 }
  );
});

test("validateProfileUpdate enforces Firestore schema constraints for editable fields", () => {
  assert.deepEqual(
    validateProfileUpdate({ fullName: "Ada Lovelace", phone: "+234 800 123 4567", subject: "Mathematics" }),
    {},
  );
  assert.deepEqual(
    validateProfileUpdate({ fullName: "Ada Lovelace", phone: "", subject: "" }),
    {},
  );
  assert.ok(validateProfileUpdate({ fullName: "A", phone: "", subject: "" }).fullName);
  assert.ok(validateProfileUpdate({ fullName: "A".repeat(81), phone: "", subject: "" }).fullName);
  assert.ok(validateProfileUpdate({ fullName: "Ada Lovelace", phone: "123", subject: "" }).phone);
  assert.ok(validateProfileUpdate({ fullName: "Ada Lovelace", phone: "abc-def-ghij", subject: "" }).phone);
  assert.ok(validateProfileUpdate({ fullName: "Ada Lovelace", phone: "", subject: "S".repeat(61) }).subject);
});

test("validateClassForm, validateStudentForm, and validateAttendanceSubmission match firestore.rules", () => {
  assert.deepEqual(validateClassForm({ name: "JSS 2A", subject: "Math", gradeLevel: "Grade 8", academicYear: "2026/2027" }), {});
  assert.ok(validateClassForm({ name: "" }).name);
  assert.ok(validateClassForm({ name: "JSS 2A", subject: "X".repeat(61) }).subject);

  assert.deepEqual(validateStudentForm({ fullName: "Adaeze Nwosu", studentCode: "STU-01", guardianPhone: "+234 800 123 4567" }), {});
  assert.ok(validateStudentForm({ fullName: "A" }).fullName);
  assert.ok(validateStudentForm({ fullName: "Adaeze Nwosu", guardianPhone: "123" }).guardianPhone);

  const now = new Date("2026-05-15T10:00:00Z");
  assert.deepEqual(
    validateAttendanceSubmission(
      {
        classId: "cls123",
        dateKey: "2026-05-15",
        entries: [{ studentId: "stu1", status: "present", note: "" }],
        notes: "Normal day",
      },
      now
    ),
    {}
  );
  assert.ok(
    validateAttendanceSubmission(
      { classId: "cls_bad", dateKey: "2026-02-31", entries: [], notes: "N".repeat(301) },
      now
    ).dateKey
  );
  // Duplicate studentId rejected in form validator
  assert.match(
    validateAttendanceSubmission(
      {
        classId: "cls123",
        dateKey: "2026-05-15",
        entries: [
          { studentId: "stu1", status: "present", note: "" },
          { studentId: "stu1", status: "late", note: "" },
        ],
      },
      now
    ).entries,
    /Duplicate/i
  );
});

test("error mappers return safe user-facing messages", () => {
  assert.equal(profileErrorMessage({ code: "permission-denied" }), "You don't have permission to update this profile.");
  assert.equal(profileErrorMessage({ code: "unavailable" }), "We can't reach the server right now. Please check your connection.");
  assert.equal(profileErrorMessage({ code: "unknown/error" }), "Something went wrong. Please try again.");

  assert.match(classErrorMessage({ code: "permission-denied" }), /permission/i);
  assert.match(attendanceErrorMessage({ code: "edutrack/session-already-completed" }), /Edit mode/i);
  assert.match(attendanceErrorMessage({ code: "edutrack/session-in-progress" }), /Resume/i);
  assert.match(attendanceErrorMessage({ code: "edutrack/duplicate-student-entry" }), /Duplicate/i);
  assert.match(attendanceErrorMessage({ code: "edutrack/session-conflict" }), /another tab or device/i);
  assert.match(attendanceErrorMessage({ code: "edutrack/partial-edit-interrupted" }), /Only part/i);
  assert.match(attendanceErrorMessage({ code: "edutrack/recovery-unavailable" }), /unapplied changes.*not available/i);
  assert.match(attendanceErrorMessage({ code: "edutrack/clear-not-needed" }), /warning/i);
});

// ==========================================================
// Stage 2B Attendance Reliability Recovery Unit Tests
// ==========================================================

function createMockBackend({
  teacherId = "teacher-1",
  sessionId = "cls1_2026-05-15",
  classId = "cls1",
  className = "JSS 2A",
  dateKey = "2026-05-15",
  notes = "Initial note",
  revision = 2,
  editInProgress = false,
  lastBatchId = undefined,
  entryCount = 8,
} = {}) {
  const entries = new Map();
  for (let i = 1; i <= entryCount; i += 1) {
    const id = `stu-${i}`;
    entries.set(id, {
      studentId: id,
      studentName: `Student ${i}`,
      status: "present",
      note: "",
    });
  }

  let session = {
    sessionId,
    teacherId,
    classId,
    className,
    dateKey,
    totalStudents: entryCount,
    presentCount: entryCount,
    lateCount: 0,
    absentCount: 0,
    submissionStatus: "completed",
    revision,
    ...(notes ? { notes } : {}),
    ...(editInProgress ? { editInProgress: true } : {}),
    ...(lastBatchId ? { lastBatchId } : {}),
  };

  const batchCommits = [];
  const txCommits = [];
  const hooks = {
    onRead: null,
    onBatchCommit: null,
    onTxCommit: null,
  };

  const applyBatch = ({ sessionUpdate, changes }) => {
    const nextSession = {
      ...session,
      presentCount: sessionUpdate.presentCount,
      lateCount: sessionUpdate.lateCount,
      absentCount: sessionUpdate.absentCount,
      totalStudents: sessionUpdate.totalStudents,
      submissionStatus: "completed",
      revision: sessionUpdate.revision,
      lastBatchId: sessionUpdate.lastBatchId,
    };
    if (sessionUpdate.editInProgress === true) {
      nextSession.editInProgress = true;
    } else if (sessionUpdate.clearEditInProgress === true) {
      delete nextSession.editInProgress;
    }
    if (Object.prototype.hasOwnProperty.call(sessionUpdate, "className")) {
      nextSession.className = String(sessionUpdate.className ?? "").trim();
    }
    if (Object.prototype.hasOwnProperty.call(sessionUpdate, "notes")) {
      const clean = normalizeSessionNote(sessionUpdate.notes);
      if (clean) nextSession.notes = clean;
      else delete nextSession.notes;
    }
    session = nextSession;
    for (const change of changes) {
      entries.set(change.entry.studentId, normalizeAttendanceEntry(change.entry));
    }
    batchCommits.push({
      sessionUpdate: { ...sessionUpdate },
      studentIds: changes.map((c) => c.entry.studentId),
    });
  };

  const deps = {
    async getSessionFromServer() {
      if (hooks.onRead) await hooks.onRead();
      return session ? { ...session } : null;
    },
    async listEntriesFromServer() {
      if (hooks.onRead) await hooks.onRead();
      return Array.from(entries.values()).map((e) => ({ ...e }));
    },
    async commitEntryBatch(payload) {
      if (hooks.onBatchCommit) {
        const action = await hooks.onBatchCommit(payload, () => applyBatch(payload));
        if (action === "skip") return;
      }
      applyBatch(payload);
    },
    async runSingleDocTx(params) {
      if (!session) {
        throw Object.assign(new Error("Missing"), { code: "edutrack/session-conflict" });
      }
      if (session.teacherId !== params.teacherId) {
        throw Object.assign(new Error("Denied"), { code: "permission-denied" });
      }
      if (Number(session.revision) === params.expectedRevision && session.lastBatchId === params.batchId) {
        return { alreadyCommitted: true, session: { ...session } };
      }
      if (Number(session.revision) !== params.expectedBaseRevision) {
        throw Object.assign(new Error("Conflict"), {
          code: "edutrack/session-conflict",
          session: { ...session },
        });
      }
      if (params.clearsEditFlag && !session.editInProgress) {
        throw Object.assign(new Error("Already cleared"), {
          code: "edutrack/session-conflict",
          session: { ...session },
        });
      }
      const writtenFields = ["revision", "lastBatchId", "updatedAt"];
      const applyTx = () => {
        const next = {
          ...session,
          revision: params.expectedRevision,
          lastBatchId: params.batchId,
        };
        if (params.clearsEditFlag) {
          writtenFields.push("editInProgress");
          delete next.editInProgress;
        }
        if (params.appliesMetadata) {
          writtenFields.push("className", "notes");
          next.className = String(params.className ?? "").trim();
          const clean = normalizeSessionNote(params.notes);
          if (clean) next.notes = clean;
          else delete next.notes;
        }
        session = next;
        txCommits.push({ params: { ...params }, writtenFields: [...writtenFields] });
      };

      if (hooks.onTxCommit) {
        const action = await hooks.onTxCommit(params, applyTx);
        if (action === "skip") return { alreadyCommitted: false, session: null };
      }
      applyTx();
      return { alreadyCommitted: false, session: null };
    },
  };

  return {
    deps,
    hooks,
    batchCommits,
    txCommits,
    getSession: () => ({ ...session }),
    getEntries: () => Array.from(entries.values()).map((e) => ({ ...e })),
    mutateAsOtherDevice(fn) {
      const result = fn(session, entries);
      if (result) session = result;
    },
  };
}

test("makeOpId and makeBatchId generate fixed 35-char Firestore-safe IDs and reject invalid bounds", () => {
  const opId = makeOpId();
  assert.match(opId, /^[0-9a-f]{16}$/);

  const bMin = makeBatchId(opId, 1, 0);
  const bMax = makeBatchId(opId, 999, 999);
  const bZfin = makeBatchId(opId, 2, BATCH_STEPS.ZERO_BATCH_FINALIZE);
  const bMeta = makeBatchId(opId, 1, BATCH_STEPS.METADATA_ONLY);
  const bClro = makeBatchId(opId, 1, BATCH_STEPS.CLEAR_ONLY);

  for (const id of [bMin, bMax, bZfin, bMeta, bClro]) {
    assert.equal(id.length, 35);
    assert.match(id, /^[A-Za-z0-9-]+$/);
    assert.ok(id.length >= 8 && id.length <= 64);
  }
  assert.match(bMin, /-a001-b000-[0-9a-f]{8}$/);
  assert.match(bMax, /-a999-b999-[0-9a-f]{8}$/);
  assert.match(bZfin, /-a002-zfin-[0-9a-f]{8}$/);

  assert.throws(() => makeBatchId("bad", 1, 0));
  assert.throws(() => makeBatchId(opId, 0, 0), (e) => e.code === "edutrack/recovery-unavailable");
  assert.throws(() => makeBatchId(opId, 1000, 0), (e) => e.code === "edutrack/recovery-unavailable");
  assert.throws(() => makeBatchId(opId, 1, -1), (e) => e.code === "edutrack/recovery-unavailable");
  assert.throws(() => makeBatchId(opId, 1, 1000), (e) => e.code === "edutrack/recovery-unavailable");
  assert.throws(() => makeBatchId(opId, 1, "bad_step"));
});

test("canonical normalization treats missing, null, undefined, and whitespace notes identically", () => {
  assert.equal(normalizeSessionNote(undefined), "");
  assert.equal(normalizeSessionNote(null), "");
  assert.equal(normalizeSessionNote("   "), "");
  assert.equal(normalizeSessionNote("  Field trip "), "Field trip");

  const base = { studentId: "s1", studentName: "Ada", status: "present" };
  assert.equal(entriesMatch(base, { ...base, note: null }), true);
  assert.equal(entriesMatch(base, { ...base, note: undefined }), true);
  assert.equal(entriesMatch(base, { ...base, note: "" }), true);
  assert.equal(entriesMatch(base, { ...base, note: "   " }), true);
  assert.equal(entriesMatch(base, { ...base, note: "Excused" }), false);
  assert.equal(normalizeAttendanceEntry({ studentId: " s1 ", studentName: " Ada ", status: " late ", note: "  " }).note, "");
});

test("partitionCompletedSessionRows preserves deactivated students and isolates post-completion students", () => {
  const existingEntries = [
    { studentId: "stu-1", studentName: "Ada", status: "present", note: "" },
    { studentId: "stu-2", studentName: "Bola (Inactive)", status: "absent", note: "Sick" },
  ];
  const activeStudents = [
    { studentId: "stu-1", fullName: "Ada Updated", studentCode: "S1" },
    { studentId: "stu-3", fullName: "Chidi (New)", studentCode: "S3" },
  ];

  const { editableRows, postCompletionStudents } = partitionCompletedSessionRows(
    existingEntries,
    activeStudents
  );
  assert.equal(editableRows.length, 2);
  assert.equal(editableRows[0].studentId, "stu-1");
  assert.equal(editableRows[0].studentName, "Ada Updated");
  assert.equal(editableRows[1].studentId, "stu-2"); // deactivated student preserved
  assert.equal(postCompletionStudents.length, 1);
  assert.equal(postCompletionStudents[0].studentId, "stu-3");
});

test("reconcilePendingEditChanges preserves exact accounting and rejects missing/duplicate students", () => {
  const serverEntries = [
    { studentId: "stu-1", studentName: "Student 1", status: "late", note: "" },
    { studentId: "stu-2", studentName: "Student 2", status: "present", note: "" },
  ];
  const pendingById = {
    "stu-1": { studentId: "stu-1", studentName: "Student 1", status: "late", note: "   " }, // already matches
    "stu-2": { studentId: "stu-2", studentName: "Student 2", status: "absent", note: "Away" },
  };
  const reconciled = reconcilePendingEditChanges(serverEntries, pendingById);
  assert.deepEqual(reconciled.matchedIds, ["stu-1"]);
  assert.deepEqual(Object.keys(reconciled.nextPendingById), ["stu-2"]);

  assert.throws(
    () =>
      reconcilePendingEditChanges(serverEntries, {
        "stu-9": { studentId: "stu-9", studentName: "New", status: "present", note: "" },
      }),
    (err) => err?.code === "permission-denied"
  );
});

test("isValidRecoverySnapshot enforces session matching, disjoint sets, and batch ID constraints", () => {
  const opId = makeOpId();
  const batchId = makeBatchId(opId, 1, 0);
  const valid = {
    opId,
    attempt: 1,
    sessionId: "cls1_2026-05-15",
    classId: "cls1",
    dateKey: "2026-05-15",
    baseRevision: 2,
    initialWarningActive: false,
    clearFlagOnComplete: true,
    originalTargetIds: new Set(["stu-1", "stu-2"]),
    confirmedIds: new Set(["stu-1"]),
    alreadyMatchedOnReconcileIds: new Set(),
    pendingById: {
      "stu-2": { studentId: "stu-2", studentName: "S2", status: "late", note: "" },
    },
    pendingMetadata: { className: "JSS 2A", notes: "", hasMetadataChange: false },
    inFlightBatch: {
      kind: "entry_batch",
      batchId,
      expectedRevision: 3,
      expectedWarningActive: false,
      studentIds: ["stu-2"],
      changes: [],
      isFinal: true,
      appliesMetadata: false,
      clearsEditFlag: true,
    },
    lastErrorCode: "unavailable",
    capturedAt: Date.now(),
  };

  assert.equal(isValidRecoverySnapshot(valid, "cls1_2026-05-15"), true);
  assert.equal(isValidRecoverySnapshot(valid, "other_2026-05-15"), false);
  assert.deepEqual(deriveRecoveryCounts(valid), {
    savedChanges: 1,
    remainingChanges: 1,
    totalChanges: 2,
  });

  const overlap = cloneRecoverySnapshot(valid);
  overlap.confirmedIds.add("stu-2"); // overlaps pendingById
  assert.equal(isValidRecoverySnapshot(overlap), false);

  const badBatch = cloneRecoverySnapshot(valid);
  badBatch.inFlightBatch.batchId = "too_short";
  assert.equal(isValidRecoverySnapshot(badBatch), false);

  // clear_only snapshot with empty target/confirmed sets is valid
  const clearOnly = cloneRecoverySnapshot(valid);
  clearOnly.originalTargetIds = new Set();
  clearOnly.confirmedIds = new Set();
  clearOnly.pendingById = {};
  clearOnly.inFlightBatch.kind = "clear_only";
  assert.equal(isValidRecoverySnapshot(clearOnly), true);
});

test("clean multi-batch edit with lost ACK on intermediate batch keeps initialWarningActive=false and finishes without duplicates", async () => {
  const mock = createMockBackend({ entryCount: 8, editInProgress: false, revision: 2 });
  const nextEntries = mock.getEntries().map((e, i) => ({
    ...e,
    status: i < 6 ? "absent" : "present",
  }));

  // Simulate Batch 0 committing on the server then dropping the ACK!
  mock.hooks.onBatchCommit = (payload, apply) => {
    if (mock.batchCommits.length === 0) {
      apply();
      throw Object.assign(new Error("Network dropped after commit"), { code: "unavailable" });
    }
  };

  let capturedError;
  try {
    await runEditCompletedAttendance(
      { teacherId: "teacher-1", session: mock.getSession(), nextEntries, className: "JSS 2A", notes: "Updated" },
      mock.deps
    );
  } catch (err) {
    capturedError = err;
  }

  assert.ok(capturedError?.recovery);
  assert.equal(capturedError.recovery.initialWarningActive, false);
  assert.equal(capturedError.recovery.inFlightBatch.expectedWarningActive, false);
  assert.equal(mock.getSession().editInProgress, true); // set by Batch 0
  assert.equal(mock.batchCommits.length, 1);

  // Option B continuation resolves Batch 0 via Case A and executes ONLY Batch 1 (2 students)
  const result = await runContinueInterruptedEdit(
    { teacherId: "teacher-1", recovery: capturedError.recovery },
    mock.deps
  );

  assert.equal(result.completionStatus, COMPLETION_STATUS.RECOVERY_COMPLETED);
  assert.equal(result.operationCompleted, true);
  assert.equal(result.attendanceRecoveryCompleted, true);
  assert.equal(result.interruptedEditResolved, true);
  assert.equal(result.warningPreserved, false);
  assert.equal(result.acceptedSavedOnly, false);
  assert.equal(result.savedChanges, 6);
  assert.equal(result.remainingChanges, 0);
  assert.equal(result.totalChanges, 6);
  assert.equal(mock.getSession().editInProgress, undefined);
  assert.equal(mock.getSession().notes, "Updated");
  assert.equal(mock.batchCommits.length, 2);
  assert.deepEqual(mock.batchCommits[1].studentIds, ["stu-5", "stu-6"]);
});

test("clean multi-batch edit with lost ACK on final batch resolves via Case A with zero extra writes", async () => {
  const mock = createMockBackend({ entryCount: 8, editInProgress: false, revision: 2 });
  const nextEntries = mock.getEntries().map((e, i) => ({
    ...e,
    status: i < 6 ? "late" : "present",
  }));

  mock.hooks.onBatchCommit = (payload, apply) => {
    if (mock.batchCommits.length === 1) {
      apply();
      throw Object.assign(new Error("Lost final ACK"), { code: "unavailable" });
    }
  };

  let capturedError;
  try {
    await runEditCompletedAttendance(
      { teacherId: "teacher-1", session: mock.getSession(), nextEntries, className: "JSS 2A", notes: "Done" },
      mock.deps
    );
  } catch (err) {
    capturedError = err;
  }

  assert.ok(capturedError?.recovery);
  const result = await runContinueInterruptedEdit(
    { teacherId: "teacher-1", recovery: capturedError.recovery },
    mock.deps
  );
  assert.equal(result.completionStatus, COMPLETION_STATUS.RECOVERY_COMPLETED);
  assert.equal(result.zeroExtraWrites, true);
  assert.equal(result.savedChanges, 6);
  assert.equal(result.remainingChanges, 0);
  assert.equal(mock.batchCommits.length, 2);
});

test("clean multi-batch edit with genuine Batch 0 failure (Case C) retries cleanly", async () => {
  const mock = createMockBackend({ entryCount: 8, editInProgress: false, revision: 2 });
  const nextEntries = mock.getEntries().map((e, i) => ({
    ...e,
    status: i < 6 ? "absent" : "present",
  }));

  mock.hooks.onBatchCommit = () => {
    if (mock.batchCommits.length === 0) {
      throw Object.assign(new Error("Offline"), { code: "unavailable" });
    }
  };

  let capturedError;
  try {
    await runEditCompletedAttendance(
      { teacherId: "teacher-1", session: mock.getSession(), nextEntries, className: "JSS 2A" },
      mock.deps
    );
  } catch (err) {
    capturedError = err;
  }

  mock.hooks.onBatchCommit = null;
  const result = await runContinueInterruptedEdit(
    { teacherId: "teacher-1", recovery: capturedError.recovery },
    mock.deps
  );
  assert.equal(result.completionStatus, COMPLETION_STATUS.RECOVERY_COMPLETED);
  assert.equal(mock.getSession().editInProgress, undefined);
  assert.equal(mock.batchCommits.length, 2);
});

test("operation starting with editInProgress=true preserves warning on entry edit and metadata-only edit (including lost ACK)", async () => {
  // Entry batch on interrupted session
  const mock1 = createMockBackend({ entryCount: 6, editInProgress: true, revision: 3 });
  const next1 = mock1.getEntries().map((e, i) => (i === 0 ? { ...e, status: "late" } : e));
  mock1.hooks.onBatchCommit = (payload, apply) => {
    apply();
    throw Object.assign(new Error("Lost ACK"), { code: "unavailable" });
  };
  let err1;
  try {
    await runEditCompletedAttendance(
      { teacherId: "teacher-1", session: mock1.getSession(), nextEntries: next1, className: "JSS 2A" },
      mock1.deps
    );
  } catch (e) {
    err1 = e;
  }
  assert.equal(err1.recovery.initialWarningActive, true);
  assert.equal(err1.recovery.inFlightBatch.expectedWarningActive, true);

  const res1 = await runContinueInterruptedEdit(
    { teacherId: "teacher-1", recovery: err1.recovery },
    mock1.deps
  );
  assert.equal(res1.completionStatus, COMPLETION_STATUS.OPERATION_COMPLETED_WARNING_ACTIVE);
  assert.equal(res1.operationCompleted, true);
  assert.equal(res1.attendanceRecoveryCompleted, false);
  assert.equal(res1.interruptedEditResolved, false);
  assert.equal(res1.warningPreserved, true);
  assert.equal(res1.zeroExtraWrites, true);
  assert.equal(mock1.getSession().editInProgress, true);

  // Metadata-only edit on interrupted session
  const mock2 = createMockBackend({ entryCount: 4, editInProgress: true, revision: 3, notes: "Old" });
  const res2 = await runEditCompletedAttendance(
    {
      teacherId: "teacher-1",
      session: mock2.getSession(),
      nextEntries: mock2.getEntries(),
      className: "JSS 2A",
      notes: "New note",
    },
    mock2.deps
  );
  assert.equal(res2.completionStatus, COMPLETION_STATUS.OPERATION_COMPLETED_WARNING_ACTIVE);
  assert.equal(res2.warningPreserved, true);
  assert.equal(mock2.getSession().editInProgress, true);
  assert.equal(mock2.getSession().notes, "New note");
});

test("zero_batch_finalize clears editInProgress when all remaining entries already match server", async () => {
  const mock = createMockBackend({ entryCount: 6, editInProgress: false, revision: 2 });
  const nextEntries = mock.getEntries().map((e, i) => ({
    ...e,
    status: i < 5 ? "absent" : "present",
  }));

  mock.hooks.onBatchCommit = (payload, apply) => {
    if (mock.batchCommits.length === 0) {
      apply();
      throw Object.assign(new Error("Lost ACK"), { code: "unavailable" });
    }
  };
  let err;
  try {
    await runEditCompletedAttendance(
      { teacherId: "teacher-1", session: mock.getSession(), nextEntries, className: "JSS 2A" },
      mock.deps
    );
  } catch (e) {
    err = e;
  }

  // Match stu-5 in-place without changing revision to simulate reconcile returning 0 remaining changes
  mock.mutateAsOtherDevice((s, entries) => {
    entries.set("stu-5", { ...entries.get("stu-5"), status: "absent" });
    return s;
  });

  const result = await runContinueInterruptedEdit(
    { teacherId: "teacher-1", recovery: err.recovery },
    mock.deps
  );
  assert.equal(result.kind, "zero_batch_finalize");
  assert.equal(result.completionStatus, COMPLETION_STATUS.RECOVERY_COMPLETED);
  assert.equal(result.savedChanges, 5);
  assert.equal(result.remainingChanges, 0);
  assert.equal(mock.getSession().editInProgress, undefined);
});

test("Option A clear_only writes strictly 4 fields, preserves notes/className, reports exact abandonment flags, and handles lost ACK", async () => {
  const mock = createMockBackend({
    entryCount: 4,
    editInProgress: true,
    revision: 5,
    notes: "Keep this exact note",
    className: "Keep This Class",
  });

  mock.hooks.onTxCommit = (params, applyTx) => {
    applyTx();
    throw Object.assign(new Error("Lost clear_only ACK"), { code: "unavailable" });
  };

  let err;
  try {
    await runClearInterruptedEditFlag(
      { teacherId: "teacher-1", session: mock.getSession(), expectedRevision: 5 },
      mock.deps
    );
  } catch (e) {
    err = e;
  }

  assert.equal(mock.txCommits.length, 1);
  assert.deepEqual(mock.txCommits[0].writtenFields.sort(), [
    "editInProgress",
    "lastBatchId",
    "revision",
    "updatedAt",
  ]);
  assert.equal(mock.getSession().notes, "Keep this exact note");
  assert.equal(mock.getSession().className, "Keep This Class");
  assert.equal(mock.getSession().editInProgress, undefined);

  const resolved = await runContinueInterruptedEdit(
    { teacherId: "teacher-1", recovery: err.recovery },
    mock.deps
  );
  assert.equal(resolved.completionStatus, COMPLETION_STATUS.INTERRUPTED_CLEARED_ACCEPTED);
  assert.equal(resolved.operationCompleted, true);
  assert.equal(resolved.attendanceRecoveryCompleted, false);
  assert.equal(resolved.interruptedEditResolved, true);
  assert.equal(resolved.warningPreserved, false);
  assert.equal(resolved.acceptedSavedOnly, true);
  assert.equal(resolved.savedChanges, 0);
  assert.equal(resolved.remainingChanges, 0);
  assert.equal(resolved.totalChanges, 0);
  assert.equal(resolved.zeroExtraWrites, true);

  // Calling Option A when editInProgress is not active -> clear-not-needed
  await assert.rejects(
    () =>
      runClearInterruptedEditFlag(
        { teacherId: "teacher-1", session: mock.getSession(), expectedRevision: 6 },
        mock.deps
      ),
    (e) => e.code === "edutrack/clear-not-needed"
  );
});

test("two-device conflicts (identical values with different lastBatchId, R+2, permission-denied reclassification) are detected", async () => {
  const mock = createMockBackend({ entryCount: 6, editInProgress: false, revision: 2 });
  const nextEntries = mock.getEntries().map((e, i) => ({
    ...e,
    status: i < 5 ? "absent" : "present",
  }));

  mock.hooks.onBatchCommit = () => {
    // Another device commits rev 3 with a DIFFERENT lastBatchId even with identical entries
    mock.mutateAsOtherDevice((s, entries) => {
      for (let i = 1; i <= 4; i += 1) {
        entries.set(`stu-${i}`, { ...entries.get(`stu-${i}`), status: "absent" });
      }
      return { ...s, revision: 3, lastBatchId: "otherdev-a001-b000-11223344", editInProgress: true };
    });
    throw Object.assign(new Error("Denied"), { code: "permission-denied" });
  };

  // permission-denied diagnostic read detects revision mismatch -> reclassified to session-conflict
  await assert.rejects(
    () =>
      runEditCompletedAttendance(
        { teacherId: "teacher-1", session: mock.getSession(), nextEntries, className: "JSS 2A" },
        mock.deps
      ),
    (e) => e.code === "edutrack/session-conflict"
  );

  // Case B conflict when recovery snapshot has different lastBatchId at expectedRevision
  const mock2 = createMockBackend({ entryCount: 6, editInProgress: false, revision: 2 });
  mock2.hooks.onBatchCommit = () => {
    throw Object.assign(new Error("Lost ACK"), { code: "unavailable" });
  };
  let err2;
  try {
    await runEditCompletedAttendance(
      { teacherId: "teacher-1", session: mock2.getSession(), nextEntries, className: "JSS 2A" },
      mock2.deps
    );
  } catch (e) {
    err2 = e;
  }
  mock2.mutateAsOtherDevice((s) => ({
    ...s,
    revision: 3,
    lastBatchId: "otherdev-a001-b000-deadbeef",
    editInProgress: true,
  }));
  await assert.rejects(
    () => runContinueInterruptedEdit({ teacherId: "teacher-1", recovery: err2.recovery }, mock2.deps),
    (e) => e.code === "edutrack/session-conflict"
  );
});

test("attempt limit (999) and offline read during continuation preserve safety", async () => {
  const mock = createMockBackend({ entryCount: 4, editInProgress: false, revision: 2 });
  const nextEntries = mock.getEntries().map((e, i) => (i === 0 ? { ...e, status: "late" } : e));
  mock.hooks.onBatchCommit = () => {
    throw Object.assign(new Error("Offline"), { code: "unavailable" });
  };
  let err;
  try {
    await runEditCompletedAttendance(
      { teacherId: "teacher-1", session: mock.getSession(), nextEntries, className: "JSS 2A" },
      mock.deps
    );
  } catch (e) {
    err = e;
  }

  // Offline server read during continueInterruptedEdit preserves original attempt and inFlightBatch
  mock.hooks.onRead = () => {
    throw Object.assign(new Error("Still offline"), { code: "unavailable" });
  };
  let offlineErr;
  try {
    await runContinueInterruptedEdit({ teacherId: "teacher-1", recovery: err.recovery }, mock.deps);
  } catch (e) {
    offlineErr = e;
  }
  assert.equal(offlineErr.recovery.attempt, 1);
  assert.ok(offlineErr.recovery.inFlightBatch);

  // Attempt 999 throws recovery-unavailable
  const capped = cloneRecoverySnapshot(err.recovery);
  capped.attempt = 999;
  await assert.rejects(
    () => runContinueInterruptedEdit({ teacherId: "teacher-1", recovery: capped }, mock.deps),
    (e) => e.code === "edutrack/recovery-unavailable"
  );
});

test("makeBatchId rejects non-integer attempt and step values", () => {
  const opId = makeOpId();
  assert.throws(() => makeBatchId(opId, 1.5, 0), (e) => e.code === "edutrack/recovery-unavailable");
  assert.throws(() => makeBatchId(opId, NaN, 0), (e) => e.code === "edutrack/recovery-unavailable");
  assert.throws(() => makeBatchId(opId, Infinity, 0), (e) => e.code === "edutrack/recovery-unavailable");
  assert.throws(() => makeBatchId(opId, "1.2", 0), (e) => e.code === "edutrack/recovery-unavailable");
  assert.throws(() => makeBatchId(opId, 1, 0.5), (e) => e.code === "edutrack/recovery-unavailable");
  assert.throws(() => makeBatchId(opId, 1, NaN), (e) => e.code === "edutrack/recovery-unavailable");
  assert.throws(() => makeBatchId(opId, 1, Infinity), (e) => e.code === "edutrack/recovery-unavailable");
});

test("Option A clear_only Case C preserves clear_only intent across retries, leaves entries untouched, and returns interrupted_cleared_accepted", async () => {
  const mock = createMockBackend({
    entryCount: 4,
    editInProgress: true,
    revision: 5,
    notes: "Original note",
    className: "Original Class",
  });
  const entriesBefore = mock.getEntries();

  // Fail BEFORE committing twice (Case C on attempt 1 and attempt 2), then succeed on attempt 3
  let txAttempts = 0;
  mock.hooks.onTxCommit = () => {
    txAttempts += 1;
    if (txAttempts <= 2) {
      throw Object.assign(new Error("Offline before commit"), { code: "unavailable" });
    }
  };

  let err1;
  try {
    await runClearInterruptedEditFlag(
      { teacherId: "teacher-1", session: mock.getSession(), expectedRevision: 5 },
      mock.deps
    );
  } catch (e) {
    err1 = e;
  }

  assert.equal(mock.txCommits.length, 0);
  assert.equal(mock.batchCommits.length, 0);
  assert.equal(err1.recovery.operationKind, "clear_only");
  assert.equal(err1.recovery.acceptedSavedOnly, true);
  assert.equal(err1.recovery.initialWarningActive, true);
  assert.equal(err1.recovery.inFlightBatch.kind, "clear_only");
  assert.match(err1.recovery.inFlightBatch.batchId, /-a001-clro-[0-9a-f]{8}$/);
  assert.equal(isValidRecoverySnapshot(err1.recovery, mock.getSession().sessionId), true);

  let err2;
  try {
    await runContinueInterruptedEdit(
      { teacherId: "teacher-1", recovery: err1.recovery },
      mock.deps
    );
  } catch (e) {
    err2 = e;
  }

  assert.equal(mock.txCommits.length, 0);
  assert.equal(err2.recovery.opId, err1.recovery.opId);
  assert.equal(err2.recovery.attempt, 2);
  assert.equal(err2.recovery.operationKind, "clear_only");
  assert.equal(err2.recovery.acceptedSavedOnly, true);
  assert.equal(err2.recovery.inFlightBatch.kind, "clear_only");
  assert.notEqual(err2.recovery.inFlightBatch.batchId, err1.recovery.inFlightBatch.batchId);
  assert.match(err2.recovery.inFlightBatch.batchId, /-a002-clro-[0-9a-f]{8}$/);

  const resolved = await runContinueInterruptedEdit(
    { teacherId: "teacher-1", recovery: err2.recovery },
    mock.deps
  );

  assert.equal(resolved.completionStatus, COMPLETION_STATUS.INTERRUPTED_CLEARED_ACCEPTED);
  assert.equal(resolved.operationCompleted, true);
  assert.equal(resolved.attendanceRecoveryCompleted, false);
  assert.equal(resolved.interruptedEditResolved, true);
  assert.equal(resolved.warningPreserved, false);
  assert.equal(resolved.acceptedSavedOnly, true);
  assert.equal(resolved.savedChanges, 0);
  assert.equal(resolved.remainingChanges, 0);
  assert.equal(resolved.totalChanges, 0);
  assert.equal(resolved.kind, "clear_only");
  assert.equal(resolved.zeroExtraWrites, false);
  assert.equal(mock.txCommits.length, 1);
  assert.match(mock.txCommits[0].params.batchId, /-a003-clro-[0-9a-f]{8}$/);
  assert.ok(mock.txCommits[0].params.batchId.startsWith(`${err1.recovery.opId}-`));
  assert.deepEqual(mock.txCommits[0].writtenFields.sort(), [
    "editInProgress",
    "lastBatchId",
    "revision",
    "updatedAt",
  ]);
  assert.equal(mock.batchCommits.length, 0);
  assert.deepEqual(mock.getEntries(), entriesBefore);
  assert.equal(mock.getSession().notes, "Original note");
  assert.equal(mock.getSession().className, "Original Class");
  assert.equal(mock.getSession().editInProgress, undefined);
  assert.equal(mock.getSession().revision, 6);

  // Case C where another device cleared editInProgress in-place at same revision -> conflict
  const mockConflict = createMockBackend({ entryCount: 4, editInProgress: true, revision: 5 });
  mockConflict.hooks.onTxCommit = () => {
    throw Object.assign(new Error("Offline"), { code: "unavailable" });
  };
  let errConflict;
  try {
    await runClearInterruptedEditFlag(
      { teacherId: "teacher-1", session: mockConflict.getSession(), expectedRevision: 5 },
      mockConflict.deps
    );
  } catch (e) {
    errConflict = e;
  }
  mockConflict.mutateAsOtherDevice((s) => {
    const next = { ...s };
    delete next.editInProgress;
    return next;
  });
  await assert.rejects(
    () =>
      runContinueInterruptedEdit(
        { teacherId: "teacher-1", recovery: errConflict.recovery },
        mockConflict.deps
      ),
    (e) => e.code === "edutrack/session-conflict"
  );
  assert.equal(mockConflict.txCommits.length, 0);
});

test("Option A clear_only leaves all attendance entry documents completely unchanged", async () => {
  const mock = createMockBackend({
    entryCount: 5,
    editInProgress: true,
    revision: 4,
    notes: "Unchanged note",
    className: "JSS 3B",
  });
  mock.mutateAsOtherDevice((s, entries) => {
    entries.set("stu-2", { studentId: "stu-2", studentName: "Student 2", status: "late", note: "Bus delay" });
    entries.set("stu-4", { studentId: "stu-4", studentName: "Student 4", status: "absent", note: "Excused" });
    return { ...s, presentCount: 3, lateCount: 1, absentCount: 1, totalStudents: 5 };
  });
  const entriesBefore = mock.getEntries();

  const resolved = await runClearInterruptedEditFlag(
    { teacherId: "teacher-1", session: mock.getSession(), expectedRevision: 4 },
    mock.deps
  );

  assert.equal(resolved.completionStatus, COMPLETION_STATUS.INTERRUPTED_CLEARED_ACCEPTED);
  assert.equal(resolved.acceptedSavedOnly, true);
  assert.equal(resolved.attendanceRecoveryCompleted, false);
  assert.equal(mock.batchCommits.length, 0);
  assert.equal(mock.txCommits.length, 1);
  assert.deepEqual(mock.getEntries(), entriesBefore);
  assert.equal(mock.getSession().presentCount, 3);
  assert.equal(mock.getSession().lateCount, 1);
  assert.equal(mock.getSession().absentCount, 1);
  assert.equal(mock.getSession().notes, "Unchanged note");
  assert.equal(mock.getSession().className, "JSS 3B");
});

test("metadata_only lost ACK resolves via Case A with zero extra writes on both clean and interrupted sessions", async () => {
  // Clean session
  const mockClean = createMockBackend({ entryCount: 4, editInProgress: false, revision: 2, notes: "Old" });
  mockClean.hooks.onTxCommit = (params, applyTx) => {
    applyTx();
    throw Object.assign(new Error("Lost metadata ACK"), { code: "unavailable" });
  };
  let errClean;
  try {
    await runEditCompletedAttendance(
      {
        teacherId: "teacher-1",
        session: mockClean.getSession(),
        nextEntries: mockClean.getEntries(),
        className: "JSS 2A",
        notes: "Updated note",
      },
      mockClean.deps
    );
  } catch (e) {
    errClean = e;
  }
  assert.equal(mockClean.txCommits.length, 1);
  assert.equal(errClean.recovery.operationKind, "metadata_only");
  assert.equal(errClean.recovery.inFlightBatch.kind, "metadata_only");
  assert.equal(isValidRecoverySnapshot(errClean.recovery, mockClean.getSession().sessionId), true);

  const resClean = await runContinueInterruptedEdit(
    { teacherId: "teacher-1", recovery: errClean.recovery },
    mockClean.deps
  );
  assert.equal(resClean.completionStatus, COMPLETION_STATUS.METADATA_SAVED);
  assert.equal(resClean.operationCompleted, true);
  assert.equal(resClean.attendanceRecoveryCompleted, true);
  assert.equal(resClean.interruptedEditResolved, true);
  assert.equal(resClean.warningPreserved, false);
  assert.equal(resClean.zeroExtraWrites, true);
  assert.equal(mockClean.txCommits.length, 1);
  assert.equal(mockClean.getSession().notes, "Updated note");

  // Interrupted session preserves warning
  const mockWarn = createMockBackend({ entryCount: 4, editInProgress: true, revision: 3, notes: "Old" });
  mockWarn.hooks.onTxCommit = (params, applyTx) => {
    applyTx();
    throw Object.assign(new Error("Lost metadata ACK"), { code: "unavailable" });
  };
  let errWarn;
  try {
    await runEditCompletedAttendance(
      {
        teacherId: "teacher-1",
        session: mockWarn.getSession(),
        nextEntries: mockWarn.getEntries(),
        className: "JSS 2A",
        notes: "Updated warn note",
      },
      mockWarn.deps
    );
  } catch (e) {
    errWarn = e;
  }
  const resWarn = await runContinueInterruptedEdit(
    { teacherId: "teacher-1", recovery: errWarn.recovery },
    mockWarn.deps
  );
  assert.equal(resWarn.completionStatus, COMPLETION_STATUS.OPERATION_COMPLETED_WARNING_ACTIVE);
  assert.equal(resWarn.operationCompleted, true);
  assert.equal(resWarn.attendanceRecoveryCompleted, false);
  assert.equal(resWarn.interruptedEditResolved, false);
  assert.equal(resWarn.warningPreserved, true);
  assert.equal(resWarn.zeroExtraWrites, true);
  assert.equal(mockWarn.txCommits.length, 1);
  assert.equal(mockWarn.getSession().editInProgress, true);
  assert.equal(mockWarn.getSession().notes, "Updated warn note");
});

test("zero_batch_finalize lost ACK resolves via Case A with zero extra writes", async () => {
  const mock = createMockBackend({ entryCount: 6, editInProgress: false, revision: 2 });
  const nextEntries = mock.getEntries().map((e, i) => ({
    ...e,
    status: i < 5 ? "absent" : "present",
  }));

  mock.hooks.onBatchCommit = (payload, apply) => {
    apply();
    throw Object.assign(new Error("Lost batch 0 ACK"), { code: "unavailable" });
  };
  let errBatch;
  try {
    await runEditCompletedAttendance(
      { teacherId: "teacher-1", session: mock.getSession(), nextEntries, className: "JSS 2A" },
      mock.deps
    );
  } catch (e) {
    errBatch = e;
  }

  // Match remaining stu-5 in-place so continuation runs zero_batch_finalize
  mock.mutateAsOtherDevice((s, entries) => {
    entries.set("stu-5", { ...entries.get("stu-5"), status: "absent" });
    return s;
  });
  // Commit zero_batch_finalize tx then lose ACK
  mock.hooks.onTxCommit = (params, applyTx) => {
    applyTx();
    throw Object.assign(new Error("Lost zfin ACK"), { code: "unavailable" });
  };

  let errZfin;
  try {
    await runContinueInterruptedEdit(
      { teacherId: "teacher-1", recovery: errBatch.recovery },
      mock.deps
    );
  } catch (e) {
    errZfin = e;
  }

  assert.equal(mock.txCommits.length, 1);
  assert.equal(errZfin.recovery.inFlightBatch.kind, "zero_batch_finalize");
  assert.match(errZfin.recovery.inFlightBatch.batchId, /-a002-zfin-[0-9a-f]{8}$/);
  assert.equal(mock.getSession().editInProgress, undefined);

  const resolved = await runContinueInterruptedEdit(
    { teacherId: "teacher-1", recovery: errZfin.recovery },
    mock.deps
  );
  assert.equal(resolved.kind, "zero_batch_finalize");
  assert.equal(resolved.completionStatus, COMPLETION_STATUS.RECOVERY_COMPLETED);
  assert.equal(resolved.operationCompleted, true);
  assert.equal(resolved.attendanceRecoveryCompleted, true);
  assert.equal(resolved.interruptedEditResolved, true);
  assert.equal(resolved.zeroExtraWrites, true);
  assert.equal(resolved.savedChanges, 5);
  assert.equal(resolved.remainingChanges, 0);
  assert.equal(mock.txCommits.length, 1);
});

test("zero_batch_finalize two-device conflict stops safely without extra writes", async () => {
  const mock = createMockBackend({ entryCount: 6, editInProgress: false, revision: 2 });
  const nextEntries = mock.getEntries().map((e, i) => ({
    ...e,
    status: i < 5 ? "absent" : "present",
  }));

  mock.hooks.onBatchCommit = (payload, apply) => {
    apply();
    throw Object.assign(new Error("Lost batch 0 ACK"), { code: "unavailable" });
  };
  let errBatch;
  try {
    await runEditCompletedAttendance(
      { teacherId: "teacher-1", session: mock.getSession(), nextEntries, className: "JSS 2A" },
      mock.deps
    );
  } catch (e) {
    errBatch = e;
  }

  mock.mutateAsOtherDevice((s, entries) => {
    entries.set("stu-5", { ...entries.get("stu-5"), status: "absent" });
    return s;
  });
  mock.hooks.onTxCommit = () => {
    throw Object.assign(new Error("Offline during zfin"), { code: "unavailable" });
  };

  let errZfin;
  try {
    await runContinueInterruptedEdit(
      { teacherId: "teacher-1", recovery: errBatch.recovery },
      mock.deps
    );
  } catch (e) {
    errZfin = e;
  }

  // Another device commits rev 4 with a different lastBatchId and clears editInProgress
  mock.mutateAsOtherDevice((s) => {
    const next = {
      ...s,
      revision: 4,
      lastBatchId: "0123456789abcdef-a001-zfin-deadbeef",
    };
    delete next.editInProgress;
    return next;
  });

  await assert.rejects(
    () =>
      runContinueInterruptedEdit(
        { teacherId: "teacher-1", recovery: errZfin.recovery },
        mock.deps
      ),
    (e) => e.code === "edutrack/session-conflict"
  );
  assert.equal(mock.txCommits.length, 0);
});

test("R+2 conflict from another device stops recovery safely with no overwrite", async () => {
  const mock = createMockBackend({ entryCount: 6, editInProgress: false, revision: 2 });
  const nextEntries = mock.getEntries().map((e, i) => ({
    ...e,
    status: i < 5 ? "absent" : "present",
  }));

  mock.hooks.onBatchCommit = () => {
    throw Object.assign(new Error("Network error"), { code: "unavailable" });
  };
  let err;
  try {
    await runEditCompletedAttendance(
      { teacherId: "teacher-1", session: mock.getSession(), nextEntries, className: "JSS 2A" },
      mock.deps
    );
  } catch (e) {
    err = e;
  }

  // Another device advances revision from 2 -> 4 (R+2, beyond expectedRevision 3)
  mock.mutateAsOtherDevice((s) => ({
    ...s,
    revision: 4,
    lastBatchId: "fedcba9876543210-a002-b000-cafebabe",
    editInProgress: true,
  }));
  const sessionBefore = mock.getSession();
  const entriesBefore = mock.getEntries();

  await assert.rejects(
    () =>
      runContinueInterruptedEdit(
        { teacherId: "teacher-1", recovery: err.recovery },
        mock.deps
      ),
    (e) => e.code === "edutrack/session-conflict"
  );
  assert.equal(mock.batchCommits.length, 0);
  assert.deepEqual(mock.getSession(), sessionBefore);
  assert.deepEqual(mock.getEntries(), entriesBefore);
});

test("permission-denied diagnostic read confirming Case A preserves recovery and completes with zero duplicate writes", async () => {
  const mock = createMockBackend({ entryCount: 4, editInProgress: false, revision: 2 });
  const nextEntries = mock.getEntries().map((e, i) => (i === 0 ? { ...e, status: "late" } : e));

  // Batch commits on the server, then client receives permission-denied
  mock.hooks.onBatchCommit = (payload, apply) => {
    apply();
    throw Object.assign(new Error("Permission error after commit"), { code: "permission-denied" });
  };

  let err;
  try {
    await runEditCompletedAttendance(
      { teacherId: "teacher-1", session: mock.getSession(), nextEntries, className: "JSS 2A" },
      mock.deps
    );
  } catch (e) {
    err = e;
  }

  assert.equal(err.code, "permission-denied");
  assert.ok(err.recovery);
  assert.equal(mock.batchCommits.length, 1);
  assert.equal(mock.getSession().revision, 3);
  assert.equal(mock.getSession().lastBatchId, err.recovery.inFlightBatch.batchId);

  const resolved = await runContinueInterruptedEdit(
    { teacherId: "teacher-1", recovery: err.recovery },
    mock.deps
  );
  assert.equal(resolved.completionStatus, COMPLETION_STATUS.EDIT_COMPLETED);
  assert.equal(resolved.operationCompleted, true);
  assert.equal(resolved.attendanceRecoveryCompleted, true);
  assert.equal(resolved.zeroExtraWrites, true);
  assert.equal(resolved.savedChanges, 1);
  assert.equal(resolved.remainingChanges, 0);
  assert.equal(mock.batchCommits.length, 1);
});

test("duplicate studentId is rejected inside recovery reconciliation and continuation", async () => {
  const serverEntries = [
    { studentId: "stu-1", studentName: "Student 1", status: "present", note: "" },
    { studentId: "stu-2", studentName: "Student 2", status: "present", note: "" },
  ];
  const dupPending = {
    "stu-1": { studentId: "stu-1", studentName: "Student 1", status: "late", note: "" },
    "stu-1-dup": { studentId: "stu-1", studentName: "Student 1", status: "absent", note: "" },
  };

  assert.throws(
    () => reconcilePendingEditChanges(serverEntries, dupPending),
    (e) => e.code === "edutrack/duplicate-student-entry" && e.duplicateStudentId === "stu-1"
  );

  // Also test rejection via runContinueInterruptedEdit with structurally valid keys matching entry.studentId?
  // Note: isValidRecoverySnapshot rejects mismatched keys, so verify direct reconcilePendingEditChanges
  // AND whitespace-variant key mismatch rejection in isValidRecoverySnapshot.
  const opId = makeOpId();
  const badDupSnapshot = {
    opId,
    attempt: 1,
    operationKind: "edit",
    acceptedSavedOnly: false,
    sessionId: "cls1_2026-05-15",
    classId: "cls1",
    dateKey: "2026-05-15",
    baseRevision: 2,
    initialWarningActive: false,
    clearFlagOnComplete: true,
    originalTargetIds: new Set(["stu-1", "stu-1-dup"]),
    confirmedIds: new Set(),
    alreadyMatchedOnReconcileIds: new Set(),
    pendingById: dupPending,
    pendingMetadata: { className: "JSS 2A", notes: "", hasMetadataChange: false },
    inFlightBatch: null,
    lastErrorCode: "unavailable",
    capturedAt: Date.now(),
  };
  assert.equal(isValidRecoverySnapshot(badDupSnapshot, "cls1_2026-05-15"), false);

  const mock = createMockBackend({ entryCount: 2, revision: 2 });
  await assert.rejects(
    () =>
      runContinueInterruptedEdit(
        { teacherId: "teacher-1", recovery: badDupSnapshot },
        mock.deps
      ),
    (e) => e.code === "edutrack/recovery-unavailable"
  );
});

test("isValidRecoverySnapshot strictly rejects malformed fields and resolveRecoverySnapshotUpdate preserves valid snapshots", () => {
  const opId = makeOpId();
  const valid = {
    opId,
    attempt: 1,
    operationKind: "edit",
    acceptedSavedOnly: false,
    sessionId: "cls1_2026-05-15",
    classId: "cls1",
    dateKey: "2026-05-15",
    baseRevision: 2,
    initialWarningActive: false,
    clearFlagOnComplete: true,
    originalTargetIds: new Set(["stu-1", "stu-2"]),
    confirmedIds: new Set(["stu-1"]),
    alreadyMatchedOnReconcileIds: new Set(),
    pendingById: {
      "stu-2": { studentId: "stu-2", studentName: "S2", status: "late", note: "" },
    },
    pendingMetadata: { className: "JSS 2A", notes: "", hasMetadataChange: false },
    inFlightBatch: {
      kind: "entry_batch",
      batchId: makeBatchId(opId, 1, 0),
      expectedRevision: 3,
      expectedWarningActive: false,
      studentIds: ["stu-2"],
      changes: [
        { op: "update", entry: { studentId: "stu-2", studentName: "S2", status: "late", note: "" } },
      ],
      isFinal: true,
      appliesMetadata: false,
      clearsEditFlag: true,
    },
    lastErrorCode: "unavailable",
    capturedAt: Date.now(),
  };

  assert.equal(isValidRecoverySnapshot(valid, "cls1_2026-05-15"), true);

  const expectInvalid = (mutate, sessionId = "cls1_2026-05-15") => {
    const copy = cloneRecoverySnapshot(valid);
    mutate(copy);
    assert.equal(isValidRecoverySnapshot(copy, sessionId), false);
  };

  // Malformed 35-character batch IDs
  expectInvalid((s) => { s.inFlightBatch.batchId = "a".repeat(35); });
  expectInvalid((s) => { s.inFlightBatch.batchId = `${opId}-a000-b000-12345678`; });
  expectInvalid((s) => { s.inFlightBatch.batchId = `${opId}-a001-xxxx-12345678`; });
  expectInvalid((s) => { s.inFlightBatch.batchId = `${makeOpId()}-a001-b000-12345678`; });
  expectInvalid((s) => { s.inFlightBatch.batchId = `${opId}-a002-b000-12345678`; });

  // Wrong expectedRevision
  expectInvalid((s) => { s.inFlightBatch.expectedRevision = 4; });
  expectInvalid((s) => { s.inFlightBatch.expectedRevision = 2; });
  expectInvalid((s) => { s.inFlightBatch.expectedRevision = "3"; });
  expectInvalid((s) => { s.inFlightBatch.expectedRevision = 3.5; });

  // Incorrect boolean types
  expectInvalid((s) => { s.inFlightBatch.isFinal = "true"; });
  expectInvalid((s) => { s.inFlightBatch.appliesMetadata = 0; });
  expectInvalid((s) => { s.inFlightBatch.clearsEditFlag = 1; });
  expectInvalid((s) => { s.inFlightBatch.expectedWarningActive = null; });
  expectInvalid((s) => { s.initialWarningActive = "false"; });
  expectInvalid((s) => { s.clearFlagOnComplete = 1; });
  expectInvalid((s) => { s.acceptedSavedOnly = "false"; });

  // Incorrect array types and element shapes
  expectInvalid((s) => { s.inFlightBatch.studentIds = "stu-2"; });
  expectInvalid((s) => { s.inFlightBatch.studentIds = [""]; });
  expectInvalid((s) => { s.inFlightBatch.changes = {}; });
  expectInvalid((s) => { s.inFlightBatch.changes = [{ op: "delete", entry: valid.pendingById["stu-2"] }]; });

  // Invalid pendingMetadata types
  expectInvalid((s) => { s.pendingMetadata.hasMetadataChange = "false"; });
  expectInvalid((s) => { s.pendingMetadata.className = 123; });
  expectInvalid((s) => { s.pendingMetadata.notes = null; });

  // Other required fields without silent coercion
  expectInvalid((s) => { s.opId = opId.toUpperCase(); });
  expectInvalid((s) => { s.attempt = "1"; });
  expectInvalid((s) => { s.baseRevision = "2"; });
  expectInvalid((s) => { s.dateKey = "15-05-2026"; });
  expectInvalid((s) => { s.classId = ""; });
  expectInvalid((s) => { s.operationKind = "unknown"; });
  expectInvalid((s) => { s.lastErrorCode = 403; });
  expectInvalid((s) => { s.capturedAt = NaN; });

  // Cross-session snapshot
  expectInvalid(() => {}, "other_2026-05-15");

  // Snapshot preservation rules via resolveRecoverySnapshotUpdate()
  const invalidNewer = cloneRecoverySnapshot(valid);
  invalidNewer.inFlightBatch.batchId = "b".repeat(35);

  const preserved = resolveRecoverySnapshotUpdate(valid, { recovery: invalidNewer }, "cls1_2026-05-15");
  assert.equal(preserved.status, "preserved");
  assert.equal(preserved.nextSnapshot, valid);

  const crossSession = cloneRecoverySnapshot(valid);
  crossSession.sessionId = "other_2026-05-15";
  const preservedCross = resolveRecoverySnapshotUpdate(valid, { recovery: crossSession }, "cls1_2026-05-15");
  assert.equal(preservedCross.status, "preserved");
  assert.equal(preservedCross.nextSnapshot, valid);

  const unavailable = resolveRecoverySnapshotUpdate(null, { recovery: invalidNewer }, "cls1_2026-05-15");
  assert.equal(unavailable.status, "unavailable");
  assert.equal(unavailable.nextSnapshot, null);

  const cleared = resolveRecoverySnapshotUpdate(valid, { code: "edutrack/session-conflict" }, "cls1_2026-05-15");
  assert.equal(cleared.status, "cleared");
  assert.equal(cleared.nextSnapshot, null);

  const captured = resolveRecoverySnapshotUpdate(null, { recovery: valid }, "cls1_2026-05-15");
  assert.equal(captured.status, "captured");
  assert.equal(isValidRecoverySnapshot(captured.nextSnapshot, "cls1_2026-05-15"), true);
});

test("metadata_only Case C retry preserves METADATA_SAVED on clean sessions and warning flags on interrupted sessions without duplicate writes", async () => {
  // Clean session: Case C -> Case C -> success returns METADATA_SAVED (not EDIT_COMPLETED)
  const mockClean = createMockBackend({
    entryCount: 4,
    editInProgress: false,
    revision: 2,
    notes: "Original",
    className: "JSS 2A",
  });
  const entriesBeforeClean = mockClean.getEntries();
  let cleanAttempts = 0;
  mockClean.hooks.onTxCommit = () => {
    cleanAttempts += 1;
    if (cleanAttempts <= 2) {
      throw Object.assign(new Error("Offline before commit"), { code: "unavailable" });
    }
  };

  let err1;
  try {
    await runEditCompletedAttendance(
      {
        teacherId: "teacher-1",
        session: mockClean.getSession(),
        nextEntries: mockClean.getEntries(),
        className: "JSS 2A",
        notes: "Updated after Case C",
      },
      mockClean.deps
    );
  } catch (e) {
    err1 = e;
  }
  assert.equal(mockClean.txCommits.length, 0);
  assert.equal(err1.recovery.operationKind, "metadata_only");
  assert.equal(err1.recovery.inFlightBatch.kind, "metadata_only");
  assert.match(err1.recovery.inFlightBatch.batchId, /-a001-meta-[0-9a-f]{8}$/);

  let err2;
  try {
    await runContinueInterruptedEdit(
      { teacherId: "teacher-1", recovery: err1.recovery },
      mockClean.deps
    );
  } catch (e) {
    err2 = e;
  }
  assert.equal(mockClean.txCommits.length, 0);
  assert.equal(err2.recovery.opId, err1.recovery.opId);
  assert.equal(err2.recovery.attempt, 2);
  assert.equal(err2.recovery.operationKind, "metadata_only");
  assert.equal(err2.recovery.inFlightBatch.kind, "metadata_only");
  assert.notEqual(err2.recovery.inFlightBatch.batchId, err1.recovery.inFlightBatch.batchId);
  assert.match(err2.recovery.inFlightBatch.batchId, /-a002-meta-[0-9a-f]{8}$/);

  const resClean = await runContinueInterruptedEdit(
    { teacherId: "teacher-1", recovery: err2.recovery },
    mockClean.deps
  );
  assert.equal(resClean.completionStatus, COMPLETION_STATUS.METADATA_SAVED);
  assert.equal(resClean.kind, "metadata_only");
  assert.equal(resClean.operationCompleted, true);
  assert.equal(resClean.attendanceRecoveryCompleted, true);
  assert.equal(resClean.interruptedEditResolved, true);
  assert.equal(resClean.warningPreserved, false);
  assert.equal(resClean.acceptedSavedOnly, false);
  assert.equal(resClean.zeroExtraWrites, false);
  assert.equal(mockClean.txCommits.length, 1);
  assert.match(mockClean.txCommits[0].params.batchId, /-a003-meta-[0-9a-f]{8}$/);
  assert.ok(mockClean.txCommits[0].params.batchId.startsWith(`${err1.recovery.opId}-`));
  assert.equal(mockClean.batchCommits.length, 0);
  assert.deepEqual(mockClean.getEntries(), entriesBeforeClean);
  assert.equal(mockClean.getSession().presentCount, 4);
  assert.equal(mockClean.getSession().lateCount, 0);
  assert.equal(mockClean.getSession().absentCount, 0);
  assert.equal(mockClean.getSession().totalStudents, 4);
  assert.equal(mockClean.getSession().editInProgress, undefined);
  assert.equal(mockClean.getSession().notes, "Updated after Case C");

  // Interrupted session: Case C -> commit with lost ACK -> Case A resolves with zero duplicate writes
  const mockWarn = createMockBackend({
    entryCount: 4,
    editInProgress: true,
    revision: 3,
    notes: "Old warn",
    className: "JSS 2A",
  });
  const entriesBeforeWarn = mockWarn.getEntries();
  let warnAttempts = 0;
  mockWarn.hooks.onTxCommit = (params, applyTx) => {
    warnAttempts += 1;
    if (warnAttempts === 1) {
      throw Object.assign(new Error("Offline before commit"), { code: "unavailable" });
    }
    if (warnAttempts === 2) {
      applyTx();
      throw Object.assign(new Error("Lost ACK after commit"), { code: "unavailable" });
    }
  };

  let wErr1;
  try {
    await runEditCompletedAttendance(
      {
        teacherId: "teacher-1",
        session: mockWarn.getSession(),
        nextEntries: mockWarn.getEntries(),
        className: "JSS 2A",
        notes: "New warn note",
      },
      mockWarn.deps
    );
  } catch (e) {
    wErr1 = e;
  }
  assert.equal(mockWarn.txCommits.length, 0);
  assert.equal(wErr1.recovery.initialWarningActive, true);
  assert.equal(wErr1.recovery.clearFlagOnComplete, false);

  let wErr2;
  try {
    await runContinueInterruptedEdit(
      { teacherId: "teacher-1", recovery: wErr1.recovery },
      mockWarn.deps
    );
  } catch (e) {
    wErr2 = e;
  }
  assert.equal(mockWarn.txCommits.length, 1);
  assert.equal(wErr2.recovery.operationKind, "metadata_only");
  assert.equal(wErr2.recovery.inFlightBatch.kind, "metadata_only");
  assert.equal(mockWarn.getSession().editInProgress, true);

  const resWarn = await runContinueInterruptedEdit(
    { teacherId: "teacher-1", recovery: wErr2.recovery },
    mockWarn.deps
  );
  assert.equal(resWarn.completionStatus, COMPLETION_STATUS.OPERATION_COMPLETED_WARNING_ACTIVE);
  assert.equal(resWarn.kind, "metadata_only");
  assert.equal(resWarn.operationCompleted, true);
  assert.equal(resWarn.attendanceRecoveryCompleted, false);
  assert.equal(resWarn.interruptedEditResolved, false);
  assert.equal(resWarn.warningPreserved, true);
  assert.equal(resWarn.acceptedSavedOnly, false);
  assert.equal(resWarn.zeroExtraWrites, true);
  assert.equal(mockWarn.txCommits.length, 1);
  assert.equal(mockWarn.batchCommits.length, 0);
  assert.deepEqual(mockWarn.getEntries(), entriesBeforeWarn);
  assert.equal(mockWarn.getSession().editInProgress, true);
  assert.equal(mockWarn.getSession().notes, "New warn note");
});

test("isValidRecoverySnapshot rejects contradictory edit/clear_only cross-field combinations while accepting legitimate snapshots", () => {
  const opId = makeOpId();

  const validEdit = {
    opId,
    attempt: 1,
    operationKind: "edit",
    acceptedSavedOnly: false,
    sessionId: "cls1_2026-05-15",
    classId: "cls1",
    dateKey: "2026-05-15",
    baseRevision: 2,
    initialWarningActive: false,
    clearFlagOnComplete: true,
    originalTargetIds: new Set(["stu-1"]),
    confirmedIds: new Set(),
    alreadyMatchedOnReconcileIds: new Set(),
    pendingById: {
      "stu-1": { studentId: "stu-1", studentName: "S1", status: "late", note: "" },
    },
    pendingMetadata: { className: "JSS 2A", notes: "", hasMetadataChange: false },
    inFlightBatch: {
      kind: "entry_batch",
      batchId: makeBatchId(opId, 1, 0),
      expectedRevision: 3,
      expectedWarningActive: false,
      studentIds: ["stu-1"],
      changes: [
        { op: "update", entry: { studentId: "stu-1", studentName: "S1", status: "late", note: "" } },
      ],
      isFinal: true,
      appliesMetadata: false,
      clearsEditFlag: false,
    },
    lastErrorCode: "unavailable",
    capturedAt: Date.now(),
  };

  const validClearOnly = {
    opId,
    attempt: 1,
    operationKind: "clear_only",
    acceptedSavedOnly: true,
    sessionId: "cls1_2026-05-15",
    classId: "cls1",
    dateKey: "2026-05-15",
    baseRevision: 4,
    initialWarningActive: true,
    clearFlagOnComplete: true,
    originalTargetIds: new Set(),
    confirmedIds: new Set(),
    alreadyMatchedOnReconcileIds: new Set(),
    pendingById: {},
    pendingMetadata: { className: "JSS 2A", notes: "", hasMetadataChange: false },
    inFlightBatch: {
      kind: "clear_only",
      batchId: makeBatchId(opId, 1, BATCH_STEPS.CLEAR_ONLY),
      expectedRevision: 5,
      expectedWarningActive: true,
      studentIds: [],
      changes: [],
      isFinal: true,
      appliesMetadata: false,
      clearsEditFlag: true,
    },
    lastErrorCode: "unavailable",
    capturedAt: Date.now(),
  };

  const validMetadataOnly = {
    ...cloneRecoverySnapshot(validClearOnly),
    operationKind: "metadata_only",
    acceptedSavedOnly: false,
    initialWarningActive: false,
    clearFlagOnComplete: false,
    pendingMetadata: { className: "JSS 2A", notes: "Note", hasMetadataChange: true },
    inFlightBatch: {
      kind: "metadata_only",
      batchId: makeBatchId(opId, 1, BATCH_STEPS.METADATA_ONLY),
      expectedRevision: 5,
      expectedWarningActive: false,
      studentIds: [],
      changes: [],
      isFinal: true,
      appliesMetadata: true,
      clearsEditFlag: false,
    },
  };

  assert.equal(isValidRecoverySnapshot(validEdit, "cls1_2026-05-15"), true);
  assert.equal(isValidRecoverySnapshot(validClearOnly, "cls1_2026-05-15"), true);
  assert.equal(isValidRecoverySnapshot(validMetadataOnly, "cls1_2026-05-15"), true);

  // 1. operationKind: "edit" with acceptedSavedOnly: true -> rejected
  const editWithAccepted = cloneRecoverySnapshot(validEdit);
  editWithAccepted.acceptedSavedOnly = true;
  assert.equal(isValidRecoverySnapshot(editWithAccepted, "cls1_2026-05-15"), false);

  // 2. operationKind: "edit" with inFlightBatch.kind === "clear_only" -> rejected
  const editWithClearOnlyBatch = cloneRecoverySnapshot(validEdit);
  editWithClearOnlyBatch.inFlightBatch.kind = "clear_only";
  assert.equal(isValidRecoverySnapshot(editWithClearOnlyBatch, "cls1_2026-05-15"), false);

  // 3. operationKind: "clear_only" with clearFlagOnComplete: false -> rejected
  const clearWithoutFlag = cloneRecoverySnapshot(validClearOnly);
  clearWithoutFlag.clearFlagOnComplete = false;
  assert.equal(isValidRecoverySnapshot(clearWithoutFlag, "cls1_2026-05-15"), false);

  // Contradictory snapshots cannot overwrite a valid existing snapshot
  for (const bad of [editWithAccepted, editWithClearOnlyBatch, clearWithoutFlag]) {
    const update = resolveRecoverySnapshotUpdate(validEdit, { recovery: bad }, "cls1_2026-05-15");
    assert.equal(update.status, "preserved");
    assert.equal(update.nextSnapshot, validEdit);
  }
});

