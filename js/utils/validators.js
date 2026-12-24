/** EduTrack — pure form validation (no DOM, easy to test). Each returns {field: message}. */
import { isValidCalendarDateKey } from "./attendance-stats.js";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^\+?[\d\s()-]{7,20}$/;
const VALID_ATTENDANCE_STATUSES = new Set(["present", "late", "absent"]);

export const isEmail = (v) => EMAIL_RE.test(v);

export function validatePassword(pw) {
  if (pw.length < 8) return "Use at least 8 characters.";
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return "Include at least one letter and one number.";
  return "";
}

export function validateRegistration({ fullName, email, phone, subject, password, confirmPassword }) {
  const e = {};
  if (fullName.length < 2 || fullName.length > 80) e.fullName = "Enter your full name (2–80 characters).";
  if (!isEmail(email)) e.email = "Enter a valid email address.";
  if (phone && !PHONE_RE.test(phone)) e.phone = "Enter a valid phone number.";
  if (subject.length > 60) e.subject = "Keep this under 60 characters.";
  const pwError = validatePassword(password);
  if (pwError) e.password = pwError;
  if (!e.password && password !== confirmPassword) e.confirmPassword = "Passwords do not match.";
  return e;
}

export function validateLogin({ email, password }) {
  const e = {};
  if (!isEmail(email)) e.email = "Enter a valid email address.";
  if (!password) e.password = "Enter your password.";
  return e;
}

export function validatePasswordReset({ email }) {
  const e = {};
  if (!isEmail(email)) e.email = "Enter a valid email address.";
  return e;
}

export function validateProfileUpdate({ fullName, phone, subject }) {
  const e = {};
  if (fullName.length < 2 || fullName.length > 80) e.fullName = "Enter your full name (2–80 characters).";
  if (phone && !PHONE_RE.test(phone)) e.phone = "Enter a valid phone number.";
  if (subject.length > 60) e.subject = "Keep this under 60 characters.";
  return e;
}

export function validateClassForm({ name, subject = "", gradeLevel = "", academicYear = "" }) {
  const e = {};
  const cleanName = String(name ?? "").trim();
  const cleanSubject = String(subject ?? "").trim();
  const cleanGrade = String(gradeLevel ?? "").trim();
  const cleanYear = String(academicYear ?? "").trim();

  if (cleanName.length < 1 || cleanName.length > 80) e.name = "Enter a class name (1–80 characters).";
  if (cleanSubject.length > 60) e.subject = "Keep subject under 60 characters.";
  if (cleanGrade.length > 30) e.gradeLevel = "Keep grade level under 30 characters.";
  if (cleanYear.length > 20) e.academicYear = "Keep academic year under 20 characters.";
  return e;
}

export function validateStudentForm({ fullName, studentCode = "", guardianPhone = "" }) {
  const e = {};
  const cleanName = String(fullName ?? "").trim();
  const cleanCode = String(studentCode ?? "").trim();
  const cleanPhone = String(guardianPhone ?? "").trim();

  if (cleanName.length < 2 || cleanName.length > 80) e.fullName = "Enter the student's full name (2–80 characters).";
  if (cleanCode.length > 30) e.studentCode = "Keep student ID/code under 30 characters.";
  if (cleanPhone && !PHONE_RE.test(cleanPhone)) e.guardianPhone = "Enter a valid guardian phone number.";
  return e;
}

export function validateAttendanceSubmission({ classId, dateKey, entries, notes = "" }, now = new Date()) {
  const e = {};
  if (!classId || !/^[A-Za-z0-9-]+$/.test(String(classId))) {
    e.classId = "Select a valid class.";
  }
  if (!isValidCalendarDateKey(dateKey, now)) {
    e.dateKey = "Select a valid calendar date (today or earlier).";
  }
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > 500) {
    e.entries = "At least one active student must be marked to submit attendance.";
  } else {
    const seenIds = new Set();
    for (const entry of entries) {
      const id = String(entry?.studentId ?? "").trim();
      if (!id || !VALID_ATTENDANCE_STATUSES.has(entry.status)) {
        e.entries = "Every student must be marked Present, Late, or Absent.";
        break;
      }
      if (seenIds.has(id)) {
        e.entries = "Duplicate student entries are not allowed.";
        break;
      }
      seenIds.add(id);
      if (String(entry.note ?? "").trim().length > 200) {
        e.entries = "Individual student notes must be 200 characters or fewer.";
        break;
      }
    }
  }
  if (String(notes ?? "").trim().length > 300) {
    e.notes = "Session notes must be 300 characters or fewer.";
  }
  return e;
}
