/**
 * EduTrack — Teacher-owned classes and student roster service (Stage 2B).
 *
 * All queries explicitly filter by teacherId == signed-in teacher UID to align
 * with firestore.rules. Active student counts are derived directly from real
 * student documents (never stored as a client-mutable counter on class docs).
 */
import {
  db,
  collection,
  doc,
  getDocs,
  getCountFromServer,
  setDoc,
  updateDoc,
  deleteField,
  query,
  orderBy,
  where,
  serverTimestamp,
} from "../firebase.js";

/** List classes owned by a teacher, ordered alphabetically by name. */
export async function listTeacherClasses(teacherId, { includeArchived = false } = {}) {
  const classesCol = collection(db, "classes");
  if (!includeArchived) {
    const q = query(
      classesCol,
      where("teacherId", "==", teacherId),
      where("isArchived", "==", false),
      orderBy("name", "asc")
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ ...d.data(), classId: d.id }));
  }

  const [activeSnap, archivedSnap] = await Promise.all([
    getDocs(
      query(
        classesCol,
        where("teacherId", "==", teacherId),
        where("isArchived", "==", false),
        orderBy("name", "asc")
      )
    ),
    getDocs(
      query(
        classesCol,
        where("teacherId", "==", teacherId),
        where("isArchived", "==", true),
        orderBy("name", "asc")
      )
    ),
  ]);

  return [
    ...activeSnap.docs.map((d) => ({ ...d.data(), classId: d.id })),
    ...archivedSnap.docs.map((d) => ({ ...d.data(), classId: d.id })),
  ];
}

/**
 * Count active students in a class directly from Firestore student documents.
 * Falls back to getDocs count if server aggregation is temporarily unavailable offline.
 */
export async function countActiveStudents(teacherId, classId) {
  const activeQuery = query(
    collection(db, "classes", classId, "students"),
    where("teacherId", "==", teacherId),
    where("status", "==", "active")
  );
  try {
    const agg = await getCountFromServer(activeQuery);
    return agg.data().count;
  } catch {
    const snap = await getDocs(activeQuery);
    return snap.size;
  }
}

/** List students belonging to a teacher-owned class, ordered alphabetically. */
export async function listClassStudents(teacherId, classId, { activeOnly = false } = {}) {
  const studentsCol = collection(db, "classes", classId, "students");
  const q = activeOnly
    ? query(
        studentsCol,
        where("teacherId", "==", teacherId),
        where("status", "==", "active"),
        orderBy("fullName", "asc")
      )
    : query(
        studentsCol,
        where("teacherId", "==", teacherId),
        orderBy("fullName", "asc")
      );

  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ ...d.data(), studentId: d.id }));
}

/** Create a new active class owned by the signed-in teacher. */
export async function createClass(teacherId, { name, subject = "", gradeLevel = "", academicYear = "" }) {
  const cleanName = String(name ?? "").trim();
  const cleanSubject = String(subject ?? "").trim();
  const cleanGrade = String(gradeLevel ?? "").trim();
  const cleanYear = String(academicYear ?? "").trim();

  const ref = doc(collection(db, "classes"));
  const payload = {
    classId: ref.id,
    teacherId,
    name: cleanName,
    isArchived: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (cleanSubject) payload.subject = cleanSubject;
  if (cleanGrade) payload.gradeLevel = cleanGrade;
  if (cleanYear) payload.academicYear = cleanYear;

  await setDoc(ref, payload);
  return { ...payload, createdAt: null, updatedAt: null };
}

/** Update editable details or archive/restore a teacher-owned class. */
export async function updateClass(
  classId,
  { name, subject, gradeLevel, academicYear, isArchived }
) {
  const updates = {
    updatedAt: serverTimestamp(),
  };

  if (name !== undefined) {
    updates.name = String(name ?? "").trim();
  }
  if (subject !== undefined) {
    const cleanSubject = String(subject ?? "").trim();
    updates.subject = cleanSubject ? cleanSubject : deleteField();
  }
  if (gradeLevel !== undefined) {
    const cleanGrade = String(gradeLevel ?? "").trim();
    updates.gradeLevel = cleanGrade ? cleanGrade : deleteField();
  }
  if (academicYear !== undefined) {
    const cleanYear = String(academicYear ?? "").trim();
    updates.academicYear = cleanYear ? cleanYear : deleteField();
  }
  if (typeof isArchived === "boolean") {
    updates.isArchived = isArchived;
  }

  await updateDoc(doc(db, "classes", classId), updates);
}

/** Add an active student to an active class owned by the signed-in teacher. */
export async function addStudent(
  teacherId,
  classId,
  { fullName, studentCode = "", guardianPhone = "" }
) {
  const cleanName = String(fullName ?? "").trim();
  const cleanCode = String(studentCode ?? "").trim();
  const cleanPhone = String(guardianPhone ?? "").trim();

  const ref = doc(collection(db, "classes", classId, "students"));
  const payload = {
    studentId: ref.id,
    classId,
    teacherId,
    fullName: cleanName,
    status: "active",
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (cleanCode) payload.studentCode = cleanCode;
  if (cleanPhone) payload.guardianPhone = cleanPhone;

  await setDoc(ref, payload);
  return { ...payload, createdAt: null, updatedAt: null };
}

/** Update student details or soft-deactivate/reactivate a student. */
export async function updateStudent(
  classId,
  studentId,
  { fullName, studentCode, guardianPhone, status }
) {
  const updates = {
    updatedAt: serverTimestamp(),
  };

  if (fullName !== undefined) {
    updates.fullName = String(fullName ?? "").trim();
  }
  if (studentCode !== undefined) {
    const cleanCode = String(studentCode ?? "").trim();
    updates.studentCode = cleanCode ? cleanCode : deleteField();
  }
  if (guardianPhone !== undefined) {
    const cleanPhone = String(guardianPhone ?? "").trim();
    updates.guardianPhone = cleanPhone ? cleanPhone : deleteField();
  }
  if (status === "active" || status === "inactive") {
    updates.status = status;
  }

  await updateDoc(doc(db, "classes", classId, "students", studentId), updates);
}
