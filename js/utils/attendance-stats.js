/**
 * EduTrack — pure dashboard formatting, date validation, batch planning,
 * and attendance summary helpers.
 * No DOM or Firebase dependencies so everything is fast to unit-test.
 */

// Worst-case per-write rule accounting (no cross-write cache):
// 2 calls (parent session create/update) + 4 calls/entry (user, student, before/after session).
// With MAX_ENTRIES_PER_BATCH = 4: 2 + (4 * 4) = 18 <= 20 batch limit (and <= 4/10 per write).
export const MAX_ENTRIES_PER_BATCH = 4;

/** Time-of-day greeting for the teacher dashboard header. */
export function getGreeting(date = new Date()) {
  const hour = date.getHours();
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

/** Local calendar date key (YYYY-MM-DD) without UTC midnight shift. */
export function formatLocalDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Exact Gregorian leap-year check matching firestore.rules. */
export function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** Exact number of calendar days in a given Gregorian month (1-12). */
export function daysInMonth(year, month) {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
  return 31;
}

/**
 * Validate a YYYY-MM-DD calendar date key identically to firestore.rules:
 * rejects impossible dates (e.g. 2026-02-31, 2026-02-29, 2100-02-29, 2026-04-31)
 * and dates more than 1 day ahead of UTC now.
 */
export function isValidCalendarDateKey(dateKey, now = new Date()) {
  if (typeof dateKey !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
    return false;
  }
  const year = Number(dateKey.slice(0, 4));
  const month = Number(dateKey.slice(5, 7));
  const day = Number(dateKey.slice(8, 10));

  if (year < 2020 || year > 2100) return false;
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > daysInMonth(year, month)) return false;

  const utcMidnightMs = Date.UTC(year, month - 1, day);
  const maxAllowedMs = now.getTime() + 24 * 60 * 60 * 1000;
  return utcMidnightMs <= maxAllowedMs;
}

/** Deterministic daily attendance session ID: {classId}_{YYYY-MM-DD}. */
export function buildSessionId(classId, dateKey) {
  return `${classId}_${dateKey}`;
}

