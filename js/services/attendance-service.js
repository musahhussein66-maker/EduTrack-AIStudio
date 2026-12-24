/**
 * EduTrack — Teacher-owned daily attendance service (Stage 2B).
 *
 * Enforces deterministic daily session IDs ({classId}_{YYYY-MM-DD}),
 * atomic single-batch writes for <= 15 students (4 + N <= 19 calls),
 * resumable chunked writes (in_progress -> chunks <= 15 -> completed) for > 15
 * students, and atomic revision-coupled edits on completed sessions.
 */
import {
  db,
  collection,
  doc,
  getDoc,
  getDocs,
  updateDoc,
  deleteField,
  query,
  orderBy,
  limit,
  where,
  writeBatch,
  runTransaction,
  serverTimestamp,
} from "../firebase.js";
import {
  MAX_ENTRIES_PER_BATCH,
  buildSessionId,
  chunkArray,
  computeEntryCounts,
  planAtomicEditBatches,
} from "../utils/attendance-stats.js";

export const ATTENDANCE_STATUS = Object.freeze({
  PRESENT: "present",
  LATE: "late",
  ABSENT: "absent",
});

export const SESSION_STATUS = Object.freeze({
  IN_PROGRESS: "in_progress",
  COMPLETED: "completed",
});

function buildEntryCreatePayload({ teacherId, classId, sessionId, dateKey, entry }) {
  const payload = {
    studentId: entry.studentId,
    sessionId,
    classId,
    teacherId,
    dateKey,
    studentName: String(entry.studentName ?? "").trim(),
    status: entry.status,
    markedAt: serverTimestamp(),
  };
  const cleanNote = String(entry.note ?? "").trim();
  if (cleanNote) payload.note = cleanNote;
  return payload;
}

function buildEntryUpdatePayload(entry) {
  const cleanNote = String(entry.note ?? "").trim();
  return {
    studentName: String(entry.studentName ?? "").trim(),
    status: entry.status,
    note: cleanNote ? cleanNote : deleteField(),
    markedAt: serverTimestamp(),
  };
}

/** Fetch a single deterministic attendance session by ID, or null if it does not exist. */
export async function getAttendanceSession(sessionId) {
  const snap = await getDoc(doc(db, "attendanceSessions", sessionId));
  return snap.exists() ? { ...snap.data(), sessionId: snap.id } : null;
}

/** List all student entries for a teacher-owned attendance session, ordered by student name. */
export async function listSessionEntries(teacherId, sessionId) {
  const q = query(
    collection(db, "attendanceSessions", sessionId, "entries"),
    where("teacherId", "==", teacherId),
    orderBy("studentName", "asc")
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ ...d.data(), studentId: d.id }));
}

/** List all attendance sessions (both completed and in_progress) for a teacher on a given dateKey. */
export async function listTodayAttendanceSessions(teacherId, dateKey) {
  const q = query(
    collection(db, "attendanceSessions"),
    where("teacherId", "==", teacherId),
    where("dateKey", "==", dateKey),
    orderBy("createdAt", "desc")
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ ...d.data(), sessionId: d.id }));
}

/** List recent attendance sessions for a teacher, optionally filtered by classId. */
export async function listRecentAttendanceSessions(
  teacherId,
  { classId = "", maxResults = 30 } = {}
) {
  const sessionsCol = collection(db, "attendanceSessions");
  const q = classId
    ? query(
        sessionsCol,
        where("teacherId", "==", teacherId),
        where("classId", "==", classId),
        orderBy("dateKey", "desc"),
        limit(maxResults)
      )
    : query(
        sessionsCol,
        where("teacherId", "==", teacherId),
        orderBy("dateKey", "desc"),
        orderBy("createdAt", "desc"),
        limit(maxResults)
      );

  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ ...d.data(), sessionId: d.id }));
}

/**
 * Submit a brand-new daily attendance session for a class.
 * - Rejects duplicates if a session already exists for {classId}_{dateKey}.
 * - <= 15 students: single atomic writeBatch creating completed session + all entries (4 + N <= 19 calls).
 * - > 15 students: transaction creates 'in_progress' session (2 calls), writes entry chunks <= 15
 *   (3 + K <= 18 calls/chunk), then finalizes to 'completed' (2 calls).
 */
