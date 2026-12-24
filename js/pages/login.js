/**
 * EduTrack — login and password-reset page controller.
 *
 * Uses validators.js, errors.js, ui.js, auth-service.js, and session.js.
 */
import { isConfigured } from "../firebase.js";
import { loginUser, logoutUser, requestPasswordReset } from "../services/auth-service.js";
import { redirectIfSignedIn, redirectToHome } from "../services/session.js";
import { validateLogin, validatePasswordReset } from "../utils/validators.js";
import { loginErrorMessage, resetErrorMessage } from "../utils/errors.js";
import {
  showAlert,
  hideAlert,
  clearFieldErrors,
  clearFieldError,
  showFieldErrors,
  setBusy,
  readForm,
  initPasswordToggles,
} from "../utils/ui.js";

const authHeading = document.querySelector("#auth-heading");
const loginPanel = document.querySelector("#login-panel");
const loginForm = document.querySelector("#login-form");
const loginAlert = document.querySelector("#login-alert");
const loginSubmit = loginForm?.querySelector('button[type="submit"]');
const showResetBtn = document.querySelector("#show-reset-btn");

const resetPanel = document.querySelector("#reset-panel");
const resetForm = document.querySelector("#reset-form");
const resetAlert = document.querySelector("#reset-alert");
const resetSubmit = resetForm?.querySelector('button[type="submit"]');
const backToLoginBtn = document.querySelector("#back-to-login-btn");

const sessionPanel = document.querySelector("#session-panel");
const sessionAlert = document.querySelector("#session-alert");
const sessionName = document.querySelector("#session-name");
const sessionEmail = document.querySelector("#session-email");
const sessionRole = document.querySelector("#session-role");
const logoutButton = document.querySelector("#logout-button");

function setHeading(title, lead) {
  if (!authHeading) return;
  const h1 = authHeading.querySelector("h1");
  const p = authHeading.querySelector("p");
  if (h1) h1.textContent = title;
  if (p) p.textContent = lead;
}

function showView(view) {
  if (loginPanel) loginPanel.hidden = view !== "login";
  if (resetPanel) resetPanel.hidden = view !== "reset";
  if (sessionPanel) sessionPanel.hidden = view !== "session";

  if (view === "login") {
    setHeading("Log in to EduTrack", "Sign in with your school email and password to continue.");
  } else if (view === "reset") {
    setHeading(
      "Reset your password",
      "Enter your account email and we’ll send you a link to choose a new password."
    );
  } else if (view === "session") {
    setHeading("You’re signed in", "Your EduTrack session is active.");
  }
}

function showSignedInState(profile, message) {
  showView("session");
  if (sessionAlert) showAlert(sessionAlert, message, "success");
  if (sessionName) sessionName.textContent = profile.fullName || "EduTrack user";
  if (sessionEmail) sessionEmail.textContent = profile.email || "";
  if (sessionRole) sessionRole.textContent = profile.role || "teacher";
}

if (loginForm && loginAlert && loginSubmit) {
  initPasswordToggles(loginForm);

  loginForm.addEventListener("input", (event) => {
    const fieldName = event.target?.name;
    if (fieldName) clearFieldError(loginForm, fieldName);
  });

  if (resetForm) {
    resetForm.addEventListener("input", (event) => {
      const fieldName = event.target?.name;
      if (fieldName) clearFieldError(resetForm, fieldName);
    });
  }

  if (showResetBtn && resetForm && resetAlert) {
    showResetBtn.addEventListener("click", () => {
      hideAlert(loginAlert);
      hideAlert(resetAlert);
      clearFieldErrors(resetForm);

      const typedEmail = loginForm.elements.email?.value?.trim();
      if (typedEmail && resetForm.elements.resetEmail) {
        resetForm.elements.resetEmail.value = typedEmail;
      }

      showView("reset");
      resetForm.elements.resetEmail?.focus();
    });
  }

  if (backToLoginBtn) {
    backToLoginBtn.addEventListener("click", () => {
      if (resetAlert) hideAlert(resetAlert);
      hideAlert(loginAlert);
      clearFieldErrors(loginForm);
      showView("login");
      loginForm.elements.email?.focus();
    });
  }

  if (logoutButton) {
    logoutButton.addEventListener("click", async () => {
      setBusy(logoutButton, true, "Logging out…");
      try {
        await logoutUser();
        hideAlert(loginAlert);
        showView("login");
        loginForm.elements.email?.focus();
      } catch {
        if (sessionAlert) {
          showAlert(sessionAlert, "Unable to log out right now. Please try again.", "error");
        }
      } finally {
        setBusy(logoutButton, false);
      }
    });
  }

  // Redirect already signed-in users (or show active session state if dashboard isn't built yet).
  redirectIfSignedIn().then((session) => {
    if (session && !session.redirected) {
      showSignedInState(
        session.profile,
        "You are already signed in. Your dashboard will open automatically once it is ready in the next stage."
      );
    }
  });

  loginForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    hideAlert(loginAlert);
    clearFieldErrors(loginForm);

    if (!isConfigured) {
      showAlert(loginAlert, "Firebase is not configured yet. Please contact your school administrator.");
      return;
    }

    const values = readForm(loginForm, ["email", "password"], ["password"]);
    const errors = validateLogin(values);
    if (Object.keys(errors).length > 0) {
      showFieldErrors(loginForm, errors);
      return;
    }

    setBusy(loginSubmit, true, "Signing in…");

    try {
      const profile = await loginUser(values.email, values.password);
      loginForm.reset();
      showAlert(loginAlert, "Signed in successfully. Redirecting…", "success");

      const nav = await redirectToHome(profile);
      if (!nav.redirected) {
        showSignedInState(
          profile,
          "Signed in successfully. Your dashboard will be available in the next stage."
        );
      }
    } catch (error) {
      showAlert(loginAlert, loginErrorMessage(error), "error");
    } finally {
      setBusy(loginSubmit, false);
    }
  });

  if (resetForm && resetAlert && resetSubmit) {
    resetForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      hideAlert(resetAlert);
      clearFieldErrors(resetForm);

      if (!isConfigured) {
        showAlert(resetAlert, "Firebase is not configured yet. Please contact your school administrator.");
        return;
      }

      const { resetEmail } = readForm(resetForm, ["resetEmail"]);
      const errors = validatePasswordReset({ email: resetEmail });
      if (errors.email) {
        showFieldErrors(resetForm, { resetEmail: errors.email });
        return;
      }

      setBusy(resetSubmit, true, "Sending reset link…");

      try {
        await requestPasswordReset(resetEmail);
        showAlert(
          resetAlert,
          "If an account exists for that email, a password reset link has been sent. Please check your inbox and spam folder.",
          "success"
        );
      } catch (error) {
        showAlert(resetAlert, resetErrorMessage(error), "error");
      } finally {
        setBusy(resetSubmit, false);
      }
    });
  }
}
