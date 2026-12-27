/**
 * EduTrack — Teacher-owned daily attendance service (Stage 2B Remediated).
 *
 * Enforces deterministic daily session IDs ({classId}_{YYYY-MM-DD}),
 * atomic single-batch writes for <= 4 students (2 + 4*N <= 18 worst-case calls),
 * zero-count initial 'in_progress' creation + revision-coupled atomic chunks
 * (<= 4 entries, 2 + 4*K <= 18 worst-case calls) for > 4 students and resumes,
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
  normalizeAttendanceEntry,
  normalizeSessionNote,
  runEditCompletedAttendance,
  runClearInterruptedEditFlag,
  runContinueInterruptedEdit,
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
  const normalized = normalizeAttendanceEntry(entry);
  const payload = {
    studentId: normalized.studentId,
    sessionId,
    classId,
    teacherId,
    dateKey,
    studentName: normalized.studentName,
    status: normalized.status,
    markedAt: serverTimestamp(),
  };
  if (normalized.note) payload.note = normalized.note;
  return payload;
}

function buildEntryUpdatePayload(entry) {
  const normalized = normalizeAttendanceEntry(entry);
  return {
    studentName: normalized.studentName,
    status: normalized.status,
    note: normalized.note ? normalized.note : deleteField(),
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
 * - <= 4 students: single atomic writeBatch creating completed session + all entries (2 + 4*N <= 18 worst-case calls).
 * - > 4 students: transaction creates zero-count 'in_progress' session (revision: 1),
 *   then writes revision-coupled atomic chunks <= 4 (2 + 4*K <= 18 worst-case calls/chunk) with cumulative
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

  // Path A: <= 4 students — single atomic batch (2 + 4*N <= 18 worst-case calls).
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

  // Path B: > 4 students — transaction creates zero-count 'in_progress' session (revision 1),
  // followed by revision-coupled chunks (<= 4 entries) updating cumulative union counts atomically.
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
 * entries, writes revision-coupled chunks (<= 4 entries, 2 + 4*K <= 18 worst-case calls), and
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

const firestoreRecoveryDeps = {
  getSessionFromServer: getAttendanceSessionFromServer,
  listEntriesFromServer: listSessionEntriesFromServer,

  async commitEntryBatch({ sessionId, sessionUpdate, changes }) {
    const sessionRef = doc(db, "attendanceSessions", sessionId);
    const batch = writeBatch(db);

    const parentPayload = {
      presentCount: sessionUpdate.presentCount,
      lateCount: sessionUpdate.lateCount,
      absentCount: sessionUpdate.absentCount,
      totalStudents: sessionUpdate.totalStudents,
      submissionStatus: SESSION_STATUS.COMPLETED,
      revision: sessionUpdate.revision,
      lastBatchId: sessionUpdate.lastBatchId,
      updatedAt: serverTimestamp(),
    };

    if (sessionUpdate.editInProgress === true) {
      parentPayload.editInProgress = true;
    } else if (sessionUpdate.clearEditInProgress === true) {
      parentPayload.editInProgress = deleteField();
    }

    if (Object.prototype.hasOwnProperty.call(sessionUpdate, "className")) {
      parentPayload.className = String(sessionUpdate.className ?? "").trim();
    }
    if (Object.prototype.hasOwnProperty.call(sessionUpdate, "notes")) {
      const cleanNotes = normalizeSessionNote(sessionUpdate.notes);
      parentPayload.notes = cleanNotes ? cleanNotes : deleteField();
    }

    batch.update(sessionRef, parentPayload);

    for (const change of changes) {
      if (change.op !== "update") {
        throw Object.assign(
          new Error("Cannot create new attendance entries in a completed session"),
          { code: "permission-denied" }
        );
      }
      const entryRef = doc(db, "attendanceSessions", sessionId, "entries", change.entry.studentId);
      batch.update(entryRef, buildEntryUpdatePayload(change.entry));
    }

    await batch.commit();
  },

  async runSingleDocTx({
    sessionId,
    teacherId,
    expectedBaseRevision,
    expectedRevision,
    batchId,
    appliesMetadata,
    className,
    notes,
    clearsEditFlag,
  }) {
    const sessionRef = doc(db, "attendanceSessions", sessionId);

    return runTransaction(db, async (tx) => {
      const snap = await tx.get(sessionRef);
      if (!snap.exists()) {
        throw Object.assign(new Error("Session does not exist"), {
          code: "edutrack/session-conflict",
          session: null,
        });
      }

      const data = snap.data();
      const freshSession = { ...data, sessionId };

      if (data.teacherId !== teacherId) {
        throw Object.assign(new Error("Permission denied"), { code: "permission-denied" });
      }
      if (data.submissionStatus !== SESSION_STATUS.COMPLETED) {
        throw Object.assign(new Error("Session is in progress"), {
          code: "edutrack/session-in-progress",
          session: freshSession,
        });
      }

      // Case A idempotency: this exact transaction already committed on the server.
      if (Number(data.revision) === expectedRevision && data.lastBatchId === batchId) {
        return { alreadyCommitted: true, session: freshSession };
      }

      if (Number(data.revision) !== expectedBaseRevision) {
        throw Object.assign(new Error("Session was modified on another tab or device"), {
          code: "edutrack/session-conflict",
          session: freshSession,
        });
      }

      if (clearsEditFlag && !data.editInProgress) {
        throw Object.assign(
          new Error("The interrupted-edit warning was already cleared on another tab or device."),
          {
            code: "edutrack/session-conflict",
            session: freshSession,
          }
        );
      }

      // Strict minimal payload: clear_only writes ONLY editInProgress, lastBatchId, revision, updatedAt.
      const updatePayload = {
        revision: expectedRevision,
        lastBatchId: batchId,
        updatedAt: serverTimestamp(),
      };
      if (clearsEditFlag) {
        updatePayload.editInProgress = deleteField();
      }
      if (appliesMetadata) {
        updatePayload.className = String(className ?? "").trim();
        const cleanNotes = normalizeSessionNote(notes);
        updatePayload.notes = cleanNotes ? cleanNotes : deleteField();
      }

      tx.update(sessionRef, updatePayload);
      return { alreadyCommitted: false, session: null };
    });
  },
};

/**
 * Intentionally edit a 'completed' attendance session using fresh server-verified data,
 * fixed-length lastBatchId causal tracking, immutable initialWarningActive, and
 * three-flag completion reporting.
 */
export async function editCompletedAttendance(params) {
  return runEditCompletedAttendance(params, firestoreRecoveryDeps);
}

/**
 * Dedicated Option A clear-only action: accepts already-saved server attendance and
 * clears editInProgress without altering notes, className, counts, or entries.
 */
export async function clearInterruptedEditFlag(params) {
  return runClearInterruptedEditFlag(params, firestoreRecoveryDeps);
}

/**
 * Same-tab Option B continuation: resolves uncertain inFlightBatch via Case A/B/C
 * before reconciling remaining entries and completing the operation.
 */
export async function continueInterruptedEdit(params) {
  return runContinueInterruptedEdit(params, firestoreRecoveryDeps);
}
