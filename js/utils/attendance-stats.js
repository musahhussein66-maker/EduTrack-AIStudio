/**
 * EduTrack — pure dashboard formatting, date validation, batch planning,
 * and attendance summary helpers.
 * No DOM or Firebase dependencies so everything is fast to unit-test.
 */

// Worst-case per-write rule accounting (no cross-write cache):
// 2 calls (parent session create/update) + 4 calls/entry (user, student, before/after session).
// With MAX_ENTRIES_PER_BATCH = 4: 2 + (4 * 4) = 18 <= 20 batch limit (and <= 4/10 per write).
export const MAX_ENTRIES_PER_BATCH = 4;

export const BATCH_STEPS = Object.freeze({
  ZERO_BATCH_FINALIZE: "zfin",
  METADATA_ONLY: "meta",
  CLEAR_ONLY: "clro",
});

export const COMPLETION_STATUS = Object.freeze({
  CONTINUE_REMAINING: "continue_remaining",
  EDIT_COMPLETED: "edit_completed",
  METADATA_SAVED: "metadata_saved",
  RECOVERY_COMPLETED: "recovery_completed",
  OPERATION_COMPLETED_WARNING_ACTIVE: "operation_completed_warning_active",
  INTERRUPTED_CLEARED_ACCEPTED: "interrupted_cleared_accepted",
});

