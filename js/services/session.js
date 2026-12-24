/**
 * EduTrack — session helpers used by every page.
 *  - requireRole(): protects dashboards (redirects visitors / wrong roles away).
 *  - redirectIfSignedIn(): keeps signed-in users off the login/register pages.
 *
 * NOTE: these guards are a user-experience layer. Real protection of data is enforced on
 * the server by Firestore Security Rules — never rely on client-side checks alone.
 */
import { getCurrentUser, getProfile, logoutUser, homeForRole, STATUS } from "./auth-service.js";

/**
 * Check whether a role's destination page exists before navigating so Stage 1
 * does not strand signed-in users on a 404 before dashboards are built.
 */
async function pageExists(relativePath) {
  try {
    const res = await fetch(relativePath, { method: "HEAD", cache: "no-store" });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Redirect a signed-in user to their role's home page when available.
 * Returns { redirected: true, target, profile } on navigation, or
 * { redirected: false, target, profile } if the dashboard page is not built yet.
 */
export async function redirectToHome(profile) {
  const target = homeForRole(profile.role);
  if (await pageExists(target)) {
    location.replace(target);
    return { redirected: true, target, profile };
  }
  return { redirected: false, target, profile };
}

/**
 * Send a signed-in user with a valid active profile to their own home page.
 * Resolves to null when signed out, or { redirected, target, profile } when signed in.
 */
export async function redirectIfSignedIn() {
  const user = await getCurrentUser();
  if (!user) return null;
  try {
    const profile = await getProfile(user.uid);
    if (profile && profile.status === STATUS.ACTIVE) {
      return await redirectToHome(profile);
    }
    if (profile && profile.status !== STATUS.ACTIVE) {
      await logoutUser();
    }
  } catch { /* stay on the page; the user can log in manually */ }
  return null;
}

/**
 * Gate a page to one role. Resolves to the profile when allowed; otherwise redirects
 * and never resolves (so page code after `await` doesn't run).
 */
export async function requireRole(role) {
  const user = await getCurrentUser();
  if (!user) return location.replace("login.html"), new Promise(() => {});

  let profile = null;
  try { profile = await getProfile(user.uid); } catch { /* treated as invalid below */ }

  if (!profile || profile.status !== STATUS.ACTIVE) {
    await logoutUser();
    return location.replace("login.html"), new Promise(() => {});
  }
  if (profile.role !== role) {
    const nav = await redirectToHome(profile);
    if (!nav.redirected) location.replace("login.html");
    return new Promise(() => {});
  }
  return profile;
}
