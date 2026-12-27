/**
 * EduTrack — turns Firebase error codes into friendly, safe messages.
 * Login failures are intentionally vague ("incorrect email or password") so the
 * form never reveals which emails have accounts.
 */
const COMMON = {
  "auth/network-request-failed": "No internet connection. Please check your network and try again.",
  "auth/too-many-requests": "Too many attempts. Please wait a few minutes and try again.",
  "auth/api-key-not-valid.-please-pass-a-valid-api-key.": "The app is not configured correctly. Please contact support.",
  "unavailable": "We can't reach the server right now. Please check your connection.",
  "failed-precondition": "A required Firestore index is still being set up. Please publish firestore.indexes.json and try again.",
};

const LOGIN = {
  ...COMMON,
  "auth/invalid-credential": "Incorrect email or password.",
  "auth/wrong-password": "Incorrect email or password.",
  "auth/user-not-found": "Incorrect email or password.",
  "auth/invalid-email": "Incorrect email or password.",
  "auth/user-disabled": "This account has been disabled. Contact your school administrator.",
  "edutrack/inactive": "This account has been disabled. Contact your school administrator.",
  "edutrack/no-profile": "Your account is not set up yet. Contact your school administrator.",
};

const REGISTER = {
  ...COMMON,
  "auth/email-already-in-use": "An account with this email already exists. Try logging in instead.",
  "auth/weak-password": "That password is too weak. Choose a stronger one.",
  "auth/invalid-email": "Enter a valid email address.",
  "auth/operation-not-allowed": "Registration is not enabled yet. Please contact your school administrator.",
  "permission-denied": "We couldn't save your profile. Please try again, or contact support.",
};

const PROFILE = {
  ...COMMON,
  "permission-denied": "You don't have permission to update this profile.",
};

const CLASS_ERRORS = {
  ...COMMON,
  "permission-denied": "You don't have permission to access or modify this class. Ensure the latest Firestore rules are published.",
  "edutrack/invalid-class": "Please check the class details and try again.",
  "edutrack/invalid-student": "Please check the student details and try again.",
};

const ATTENDANCE_ERRORS = {
  ...COMMON,
  "permission-denied": "Attendance write was blocked by security rules. Ensure the latest rules are published and you own this class.",
  "edutrack/session-already-completed": "Attendance has already been completed for this class and date. Open Edit mode to update it.",
  "edutrack/session-in-progress": "An incomplete attendance submission already exists for this class and date. Resume it to finish saving.",
  "edutrack/no-active-students": "Add at least one active student to this class before taking attendance.",
  "edutrack/no-changes": "No changes were detected in this attendance session.",
  "edutrack/duplicate-student-entry": "Duplicate student entries were detected. Refresh the class roll and try again.",
  "edutrack/session-conflict": "This attendance session was updated on another tab or device. The latest saved state has been reloaded—please review and try again.",
  "edutrack/partial-edit-interrupted": "Only part of this bulk edit was saved before an error occurred. Review the current saved entries before continuing.",
  "edutrack/recovery-unavailable": "The unapplied changes from the previous attempt are not available in this tab. Review the saved server entries before continuing.",
  "edutrack/clear-not-needed": "This session no longer has an active interrupted-edit warning.",
};

const FALLBACK = "Something went wrong. Please try again.";

export const loginErrorMessage = (err) => LOGIN[err?.code] || FALLBACK;
export const registerErrorMessage = (err) => REGISTER[err?.code] || FALLBACK;
export const resetErrorMessage = (err) => COMMON[err?.code] || FALLBACK;
export const profileErrorMessage = (err) => PROFILE[err?.code] || FALLBACK;
export const classErrorMessage = (err) => CLASS_ERRORS[err?.code] || FALLBACK;
export const attendanceErrorMessage = (err) => ATTENDANCE_ERRORS[err?.code] || FALLBACK;
