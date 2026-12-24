/**
 * EduTrack — session helpers used by every page.
 *  - requireRole(): protects dashboards (redirects visitors / wrong roles away).
 *  - redirectIfSignedIn(): keeps signed-in users off the login/register pages.
 *
 * NOTE: these guards are a user-experience layer. Real protection of data is enforced on
 * the server by Firestore Security Rules — never rely on client-side checks alone.
 */
import { getCurrentUser, getProfile, logoutUser, homeForRole, STATUS } from "./auth-service.js";

/** Send a signed-in user with a valid profile to their own home page. */
export async function redirectIfSignedIn() {
  const user = await getCurrentUser();
  if (!user) return;
  try {
    const profile = await getProfile(user.uid);
    if (profile && profile.status === STATUS.ACTIVE) location.replace(homeForRole(profile.role));
  } catch { /* stay on the page; the user can log in manually */ }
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
    return location.replace(homeForRole(profile.role)), new Promise(() => {});
  }
  return profile;
}