const BATCH_ID_RE = /^[A-Za-z0-9-]+$/;
const FULL_BATCH_ID_RE = /^([0-9a-f]{16})-a(\d{3})-(b\d{3}|zfin|meta|clro)-([0-9a-f]{8})$/;
const OP_ID_RE = /^[0-9a-f]{16}$/;
const VALID_STEP_TOKENS = new Set(Object.values(BATCH_STEPS));
const VALID_OPERATION_KINDS = new Set(["edit", "metadata_only", "clear_only"]);
const VALID_IN_FLIGHT_KINDS = new Set(["entry_batch", "zero_batch_finalize", "metadata_only", "clear_only"]);
const VALID_CHANGE_OPS = new Set(["update", "create"]);
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function randomHex(byteLength) {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Generate a 16-character lowercase hex operation identifier (8 random bytes). */
export function makeOpId() {
  return randomHex(8);
}

/**
 * Generate a fixed-length 35-character batch ID:
 *   <opId:16 hex>-a<attempt:3 digits>-<step:4 chars>-<suffix:8 hex>
 * Fits strictly inside firestore.rules' 8..64 char ^[A-Za-z0-9\-]+$ constraint.
 */
export function makeBatchId(opId, attempt, step) {
  const cleanOpId = String(opId ?? "");
  const attemptNum = Number(attempt);
  if (!OP_ID_RE.test(cleanOpId)) {
    throw new Error("Invalid opId format");
  }
  if (!Number.isInteger(attemptNum) || attemptNum < 1 || attemptNum > 999) {
    throw Object.assign(new Error("Recovery attempt limit exceeded"), {
      code: "edutrack/recovery-unavailable",
    });
  }

  let stepToken;
  if (typeof step === "number") {
    if (!Number.isInteger(step) || step < 0 || step > 999) {
      throw Object.assign(new Error("Batch index out of bounds"), {
        code: "edutrack/recovery-unavailable",
      });
    }
    stepToken = `b${String(step).padStart(3, "0")}`;
  } else if (VALID_STEP_TOKENS.has(step)) {
    stepToken = step;
  } else {
    throw new Error("Invalid batch step identifier");
  }

  const batchId = `${cleanOpId}-a${String(attemptNum).padStart(3, "0")}-${stepToken}-${randomHex(4)}`;
  if (batchId.length !== 35 || !BATCH_ID_RE.test(batchId)) {
    throw new Error("Generated batchId failed format verification");
  }
  return batchId;
}

/** Canonical normalization for session-level notes (missing, null, undefined, whitespace -> ""). */
export function normalizeSessionNote(note) {
  return String(note ?? "").trim();
}

/**
 * Canonical entry representation for diffing, write payloads, and reconciliation.
 * Treats missing, null, undefined, and whitespace-only notes identically as "".
 */
export function normalizeAttendanceEntry(entry) {
  return {
    studentId: String(entry?.studentId ?? "").trim(),
    studentName: String(entry?.studentName ?? "").trim(),
    status: String(entry?.status ?? "").trim(),
    note: normalizeSessionNote(entry?.note),
  };
}

/** Compare two attendance entries after canonical normalization. */
export function entriesMatch(a, b) {
  const na = normalizeAttendanceEntry(a);
  const nb = normalizeAttendanceEntry(b);
  return (
    na.studentId === nb.studentId &&
    na.studentName === nb.studentName &&
    na.status === nb.status &&
    na.note === nb.note
  );
}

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
    const normalized = normalizeAttendanceEntry(entry);
    if (normalized.studentId) {
      workingMap.set(normalized.studentId, normalized);
    }
  }

  const pendingOps = [];
  for (const next of nextEntries) {
    const normalized = normalizeAttendanceEntry(next);
    const prev = workingMap.get(normalized.studentId);

    if (!prev) {
      pendingOps.push({ op: "create", entry: normalized });
    } else if (!entriesMatch(prev, normalized)) {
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

/**
 * Partition rows for a completed attendance session so students added after
 * completion are displayed read-only and never sent as new entry creates.
 * Existing entries (including deactivated students) remain editable.
 */
export function partitionCompletedSessionRows(existingEntries = [], activeStudents = []) {
  const editableRows = [];
  const seenIds = new Set();
  const activeById = new Map();

  for (const student of Array.isArray(activeStudents) ? activeStudents : []) {
    const id = String(student?.studentId ?? "").trim();
    if (id) activeById.set(id, student);
  }

  for (const entry of Array.isArray(existingEntries) ? existingEntries : []) {
    const normalized = normalizeAttendanceEntry(entry);
    if (!normalized.studentId || seenIds.has(normalized.studentId)) continue;
    seenIds.add(normalized.studentId);
    const studentObj = activeById.get(normalized.studentId);
    editableRows.push({
      studentId: normalized.studentId,
      studentName: String(studentObj?.fullName ?? normalized.studentName).trim(),
      studentCode: studentObj?.studentCode || "",
      status: normalized.status,
      note: normalized.note,
      isNewInEdit: false,
    });
  }

  const postCompletionStudents = [];
  for (const student of Array.isArray(activeStudents) ? activeStudents : []) {
    const id = String(student?.studentId ?? "").trim();
    if (!id || seenIds.has(id)) continue;
    postCompletionStudents.push({
      studentId: id,
      fullName: String(student.fullName ?? "").trim(),
      studentCode: student.studentCode || "",
    });
  }

  editableRows.sort((a, b) => a.studentName.localeCompare(b.studentName));
  postCompletionStudents.sort((a, b) => a.fullName.localeCompare(b.fullName));

  return { editableRows, postCompletionStudents };
}

/** Deep-clone a recovery snapshot so subsequent UI mutations cannot corrupt it. */
export function cloneRecoverySnapshot(recovery) {
  if (!isPlainObject(recovery)) return null;

  let pendingById = recovery.pendingById;
  if (isPlainObject(recovery.pendingById)) {
    pendingById = {};
    for (const [id, entry] of Object.entries(recovery.pendingById)) {
      pendingById[id] = isPlainObject(entry) ? { ...entry } : entry;
    }
  }

  let inFlightBatch = recovery.inFlightBatch;
  if (isPlainObject(recovery.inFlightBatch)) {
    inFlightBatch = {
      kind: recovery.inFlightBatch.kind,
      batchId: recovery.inFlightBatch.batchId,
      expectedRevision: recovery.inFlightBatch.expectedRevision,
      expectedWarningActive: recovery.inFlightBatch.expectedWarningActive,
      studentIds: Array.isArray(recovery.inFlightBatch.studentIds)
        ? [...recovery.inFlightBatch.studentIds]
        : recovery.inFlightBatch.studentIds,
      changes: Array.isArray(recovery.inFlightBatch.changes)
        ? recovery.inFlightBatch.changes.map((c) =>
            isPlainObject(c)
              ? {
                  op: c.op,
                  entry: isPlainObject(c.entry) ? { ...c.entry } : c.entry,
                }
              : c
          )
        : recovery.inFlightBatch.changes,
      isFinal: recovery.inFlightBatch.isFinal,
      appliesMetadata: recovery.inFlightBatch.appliesMetadata,
      clearsEditFlag: recovery.inFlightBatch.clearsEditFlag,
    };
  }

  let pendingMetadata = recovery.pendingMetadata;
  if (isPlainObject(recovery.pendingMetadata)) {
    pendingMetadata = {
      className: recovery.pendingMetadata.className,
      notes: recovery.pendingMetadata.notes,
      hasMetadataChange: recovery.pendingMetadata.hasMetadataChange,
    };
  }

  const cloneSet = (val) => (val instanceof Set ? new Set(val) : val);

  const cloned = {
    opId: recovery.opId,
    attempt: recovery.attempt,
    sessionId: recovery.sessionId,
    classId: recovery.classId,
    dateKey: recovery.dateKey,
    baseRevision: recovery.baseRevision,
    initialWarningActive: recovery.initialWarningActive,
    clearFlagOnComplete: recovery.clearFlagOnComplete,
    originalTargetIds: cloneSet(recovery.originalTargetIds),
    confirmedIds: cloneSet(recovery.confirmedIds),
    alreadyMatchedOnReconcileIds: cloneSet(recovery.alreadyMatchedOnReconcileIds),
    pendingById,
    pendingMetadata,
    inFlightBatch,
    lastErrorCode: recovery.lastErrorCode,
    capturedAt: recovery.capturedAt,
  };

  if (Object.prototype.hasOwnProperty.call(recovery, "operationKind")) {
    cloned.operationKind = recovery.operationKind;
  }
  if (Object.prototype.hasOwnProperty.call(recovery, "acceptedSavedOnly")) {
    cloned.acceptedSavedOnly = recovery.acceptedSavedOnly;
  }

  return cloned;
}

/**
 * Validate structural integrity and disjoint-set invariants of a recovery snapshot.
 * If expectedSessionId is provided, rejects snapshots belonging to a different session.
 * Never silently coerces malformed fields.
 */
export function isValidRecoverySnapshot(snapshot, expectedSessionId = "") {
  if (!isPlainObject(snapshot)) return false;
  if (typeof snapshot.opId !== "string" || !OP_ID_RE.test(snapshot.opId)) return false;
  if (typeof snapshot.sessionId !== "string" || !snapshot.sessionId) return false;
  if (expectedSessionId && snapshot.sessionId !== expectedSessionId) return false;
  if (typeof snapshot.classId !== "string" || !snapshot.classId) return false;
  if (typeof snapshot.dateKey !== "string" || !DATE_KEY_RE.test(snapshot.dateKey)) return false;
  if (typeof snapshot.baseRevision !== "number" || !Number.isInteger(snapshot.baseRevision) || snapshot.baseRevision < 1) {
    return false;
  }
  if (
    typeof snapshot.attempt !== "number" ||
    !Number.isInteger(snapshot.attempt) ||
    snapshot.attempt < 1 ||
    snapshot.attempt > 999
  ) {
    return false;
  }
  if (typeof snapshot.initialWarningActive !== "boolean") return false;
  if (typeof snapshot.clearFlagOnComplete !== "boolean") return false;

  if (snapshot.operationKind !== undefined) {
    if (typeof snapshot.operationKind !== "string" || !VALID_OPERATION_KINDS.has(snapshot.operationKind)) {
      return false;
    }
  }
  if (snapshot.acceptedSavedOnly !== undefined && typeof snapshot.acceptedSavedOnly !== "boolean") {
    return false;
  }

  if (snapshot.lastErrorCode !== undefined && typeof snapshot.lastErrorCode !== "string") {
    return false;
  }
  if (snapshot.capturedAt !== undefined && (typeof snapshot.capturedAt !== "number" || !Number.isFinite(snapshot.capturedAt))) {
    return false;
  }

  if (!(snapshot.originalTargetIds instanceof Set)) return false;
  for (const id of snapshot.originalTargetIds) {
    if (typeof id !== "string" || id.trim().length === 0) return false;
  }
  if (!(snapshot.confirmedIds instanceof Set)) return false;
  if (
    snapshot.alreadyMatchedOnReconcileIds !== undefined &&
    !(snapshot.alreadyMatchedOnReconcileIds instanceof Set)
  ) {
    return false;
  }
  if (snapshot.alreadyMatchedOnReconcileIds instanceof Set) {
    for (const id of snapshot.alreadyMatchedOnReconcileIds) {
      if (typeof id !== "string" || !snapshot.confirmedIds.has(id)) return false;
    }
  }

  if (!isPlainObject(snapshot.pendingById)) return false;
  if (!isPlainObject(snapshot.pendingMetadata)) return false;
  if (typeof snapshot.pendingMetadata.hasMetadataChange !== "boolean") return false;
  if (typeof snapshot.pendingMetadata.className !== "string") return false;
  if (typeof snapshot.pendingMetadata.notes !== "string") return false;

  const pendingKeys = Object.keys(snapshot.pendingById);
  for (const id of snapshot.confirmedIds) {
    if (typeof id !== "string" || !snapshot.originalTargetIds.has(id)) return false;
    if (Object.prototype.hasOwnProperty.call(snapshot.pendingById, id)) return false;
  }
  for (const id of pendingKeys) {
    if (!snapshot.originalTargetIds.has(id)) return false;
    const entry = snapshot.pendingById[id];
    if (!isPlainObject(entry)) return false;
    if (
      typeof entry.studentId !== "string" ||
      entry.studentId.trim() !== id ||
      typeof entry.studentName !== "string" ||
      typeof entry.status !== "string" ||
      typeof entry.note !== "string"
    ) {
      return false;
    }
  }
  if (snapshot.confirmedIds.size + pendingKeys.length !== snapshot.originalTargetIds.size) {
    return false;
  }

  if (snapshot.inFlightBatch !== null) {
    const inFlight = snapshot.inFlightBatch;
    if (!isPlainObject(inFlight)) return false;
    if (typeof inFlight.kind !== "string" || !VALID_IN_FLIGHT_KINDS.has(inFlight.kind)) {
      return false;
    }
    if (typeof inFlight.batchId !== "string" || inFlight.batchId.length !== 35) {
      return false;
    }
    const batchMatch = FULL_BATCH_ID_RE.exec(inFlight.batchId);
    if (!batchMatch) return false;
    const [, batchOpId, batchAttemptStr] = batchMatch;
    const batchAttempt = Number(batchAttemptStr);
    if (batchOpId !== snapshot.opId) return false;
    if (!Number.isInteger(batchAttempt) || batchAttempt < 1 || batchAttempt > 999) return false;
    if (batchAttempt !== snapshot.attempt) return false;

    if (
      typeof inFlight.expectedRevision !== "number" ||
      !Number.isInteger(inFlight.expectedRevision) ||
      inFlight.expectedRevision !== snapshot.baseRevision + 1
    ) {
      return false;
    }
    if (typeof inFlight.isFinal !== "boolean") return false;
    if (typeof inFlight.appliesMetadata !== "boolean") return false;
    if (typeof inFlight.clearsEditFlag !== "boolean") return false;
    if (typeof inFlight.expectedWarningActive !== "boolean") return false;

    if (!Array.isArray(inFlight.studentIds)) return false;
    for (const sid of inFlight.studentIds) {
      if (typeof sid !== "string" || sid.trim().length === 0) return false;
    }

    if (!Array.isArray(inFlight.changes)) return false;
    for (const change of inFlight.changes) {
      if (!isPlainObject(change)) return false;
      if (typeof change.op !== "string" || !VALID_CHANGE_OPS.has(change.op)) return false;
      if (!isPlainObject(change.entry)) return false;
      if (
        typeof change.entry.studentId !== "string" ||
        change.entry.studentId.trim().length === 0 ||
        typeof change.entry.studentName !== "string" ||
        typeof change.entry.status !== "string" ||
        typeof change.entry.note !== "string"
      ) {
        return false;
      }
    }
  }

  if (snapshot.operationKind === "edit") {
    if (snapshot.acceptedSavedOnly === true) return false;
    if (snapshot.inFlightBatch !== null && snapshot.inFlightBatch.kind === "clear_only") {
      return false;
    }
  }

  if (snapshot.operationKind === "clear_only") {
    if (snapshot.initialWarningActive !== true) return false;
    if (snapshot.clearFlagOnComplete !== true) return false;
    if (snapshot.acceptedSavedOnly !== undefined && snapshot.acceptedSavedOnly !== true) return false;
    if (
      snapshot.originalTargetIds.size !== 0 ||
      snapshot.confirmedIds.size !== 0 ||
      pendingKeys.length !== 0 ||
      snapshot.pendingMetadata.hasMetadataChange !== false
    ) {
      return false;
    }
    if (snapshot.inFlightBatch !== null && snapshot.inFlightBatch.kind !== "clear_only") {
      return false;
    }
  }

  return true;
}

/**
 * Resolve the next pendingRecovery snapshot safely without allowing malformed
 * or cross-session payloads to overwrite an existing valid snapshot.
 */
export function resolveRecoverySnapshotUpdate(currentSnapshot, err, activeSessionId) {
  if (err?.code === "edutrack/session-conflict") {
    return { nextSnapshot: null, status: "cleared" };
  }
  const hasExistingValid = isValidRecoverySnapshot(currentSnapshot, activeSessionId);
  if (err?.recovery !== undefined && err?.recovery !== null) {
    if (isValidRecoverySnapshot(err.recovery, activeSessionId)) {
      return { nextSnapshot: cloneRecoverySnapshot(err.recovery), status: "captured" };
    }
    if (hasExistingValid) {
      return { nextSnapshot: currentSnapshot, status: "preserved" };
    }
    return { nextSnapshot: null, status: "unavailable" };
  }
  if (hasExistingValid) {
    return { nextSnapshot: currentSnapshot, status: "preserved" };
  }
  return { nextSnapshot: currentSnapshot ?? null, status: "none" };
}

/** Derive exact operation counts solely from the disjoint recovery sets. */
export function deriveRecoveryCounts(recovery) {
  if (!recovery || !(recovery.originalTargetIds instanceof Set) || !(recovery.confirmedIds instanceof Set)) {
    return { savedChanges: 0, remainingChanges: 0, totalChanges: 0 };
  }
  const savedChanges = recovery.confirmedIds.size;
  const remainingChanges = Object.keys(recovery.pendingById || {}).length;
  const totalChanges = recovery.originalTargetIds.size;
  return { savedChanges, remainingChanges, totalChanges };
}

/**
 * Reconcile unconfirmed pendingById entries against fresh server entries.
 * - Rejects duplicate or missing student IDs (never creates new entries on completed sessions).
 * - Uses canonical normalizeAttendanceEntry()/entriesMatch() so missing/null/empty notes match.
 * - Moves already-matching student IDs out of pendingById into matchedIds (caller moves to confirmedIds).
 */
export function reconcilePendingEditChanges(existingEntries = [], pendingById = {}) {
  const freshMap = new Map();
  for (const entry of Array.isArray(existingEntries) ? existingEntries : []) {
    const normalized = normalizeAttendanceEntry(entry);
    if (normalized.studentId) {
      freshMap.set(normalized.studentId, normalized);
    }
  }

  const pendingEntries = Object.values(pendingById || {});
  assertUniqueStudentEntries(pendingEntries);

  const nextPendingById = {};
  const matchedIds = [];
  const reconstructedMap = new Map(freshMap);

  for (const rawEntry of pendingEntries) {
    const target = normalizeAttendanceEntry(rawEntry);
    const serverEntry = freshMap.get(target.studentId);
    if (!serverEntry) {
      throw Object.assign(
        new Error("Cannot create new attendance entries in a completed session"),
        { code: "permission-denied" }
      );
    }
    if (entriesMatch(serverEntry, target)) {
      matchedIds.push(target.studentId);
    } else {
      nextPendingById[target.studentId] = target;
      reconstructedMap.set(target.studentId, target);
    }
  }

  return {
    nextPendingById,
    matchedIds,
    reconstructedEntries: Array.from(reconstructedMap.values()),
  };
}

/** Build the standardized three-flag completion payload for any attendance edit/recovery outcome. */
export function buildRecoveryOutcome({
  completionStatus,
  session,
  recovery = null,
  zeroExtraWrites = false,
  kind = "",
}) {
  const isClearOnly = completionStatus === COMPLETION_STATUS.INTERRUPTED_CLEARED_ACCEPTED;
  const counts = isClearOnly
    ? { savedChanges: 0, remainingChanges: 0, totalChanges: 0 }
    : deriveRecoveryCounts(recovery);

  const flagMap = {
    [COMPLETION_STATUS.CONTINUE_REMAINING]: {
      operationCompleted: true,
      attendanceRecoveryCompleted: false,
      interruptedEditResolved: false,
      warningPreserved: true,
      acceptedSavedOnly: false,
    },
    [COMPLETION_STATUS.EDIT_COMPLETED]: {
      operationCompleted: true,
      attendanceRecoveryCompleted: true,
      interruptedEditResolved: true,
      warningPreserved: false,
      acceptedSavedOnly: false,
    },
    [COMPLETION_STATUS.METADATA_SAVED]: {
      operationCompleted: true,
      attendanceRecoveryCompleted: true,
      interruptedEditResolved: true,
      warningPreserved: false,
      acceptedSavedOnly: false,
    },
    [COMPLETION_STATUS.RECOVERY_COMPLETED]: {
      operationCompleted: true,
      attendanceRecoveryCompleted: true,
      interruptedEditResolved: true,
      warningPreserved: false,
      acceptedSavedOnly: false,
    },
    [COMPLETION_STATUS.OPERATION_COMPLETED_WARNING_ACTIVE]: {
      operationCompleted: true,
      attendanceRecoveryCompleted: false,
      interruptedEditResolved: false,
      warningPreserved: true,
      acceptedSavedOnly: false,
    },
    [COMPLETION_STATUS.INTERRUPTED_CLEARED_ACCEPTED]: {
      operationCompleted: true,
      attendanceRecoveryCompleted: false,
      interruptedEditResolved: true,
      warningPreserved: false,
      acceptedSavedOnly: true,
    },
  };

  const flags = flagMap[completionStatus];
  if (!flags) {
    throw new Error(`Unknown completionStatus: ${completionStatus}`);
  }

  return {
    session,
    completionStatus,
    kind,
    zeroExtraWrites: Boolean(zeroExtraWrites),
    ...flags,
    ...counts,
  };
}

function makeConflictError(message, freshSession = null, recovery = null) {
  const err = Object.assign(new Error(message), {
    code: "edutrack/session-conflict",
    session: freshSession,
  });
  if (recovery) err.recovery = cloneRecoverySnapshot(recovery);
  return err;
}

function attachRecoveryToError(err, recovery) {
  const snapshot = cloneRecoverySnapshot(recovery);
  const counts = deriveRecoveryCounts(snapshot);
  return Object.assign(err, {
    recovery: snapshot,
    partialEditCommitted: counts.savedChanges > 0,
    savedChanges: counts.savedChanges,
    remainingChanges: counts.remainingChanges,
    totalChanges: counts.totalChanges,
  });
}

function promoteIdsToConfirmed(recovery, studentIds = [], markMatchedOnReconcile = false) {
  for (const sid of studentIds) {
    if (Object.prototype.hasOwnProperty.call(recovery.pendingById, sid)) {
      delete recovery.pendingById[sid];
    }
    if (recovery.originalTargetIds.has(sid)) {
      recovery.confirmedIds.add(sid);
      if (markMatchedOnReconcile) {
        recovery.alreadyMatchedOnReconcileIds.add(sid);
      }
    }
  }
}

function verifyCaseASanity(inFlight, freshSession, freshEntries, recovery) {
  if (inFlight.kind === "entry_batch") {
    const freshById = new Map();
    for (const entry of freshEntries) {
      const normalized = normalizeAttendanceEntry(entry);
      if (normalized.studentId) freshById.set(normalized.studentId, normalized);
    }
    for (const change of inFlight.changes) {
      const serverEntry = freshById.get(change.entry.studentId);
      if (!serverEntry || !entriesMatch(serverEntry, change.entry)) {
        return false;
      }
    }
  }

  if (inFlight.appliesMetadata) {
    const serverClassName = String(freshSession.className ?? "").trim();
    const serverNotes = normalizeSessionNote(freshSession.notes);
    if (
      serverClassName !== recovery.pendingMetadata.className ||
      serverNotes !== recovery.pendingMetadata.notes
    ) {
      return false;
    }
  }

  // Immutable initialWarningActive rules:
  // - Intermediate chunks (!isFinal) always keep editInProgress === true.
  // - Final chunks with clearsEditFlag === true expect !freshSession.editInProgress.
  // - Final chunks with clearsEditFlag === false expect Boolean(editInProgress) === expectedWarningActive.
  if (!inFlight.isFinal) {
    return freshSession.editInProgress === true;
  }
  if (inFlight.clearsEditFlag) {
    return !freshSession.editInProgress;
  }
  return Boolean(freshSession.editInProgress) === inFlight.expectedWarningActive;
}

function classifyFinalCompletionStatus(inFlight, recovery = null) {
  if (inFlight.kind === "clear_only") {
    return COMPLETION_STATUS.INTERRUPTED_CLEARED_ACCEPTED;
  }
  if (inFlight.clearsEditFlag) {
    return recovery && recovery.attempt === 1 && !inFlight.expectedWarningActive
      ? COMPLETION_STATUS.EDIT_COMPLETED
      : COMPLETION_STATUS.RECOVERY_COMPLETED;
  }
  if (inFlight.expectedWarningActive) {
    return COMPLETION_STATUS.OPERATION_COMPLETED_WARNING_ACTIVE;
  }
  if (inFlight.kind === "metadata_only") {
    return COMPLETION_STATUS.METADATA_SAVED;
  }
  return COMPLETION_STATUS.EDIT_COMPLETED;
}

async function executeEntryBatches(recovery, batches, deps, onProgress) {
  let latestSession = null;

  for (let i = 0; i < batches.length; i += 1) {
    const plan = batches[i];
    const batchId = makeBatchId(recovery.opId, recovery.attempt, i);
    const studentIds = plan.changes.map((c) => c.entry.studentId);
    const appliesMetadata = Boolean(plan.isFinal && recovery.pendingMetadata.hasMetadataChange);

    // Only clear editInProgress on the final chunk when clearFlagOnComplete is true AND
    // either this operation itself had multiple batches / earlier committed chunks (so it
    // set editInProgress: true) or Option B explicitly authorized clearing an existing flag.
    const shouldWriteEditInProgressClear = Boolean(
      plan.isFinal &&
        recovery.clearFlagOnComplete &&
        (batches.length > 1 || recovery.confirmedIds.size > 0 || recovery.initialWarningActive)
    );
    const shouldWriteEditInProgressTrue = Boolean(plan.isIntermediate);

    const sessionUpdate = {
      ...plan.counts,
      submissionStatus: "completed",
      revision: plan.revision,
      lastBatchId: batchId,
    };
    if (shouldWriteEditInProgressTrue) {
      sessionUpdate.editInProgress = true;
    } else if (shouldWriteEditInProgressClear) {
      sessionUpdate.clearEditInProgress = true;
    }
    if (appliesMetadata) {
      sessionUpdate.className = recovery.pendingMetadata.className;
      sessionUpdate.notes = recovery.pendingMetadata.notes;
    }

    recovery.inFlightBatch = {
      kind: "entry_batch",
      batchId,
      expectedRevision: plan.revision,
      expectedWarningActive: recovery.initialWarningActive, // immutable operation-level value
      studentIds,
      changes: plan.changes.map((c) => ({ op: c.op, entry: normalizeAttendanceEntry(c.entry) })),
      isFinal: plan.isFinal,
      appliesMetadata,
      clearsEditFlag: shouldWriteEditInProgressClear,
    };

    try {
      await deps.commitEntryBatch({
        sessionId: recovery.sessionId,
        sessionUpdate,
        changes: recovery.inFlightBatch.changes,
      });
    } catch (err) {
      recovery.lastErrorCode = String(err?.code ?? "");

      if (err?.code === "permission-denied") {
        // Non-mutating diagnostic read to distinguish genuine revision conflicts / lost ACKs
        // from actual authorization/ownership denials.
        let diagSession = null;
        try {
          diagSession = await deps.getSessionFromServer(recovery.sessionId);
        } catch {
          // Offline during diagnostic read: keep recovery snapshot intact and rethrow original error.
          throw attachRecoveryToError(err, recovery);
        }

        if (!diagSession) {
          throw makeConflictError("Session does not exist on the server.", null, null);
        }
        const diagRev = Number(diagSession.revision);
        if (diagRev === plan.revision && diagSession.lastBatchId === batchId) {
          // Case A: our exact batch actually committed on the server despite permission-denied error.
          throw attachRecoveryToError(err, recovery);
        }
        if (diagRev !== recovery.baseRevision) {
          // Case B: another device changed the session revision.
          throw makeConflictError(
            "This attendance session was updated on another tab or device.",
            diagSession,
            null
          );
        }
      }

      throw attachRecoveryToError(err, recovery);
    }

    // Confirmed ACK
    const completedInFlight = recovery.inFlightBatch;
    promoteIdsToConfirmed(recovery, studentIds, false);
    recovery.baseRevision = plan.revision;
    recovery.inFlightBatch = null;
    if (appliesMetadata) {
      recovery.pendingMetadata.hasMetadataChange = false;
    }

    const counts = deriveRecoveryCounts(recovery);
    if (typeof onProgress === "function") {
      onProgress({
        saved: counts.savedChanges,
        total: counts.totalChanges,
        chunk: i + 1,
        chunks: batches.length,
      });
    }

    if (plan.isFinal) {
      latestSession = await deps.getSessionFromServer(recovery.sessionId);
      return buildRecoveryOutcome({
        completionStatus: classifyFinalCompletionStatus(completedInFlight, recovery),
        session: latestSession,
        recovery,
        kind: completedInFlight.kind,
      });
    }
  }

  latestSession = await deps.getSessionFromServer(recovery.sessionId);
  return buildRecoveryOutcome({
    completionStatus: COMPLETION_STATUS.CONTINUE_REMAINING,
    session: latestSession,
    recovery,
    kind: "entry_batch",
  });
}

async function executeSingleDocFinalizeTx(
  recovery,
  { teacherId, kind, step, appliesMetadata, clearsEditFlag },
  deps
) {
  const batchId = makeBatchId(recovery.opId, recovery.attempt, step);
  const expectedRevision = recovery.baseRevision + 1;

  recovery.inFlightBatch = {
    kind,
    batchId,
    expectedRevision,
    expectedWarningActive: recovery.initialWarningActive, // immutable operation-level value
    studentIds: [],
    changes: [],
    isFinal: true,
    appliesMetadata: Boolean(appliesMetadata),
    clearsEditFlag: Boolean(clearsEditFlag),
  };

  let txResult;
  try {
    txResult = await deps.runSingleDocTx({
      sessionId: recovery.sessionId,
      teacherId,
      expectedBaseRevision: recovery.baseRevision,
      expectedRevision,
      batchId,
      appliesMetadata: Boolean(appliesMetadata),
      className: recovery.pendingMetadata.className,
      notes: recovery.pendingMetadata.notes,
      clearsEditFlag: Boolean(clearsEditFlag),
    });
  } catch (err) {
    recovery.lastErrorCode = String(err?.code ?? "");
    if (err?.code === "edutrack/session-conflict") {
      throw err;
    }
    throw attachRecoveryToError(err, recovery);
  }

  const completedInFlight = recovery.inFlightBatch;
  recovery.baseRevision = expectedRevision;
  recovery.inFlightBatch = null;
  if (appliesMetadata) {
    recovery.pendingMetadata.hasMetadataChange = false;
  }

  const session = txResult?.session || (await deps.getSessionFromServer(recovery.sessionId));
  return buildRecoveryOutcome({
    completionStatus: classifyFinalCompletionStatus(completedInFlight, recovery),
    session,
    recovery,
    zeroExtraWrites: Boolean(txResult?.alreadyCommitted),
    kind: completedInFlight.kind,
  });
}

/**
 * Pure orchestrator for editing a completed attendance session with immutable
 * initialWarningActive, fixed-length lastBatchId causal tracking, and exact
 * three-flag completion reporting.
 */
export async function runEditCompletedAttendance(
  {
    teacherId,
    session,
    nextEntries,
    className,
    notes = "",
    clearEditInProgressOnComplete = false,
    onProgress,
  },
  deps
) {
  if (!session?.sessionId || session.submissionStatus !== "completed") {
    throw Object.assign(new Error("Only completed sessions can be edited"), {
      code: "edutrack/session-in-progress",
    });
  }
  assertUniqueStudentEntries(nextEntries);

  const sessionId = session.sessionId;
  const [freshSession, freshEntries] = await Promise.all([
    deps.getSessionFromServer(sessionId),
    deps.listEntriesFromServer(teacherId, sessionId),
  ]);

  if (!freshSession) {
    throw makeConflictError("Session does not exist", null, null);
  }
  if (freshSession.submissionStatus !== "completed") {
    throw Object.assign(new Error("Session is in progress"), {
      code: "edutrack/session-in-progress",
      session: freshSession,
    });
  }
  if (Number(freshSession.revision) !== Number(session.revision)) {
    throw makeConflictError(
      "Session was modified on another tab or device",
      freshSession,
      null
    );
  }

  const cleanClassName = String(className || freshSession.className || "").trim();
  const cleanNotes = normalizeSessionNote(notes);
  const prevNotes = normalizeSessionNote(freshSession.notes);
  const hasMetadataChange = cleanNotes !== prevNotes || cleanClassName !== freshSession.className;

  // Captured ONCE per operation — NEVER recalculated during retries or after chunk 0 sets editInProgress: true.
  const initialWarningActive = Boolean(freshSession.editInProgress);

  const plannedBatches = planAtomicEditBatches(
    freshEntries,
    nextEntries,
    freshSession.revision,
    MAX_ENTRIES_PER_BATCH
  );

  // Zero entry ops -> metadata-only transaction (NEVER clears an existing interruption flag).
  if (plannedBatches.length === 0) {
    if (!hasMetadataChange) {
      throw Object.assign(new Error("No changes"), { code: "edutrack/no-changes" });
    }
    const recovery = {
      opId: makeOpId(),
      attempt: 1,
      operationKind: "metadata_only",
      acceptedSavedOnly: false,
      sessionId,
      classId: freshSession.classId,
      dateKey: freshSession.dateKey,
      baseRevision: Number(freshSession.revision),
      initialWarningActive,
      clearFlagOnComplete: false, // metadata-only edits must NEVER clear an interruption warning
      originalTargetIds: new Set(),
      confirmedIds: new Set(),
      alreadyMatchedOnReconcileIds: new Set(),
      pendingById: {},
      pendingMetadata: {
        className: cleanClassName,
        notes: cleanNotes,
        hasMetadataChange: true,
      },
      inFlightBatch: null,
      lastErrorCode: "",
      capturedAt: Date.now(),
    };
    return executeSingleDocFinalizeTx(
      recovery,
      {
        teacherId,
        kind: "metadata_only",
        step: BATCH_STEPS.METADATA_ONLY,
        appliesMetadata: true,
        clearsEditFlag: false,
      },
      deps
    );
  }

  const originalTargetIds = new Set();
  const pendingById = {};
  for (const batch of plannedBatches) {
    for (const change of batch.changes) {
      const normalized = normalizeAttendanceEntry(change.entry);
      originalTargetIds.add(normalized.studentId);
      pendingById[normalized.studentId] = normalized;
    }
  }

  const recovery = {
    opId: makeOpId(),
    attempt: 1,
    operationKind: "edit",
    acceptedSavedOnly: false,
    sessionId,
    classId: freshSession.classId,
    dateKey: freshSession.dateKey,
    baseRevision: Number(freshSession.revision),
    initialWarningActive,
    clearFlagOnComplete: !initialWarningActive || clearEditInProgressOnComplete === true,
    originalTargetIds,
    confirmedIds: new Set(),
    alreadyMatchedOnReconcileIds: new Set(),
    pendingById,
    pendingMetadata: {
      className: cleanClassName,
      notes: cleanNotes,
      hasMetadataChange,
    },
    inFlightBatch: null,
    lastErrorCode: "",
    capturedAt: Date.now(),
  };

  return executeEntryBatches(recovery, plannedBatches, deps, onProgress);
}

/**
 * Dedicated Option A clear-only operation.
 * - Performs zero attendance-entry writes.
 * - Leaves counts, notes, className, and entries completely unchanged.
 * - Updates only editInProgress (deleteField), lastBatchId, revision (+1), updatedAt.
 * - Always reports operationCompleted: true, attendanceRecoveryCompleted: false,
 *   interruptedEditResolved: true, acceptedSavedOnly: true, 0/0/0 counts.
 */
export async function runClearInterruptedEditFlag(
  { teacherId, session, expectedRevision },
  deps
) {
  if (!session?.sessionId || session.submissionStatus !== "completed") {
    throw Object.assign(new Error("Only completed sessions can clear an interrupted edit"), {
      code: "edutrack/session-in-progress",
    });
  }
  if (!session.editInProgress) {
    throw Object.assign(new Error("No active interrupted-edit warning"), {
      code: "edutrack/clear-not-needed",
    });
  }

  const rev = Number(expectedRevision ?? session.revision);
  if (!Number.isInteger(rev) || rev < 1) {
    throw makeConflictError("Invalid expected revision", session, null);
  }

  const recovery = {
    opId: makeOpId(),
    attempt: 1,
    operationKind: "clear_only",
    acceptedSavedOnly: true,
    sessionId: session.sessionId,
    classId: session.classId,
    dateKey: session.dateKey,
    baseRevision: rev,
    initialWarningActive: true, // Option A strictly requires an active interruption flag
    clearFlagOnComplete: true,
    originalTargetIds: new Set(),
    confirmedIds: new Set(),
    alreadyMatchedOnReconcileIds: new Set(),
    pendingById: {},
    pendingMetadata: {
      className: String(session.className ?? "").trim(),
      notes: normalizeSessionNote(session.notes),
      hasMetadataChange: false,
    },
    inFlightBatch: null,
    lastErrorCode: "",
    capturedAt: Date.now(),
  };

  return executeSingleDocFinalizeTx(
    recovery,
    {
      teacherId,
      kind: "clear_only",
      step: BATCH_STEPS.CLEAR_ONLY,
      appliesMetadata: false,
      clearsEditFlag: true,
    },
    deps
  );
}

/**
 * Pure orchestrator for same-tab Option B continuation / lost-ACK resolution.
 * Preserves immutable recovery.initialWarningActive across every attempt.
 */
export async function runContinueInterruptedEdit(
  { teacherId, recovery: incomingRecovery, onProgress },
  deps
) {
  if (!isValidRecoverySnapshot(incomingRecovery)) {
    throw Object.assign(new Error("Recovery snapshot unavailable"), {
      code: "edutrack/recovery-unavailable",
    });
  }

  const recovery = cloneRecoverySnapshot(incomingRecovery);
  if (recovery.attempt >= 999) {
    throw Object.assign(new Error("Recovery attempt limit exceeded"), {
      code: "edutrack/recovery-unavailable",
    });
  }
  recovery.attempt += 1;

  let freshSession;
  let freshEntries;
  try {
    [freshSession, freshEntries] = await Promise.all([
      deps.getSessionFromServer(recovery.sessionId),
      deps.listEntriesFromServer(teacherId, recovery.sessionId),
    ]);
  } catch (err) {
    // Keep original recovery snapshot (including inFlightBatch) intact if server read fails offline.
    recovery.attempt -= 1;
    recovery.lastErrorCode = String(err?.code ?? "");
    throw attachRecoveryToError(err, recovery);
  }

  if (!freshSession) {
    throw makeConflictError("Session does not exist", null, null);
  }
  if (freshSession.teacherId && freshSession.teacherId !== teacherId) {
    throw Object.assign(new Error("Permission denied"), { code: "permission-denied" });
  }
  if (freshSession.submissionStatus !== "completed") {
    throw Object.assign(new Error("Session is not completed"), {
      code: "edutrack/session-in-progress",
      session: freshSession,
    });
  }

  const serverRev = Number(freshSession.revision);
  const inFlight = recovery.inFlightBatch;
  const isClearOnlyOp =
    recovery.operationKind === "clear_only" ||
    recovery.acceptedSavedOnly === true ||
    inFlight?.kind === "clear_only";
  const isMetadataOnlyOp =
    !isClearOnlyOp &&
    (recovery.operationKind === "metadata_only" || inFlight?.kind === "metadata_only");

  if (isClearOnlyOp) {
    recovery.operationKind = "clear_only";
    recovery.acceptedSavedOnly = true;
  } else if (isMetadataOnlyOp) {
    recovery.operationKind = "metadata_only";
    recovery.acceptedSavedOnly = false;
  }

  // Step 1: Resolve uncertain inFlightBatch BEFORE checking freshSession.editInProgress.
  if (inFlight) {
    const isCaseA =
      serverRev === inFlight.expectedRevision &&
      freshSession.lastBatchId === inFlight.batchId;

    const isCaseC =
      serverRev === recovery.baseRevision &&
      freshSession.lastBatchId !== inFlight.batchId;

    if (isCaseA) {
      if (!verifyCaseASanity(inFlight, freshSession, freshEntries, recovery)) {
        throw makeConflictError(
          "Server state did not match the expected batch contents.",
          freshSession,
          null
        );
      }

      promoteIdsToConfirmed(recovery, inFlight.studentIds, false);
      recovery.baseRevision = serverRev;
      recovery.inFlightBatch = null;
      if (inFlight.appliesMetadata) {
        recovery.pendingMetadata.hasMetadataChange = false;
      }

      if (inFlight.isFinal) {
        return buildRecoveryOutcome({
          completionStatus: classifyFinalCompletionStatus(inFlight, recovery),
          session: freshSession,
          recovery,
          zeroExtraWrites: true,
          kind: inFlight.kind,
        });
      }
      // Intermediate batch confirmed committed -> continue to reconciliation & remaining chunks.
    } else if (!isCaseC) {
      // Case B: unexpected revision change or another device's batchId.
      throw makeConflictError(
        "This attendance session was updated on another tab or device.",
        freshSession,
        null
      );
    } else {
      // Case C: causally proven that inFlightBatch did NOT commit.
      recovery.inFlightBatch = null;
    }
  } else if (serverRev !== recovery.baseRevision) {
    throw makeConflictError(
      "This attendance session was updated on another tab or device.",
      freshSession,
      null
    );
  }

  // Dedicated Option A clear_only continuation after Case C (uncommitted failure).
  // Preserves clear_only / acceptedSavedOnly intent across every retry and never
  // reinterprets the operation as zero_batch_finalize / recovery_completed.
  if (isClearOnlyOp) {
    if (
      recovery.originalTargetIds.size !== 0 ||
      recovery.confirmedIds.size !== 0 ||
      Object.keys(recovery.pendingById).length !== 0 ||
      recovery.pendingMetadata.hasMetadataChange
    ) {
      throw makeConflictError(
        "Clear-only recovery state is inconsistent with abandonment semantics.",
        freshSession,
        null
      );
    }
    if (freshSession.editInProgress !== true) {
      throw makeConflictError(
        "The interrupted-edit warning was already cleared on another tab or device.",
        freshSession,
        null
      );
    }
    return executeSingleDocFinalizeTx(
      recovery,
      {
        teacherId,
        kind: "clear_only",
        step: BATCH_STEPS.CLEAR_ONLY,
        appliesMetadata: false,
        clearsEditFlag: true,
      },
      deps
    );
  }

  // Dedicated metadata_only continuation after Case C (uncommitted failure).
  // Preserves metadata_only kind so clean retries return METADATA_SAVED and
  // interrupted-session retries preserve editInProgress: true.
  if (isMetadataOnlyOp) {
    if (
      recovery.originalTargetIds.size !== 0 ||
      recovery.confirmedIds.size !== 0 ||
      Object.keys(recovery.pendingById).length !== 0 ||
      recovery.clearFlagOnComplete !== false
    ) {
      throw makeConflictError(
        "Metadata-only recovery state is inconsistent.",
        freshSession,
        null
      );
    }
    if (!recovery.pendingMetadata.hasMetadataChange) {
      return buildRecoveryOutcome({
        completionStatus: recovery.initialWarningActive
          ? COMPLETION_STATUS.OPERATION_COMPLETED_WARNING_ACTIVE
          : COMPLETION_STATUS.METADATA_SAVED,
        session: freshSession,
        recovery,
        zeroExtraWrites: true,
        kind: "metadata_only",
      });
    }
    return executeSingleDocFinalizeTx(
      recovery,
      {
        teacherId,
        kind: "metadata_only",
        step: BATCH_STEPS.METADATA_ONLY,
        appliesMetadata: true,
        clearsEditFlag: false,
      },
      deps
    );
  }

  // Step 2: Reconcile remaining pendingById entries against freshEntries using single normalizer.
  const { nextPendingById, matchedIds, reconstructedEntries } = reconcilePendingEditChanges(
    freshEntries,
    recovery.pendingById
  );
  if (matchedIds.length > 0) {
    promoteIdsToConfirmed(recovery, matchedIds, true);
  }
  recovery.pendingById = nextPendingById;

  const counts = deriveRecoveryCounts(recovery);

  // Step 3: Guard editInProgress for remaining writes.
  if (recovery.clearFlagOnComplete && recovery.initialWarningActive && !freshSession.editInProgress) {
    if (counts.remainingChanges === 0 && !recovery.pendingMetadata.hasMetadataChange) {
      return buildRecoveryOutcome({
        completionStatus: COMPLETION_STATUS.RECOVERY_COMPLETED,
        session: freshSession,
        recovery,
        zeroExtraWrites: true,
        kind: "zero_batch_finalize",
      });
    }
    throw makeConflictError(
      "The interrupted-edit warning was already cleared on another tab or device.",
      freshSession,
      null
    );
  }
  if (recovery.clearFlagOnComplete && !recovery.initialWarningActive && !freshSession.editInProgress && recovery.confirmedIds.size > 0 && counts.remainingChanges === 0 && !recovery.pendingMetadata.hasMetadataChange) {
    return buildRecoveryOutcome({
      completionStatus: COMPLETION_STATUS.RECOVERY_COMPLETED,
      session: freshSession,
      recovery,
      zeroExtraWrites: true,
      kind: "entry_batch",
    });
  }

  // Step 4: Plan remaining batches against freshEntries starting at serverRev.
  const remainingBatches = planAtomicEditBatches(
    freshEntries,
    reconstructedEntries,
    serverRev,
    MAX_ENTRIES_PER_BATCH
  );

  if (remainingBatches.length > 0) {
    return executeEntryBatches(recovery, remainingBatches, deps, onProgress);
  }

  // Step 5: Zero remaining entry ops.
  const needsMetadata = recovery.pendingMetadata.hasMetadataChange;
  const needsFlagClear = Boolean(recovery.clearFlagOnComplete && freshSession.editInProgress === true);

  if (!needsMetadata && !needsFlagClear) {
    const status = recovery.initialWarningActive && freshSession.editInProgress === true
      ? COMPLETION_STATUS.OPERATION_COMPLETED_WARNING_ACTIVE
      : recovery.confirmedIds.size > 0 && recovery.clearFlagOnComplete
        ? COMPLETION_STATUS.RECOVERY_COMPLETED
        : COMPLETION_STATUS.EDIT_COMPLETED;
    return buildRecoveryOutcome({
      completionStatus: status,
      session: freshSession,
      recovery,
      zeroExtraWrites: true,
      kind: "zero_batch_finalize",
    });
  }

  return executeSingleDocFinalizeTx(
    recovery,
    {
      teacherId,
      kind: "zero_batch_finalize",
      step: BATCH_STEPS.ZERO_BATCH_FINALIZE,
      appliesMetadata: needsMetadata,
      clearsEditFlag: needsFlagClear,
    },
    deps
  );
}
