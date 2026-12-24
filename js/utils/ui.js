/** EduTrack — small DOM helpers for forms (alerts, field errors, busy buttons). */

export function showAlert(el, message, type = "error") {
  el.className = `alert alert--${type}`;
  el.textContent = message;
  el.hidden = false;
}
export const hideAlert = (el) => { el.hidden = true; el.textContent = ""; };

export function clearFieldErrors(form) {
  form.querySelectorAll(".field__error").forEach((p) => { p.textContent = ""; });
  form.querySelectorAll("[aria-invalid]").forEach((i) => i.removeAttribute("aria-invalid"));
}

/** Show {field: message} errors under inputs and focus the first invalid one. */
export function showFieldErrors(form, errors) {
  let first = null;
  for (const [name, message] of Object.entries(errors)) {
    const input = form.elements[name];
    const out = form.querySelector(`[data-error-for="${name}"]`) || form.querySelector(`#${name}-error`);
    if (out) out.textContent = message;
    if (input) { input.setAttribute("aria-invalid", "true"); first = first || input; }
  }
  if (first) first.focus();
}

/** Disable a submit button and show a spinner while an async action runs. */
export function setBusy(button, busy, busyLabel = "Please wait…") {
  if (busy) { button.dataset.label = button.textContent; button.textContent = busyLabel; }
  else if (button.dataset.label) { button.textContent = button.dataset.label; }
  button.disabled = busy;
  button.classList.toggle("is-loading", busy);
}

/** Read named text inputs as trimmed strings (passwords are NOT trimmed). */
export function readForm(form, names, untrimmed = []) {
  const out = {};
  for (const n of names) {
    const v = form.elements[n]?.value ?? "";
    out[n] = untrimmed.includes(n) ? v : v.trim();
  }
  return out;
}

/** Clear a single field's error message and invalid state as the user edits it. */
export function clearFieldError(form, name) {
  if (!name) return;
  const input = form.elements[name];
  const out = form.querySelector(`[data-error-for="${name}"]`) || form.querySelector(`#${name}-error`);
  if (out) out.textContent = "";
  if (input && input.hasAttribute?.("aria-invalid")) {
    input.removeAttribute("aria-invalid");
  }
}

/** Wire accessible show/hide toggle buttons paired with password inputs via data-toggle-password. */
export function initPasswordToggles(root = document) {
  root.querySelectorAll("[data-toggle-password]").forEach((btn) => {
    const targetId = btn.getAttribute("data-toggle-password");
    const input = targetId ? document.getElementById(targetId) : null;
    if (!input) return;

    btn.addEventListener("click", () => {
      const showing = input.type === "text";
      input.type = showing ? "password" : "text";
      btn.setAttribute("aria-pressed", String(!showing));
      btn.setAttribute("aria-label", showing ? "Show password" : "Hide password");
      btn.textContent = showing ? "Show" : "Hide";
    });
  });
}