export async function submitNewAttendance({
  teacherId,
  classId,
  className,
  dateKey,
  entries,
  notes = "",
  onProgress,
}) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw Object.assign(new Error("No active students"), { code: "edutrack/no-active-students" });
  }

  const sessionId = buildSessionId(classId, dateKey);
  const sessionRef = doc(db, "attendanceSessions", sessionId);
  const cleanClassName = String(className ?? "").trim();
  const cleanNotes = String(notes ?? "").trim();
  const counts = computeEntryCounts(entries);

  // Guard against accidental duplicate submission before writing.
  const existing = await getAttendanceSession(sessionId);
  if (existing) {
    if (existing.submissionStatus === SESSION_STATUS.IN_PROGRESS) {
      throw Object.assign(new Error("Session in progress"), {
        code: "edutrack/session-in-progress",
        session: existing,
      });
    }
    throw Object.assign(new Error("Session already completed"), {
      code: "edutrack/session-already-completed",
      session: existing,
    });
  }

  const baseSessionDoc = {
    sessionId,
    teacherId,
    classId,
    className: cleanClassName,
    dateKey,
    ...counts,
    revision: 1,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (cleanNotes) baseSessionDoc.notes = cleanNotes;

  // Path A: <= 15 students — single atomic batch (4 + N <= 19 calls).
  if (entries.length <= MAX_ENTRIES_PER_BATCH) {
    const batch = writeBatch(db);
    batch.set(sessionRef, {
      ...baseSessionDoc,
      submissionStatus: SESSION_STATUS.COMPLETED,
    });

    for (const entry of entries) {
      const entryRef = doc(db, "attendanceSessions", sessionId, "entries", entry.studentId);
      batch.set(
        entryRef,
        buildEntryCreatePayload({ teacherId, classId, sessionId, dateKey, entry })
      );
    }

    await batch.commit();
    return getAttendanceSession(sessionId);
  }

  // Path B: > 15 students — transactional 'in_progress' create -> chunks <= 15 -> 'completed'.
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(sessionRef);
    if (snap.exists()) {
      const data = snap.data();
      throw Object.assign(new Error("Session already exists"), {
        code:
          data.submissionStatus === SESSION_STATUS.IN_PROGRESS
            ? "edutrack/session-in-progress"
            : "edutrack/session-already-completed",
        session: { ...data, sessionId },
      });
    }
    tx.set(sessionRef, {
      ...baseSessionDoc,
      submissionStatus: SESSION_STATUS.IN_PROGRESS,
    });
  });

  const chunks = chunkArray(entries, MAX_ENTRIES_PER_BATCH);
  let savedCount = 0;
  for (let i = 0; i < chunks.length; i += 1) {
    const batch = writeBatch(db);
    for (const entry of chunks[i]) {
      const entryRef = doc(db, "attendanceSessions", sessionId, "entries", entry.studentId);
      batch.set(
        entryRef,
        buildEntryCreatePayload({ teacherId, classId, sessionId, dateKey, entry })
      );
    }
    await batch.commit();
    savedCount += chunks[i].length;
    if (typeof onProgress === "function") {
      onProgress({ saved: savedCount, total: entries.length, chunk: i + 1, chunks: chunks.length });
    }
  }

  await updateDoc(sessionRef, {
    submissionStatus: SESSION_STATUS.COMPLETED,
    revision: 2,
    updatedAt: serverTimestamp(),
  });

  return getAttendanceSession(sessionId);
}

/**
 * Resume an interrupted 'in_progress' attendance submission, writing remaining or updated
 * student entries in <= 15-entry chunks before finalizing submissionStatus to 'completed'.
 */
