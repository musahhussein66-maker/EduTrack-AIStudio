/**
 * EduTrack — teacher registration page controller.
 *
 * Uses validators.js, errors.js, ui.js, auth-service.js, and session.js.
 * Public self-registration always creates a teacher account (never admin).
 */
import { isConfigured } from "../firebase.js";
import { registerTeacher, logoutUser } from "../services/auth-service.js";
import { redirectIfSignedIn, redirectToHome } from "../services/session.js";
import { validateRegistration } from "../utils/validators.js";
import { registerErrorMessage } from "../utils/errors.js";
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

const registerPanel = document.querySelector("#register-panel");
const registerHeading = document.querySelector("#register-heading");
const form = document.querySelector("#register-form");
const alertEl = document.querySelector("#register-alert");
const submitButton = form?.querySelector('button[type="submit"]');

const sessionPanel = document.querySelector("#session-panel");
const sessionAlert = document.querySelector("#session-alert");
const sessionName = document.querySelector("#session-name");
const sessionEmail = document.querySelector("#session-email");
const sessionRole = document.querySelector("#session-role");
const logoutButton = document.querySelector("#logout-button");

function showSignedInState(profile, message) {
  if (!sessionPanel || !registerPanel) return;
  if (registerHeading) {
    registerHeading.querySelector("h1").textContent = "You’re signed in";
    registerHeading.querySelector("p").textContent = "Your EduTrack teacher account is active.";
  }
  registerPanel.hidden = true;
  sessionPanel.hidden = false;
  if (sessionAlert) showAlert(sessionAlert, message, "success");
  if (sessionName) sessionName.textContent = profile.fullName || "EduTrack user";
  if (sessionEmail) sessionEmail.textContent = profile.email || "";
  if (sessionRole) sessionRole.textContent = profile.role || "teacher";
}

function showRegisterForm() {
  if (!sessionPanel || !registerPanel) return;
  if (registerHeading) {
    registerHeading.querySelector("h1").textContent = "Create your teacher account";
    registerHeading.querySelector("p").textContent =
      "Register with your school details to start managing your attendance.";
  }
  sessionPanel.hidden = true;
  registerPanel.hidden = false;
}

if (form && alertEl && submitButton) {
  initPasswordToggles(form);

  form.addEventListener("input", (event) => {
    const fieldName = event.target?.name;
    if (fieldName) clearFieldError(form, fieldName);
  });

  if (logoutButton) {
    logoutButton.addEventListener("click", async () => {
      setBusy(logoutButton, true, "Logging out…");
      try {
        await logoutUser();
        hideAlert(alertEl);
        showRegisterForm();
        form.elements.fullName?.focus();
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

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    hideAlert(alertEl);
    clearFieldErrors(form);

    if (!isConfigured) {
      showAlert(alertEl, "Firebase is not configured yet. Please contact your school administrator.");
      return;
    }

    const values = readForm(
      form,
      ["fullName", "email", "phone", "subject", "password", "confirmPassword"],
      ["password", "confirmPassword"]
    );

    const errors = validateRegistration(values);
    if (Object.keys(errors).length > 0) {
      showFieldErrors(form, errors);
      return;
    }

    setBusy(submitButton, true, "Creating account…");

    try {
      const profile = await registerTeacher({
        fullName: values.fullName,
        email: values.email,
        password: values.password,
        phone: values.phone,
        subject: values.subject,
      });

      form.reset();
      showAlert(alertEl, "Account created successfully. Redirecting…", "success");

      const nav = await redirectToHome(profile);
      if (!nav.redirected) {
        showSignedInState(
          profile,
          "Account created and signed in. Your teacher dashboard will be available in the next stage."
        );
      }
    } catch (error) {
      showAlert(alertEl, registerErrorMessage(error), "error");
    } finally {
      setBusy(submitButton, false);
    }
  });
}
