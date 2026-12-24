import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_ENTRIES_PER_BATCH,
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
  computeEntryCounts,
  chunkArray,
  assertUniqueStudentEntries,
  mergeEntriesWithExisting,
  planInProgressChunks,
  planAtomicEditBatches,
  detectSessionCountMismatch,
  summarizeTodayAttendance,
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
});
