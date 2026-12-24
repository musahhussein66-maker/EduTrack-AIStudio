/**
 * EduTrack — pure dashboard formatting, date validation, batch planning,
 * and attendance summary helpers.
 * No DOM or Firebase dependencies so everything is fast to unit-test.
 */

export const MAX_ENTRIES_PER_BATCH = 15;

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

/** Split an array into chunks of at most chunkSize items (default 15 to respect Firestore's 20-lookup limit). */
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
 * Plan atomic edit batches for an existing completed attendance session.
 * Each batch modifies at most `chunkSize` (default 15) student entries and computes
 * coherent running summary counts and monotonic revision (+1 per batch) so every
 * intermediate commit leaves the parent session accurate and within Firestore's
 * 20-document-access batch limit (4 + M <= 19).
 */
export function planAtomicEditBatches(
  existingEntries = [],
  nextEntries = [],
  baseRevision = 1,
  chunkSize = MAX_ENTRIES_PER_BATCH
) {
  const workingMap = new Map();
  for (const entry of existingEntries) {
    if (entry?.studentId) {
      workingMap.set(entry.studentId, {
        studentId: entry.studentId,
        studentName: entry.studentName || "",
        status: entry.status,
        note: String(entry.note ?? "").trim(),
      });
    }
  }

  const diffs = [];
  for (const next of nextEntries) {
    if (!next?.studentId) continue;
    const normalizedNote = String(next.note ?? "").trim();
    const normalizedName = String(next.studentName ?? "").trim();
    const prev = workingMap.get(next.studentId);

    if (!prev) {
      diffs.push({
        op: "create",
        entry: {
          studentId: next.studentId,
          studentName: normalizedName,
          status: next.status,
          note: normalizedNote,
        },
      });
    } else if (
      prev.status !== next.status ||
      prev.note !== normalizedNote ||
      prev.studentName !== normalizedName
    ) {
      diffs.push({
        op: "update",
        entry: {
          studentId: next.studentId,
          studentName: normalizedName,
          status: next.status,
          note: normalizedNote,
        },
      });
    }
  }

  const diffChunks = chunkArray(diffs, chunkSize);
  const batches = [];
  let revision = Number(baseRevision) || 1;

  for (const chunk of diffChunks) {
    for (const change of chunk) {
      workingMap.set(change.entry.studentId, change.entry);
    }
    revision += 1;
    batches.push({
      revision,
      changes: chunk,
      counts: computeEntryCounts(Array.from(workingMap.values())),
    });
  }

  return batches;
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