/** Friendly human-readable date for dashboard headers. */
export function formatReadableDate(date = new Date()) {
  return date.toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

/** Format a YYYY-MM-DD date key cleanly without timezone shifts. */
export function formatDateKeyLabel(dateKey) {
  if (typeof dateKey !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
    return "—";
  }
  const year = Number(dateKey.slice(0, 4));
  const month = Number(dateKey.slice(5, 7));
  const day = Number(dateKey.slice(8, 10));
  const localDate = new Date(year, month - 1, day);
  return localDate.toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/** Extract 1–2 uppercase initials from a full name for the profile avatar badge. */
export function getInitials(fullName) {
  const parts = String(fullName ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "ET";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

/**
 * Format a Firestore Timestamp (or Date / ISO string) into a short readable date.
 * Returns "—" if unavailable.
 */
export function formatFirestoreDate(value) {
  if (!value) return "—";
  const date = typeof value.toDate === "function" ? value.toDate() : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/** Split attendance sessions into finalized ('completed') and incomplete ('in_progress'). */
export function partitionSessionsByStatus(sessions = []) {
  const list = Array.isArray(sessions) ? sessions : [];
  const completed = [];
  const inProgress = [];
  for (const session of list) {
    if (session?.submissionStatus === "in_progress") {
      inProgress.push(session);
    } else if (session) {
      completed.push(session);
    }
  }
  return { completed, inProgress };
}

/** Compute present/late/absent/total counts directly from an array of attendance entries. */
export function computeEntryCounts(entries = []) {
  const list = Array.isArray(entries) ? entries : [];
  let presentCount = 0;
  let lateCount = 0;
  let absentCount = 0;

  for (const entry of list) {
    if (entry?.status === "present") presentCount += 1;
    else if (entry?.status === "late") lateCount += 1;
    else if (entry?.status === "absent") absentCount += 1;
  }

  return {
    presentCount,
    lateCount,
    absentCount,
    totalStudents: presentCount + lateCount + absentCount,
  };
}

/** Split an array into chunks of at most chunkSize items (default 4 to stay within Firestore's 20-call batch limit). */
export function chunkArray(items = [], chunkSize = MAX_ENTRIES_PER_BATCH) {
  const list = Array.isArray(items) ? items : [];
  const size = Math.max(1, Number(chunkSize) || MAX_ENTRIES_PER_BATCH);
  const chunks = [];
  for (let i = 0; i < list.length; i += size) {
    chunks.push(list.slice(i, i + size));
  }
  return chunks;
}

/**
 * Reject empty or duplicate studentId values before computing counts or planning batches.
 * Throws an error with code 'edutrack/duplicate-student-entry' on duplicates.
 */
export function assertUniqueStudentEntries(entries = []) {
  if (!Array.isArray(entries)) {
    throw Object.assign(new Error("Entries must be an array"), {
      code: "edutrack/no-active-students",
    });
  }
  const seen = new Set();
  for (const entry of entries) {
    const id = String(entry?.studentId ?? "").trim();
    if (!id) {
      throw Object.assign(new Error("Missing studentId"), {
        code: "edutrack/duplicate-student-entry",
      });
    }
    if (seen.has(id)) {
      throw Object.assign(new Error(`Duplicate student entry: ${id}`), {
        code: "edutrack/duplicate-student-entry",
        duplicateStudentId: id,
      });
    }
    seen.add(id);
  }
}

/**
 * Merge caller-supplied entries onto all previously persisted Firestore entries.
 * Preserves every previously saved student entry (since entries cannot be deleted)
 * so union counts always account for the complete stored subcollection.
 */
export function mergeEntriesWithExisting(existingEntries = [], nextEntries = []) {
  assertUniqueStudentEntries(nextEntries);

  const workingMap = new Map();
  for (const entry of existingEntries) {
    const id = String(entry?.studentId ?? "").trim();
    if (id) {
      workingMap.set(id, {
        studentId: id,
        studentName: String(entry.studentName ?? "").trim(),
        status: entry.status,
        note: String(entry.note ?? "").trim(),
      });
    }
  }

  const pendingOps = [];
  for (const next of nextEntries) {
    const id = String(next.studentId).trim();
    const normalized = {
      studentId: id,
      studentName: String(next.studentName ?? "").trim(),
      status: next.status,
      note: String(next.note ?? "").trim(),
    };
    const prev = workingMap.get(id);

    if (!prev) {
      pendingOps.push({ op: "create", entry: normalized });
    } else if (
      prev.status !== normalized.status ||
      prev.note !== normalized.note ||
      prev.studentName !== normalized.studentName
    ) {
      pendingOps.push({ op: "update", entry: normalized });
    }
  }

  const finalMap = new Map(workingMap);
  for (const op of pendingOps) {
    finalMap.set(op.entry.studentId, op.entry);
  }

  return {
    initialMap: workingMap,
    pendingOps,
    unionEntries: Array.from(finalMap.values()),
    finalCounts: computeEntryCounts(Array.from(finalMap.values())),
  };
}

/**
 * Plan revision-coupled atomic chunks for Path B (> 4 new submissions) and
 * resumeInProgressAttendance(). Every chunk computes cumulative counts from the
 * COMPLETE union of previously saved entries plus entries committed through that
 * chunk, advancing revision by +1 and transitioning to 'completed' on the final chunk.
 * Rejects finalizing with zero total union entries.
 */
export function planInProgressChunks(
  existingEntries = [],
  nextEntries = [],
  baseRevision = 1,
  chunkSize = MAX_ENTRIES_PER_BATCH
) {
  const { initialMap, pendingOps, unionEntries, finalCounts } = mergeEntriesWithExisting(
    existingEntries,
    nextEntries
  );

  if (unionEntries.length === 0 || finalCounts.totalStudents < 1) {
    throw Object.assign(new Error("Cannot finalize attendance with zero entries"), {
      code: "edutrack/no-active-students",
    });
  }

  const opChunks = chunkArray(pendingOps, chunkSize);
  const workingMap = new Map(initialMap);
  const batches = [];
  let revision = Number(baseRevision) || 1;

  for (let i = 0; i < opChunks.length; i += 1) {
    const chunk = opChunks[i];
    for (const op of chunk) {
      workingMap.set(op.entry.studentId, op.entry);
    }
    revision += 1;
    const isFinal = i === opChunks.length - 1;
    batches.push({
      revision,
      changes: chunk,
      counts: computeEntryCounts(Array.from(workingMap.values())),
      isIntermediate: !isFinal,
      isFinal,
      submissionStatus: isFinal ? "completed" : "in_progress",
    });
  }

  return {
    batches,
    finalCounts,
    totalUnionCount: unionEntries.length,
  };
}

/**
 * Plan atomic edit batches for an existing completed attendance session.
 * Only updates to existing entries are allowed; adding new entries throws.
 * Each batch modifies at most `chunkSize` (default 4) student entries and computes
 * coherent running summary counts and monotonic revision (+1 per batch) so every
 * intermediate commit leaves the parent session accurate and within Firestore's
 * 20-document-access batch limit (2 + 4*M <= 18 worst-case).
 * Intermediate chunks of multi-batch edits are marked `editInProgress: true`;
 * the final chunk clears `editInProgress`.
 */
export function planAtomicEditBatches(
  existingEntries = [],
  nextEntries = [],
  baseRevision = 1,
  chunkSize = MAX_ENTRIES_PER_BATCH
) {
  const { initialMap, pendingOps } = mergeEntriesWithExisting(existingEntries, nextEntries);

  const hasNewEntry = pendingOps.some((op) => op.op === "create");
  if (hasNewEntry) {
    throw Object.assign(
      new Error("Cannot create new attendance entries in a completed session"),
      { code: "permission-denied" }
    );
  }

  const diffChunks = chunkArray(pendingOps, chunkSize);
  const workingMap = new Map(initialMap);
  const batches = [];
  let revision = Number(baseRevision) || 1;

  for (let i = 0; i < diffChunks.length; i += 1) {
    const chunk = diffChunks[i];
    for (const change of chunk) {
      workingMap.set(change.entry.studentId, change.entry);
    }
    revision += 1;
    const isFinal = i === diffChunks.length - 1;
    batches.push({
      revision,
      changes: chunk,
      counts: computeEntryCounts(Array.from(workingMap.values())),
      isIntermediate: !isFinal,
      isFinal,
      editInProgress: !isFinal,
    });
  }

  return batches;
}

/**
 * Non-authoritative diagnostic helper comparing a completed session's stored
 * summary counts against the actual server-fetched entry documents.
 */
export function detectSessionCountMismatch(session, entries = []) {
  const expectedCounts = computeEntryCounts(entries);
  if (!session || session.submissionStatus !== "completed") {
    return { hasMismatch: false, expectedCounts };
  }
  const hasMismatch =
    Number(session.presentCount) !== expectedCounts.presentCount ||
    Number(session.lateCount) !== expectedCounts.lateCount ||
    Number(session.absentCount) !== expectedCounts.absentCount ||
    Number(session.totalStudents) !== expectedCounts.totalStudents;
  return { hasMismatch, expectedCounts };
}

/**
 * Aggregate today's finalized attendance sessions into summary metrics.
 * Always excludes 'in_progress' sessions so incomplete submissions are never
 * presented as finalized attendance.
 */
export function summarizeTodayAttendance(sessions = []) {
  const { completed } = partitionSessionsByStatus(sessions);
  let presentCount = 0;
  let lateCount = 0;
  let absentCount = 0;

  for (const session of completed) {
    presentCount += Number(session?.presentCount) || 0;
    lateCount += Number(session?.lateCount) || 0;
    absentCount += Number(session?.absentCount) || 0;
  }

  const totalStudents = presentCount + lateCount + absentCount;
  const attendanceRate =
    totalStudents > 0 ? Math.round(((presentCount + lateCount) / totalStudents) * 100) : null;

  return {
    classesRecorded: completed.length,
    presentCount,
    lateCount,
    absentCount,
    totalStudents,
    attendanceRate,
  };
}
