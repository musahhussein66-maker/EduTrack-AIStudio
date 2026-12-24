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

const FALLBACK = "Something went wrong. Please try again.";

export const loginErrorMessage = (err) => LOGIN[err?.code] || FALLBACK;
export const registerErrorMessage = (err) => REGISTER[err?.code] || FALLBACK;
export const resetErrorMessage = (err) => COMMON[err?.code] || FALLBACK;
