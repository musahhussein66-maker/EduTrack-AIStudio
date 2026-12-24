/** EduTrack — pure form validation (no DOM, easy to test). Each returns {field: message}. */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^\+?[\d\s()-]{7,20}$/;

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

