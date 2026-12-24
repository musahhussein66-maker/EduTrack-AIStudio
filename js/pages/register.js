import { registerTeacher } from "../services/auth-service.js";

const form = document.querySelector("#register-form");
const message = document.querySelector("#register-message");
const submitButton = form.querySelector('button[type="submit"]');

form.addEventListener("submit", async (event) => {
  event.preventDefault();

  const data = new FormData(form);

  const fullName = String(data.get("fullName") || "").trim();
  const email = String(data.get("email") || "").trim();
  const password = String(data.get("password") || "");
  const phone = String(data.get("phone") || "").trim();
  const subject = String(data.get("subject") || "").trim();

  message.textContent = "";
  submitButton.disabled = true;
  submitButton.textContent = "Creating account...";

  try {
    await registerTeacher({ fullName, email, password, phone, subject });
    message.textContent = "Account created successfully. You can now log in.";
    form.reset();
  } catch (error) {
    const messages = {
      "auth/email-already-in-use": "This email is already registered.",
      "auth/invalid-email": "Please enter a valid email address.",
      "auth/weak-password": "Your password is too weak.",
      "auth/network-request-failed": "Network error. Check your connection."
    };

    message.textContent =
      messages[error.code] || "Registration failed. Please try again.";
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = "Create account";
  }
});
