/**
 * EduTrack — authentication & user-profile service.
 *
 * All Firebase Auth / users-collection logic lives here so pages stay thin.
 *
 * Data model — Firestore document  users/{uid}  (doc id === Firebase Auth uid):
 *   uid, fullName, email, role ("teacher" | "admin"), status ("active" | "disabled"),
 *   phone?, subject?, createdAt
 *
 * SECURITY: the role stored in Firestore is what the app trusts. Browsers can only ever
 * create a "teacher" profile for themselves (enforced by firestore.rules, not just by this
 * code). Admin accounts are created by the school's owner in the Firebase console.
 */
import {
  auth, db,
  createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut,
  sendPasswordResetEmail, onAuthStateChanged, updateProfile,
  doc, getDoc, setDoc, updateDoc, deleteField, serverTimestamp,
} from "../firebase.js";

export const ROLES = Object.freeze({ TEACHER: "teacher", ADMIN: "admin" });
export const STATUS = Object.freeze({ ACTIVE: "active", DISABLED: "disabled" });

/** Page (inside /pages/) each role lands on after signing in. */
export const homeForRole = (role) => (role === ROLES.ADMIN ? "admin.html" : "dashboard.html");

/** Fetch users/{uid}. Resolves to the profile object, or null if it does not exist. */
export async function getProfile(uid) {
  const snap = await getDoc(doc(db, "users", uid));
  return snap.exists() ? snap.data() : null;
}

/**
 * Public self-registration — ALWAYS creates a teacher. There is deliberately no `role`
 * parameter: nothing a visitor types can change it.
 */
export async function registerTeacher({ fullName, email, password, phone, subject }) {
  const cleanFullName = String(fullName ?? "").trim();
  const cleanPhone = String(phone ?? "").trim();
  const cleanSubject = String(subject ?? "").trim();

  const { user } = await createUserWithEmailAndPassword(auth, email, password);

  const profile = {
    uid: user.uid,
    fullName: cleanFullName,
    email: user.email,
    role: ROLES.TEACHER,
    status: STATUS.ACTIVE,
    createdAt: serverTimestamp(),
  };
  // Optional fields are omitted (not stored as "") when empty.
  if (cleanPhone) profile.phone = cleanPhone;
  if (cleanSubject) profile.subject = cleanSubject;

  try {
    await updateProfile(user, { displayName: cleanFullName });
    await setDoc(doc(db, "users", user.uid), profile);
  } catch (err) {
    // Roll back so we never leave an Auth account without a profile (it could not use the app).
    await user.delete().catch(() => {});
    throw err;
  }
  return { ...profile, createdAt: null };
}

/** Sign in, then load and validate the profile. Resolves to the profile. */
export async function loginUser(email, password) {
  const { user } = await signInWithEmailAndPassword(auth, email, password);

  let profile;
  try {
    profile = await getProfile(user.uid);
  } catch (err) {
    await signOut(auth).catch(() => {});
    throw err;
  }

  if (!profile) {
    await signOut(auth);
    throw Object.assign(new Error("No profile"), { code: "edutrack/no-profile" });
  }
  if (profile.status !== STATUS.ACTIVE) {
    await signOut(auth);
    throw Object.assign(new Error("Inactive"), { code: "edutrack/inactive" });
  }
  return profile;
}

/**
 * Update the signed-in user's own editable profile fields (fullName, phone, subject).
 * Never modifies uid, email, role, status, or createdAt (enforced by firestore.rules).
 * Empty optional fields are removed with deleteField() rather than stored as "".
 */
export async function updateOwnProfile(uid, { fullName, phone, subject }) {
  const cleanFullName = String(fullName ?? "").trim();
  const cleanPhone = String(phone ?? "").trim();
  const cleanSubject = String(subject ?? "").trim();

  const updates = {
    fullName: cleanFullName,
    phone: cleanPhone ? cleanPhone : deleteField(),
    subject: cleanSubject ? cleanSubject : deleteField(),
  };

  await updateDoc(doc(db, "users", uid), updates);

  if (auth.currentUser && auth.currentUser.uid === uid) {
    await updateProfile(auth.currentUser, { displayName: cleanFullName }).catch(() => {});
  }

  return getProfile(uid);
}

export const logoutUser = () => signOut(auth);

/** Always resolves (never reveals whether the email is registered). */
export async function requestPasswordReset(email) {
  try {
    await sendPasswordResetEmail(auth, email);
  } catch (err) {
    // Hide "user-not-found" to prevent account enumeration; surface real problems only.
    if (err.code !== "auth/user-not-found") throw err;
  }
}

/** Resolve the first auth state Firebase reports (it restores saved sessions asynchronously). */
export function getCurrentUser() {
  return new Promise((resolve) => {
    const off = onAuthStateChanged(auth, (user) => { off(); resolve(user); });
  });
}
