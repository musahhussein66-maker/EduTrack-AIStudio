/**
 * EduTrack — Firestore Security Rules test suite.
 *
 * Run against the local Firebase Firestore Emulator (requires Java / JRE):
 *   firebase emulators:exec --only firestore "node --test tests/firestore.rules.test.mjs"
 */
import test, { before, after, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} from "@firebase/rules-unit-testing";
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
} from "firebase/firestore";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RULES_PATH = path.resolve(__dirname, "../firestore.rules");
const PROJECT_ID = "edutrack-rules-test";

const TEACHER_1 = { uid: "teacher_uid_001", email: "grace@school.edu" };
const TEACHER_2 = { uid: "oidc.google|teacher:002", email: "david@school.edu" };
const ADMIN_1 = { uid: "admin_uid_001", email: "principal@school.edu" };
const ADMIN_2 = { uid: "admin_uid_002", email: "vice.principal@school.edu" };

let testEnv;

async function seedUsers() {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const now = Timestamp.now();

    await setDoc(doc(db, "users", TEACHER_1.uid), {
      uid: TEACHER_1.uid,
      fullName: "Grace Adeyemi",
      email: TEACHER_1.email,
      role: "teacher",
      status: "active",
      phone: "+234 800 123 4567",
      subject: "Mathematics",
      createdAt: now,
    });

    await setDoc(doc(db, "users", ADMIN_1.uid), {
      uid: ADMIN_1.uid,
      fullName: "Dr. Samuel Okafor",
      email: ADMIN_1.email,
      role: "admin",
      status: "active",
      createdAt: now,
    });

    await setDoc(doc(db, "users", ADMIN_2.uid), {
      uid: ADMIN_2.uid,
      fullName: "Mrs. Aminat Bello",
      email: ADMIN_2.email,
      role: "admin",
      status: "active",
      createdAt: now,
    });
  });
}

before(async () => {
  const hostAndPort = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
  const [host, portStr] = hostAndPort.split(":");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      host,
      port: Number(portStr),
      rules: readFileSync(RULES_PATH, "utf8"),
    },
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await seedUsers();
});

after(async () => {
  if (testEnv) await testEnv.cleanup();
});

test("1. Unauthenticated users cannot read, list, create, update, or delete profiles", async () => {
  const db = testEnv.unauthenticatedContext().firestore();

  await assertFails(getDoc(doc(db, "users", TEACHER_1.uid)));
  await assertFails(getDocs(collection(db, "users")));
  await assertFails(
    setDoc(doc(db, "users", "anon_uid"), {
      uid: "anon_uid",
      fullName: "Anon User",
      email: "anon@school.edu",
      role: "teacher",
      status: "active",
      createdAt: serverTimestamp(),
    })
  );
  await assertFails(updateDoc(doc(db, "users", TEACHER_1.uid), { fullName: "Hacked" }));
  await assertFails(deleteDoc(doc(db, "users", TEACHER_1.uid)));
});

test("2. Teacher self-registration succeeds with serverTimestamp() and valid Firebase Auth UIDs", async () => {
  const db = testEnv
    .authenticatedContext(TEACHER_2.uid, { email: TEACHER_2.email })
    .firestore();

  await assertSucceeds(
    setDoc(doc(db, "users", TEACHER_2.uid), {
      uid: TEACHER_2.uid,
      fullName: "David Mensah",
      email: TEACHER_2.email,
      role: "teacher",
      status: "active",
      phone: "+233 20 123 4567",
      subject: "Physics",
      createdAt: serverTimestamp(),
    })
  );
});