export async function resumeInProgressAttendance({
  teacherId,
  session,
  className,
  entries,
  notes = "",
  onProgress,
}) {
  if (!session || session.submissionStatus !== SESSION_STATUS.IN_PROGRESS) {
    throw Object.assign(new Error("Session is not in progress"), {
      code: "edutrack/session-already-completed",
    });
  }

  const sessionId = session.sessionId;
  const sessionRef = doc(db, "attendanceSessions", sessionId);
  const existingEntries = await listSessionEntries(teacherId, sessionId);
  const existingMap = new Map(existingEntries.map((e) => [e.studentId, e]));

  const pendingOps = [];
  for (const entry of entries) {
    const prev = existingMap.get(entry.studentId);
    const cleanNote = String(entry.note ?? "").trim();
    const cleanName = String(entry.studentName ?? "").trim();
    if (!prev) {
      pendingOps.push({ op: "create", entry });
    } else if (
      prev.status !== entry.status ||
      String(prev.note ?? "").trim() !== cleanNote ||
      prev.studentName !== cleanName
    ) {
      pendingOps.push({ op: "update", entry });
    }
  }

  const chunks = chunkArray(pendingOps, MAX_ENTRIES_PER_BATCH);
  let savedCount = entries.length - pendingOps.length;
  for (let i = 0; i < chunks.length; i += 1) {
    const batch = writeBatch(db);
    for (const item of chunks[i]) {
      const entryRef = doc(db, "attendanceSessions", sessionId, "entries", item.entry.studentId);
      if (item.op === "create") {
        batch.set(
          entryRef,
          buildEntryCreatePayload({
            teacherId,
            classId: session.classId,
            sessionId,
            dateKey: session.dateKey,
            entry: item.entry,
          })
        );
      } else {
        batch.update(entryRef, buildEntryUpdatePayload(item.entry));
      }
    }
    await batch.commit();
    savedCount += chunks[i].length;
    if (typeof onProgress === "function") {
      onProgress({ saved: savedCount, total: entries.length, chunk: i + 1, chunks: chunks.length });
    }
  }

  const counts = computeEntryCounts(entries);
  const cleanNotes = String(notes ?? "").trim();
  await updateDoc(sessionRef, {
    className: String(className || session.className || "").trim(),
    ...counts,
    notes: cleanNotes ? cleanNotes : deleteField(),
    submissionStatus: SESSION_STATUS.COMPLETED,
    revision: (Number(session.revision) || 1) + 1,
    updatedAt: serverTimestamp(),
  });

  return getAttendanceSession(sessionId);
}

/**
 * Intentionally edit a 'completed' attendance session.
 * Every modified or newly added entry is committed atomically in the exact same
 * writeBatch as a parent session revision bump (+1) and updated summary counts
 * (4 + M <= 19 calls per batch).
 */
export async function editCompletedAttendance({
  teacherId,
  session,
  existingEntries,
  nextEntries,
  className,
  notes = "",
  onProgress,
}) {
  const sessionId = session.sessionId;
  const sessionRef = doc(db, "attendanceSessions", sessionId);
  const cleanClassName = String(className || session.className || "").trim();
  const cleanNotes = String(notes ?? "").trim();
  const prevNotes = String(session.notes ?? "").trim();

  const plannedBatches = planAtomicEditBatches(
    existingEntries,
    nextEntries,
    session.revision,
    MAX_ENTRIES_PER_BATCH
  );

  if (plannedBatches.length === 0) {
    if (cleanNotes === prevNotes && cleanClassName === session.className) {
      throw Object.assign(new Error("No changes"), { code: "edutrack/no-changes" });
    }
    await updateDoc(sessionRef, {
      className: cleanClassName,
      notes: cleanNotes ? cleanNotes : deleteField(),
      revision: (Number(session.revision) || 1) + 1,
      updatedAt: serverTimestamp(),
    });
    return getAttendanceSession(sessionId);
  }

  let updatedCount = 0;
  const totalChanges = plannedBatches.reduce((sum, b) => sum + b.changes.length, 0);

  for (let i = 0; i < plannedBatches.length; i += 1) {
    const plan = plannedBatches[i];
    const batch = writeBatch(db);

    batch.update(sessionRef, {
      className: cleanClassName,
      ...plan.counts,
      submissionStatus: SESSION_STATUS.COMPLETED,
      revision: plan.revision,
      notes: cleanNotes ? cleanNotes : deleteField(),
      updatedAt: serverTimestamp(),
    });

    for (const change of plan.changes) {
      const entryRef = doc(db, "attendanceSessions", sessionId, "entries", change.entry.studentId);
      if (change.op === "create") {
        batch.set(
          entryRef,
          buildEntryCreatePayload({
            teacherId,
            classId: session.classId,
            sessionId,
            dateKey: session.dateKey,
            entry: change.entry,
          })
        );
      } else {
        batch.update(entryRef, buildEntryUpdatePayload(change.entry));
      }
    }

    await batch.commit();
    updatedCount += plan.changes.length;
    if (typeof onProgress === "function") {
      onProgress({
        saved: updatedCount,
        total: totalChanges,
        chunk: i + 1,
        chunks: plannedBatches.length,
      });
    }
  }

  return getAttendanceSession(sessionId);
}
