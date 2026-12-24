import test from "node:test";
import assert from "node:assert/strict";
import {
  isEmail,
  validatePassword,
  validateRegistration,
  validateLogin,
  validatePasswordReset,
} from "../js/utils/validators.js";
import {
  loginErrorMessage,
  registerErrorMessage,
  resetErrorMessage,
} from "../js/utils/errors.js";

test("isEmail accepts valid addresses and rejects invalid ones", () => {
  assert.equal(isEmail("teacher@school.edu"), true);
  assert.equal(isEmail("grace.adeyemi+1@academy.org.ng"), true);
  assert.equal(isEmail("not-an-email"), false);
  assert.equal(isEmail("missing@tld"), false);
  assert.equal(isEmail(""), false);
});

test("validatePassword enforces >= 8 chars with letter and number", () => {
  assert.equal(validatePassword("short1"), "Use at least 8 characters.");
  assert.equal(validatePassword("onlyletters"), "Include at least one letter and one number.");
  assert.equal(validatePassword("12345678"), "Include at least one letter and one number.");
  assert.equal(validatePassword("School2026"), "");
});

test("validateRegistration catches invalid fields and mismatched passwords", () => {
  const errors = validateRegistration({
    fullName: "A",
    email: "bad-email",
    phone: "123",
    subject: "x".repeat(61),
    password: "password",
    confirmPassword: "different",
  });

  assert.ok(errors.fullName);
  assert.ok(errors.email);
  assert.ok(errors.phone);
  assert.ok(errors.subject);
  assert.ok(errors.password);
  assert.equal(errors.confirmPassword, undefined);

  const mismatch = validateRegistration({
    fullName: "Grace Adeyemi",
    email: "grace@school.edu",
    phone: "+234 800 123 4567",
    subject: "Mathematics",
    password: "Password1",
    confirmPassword: "Password2",
  });
  assert.deepEqual(mismatch, { confirmPassword: "Passwords do not match." });
});

test("validateRegistration passes for valid teacher registration with optional fields empty", () => {
  const errors = validateRegistration({
    fullName: "Grace Adeyemi",
    email: "grace@school.edu",
    phone: "",
    subject: "",
    password: "Password1",
    confirmPassword: "Password1",
  });
  assert.deepEqual(errors, {});
});

test("validateLogin and validatePasswordReset validate inputs cleanly", () => {
  assert.deepEqual(validateLogin({ email: "bad", password: "" }), {
    email: "Enter a valid email address.",
    password: "Enter your password.",
  });
  assert.deepEqual(validateLogin({ email: "grace@school.edu", password: "any" }), {});
  assert.deepEqual(validatePasswordReset({ email: "bad" }), {
    email: "Enter a valid email address.",
  });
  assert.deepEqual(validatePasswordReset({ email: "grace@school.edu" }), {});
});

test("errors.js maps Firebase auth/firestore error codes safely", () => {
  assert.equal(loginErrorMessage({ code: "auth/user-not-found" }), "Incorrect email or password.");
  assert.equal(loginErrorMessage({ code: "auth/wrong-password" }), "Incorrect email or password.");
  assert.equal(loginErrorMessage({ code: "edutrack/inactive" }), "This account has been disabled. Contact your school administrator.");
  assert.equal(registerErrorMessage({ code: "permission-denied" }), "We couldn't save your profile. Please try again, or contact support.");
  assert.equal(registerErrorMessage({ code: "auth/email-already-in-use" }), "An account with this email already exists. Try logging in instead.");
  assert.equal(resetErrorMessage({ code: "auth/too-many-requests" }), "Too many attempts. Please wait a few minutes and try again.");
  assert.equal(resetErrorMessage({ code: "unknown/code" }), "Something went wrong. Please try again.");
});