test("2b. Teacher self-registration rejects client-supplied timestamps and shadow fields", async () => {
  const db = testEnv
    .authenticatedContext(TEACHER_2.uid, { email: TEACHER_2.email })
    .firestore();

  // Client-supplied timestamp instead of serverTimestamp()
  await assertFails(
    setDoc(doc(db, "users", TEACHER_2.uid), {
      uid: TEACHER_2.uid,
      fullName: "David Mensah",
      email: TEACHER_2.email,
      role: "teacher",
      status: "active",
      createdAt: Timestamp.fromDate(new Date("2020-01-01T00:00:00Z")),
    })
  );

  // Extra unpermitted shadow field
  await assertFails(
    setDoc(doc(db, "users", TEACHER_2.uid), {
      uid: TEACHER_2.uid,
      fullName: "David Mensah",
      email: TEACHER_2.email,
      role: "teacher",
      status: "active",
      isAdmin: true,
      createdAt: serverTimestamp(),
    })
  );

  // Embedded uid field containing a forward slash
  await assertFails(
    setDoc(doc(db, "users", TEACHER_2.uid), {
      uid: "bad/uid",
      fullName: "David Mensah",
      email: TEACHER_2.email,
      role: "teacher",
      status: "active",
      createdAt: serverTimestamp(),
    })
  );
});

test("3. Teacher cannot create an admin profile during self-registration", async () => {
  const db = testEnv
    .authenticatedContext(TEACHER_2.uid, { email: TEACHER_2.email })
    .firestore();

  await assertFails(
    setDoc(doc(db, "users", TEACHER_2.uid), {
      uid: TEACHER_2.uid,
      fullName: "David Mensah",
      email: TEACHER_2.email,
      role: "admin",
      status: "active",
      createdAt: serverTimestamp(),
    })
  );
});

test("4. Teacher cannot change their own role to admin", async () => {
  const db = testEnv
    .authenticatedContext(TEACHER_1.uid, { email: TEACHER_1.email })
    .firestore();

  await assertFails(updateDoc(doc(db, "users", TEACHER_1.uid), { role: "admin" }));
});

test("5. Teacher cannot disable their own account (but can edit basic profile fields)", async () => {
  const db = testEnv
    .authenticatedContext(TEACHER_1.uid, { email: TEACHER_1.email })
    .firestore();

  await assertFails(updateDoc(doc(db, "users", TEACHER_1.uid), { status: "disabled" }));
  await assertSucceeds(
    updateDoc(doc(db, "users", TEACHER_1.uid), {
      fullName: "Grace A. Adeyemi",
      subject: "Further Mathematics",
    })
  );
});

test("6. Active administrator can read and list teacher profiles", async () => {
  const db = testEnv
    .authenticatedContext(ADMIN_1.uid, { email: ADMIN_1.email })
    .firestore();

  await assertSucceeds(getDoc(doc(db, "users", TEACHER_1.uid)));
  await assertSucceeds(getDocs(collection(db, "users")));
});

test("7. Active administrator can disable and re-enable a teacher (but cannot promote them to admin)", async () => {
  const db = testEnv
    .authenticatedContext(ADMIN_1.uid, { email: ADMIN_1.email })
    .firestore();

  await assertSucceeds(updateDoc(doc(db, "users", TEACHER_1.uid), { status: "disabled" }));
  await assertSucceeds(updateDoc(doc(db, "users", TEACHER_1.uid), { status: "active" }));
  await assertFails(updateDoc(doc(db, "users", TEACHER_1.uid), { role: "admin" }));
});

test("8. Ordinary administrator cannot disable or modify another administrator account", async () => {
  const db = testEnv
    .authenticatedContext(ADMIN_1.uid, { email: ADMIN_1.email })
    .firestore();

  await assertFails(updateDoc(doc(db, "users", ADMIN_2.uid), { status: "disabled" }));
  await assertFails(updateDoc(doc(db, "users", ADMIN_2.uid), { fullName: "Tampered Admin" }));
  await assertFails(updateDoc(doc(db, "users", ADMIN_1.uid), { status: "disabled" }));
});

test("9. User can read their own profile but cannot read or list another user's profile", async () => {
  const db = testEnv
    .authenticatedContext(TEACHER_1.uid, { email: TEACHER_1.email })
    .firestore();

  await assertSucceeds(getDoc(doc(db, "users", TEACHER_1.uid)));
  await assertFails(getDoc(doc(db, "users", ADMIN_1.uid)));
  await assertFails(getDocs(collection(db, "users")));
});
