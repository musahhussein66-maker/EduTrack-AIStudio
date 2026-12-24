/**
 * EduTrack — Teacher-owned daily attendance service (Stage 2B Remediated).
 *
 * Enforces deterministic daily session IDs ({classId}_{YYYY-MM-DD}),
 * atomic single-batch writes for <= 15 students (4 + N <= 19 calls),
 * zero-count initial 'in_progress' creation + revision-coupled atomic chunks
 * (<= 15 entries, 4 + K <= 19 calls) for > 15 students and resumes,
 * server-verified reads for resume/edit flows, duplicate studentId rejection,
 * and explicit 'editInProgress' tracking for interrupted multi-batch edits.
 */
import {
  db,
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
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
  assertUniqueStudentEntries,
  buildSessionId,
  computeEntryCounts,
  planInProgressChunks,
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
    studentId: String(entry.studentId).trim(),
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

/** Fetch a single attendance session strictly from the Firestore server (bypasses local cache). */
export async function getAttendanceSessionFromServer(sessionId) {
  const snap = await getDocFromServer(doc(db, "attendanceSessions", sessionId));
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

/** List all student entries strictly from the Firestore server (bypasses local cache). */
export async function listSessionEntriesFromServer(teacherId, sessionId) {
  const q = query(
    collection(db, "attendanceSessions", sessionId, "entries"),
    where("teacherId", "==", teacherId),
    orderBy("studentName", "asc")
  );
  const snap = await getDocsFromServer(q);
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
 * - Rejects empty or duplicate studentId entries before counting or writing.
 * - Rejects duplicates if a session already exists on the server for {classId}_{dateKey}.
 * - <= 15 students: single atomic writeBatch creating completed session + all entries (4 + N <= 19 calls).
 * - > 15 students: transaction creates zero-count 'in_progress' session (revision: 1),
 *   then writes revision-coupled atomic chunks <= 15 (4 + K <= 19 calls/chunk) with cumulative
 *   union counts, transitioning to 'completed' atomically on the final chunk.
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
  assertUniqueStudentEntries(entries);

  const sessionId = buildSessionId(classId, dateKey);
  const sessionRef = doc(db, "attendanceSessions", sessionId);
  const cleanClassName = String(className ?? "").trim();
  const cleanNotes = String(notes ?? "").trim();

  // Server-verified pre-check against accidental duplicate submission.
  const existing = await getAttendanceSessionFromServer(sessionId);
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

  // Path A: <= 15 students — single atomic batch (4 + N <= 19 calls).
  if (entries.length <= MAX_ENTRIES_PER_BATCH) {
    const counts = computeEntryCounts(entries);
    if (counts.totalStudents < 1) {
      throw Object.assign(new Error("No active students"), { code: "edutrack/no-active-students" });
    }

    const sessionPayload = {
      sessionId,
      teacherId,
      classId,
      className: cleanClassName,
      dateKey,
      ...counts,
      submissionStatus: SESSION_STATUS.COMPLETED,
      revision: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (cleanNotes) sessionPayload.notes = cleanNotes;

    const batch = writeBatch(db);
    batch.set(sessionRef, sessionPayload);

    for (const entry of entries) {
      const cleanId = String(entry.studentId).trim();
      const entryRef = doc(db, "attendanceSessions", sessionId, "entries", cleanId);
      batch.set(
        entryRef,
        buildEntryCreatePayload({ teacherId, classId, sessionId, dateKey, entry })
      );
    }

    await batch.commit();
    return getAttendanceSessionFromServer(sessionId);
  }

  // Path B: > 15 students — transaction creates zero-count 'in_progress' session (revision 1),
  // followed by revision-coupled chunks (<= 15 entries) updating cumulative union counts atomically.
  const { batches } = planInProgressChunks([], entries, 1, MAX_ENTRIES_PER_BATCH);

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
      sessionId,
      teacherId,
      classId,
      className: cleanClassName,
      dateKey,
      totalStudents: 0,
      presentCount: 0,
      lateCount: 0,
      absentCount: 0,
      submissionStatus: SESSION_STATUS.IN_PROGRESS,
      revision: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  });

  let savedCount = 0;
  for (let i = 0; i < batches.length; i += 1) {
    const plan = batches[i];
    const batch = writeBatch(db);

    const sessionUpdate = {
      ...plan.counts,
      submissionStatus: plan.submissionStatus,
      revision: plan.revision,
      updatedAt: serverTimestamp(),
    };
    if (plan.isFinal && cleanNotes) {
      sessionUpdate.notes = cleanNotes;
    }
    batch.update(sessionRef, sessionUpdate);

    for (const op of plan.changes) {
      const entryRef = doc(db, "attendanceSessions", sessionId, "entries", op.entry.studentId);
      batch.set(
        entryRef,
        buildEntryCreatePayload({ teacherId, classId, sessionId, dateKey, entry: op.entry })
      );
    }

    await batch.commit();
    savedCount += plan.changes.length;
    if (typeof onProgress === "function") {
      onProgress({
        saved: savedCount,
        total: entries.length,
        chunk: i + 1,
        chunks: batches.length,
      });
    }
  }

  return getAttendanceSessionFromServer(sessionId);
}

/**
 * Resume an interrupted 'in_progress' attendance submission using fresh server state.
 * Computes cumulative union counts across all previously saved entries plus pending
 * entries, writes revision-coupled chunks (<= 15 entries, 4 + K <= 19 calls), and
 * finalizes 'completed' atomically on the final chunk. Rejects finalizing with zero entries.
 */
export async function resumeInProgressAttendance({
  teacherId,
  session,
  className,
  entries,
  notes = "",
  onProgress,
}) {
  if (!session?.sessionId || session.submissionStatus !== SESSION_STATUS.IN_PROGRESS) {
    throw Object.assign(new Error("Session is not in progress"), {
      code: "edutrack/session-already-completed",
    });
  }
  if (!Array.isArray(entries) || entries.length === 0) {
    throw Object.assign(new Error("No active students"), { code: "edutrack/no-active-students" });
  }
  assertUniqueStudentEntries(entries);

  const sessionId = session.sessionId;
  const sessionRef = doc(db, "attendanceSessions", sessionId);

  // Always read authoritative server state before planning resume chunks.
  const [freshSession, freshExistingEntries] = await Promise.all([
    getAttendanceSessionFromServer(sessionId),
    listSessionEntriesFromServer(teacherId, sessionId),
  ]);

  if (!freshSession) {
    throw Object.assign(new Error("Session does not exist"), {
      code: "edutrack/session-conflict",
    });
  }
  if (freshSession.submissionStatus !== SESSION_STATUS.IN_PROGRESS) {
    throw Object.assign(new Error("Session already completed"), {
      code: "edutrack/session-already-completed",
      session: freshSession,
    });
  }

  const { batches, finalCounts, totalUnionCount } = planInProgressChunks(
    freshExistingEntries,
    entries,
    freshSession.revision,
    MAX_ENTRIES_PER_BATCH
  );

  const cleanClassName = String(className || freshSession.className || "").trim();
  const cleanNotes = String(notes ?? "").trim();

  // If all entries were already committed prior to interruption, finalize with union counts.
  if (batches.length === 0) {
    await updateDoc(sessionRef, {
      className: cleanClassName,
      ...finalCounts,
      notes: cleanNotes ? cleanNotes : deleteField(),
      submissionStatus: SESSION_STATUS.COMPLETED,
      revision: (Number(freshSession.revision) || 1) + 1,
      updatedAt: serverTimestamp(),
    });
    return getAttendanceSessionFromServer(sessionId);
  }

  let savedCount = freshExistingEntries.length;
  for (let i = 0; i < batches.length; i += 1) {
    const plan = batches[i];
    const batch = writeBatch(db);

    const sessionUpdate = {
      ...plan.counts,
      submissionStatus: plan.submissionStatus,
      revision: plan.revision,
      updatedAt: serverTimestamp(),
    };
    if (plan.isFinal) {
      sessionUpdate.className = cleanClassName;
      sessionUpdate.notes = cleanNotes ? cleanNotes : deleteField();
    }
    batch.update(sessionRef, sessionUpdate);

    for (const item of plan.changes) {
      const entryRef = doc(db, "attendanceSessions", sessionId, "entries", item.entry.studentId);
      if (item.op === "create") {
        batch.set(
          entryRef,
          buildEntryCreatePayload({
            teacherId,
            classId: freshSession.classId,
            sessionId,
            dateKey: freshSession.dateKey,
            entry: item.entry,
          })
        );
      } else {
        batch.update(entryRef, buildEntryUpdatePayload(item.entry));
      }
    }

    await batch.commit();
    savedCount = plan.counts.totalStudents;
    if (typeof onProgress === "function") {
      onProgress({
        saved: savedCount,
        total: totalUnionCount,
        chunk: i + 1,
        chunks: batches.length,
      });
    }
  }

  return getAttendanceSessionFromServer(sessionId);
}

/**
 * Intentionally edit a 'completed' attendance session using fresh server-verified data.
 * - Rejects edits against 'in_progress' sessions.
 * - Detects concurrent modifications via optimistic revision check against server state.
 * - Rejects duplicate studentId inputs before counting or batching.
 * - Commits <= 15 entries per atomic batch with parent revision + 1 (4 + M <= 19 calls).
 * - Sets editInProgress: true on intermediate chunks of multi-batch edits and clears it
 *   (along with deferred notes/className updates) on the final chunk so interrupted bulk
 *   edits never silently appear as cleanly completed edits.
 */
export async function editCompletedAttendance({
  teacherId,
  session,
  nextEntries,
  className,
  notes = "",
  confirmClearInterruptedEdit = false,
  onProgress,
}) {
  if (!session?.sessionId || session.submissionStatus !== SESSION_STATUS.COMPLETED) {
    throw Object.assign(new Error("Only completed sessions can be edited"), {
      code: "edutrack/session-in-progress",
    });
  }
  assertUniqueStudentEntries(nextEntries);

  const sessionId = session.sessionId;
  const sessionRef = doc(db, "attendanceSessions", sessionId);

  // Fetch authoritative server state instead of trusting caller/cache snapshots.
  const [freshSession, freshEntries] = await Promise.all([
    getAttendanceSessionFromServer(sessionId),
    listSessionEntriesFromServer(teacherId, sessionId),
  ]);

  if (!freshSession) {
    throw Object.assign(new Error("Session does not exist"), {
      code: "edutrack/session-conflict",
    });
  }
  if (freshSession.submissionStatus !== SESSION_STATUS.COMPLETED) {
    throw Object.assign(new Error("Session is in progress"), {
      code: "edutrack/session-in-progress",
      session: freshSession,
    });
  }
  if (Number(freshSession.revision) !== Number(session.revision)) {
    throw Object.assign(new Error("Session was modified on another tab or device"), {
      code: "edutrack/session-conflict",
      session: freshSession,
    });
  }

  const cleanClassName = String(className || freshSession.className || "").trim();
  const cleanNotes = String(notes ?? "").trim();
  const prevNotes = String(freshSession.notes ?? "").trim();

  const plannedBatches = planAtomicEditBatches(
    freshEntries,
    nextEntries,
    freshSession.revision,
    MAX_ENTRIES_PER_BATCH
  );

  if (plannedBatches.length === 0) {
    const clearingInterrupted = Boolean(freshSession.editInProgress && confirmClearInterruptedEdit);
    const metadataChanged = cleanNotes !== prevNotes || cleanClassName !== freshSession.className;

    if (!metadataChanged && !clearingInterrupted) {
      throw Object.assign(new Error("No changes"), { code: "edutrack/no-changes" });
    }

    const updatePayload = {
      className: cleanClassName,
      notes: cleanNotes ? cleanNotes : deleteField(),
      editInProgress: deleteField(),
      revision: (Number(freshSession.revision) || 1) + 1,
      updatedAt: serverTimestamp(),
    };
    await updateDoc(sessionRef, updatePayload);
    return getAttendanceSessionFromServer(sessionId);
  }

  let updatedCount = 0;
  const totalChanges = plannedBatches.reduce((sum, b) => sum + b.changes.length, 0);

  for (let i = 0; i < plannedBatches.length; i += 1) {
    const plan = plannedBatches[i];
    const batch = writeBatch(db);

    const sessionUpdate = {
      ...plan.counts,
      submissionStatus: SESSION_STATUS.COMPLETED,
      revision: plan.revision,
      editInProgress: plan.isIntermediate ? true : deleteField(),
      updatedAt: serverTimestamp(),
    };

    // Apply session-level metadata only on the final batch so failed intermediate
    // chunks never prematurely mutate className or notes.
    if (plan.isFinal) {
      sessionUpdate.className = cleanClassName;
      sessionUpdate.notes = cleanNotes ? cleanNotes : deleteField();
    }

    batch.update(sessionRef, sessionUpdate);

    for (const change of plan.changes) {
      const entryRef = doc(db, "attendanceSessions", sessionId, "entries", change.entry.studentId);
      if (change.op === "create") {
        batch.set(
          entryRef,
          buildEntryCreatePayload({
            teacherId,
            classId: freshSession.classId,
            sessionId,
            dateKey: freshSession.dateKey,
            entry: change.entry,
          })
        );
      } else {
        batch.update(entryRef, buildEntryUpdatePayload(change.entry));
      }
    }

    try {
      await batch.commit();
    } catch (err) {
      if (updatedCount > 0) {
        throw Object.assign(err, {
          partialEditCommitted: true,
          savedChanges: updatedCount,
          totalChanges,
          remainingChanges: totalChanges - updatedCount,
        });
      }
      throw err;
    }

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

  return getAttendanceSessionFromServer(sessionId);
}
