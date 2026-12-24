/**
 * EduTrack — Teacher Dashboard controller (Stage 2A + 2B).
 *
 * Enforces teacher-only authentication via session.js, manages responsive
 * navigation across Dashboard, Classes, Attendance, History, and Profile,
 * wires teacher-owned classes/rosters and daily attendance (atomic <=15,
 * resumable in_progress -> completed >15, and revision-coupled edits), and
 * keeps 'in_progress' and 'completed' sessions visibly distinct everywhere.
 */
import { ROLES, updateOwnProfile, logoutUser } from "../services/auth-service.js";
import { requireRole } from "../services/session.js";
import {
  listTeacherClasses,
  countActiveStudents,
  listClassStudents,
  createClass,
  updateClass,
  addStudent,
  updateStudent,
} from "../services/class-service.js";
import {
  ATTENDANCE_STATUS,
  SESSION_STATUS,
  getAttendanceSessionFromServer,
  listSessionEntries,
  listSessionEntriesFromServer,
  listTodayAttendanceSessions,
  listRecentAttendanceSessions,
  submitNewAttendance,
  resumeInProgressAttendance,
  editCompletedAttendance,
} from "../services/attendance-service.js";
import {
  validateProfileUpdate,
  validateClassForm,
  validateStudentForm,
  validateAttendanceSubmission,
} from "../utils/validators.js";
import {
  profileErrorMessage,
  classErrorMessage,
  attendanceErrorMessage,
} from "../utils/errors.js";
import {
  getGreeting,
  formatLocalDateKey,
  formatReadableDate,
  formatDateKeyLabel,
  getInitials,
  formatFirestoreDate,
  buildSessionId,
  partitionSessionsByStatus,
  computeEntryCounts,
  detectSessionCountMismatch,
  summarizeTodayAttendance,
} from "../utils/attendance-stats.js";
import {
  showAlert,
  hideAlert,
  clearFieldErrors,
  clearFieldError,
  showFieldErrors,
  setBusy,
  readForm,
} from "../utils/ui.js";

const VALID_VIEWS = ["dashboard", "classes", "attendance", "history", "profile"];
const VIEW_TITLES = {
  dashboard: "Dashboard",
  classes: "Classes",
  attendance: "Take Attendance",
  history: "Attendance History",
  profile: "Profile",
};

// Shell elements
const bootGate = document.querySelector("#dashboard-boot");
const appShell = document.querySelector("#app-shell");
const mainEl = document.querySelector("#main");
const sidebar = document.querySelector("#sidebar");
const drawerToggle = document.querySelector("#drawer-toggle");
const drawerClose = document.querySelector("#drawer-close");
const drawerBackdrop = document.querySelector("#drawer-backdrop");
const topbarTitle = document.querySelector("#topbar-view-title");
const workspaceAlert = document.querySelector("#workspace-alert");

// Dashboard overview elements
const welcomeHeading = document.querySelector("#welcome-heading");
const welcomeSubtitle = document.querySelector("#welcome-subtitle");
const todayDateLabel = document.querySelector("#today-date-label");
const attendanceDateBadge = document.querySelector("#attendance-date-badge");
const dashboardInProgressBanner = document.querySelector("#dashboard-in-progress-banner");
const dashboardInProgressTitle = document.querySelector("#dashboard-in-progress-title");
const dashboardInProgressDesc = document.querySelector("#dashboard-in-progress-desc");
const dashboardResumeBtn = document.querySelector("#dashboard-resume-btn");
const kpiClassesRecorded = document.querySelector("#kpi-classes-recorded");
const kpiPresent = document.querySelector("#kpi-present");
const kpiLate = document.querySelector("#kpi-late");
const kpiAbsent = document.querySelector("#kpi-absent");
const todaySummaryNote = document.querySelector("#today-summary-note");
const dashboardClassCount = document.querySelector("#dashboard-class-count");
const dashboardClassesList = document.querySelector("#dashboard-classes-list");
const dashboardClassesEmpty = document.querySelector("#dashboard-classes-empty");
const dashboardRecentCount = document.querySelector("#dashboard-recent-count");
const dashboardRecentList = document.querySelector("#dashboard-recent-list");
const dashboardRecentEmpty = document.querySelector("#dashboard-recent-empty");

// Sidebar profile elements
const sidebarAvatar = document.querySelector("#sidebar-avatar");
const sidebarName = document.querySelector("#sidebar-name");
const sidebarSub = document.querySelector("#sidebar-sub");

// Classes & Roster elements
const toggleArchivedClasses = document.querySelector("#toggle-archived-classes");
const openCreateClassBtn = document.querySelector("#open-create-class-btn");
const classesAlert = document.querySelector("#classes-alert");
const classForm = document.querySelector("#class-form");
const classFormTitle = document.querySelector("#class-form-title");
const cancelClassFormBtn = document.querySelector("#cancel-class-form-btn");
const classSaveBtn = document.querySelector("#class-save-btn");
const classesCountBadge = document.querySelector("#classes-count-badge");
const classesListEl = document.querySelector("#classes-list");
const classesEmptyEl = document.querySelector("#classes-empty");
const rosterHeading = document.querySelector("#roster-heading");
const rosterCountBadge = document.querySelector("#roster-count-badge");
const openAddStudentBtn = document.querySelector("#open-add-student-btn");
const rosterAlert = document.querySelector("#roster-alert");
const studentForm = document.querySelector("#student-form");
const studentFormTitle = document.querySelector("#student-form-title");
const cancelStudentFormBtn = document.querySelector("#cancel-student-form-btn");
const studentSaveBtn = document.querySelector("#student-save-btn");
const rosterListEl = document.querySelector("#roster-list");
const rosterEmptyEl = document.querySelector("#roster-empty");
const rosterEmptyTitle = document.querySelector("#roster-empty-title");
const rosterEmptyDesc = document.querySelector("#roster-empty-desc");

// Attendance view elements
const attendanceClassSelect = document.querySelector("#attendance-class-select");
const attendanceDateInput = document.querySelector("#attendance-date-input");
const attendanceModeBadge = document.querySelector("#attendance-mode-badge");
const attendanceAlert = document.querySelector("#attendance-alert");
const attendanceWorkspace = document.querySelector("#attendance-workspace");
const attendanceEmpty = document.querySelector("#attendance-empty");
const attendanceEmptyTitle = document.querySelector("#attendance-empty-title");
const attendanceEmptyDesc = document.querySelector("#attendance-empty-desc");
const livePresentCount = document.querySelector("#live-present-count");
const liveLateCount = document.querySelector("#live-late-count");
const liveAbsentCount = document.querySelector("#live-absent-count");
const markAllPresentBtn = document.querySelector("#mark-all-present-btn");
const attendanceSheet = document.querySelector("#attendance-sheet");
const attendanceNotesInput = document.querySelector("#attendance-session-notes");
const attendanceSubmitBtn = document.querySelector("#attendance-submit-btn");
const attendanceConfirmClearBtn = document.querySelector("#attendance-confirm-clear-btn");
const attendanceProgressHint = document.querySelector("#attendance-progress-hint");

// History view elements
const historyCountBadge = document.querySelector("#history-count-badge");
const historyClassFilter = document.querySelector("#history-class-filter");
const historyStatusFilter = document.querySelector("#history-status-filter");
const historyAlert = document.querySelector("#history-alert");
const historyListEl = document.querySelector("#history-list");
const historyEmptyEl = document.querySelector("#history-empty");

// Profile view elements
const profileAvatar = document.querySelector("#profile-avatar");
const profileDisplayName = document.querySelector("#profile-display-name");
const profileDisplayEmail = document.querySelector("#profile-display-email");
const profileRoleBadge = document.querySelector("#profile-role-badge");
const profileStatusBadge = document.querySelector("#profile-status-badge");
const profileMetaSubject = document.querySelector("#profile-meta-subject");
const profileMetaPhone = document.querySelector("#profile-meta-phone");
const profileMetaCreated = document.querySelector("#profile-meta-created");
const profileForm = document.querySelector("#profile-form");
const profileAlert = document.querySelector("#profile-alert");
const profileSaveBtn = document.querySelector("#profile-save-btn");

// Application state
const state = {
  profile: null,
  classes: [],
  activeCountsByClassId: new Map(),
  selectedClassId: "",
  selectedRoster: [],
  editingClassId: "",
  editingStudentId: "",
  todaySessions: [],
  recentSessions: [],
  historyEntriesCache: new Map(),
  attendance: {
    classId: "",
    dateKey: formatLocalDateKey(),
    session: null,
    existingEntries: [],
    rows: [], // { studentId, studentName, studentCode, status, note, isNewInEdit }
  },
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function showTypedAlert(box, message, variant = "error") {
  if (!box) return;
  box.textContent = message;
  box.className = `alert alert--${variant}`;
  box.hidden = false;
}

function makeSessionStatusBadge(session) {
  const status = typeof session === "string" ? session : session?.submissionStatus;
  const editInProgress = typeof session === "object" && Boolean(session?.editInProgress);
  if (status === SESSION_STATUS.IN_PROGRESS) {
    return el("span", "status-badge status-badge--in-progress", "In progress · Incomplete");
  }
  if (editInProgress) {
    return el("span", "status-badge status-badge--in-progress", "Completed · Edit interrupted");
  }
  return el("span", "status-badge status-badge--completed", "Completed");
}

function formatInProgressSavedCount(session) {
  const saved = Number(session?.totalStudents) || 0;
  return saved === 0
    ? "0 entries saved so far"
    : `${saved} ${saved === 1 ? "entry" : "entries"} saved so far`;
}

function setDrawerOpen(open) {
  if (!sidebar) return;
  sidebar.classList.toggle("is-open", open);
  if (drawerBackdrop) drawerBackdrop.hidden = !open;
  if (drawerToggle) drawerToggle.setAttribute("aria-expanded", String(open));
}

function resolveViewFromHash() {
  const hash = location.hash.replace(/^#/, "").trim().toLowerCase();
  return VALID_VIEWS.includes(hash) ? hash : "dashboard";
}

function activateView(viewName, { updateHash = false, focusMain = false } = {}) {
  const target = VALID_VIEWS.includes(viewName) ? viewName : "dashboard";

  document.querySelectorAll("[data-view]").forEach((section) => {
    section.hidden = section.getAttribute("data-view") !== target;
  });

  document.querySelectorAll("[data-nav]").forEach((link) => {
    const isMatch = link.getAttribute("data-nav") === target;
    if (link.classList.contains("nav-item") || link.classList.contains("bottom-nav__item")) {
      if (isMatch) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
  });

  const label = VIEW_TITLES[target] || "Dashboard";
  if (topbarTitle) topbarTitle.textContent = label;
  document.title = `${label} — EduTrack`;

  if (updateHash && location.hash !== `#${target}`) {
    history.replaceState(null, "", `#${target}`);
  }

  setDrawerOpen(false);
  if (focusMain && mainEl) mainEl.focus({ preventScroll: true });
}

// ==========================================================
// Profile Rendering & Editing (Stage 2A preserved)
// ==========================================================

function renderProfile(profile) {
  state.profile = profile;
  const fullName = profile.fullName || "Teacher";
  const email = profile.email || "";
  const phone = profile.phone || "";
  const subject = profile.subject || "";
  const initials = getInitials(fullName);
  const greeting = getGreeting();

  if (welcomeHeading) welcomeHeading.textContent = `${greeting}, ${fullName}`;
  if (welcomeSubtitle) {
    welcomeSubtitle.textContent = subject
      ? `${subject} · Ready for today’s attendance.`
      : "Manage your classes, attendance records, and teacher profile.";
  }

  if (sidebarAvatar) sidebarAvatar.textContent = initials;
  if (sidebarName) sidebarName.textContent = fullName;
  if (sidebarSub) sidebarSub.textContent = subject || email;

  if (profileAvatar) profileAvatar.textContent = initials;
  if (profileDisplayName) profileDisplayName.textContent = fullName;
  if (profileDisplayEmail) profileDisplayEmail.textContent = email;
  if (profileRoleBadge) {
    profileRoleBadge.textContent = profile.role === ROLES.ADMIN ? "Administrator" : "Teacher";
  }
  if (profileStatusBadge) {
    profileStatusBadge.textContent = profile.status === "active" ? "Active" : "Disabled";
  }
  if (profileMetaSubject) profileMetaSubject.textContent = subject || "Not added";
  if (profileMetaPhone) profileMetaPhone.textContent = phone || "Not added";
  if (profileMetaCreated) profileMetaCreated.textContent = formatFirestoreDate(profile.createdAt);

  if (profileForm) {
    if (profileForm.elements.fullName) profileForm.elements.fullName.value = fullName;
    if (profileForm.elements.profileEmail) profileForm.elements.profileEmail.value = email;
    if (profileForm.elements.phone) profileForm.elements.phone.value = phone;
    if (profileForm.elements.subject) profileForm.elements.subject.value = subject;
  }
}

// ==========================================================
// Dashboard Overview Rendering
// ==========================================================

function renderDashboardOverview() {
  const now = new Date();
  const readable = formatReadableDate(now);
  if (todayDateLabel) todayDateLabel.textContent = readable;
  if (attendanceDateBadge) attendanceDateBadge.textContent = readable;

  // Finalized 'completed' sessions only — NEVER include 'in_progress' in KPI totals.
  const summary = summarizeTodayAttendance(state.todaySessions);
  const { inProgress: todayInProgress } = partitionSessionsByStatus(state.todaySessions);
  const { inProgress: allInProgress } = partitionSessionsByStatus(state.recentSessions);
  const firstIncomplete = todayInProgress[0] || allInProgress[0] || null;

  if (kpiClassesRecorded) kpiClassesRecorded.textContent = String(summary.classesRecorded);
  if (kpiPresent) kpiPresent.textContent = String(summary.presentCount);
  if (kpiLate) kpiLate.textContent = String(summary.lateCount);
  if (kpiAbsent) kpiAbsent.textContent = String(summary.absentCount);

  if (todaySummaryNote) {
    if (summary.classesRecorded === 0 && todayInProgress.length > 0) {
      todaySummaryNote.textContent = `${todayInProgress.length} in-progress submission${todayInProgress.length === 1 ? "" : "s"} not yet finalized`;
    } else if (summary.classesRecorded === 0) {
      todaySummaryNote.textContent = "No finalized attendance recorded today yet";
    } else {
      const incompleteSuffix =
        todayInProgress.length > 0
          ? ` · ${todayInProgress.length} in-progress excluded`
          : "";
      todaySummaryNote.textContent = `${summary.attendanceRate ?? 0}% attendance across ${summary.totalStudents} students${incompleteSuffix}`;
    }
  }

  // Distinct incomplete submission / interrupted bulk-edit banner
  const firstInterruptedEdit =
    state.todaySessions.find((s) => s.submissionStatus === SESSION_STATUS.COMPLETED && s.editInProgress) ||
    state.recentSessions.find((s) => s.submissionStatus === SESSION_STATUS.COMPLETED && s.editInProgress) ||
    null;

  if (dashboardInProgressBanner) {
    if (firstIncomplete) {
      const savedCount = Number(firstIncomplete.totalStudents) || 0;
      dashboardInProgressBanner.hidden = false;
      if (dashboardInProgressTitle) {
        dashboardInProgressTitle.textContent = `Incomplete attendance: ${firstIncomplete.className} (${formatDateKeyLabel(firstIncomplete.dateKey)})`;
      }
      if (dashboardInProgressDesc) {
        dashboardInProgressDesc.textContent =
          savedCount === 0
            ? "Submission started with 0 student entries saved so far. Not counted in finalized attendance until resumed and completed."
            : `${savedCount} student ${savedCount === 1 ? "entry" : "entries"} saved so far (incomplete). Not counted in finalized attendance until resumed and completed.`;
      }
      if (dashboardResumeBtn) {
        dashboardResumeBtn.textContent = "Resume submission";
        dashboardResumeBtn.dataset.classId = firstIncomplete.classId;
        dashboardResumeBtn.dataset.dateKey = firstIncomplete.dateKey;
      }
    } else if (firstInterruptedEdit) {
      dashboardInProgressBanner.hidden = false;
      if (dashboardInProgressTitle) {
        dashboardInProgressTitle.textContent = `Edit interrupted: ${firstInterruptedEdit.className} (${formatDateKeyLabel(firstInterruptedEdit.dateKey)})`;
      }
      if (dashboardInProgressDesc) {
        dashboardInProgressDesc.textContent =
          "A previous multi-batch edit stopped before finishing. Review the saved server attendance state and either re-apply remaining changes or confirm the saved roll.";
      }
      if (dashboardResumeBtn) {
        dashboardResumeBtn.textContent = "Review saved edit";
        dashboardResumeBtn.dataset.classId = firstInterruptedEdit.classId;
        dashboardResumeBtn.dataset.dateKey = firstInterruptedEdit.dateKey;
      }
    } else {
      dashboardInProgressBanner.hidden = true;
    }
  }

  // Classes & live active student counts
  const activeClasses = state.classes.filter((c) => !c.isArchived);
  if (dashboardClassCount) {
    dashboardClassCount.textContent = `${activeClasses.length} ${activeClasses.length === 1 ? "class" : "classes"}`;
  }
  if (dashboardClassesList && dashboardClassesEmpty) {
    dashboardClassesList.replaceChildren();
    if (activeClasses.length === 0) {
      dashboardClassesList.hidden = true;
      dashboardClassesEmpty.hidden = false;
    } else {
      dashboardClassesList.hidden = false;
      dashboardClassesEmpty.hidden = true;
      for (const cls of activeClasses.slice(0, 6)) {
        const count = state.activeCountsByClassId.get(cls.classId);
        const countLabel =
          typeof count === "number"
            ? `${count} active ${count === 1 ? "student" : "students"}`
            : "Loading students…";

        const item = el("div", "compact-item");
        const main = el("div", "compact-item__main");
        main.append(
          el("div", "compact-item__title", cls.name),
          el("div", "compact-item__sub", [cls.subject, countLabel].filter(Boolean).join(" · "))
        );

        const actions = el("div", "compact-item__actions");
        const takeBtn = el("button", "btn btn--ghost btn--xs", "Take attendance");
        takeBtn.type = "button";
        takeBtn.addEventListener("click", () => openAttendanceFor(cls.classId, formatLocalDateKey()));
        actions.append(takeBtn);

        item.append(main, actions);
        dashboardClassesList.append(item);
      }
    }
  }

  // Recent attendance activity (visibly separating Completed vs In progress)
  if (dashboardRecentCount) {
    dashboardRecentCount.textContent = `${state.recentSessions.length} ${state.recentSessions.length === 1 ? "record" : "records"}`;
  }
  if (dashboardRecentList && dashboardRecentEmpty) {
    dashboardRecentList.replaceChildren();
    if (state.recentSessions.length === 0) {
      dashboardRecentList.hidden = true;
      dashboardRecentEmpty.hidden = false;
    } else {
      dashboardRecentList.hidden = false;
      dashboardRecentEmpty.hidden = true;
      for (const session of state.recentSessions.slice(0, 5)) {
        const isIncomplete = session.submissionStatus === SESSION_STATUS.IN_PROGRESS;
        const isInterruptedEdit = !isIncomplete && Boolean(session.editInProgress);
        const item = el(
          "div",
          isIncomplete || isInterruptedEdit ? "compact-item compact-item--in-progress" : "compact-item"
        );
        const main = el("div", "compact-item__main");
        const titleRow = el("div", "session-card__title-row");
        titleRow.append(
          el("span", "compact-item__title", session.className || "Class"),
          makeSessionStatusBadge(session)
        );
        let subText;
        if (isIncomplete) {
          subText = `${formatDateKeyLabel(session.dateKey)} · ${formatInProgressSavedCount(session)} — incomplete, resume to finalize`;
        } else if (isInterruptedEdit) {
          subText = `${formatDateKeyLabel(session.dateKey)} · ${session.presentCount} P · ${session.lateCount} L · ${session.absentCount} A (Rev ${session.revision || 1}) · Previous bulk edit interrupted`;
        } else {
          subText = `${formatDateKeyLabel(session.dateKey)} · ${session.presentCount} P · ${session.lateCount} L · ${session.absentCount} A (Rev ${session.revision || 1})`;
        }
        main.append(titleRow, el("div", "compact-item__sub", subText));

        const actions = el("div", "compact-item__actions");
        const actionBtn = el(
          "button",
          "btn btn--ghost btn--xs",
          isIncomplete ? "Resume" : isInterruptedEdit ? "Review" : "Edit"
        );
        actionBtn.type = "button";
        actionBtn.addEventListener("click", () =>
          openAttendanceFor(session.classId, session.dateKey)
        );
        actions.append(actionBtn);

        item.append(main, actions);
        dashboardRecentList.append(item);
      }
    }
  }
}

// ==========================================================
// Classes & Student Roster View
// ==========================================================

function populateClassSelects() {
  const activeClasses = state.classes.filter((c) => !c.isArchived);

  if (attendanceClassSelect) {
    const prev = state.attendance.classId || attendanceClassSelect.value;
    attendanceClassSelect.replaceChildren();
    attendanceClassSelect.append(el("option", "", "Select a class…"));
    attendanceClassSelect.options[0].value = "";
    for (const cls of activeClasses) {
      const opt = el("option", "", cls.subject ? `${cls.name} — ${cls.subject}` : cls.name);
      opt.value = cls.classId;
      attendanceClassSelect.append(opt);
    }
    if (prev && activeClasses.some((c) => c.classId === prev)) {
      attendanceClassSelect.value = prev;
    }
  }

  if (historyClassFilter) {
    const prevFilter = historyClassFilter.value;
    historyClassFilter.replaceChildren();
    const allOpt = el("option", "", "All classes");
    allOpt.value = "";
    historyClassFilter.append(allOpt);
    for (const cls of state.classes) {
      const opt = el("option", "", cls.isArchived ? `${cls.name} (Archived)` : cls.name);
      opt.value = cls.classId;
      historyClassFilter.append(opt);
    }
    if (prevFilter && state.classes.some((c) => c.classId === prevFilter)) {
      historyClassFilter.value = prevFilter;
    }
  }
}

function renderClassesList() {
  const showArchived = Boolean(toggleArchivedClasses?.checked);
  const visible = showArchived ? state.classes : state.classes.filter((c) => !c.isArchived);

  if (classesCountBadge) {
    classesCountBadge.textContent = `${visible.length} ${visible.length === 1 ? "class" : "classes"}`;
  }
  if (!classesListEl || !classesEmptyEl) return;

  classesListEl.replaceChildren();
  if (visible.length === 0) {
    classesListEl.hidden = true;
    classesEmptyEl.hidden = false;
    return;
  }

  classesListEl.hidden = false;
  classesEmptyEl.hidden = true;

  for (const cls of visible) {
    const card = el(
      "article",
      cls.classId === state.selectedClassId ? "class-card is-selected" : "class-card"
    );

    const top = el("div", "class-card__top");
    const info = el("div");
    info.append(el("div", "class-card__name", cls.name));
    const metaParts = [cls.subject, cls.gradeLevel, cls.academicYear].filter(Boolean);
    if (metaParts.length > 0) {
      info.append(el("div", "class-card__meta", metaParts.join(" · ")));
    }

    const activeCount = state.activeCountsByClassId.get(cls.classId);
    const badge = cls.isArchived
      ? el("span", "status-badge status-badge--archived", "Archived")
      : el(
          "span",
          "pill-badge pill-badge--muted",
          typeof activeCount === "number"
            ? `${activeCount} active`
            : "…"
        );

    top.append(info, badge);

    const footer = el("div", "class-card__footer");
    const leftBtns = el("div", "compact-item__actions");

    const rosterBtn = el("button", "btn btn--ghost btn--xs", "Roster");
    rosterBtn.type = "button";
    rosterBtn.addEventListener("click", () => selectClassForRoster(cls.classId));
    leftBtns.append(rosterBtn);

    if (!cls.isArchived) {
      const attendBtn = el("button", "btn btn--ghost btn--xs", "Take attendance");
      attendBtn.type = "button";
      attendBtn.addEventListener("click", () =>
        openAttendanceFor(cls.classId, formatLocalDateKey())
      );
      leftBtns.append(attendBtn);
    }

    const rightBtns = el("div", "compact-item__actions");
    const editBtn = el("button", "btn btn--ghost btn--xs", "Edit");
    editBtn.type = "button";
    editBtn.addEventListener("click", () => openClassForm(cls));

    const archiveBtn = el(
      "button",
      "btn btn--ghost btn--xs",
      cls.isArchived ? "Restore" : "Archive"
    );
    archiveBtn.type = "button";
    archiveBtn.addEventListener("click", () => toggleArchiveClass(cls));

    rightBtns.append(editBtn, archiveBtn);
    footer.append(leftBtns, rightBtns);
    card.append(top, footer);
    classesListEl.append(card);
  }
}

function renderRoster() {
  const selectedClass = state.classes.find((c) => c.classId === state.selectedClassId) || null;
  if (!selectedClass) {
    if (rosterHeading) rosterHeading.textContent = "Student roster";
    if (rosterCountBadge) rosterCountBadge.textContent = "Select a class";
    if (openAddStudentBtn) openAddStudentBtn.hidden = true;
    if (studentForm) studentForm.hidden = true;
    if (rosterListEl) rosterListEl.hidden = true;
    if (rosterEmptyEl) rosterEmptyEl.hidden = false;
    if (rosterEmptyTitle) rosterEmptyTitle.textContent = "Choose a class to view its roster";
    if (rosterEmptyDesc) {
      rosterEmptyDesc.textContent =
        "Active student counts are derived directly from real student records in each class.";
    }
    return;
  }

  const activeStudents = state.selectedRoster.filter((s) => s.status === "active");
  if (rosterHeading) rosterHeading.textContent = `${selectedClass.name} — Roster`;
  if (rosterCountBadge) {
    rosterCountBadge.textContent = `${activeStudents.length} active · ${state.selectedRoster.length} total`;
  }
  if (openAddStudentBtn) openAddStudentBtn.hidden = Boolean(selectedClass.isArchived);

  if (!rosterListEl || !rosterEmptyEl) return;
  rosterListEl.replaceChildren();

  if (state.selectedRoster.length === 0) {
    rosterListEl.hidden = true;
    rosterEmptyEl.hidden = false;
    if (rosterEmptyTitle) rosterEmptyTitle.textContent = `No students in ${selectedClass.name} yet`;
    if (rosterEmptyDesc) {
      rosterEmptyDesc.textContent = selectedClass.isArchived
        ? "This class is archived. Restore it to add new students."
        : "Click “Add student” to build this class roster.";
    }
    return;
  }

  rosterListEl.hidden = false;
  rosterEmptyEl.hidden = true;

  for (const student of state.selectedRoster) {
    const row = el("div", "roster-row");
    const info = el("div", "roster-row__info");
    info.append(el("div", "roster-row__name", student.fullName));
    const meta = [student.studentCode, student.guardianPhone].filter(Boolean).join(" · ");
    if (meta) info.append(el("div", "roster-row__meta", meta));

    const actions = el("div", "roster-row__actions");
    actions.append(
      el(
        "span",
        student.status === "active"
          ? "status-badge status-badge--completed"
          : "status-badge status-badge--inactive",
        student.status === "active" ? "Active" : "Inactive"
      )
    );

    const editBtn = el("button", "btn btn--ghost btn--xs", "Edit");
    editBtn.type = "button";
    editBtn.addEventListener("click", () => openStudentForm(student));

    const toggleBtn = el(
      "button",
      "btn btn--ghost btn--xs",
      student.status === "active" ? "Deactivate" : "Reactivate"
    );
    toggleBtn.type = "button";
    toggleBtn.addEventListener("click", () => toggleStudentStatus(selectedClass.classId, student));

    actions.append(editBtn, toggleBtn);
    row.append(info, actions);
    rosterListEl.append(row);
  }
}

function openClassForm(cls = null) {
  if (!classForm) return;
  hideAlert(classesAlert);
  clearFieldErrors(classForm);
  state.editingClassId = cls ? cls.classId : "";
  if (classFormTitle) classFormTitle.textContent = cls ? `Edit ${cls.name}` : "Create a new class";
  classForm.elements.name.value = cls?.name || "";
  classForm.elements.subject.value = cls?.subject || "";
  classForm.elements.gradeLevel.value = cls?.gradeLevel || "";
  classForm.elements.academicYear.value = cls?.academicYear || "";
  classForm.hidden = false;
  classForm.elements.name.focus();
}

function openStudentForm(student = null) {
  if (!studentForm) return;
  hideAlert(rosterAlert);
  clearFieldErrors(studentForm);
  state.editingStudentId = student ? student.studentId : "";
  if (studentFormTitle) {
    studentFormTitle.textContent = student ? `Edit ${student.fullName}` : "Add student";
  }
  studentForm.elements.fullName.value = student?.fullName || "";
  studentForm.elements.studentCode.value = student?.studentCode || "";
  studentForm.elements.guardianPhone.value = student?.guardianPhone || "";
  studentForm.hidden = false;
  studentForm.elements.fullName.focus();
}

async function selectClassForRoster(classId) {
  state.selectedClassId = classId;
  hideAlert(rosterAlert);
  if (studentForm) studentForm.hidden = true;
  renderClassesList();

  try {
    const students = await listClassStudents(state.profile.uid, classId);
    state.selectedRoster = students;
    const activeCount = students.filter((s) => s.status === "active").length;
    state.activeCountsByClassId.set(classId, activeCount);
    renderRoster();
    renderClassesList();
    renderDashboardOverview();
  } catch (err) {
    showTypedAlert(rosterAlert, classErrorMessage(err), "error");
  }
}

async function toggleArchiveClass(cls) {
  hideAlert(classesAlert);
  try {
    await updateClass(cls.classId, { isArchived: !cls.isArchived });
    showTypedAlert(
      classesAlert,
      cls.isArchived ? `${cls.name} restored.` : `${cls.name} archived. Attendance history is preserved.`,
      "success"
    );
    await refreshClassesAndCounts();
  } catch (err) {
    showTypedAlert(classesAlert, classErrorMessage(err), "error");
  }
}

async function toggleStudentStatus(classId, student) {
  hideAlert(rosterAlert);
  const nextStatus = student.status === "active" ? "inactive" : "active";
  try {
    await updateStudent(classId, student.studentId, { status: nextStatus });
    await selectClassForRoster(classId);
    showTypedAlert(
      rosterAlert,
      nextStatus === "inactive"
        ? `${student.fullName} marked inactive. Past attendance records remain intact.`
        : `${student.fullName} reactivated.`,
      "success"
    );
  } catch (err) {
    showTypedAlert(rosterAlert, classErrorMessage(err), "error");
  }
}

// ==========================================================
// Take / Resume / Edit Attendance View
// ==========================================================

function updateLiveAttendanceCounts() {
  const counts = computeEntryCounts(state.attendance.rows);
  if (livePresentCount) livePresentCount.textContent = `${counts.presentCount} Present`;
  if (liveLateCount) liveLateCount.textContent = `${counts.lateCount} Late`;
  if (liveAbsentCount) liveAbsentCount.textContent = `${counts.absentCount} Absent`;
}

function renderAttendanceSheet() {
  if (!attendanceSheet) return;
  attendanceSheet.replaceChildren();

  for (const row of state.attendance.rows) {
    const item = el("div", "attendance-row");
    const studentCol = el("div", "attendance-row__student");
    studentCol.append(el("div", "attendance-row__name", row.studentName));

    const metaParts = [];
    if (row.studentCode) metaParts.push(row.studentCode);
    if (row.isNewInEdit) metaParts.push("Added since last save (will be included in atomic edit)");
    if (metaParts.length > 0) {
      studentCol.append(el("div", "attendance-row__meta", metaParts.join(" · ")));
    }

    const controls = el("div", "attendance-row__controls");
    const seg = el("div", "status-segment");
    seg.setAttribute("role", "group");
    seg.setAttribute("aria-label", `Attendance status for ${row.studentName}`);

    for (const statusValue of [
      ATTENDANCE_STATUS.PRESENT,
      ATTENDANCE_STATUS.LATE,
      ATTENDANCE_STATUS.ABSENT,
    ]) {
      const label = statusValue[0].toUpperCase() + statusValue.slice(1);
      const btn = el("button", "status-segment__btn", label);
      btn.type = "button";
      btn.dataset.status = statusValue;
      btn.setAttribute("aria-pressed", String(row.status === statusValue));
      btn.addEventListener("click", () => {
        row.status = statusValue;
        seg.querySelectorAll(".status-segment__btn").forEach((b) => {
          b.setAttribute("aria-pressed", String(b.dataset.status === statusValue));
        });
        updateLiveAttendanceCounts();
      });
      seg.append(btn);
    }

    const noteInput = el("input", "attendance-note-input");
    noteInput.type = "text";
    noteInput.maxLength = 200;
    noteInput.placeholder = "Optional note";
    noteInput.setAttribute("aria-label", `Note for ${row.studentName}`);
    noteInput.value = row.note || "";
    noteInput.addEventListener("input", () => {
      row.note = noteInput.value;
    });

    controls.append(seg, noteInput);
    item.append(studentCol, controls);
    attendanceSheet.append(item);
  }

  updateLiveAttendanceCounts();
}

async function loadAttendanceWorkspace(classId, dateKey) {
  state.attendance.classId = classId;
  state.attendance.dateKey = dateKey;
  hideAlert(attendanceAlert);
  if (attendanceProgressHint) attendanceProgressHint.textContent = "";

  if (!classId) {
    if (attendanceWorkspace) attendanceWorkspace.hidden = true;
    if (attendanceEmpty) attendanceEmpty.hidden = false;
    if (attendanceEmptyTitle) attendanceEmptyTitle.textContent = "Select a class to record attendance";
    if (attendanceEmptyDesc) {
      attendanceEmptyDesc.textContent =
        "Only active students belonging to your selected class appear on the daily roll.";
    }
    if (attendanceModeBadge) {
      attendanceModeBadge.className = "pill-badge pill-badge--muted";
      attendanceModeBadge.textContent = "Select a class";
    }
    return;
  }

  try {
    const sessionId = buildSessionId(classId, dateKey);
    const [activeStudents, existingSession] = await Promise.all([
      listClassStudents(state.profile.uid, classId, { activeOnly: true }),
      getAttendanceSessionFromServer(sessionId),
    ]);

    let existingEntries = [];
    if (existingSession) {
      existingEntries = await listSessionEntriesFromServer(state.profile.uid, sessionId);
    }

    state.attendance.session = existingSession;
    state.attendance.existingEntries = existingEntries;

    if (activeStudents.length === 0 && existingEntries.length === 0) {
      if (attendanceWorkspace) attendanceWorkspace.hidden = true;
      if (attendanceEmpty) attendanceEmpty.hidden = false;
      if (attendanceEmptyTitle) attendanceEmptyTitle.textContent = "No active students in this class";
      if (attendanceEmptyDesc) {
        attendanceEmptyDesc.textContent =
          "Add at least one active student in the Classes view before taking attendance.";
      }
      if (attendanceModeBadge) {
        attendanceModeBadge.className = "pill-badge pill-badge--muted";
        attendanceModeBadge.textContent = "0 active students";
      }
      return;
    }

    const mergedRows = [];
    const seenIds = new Set();

    // Include previously recorded entries (even if student was later marked inactive during past edits)
    for (const entry of existingEntries) {
      const studentObj = activeStudents.find((s) => s.studentId === entry.studentId);
      seenIds.add(entry.studentId);
      mergedRows.push({
        studentId: entry.studentId,
        studentName: studentObj?.fullName || entry.studentName,
        studentCode: studentObj?.studentCode || "",
        status: entry.status,
        note: entry.note || "",
        isNewInEdit: false,
      });
    }

    // Include active students not yet recorded in this session
    for (const student of activeStudents) {
      if (seenIds.has(student.studentId)) continue;
      mergedRows.push({
        studentId: student.studentId,
        studentName: student.fullName,
        studentCode: student.studentCode || "",
        status: ATTENDANCE_STATUS.PRESENT,
        note: "",
        isNewInEdit: Boolean(existingSession),
      });
    }

    mergedRows.sort((a, b) => a.studentName.localeCompare(b.studentName));
    state.attendance.rows = mergedRows;

    if (attendanceNotesInput) {
      attendanceNotesInput.value = existingSession?.notes || "";
    }

    // Distinct visual states for New vs In-Progress vs Completed (Clean / Interrupted Edit)
    const setSubmitLabel = (label) => {
      if (!attendanceSubmitBtn) return;
      attendanceSubmitBtn.textContent = label;
      attendanceSubmitBtn.dataset.label = label;
    };
    const setConfirmClearState = (visible, label = "") => {
      if (!attendanceConfirmClearBtn) return;
      attendanceConfirmClearBtn.hidden = !visible;
      if (visible && label) {
        attendanceConfirmClearBtn.textContent = label;
        attendanceConfirmClearBtn.dataset.label = label;
      }
    };

    if (!existingSession) {
      if (attendanceModeBadge) {
        attendanceModeBadge.className = "pill-badge";
        attendanceModeBadge.textContent = "New daily roll";
      }
      setSubmitLabel("Submit attendance");
      setConfirmClearState(false);
    } else if (existingSession.submissionStatus === SESSION_STATUS.IN_PROGRESS) {
      const savedCount = existingEntries.length;
      if (attendanceModeBadge) {
        attendanceModeBadge.className = "status-badge status-badge--in-progress";
        attendanceModeBadge.textContent = "In progress · Incomplete";
      }
      setSubmitLabel("Resume & finalize attendance");
      setConfirmClearState(false);
      showTypedAlert(
        attendanceAlert,
        savedCount === 0
          ? "This submission is currently in_progress with 0 student entries saved so far (interrupted before entries were written) and is NOT counted as finalized attendance. Review marks and click “Resume & finalize attendance”."
          : `This submission is currently in_progress with ${savedCount} student ${savedCount === 1 ? "entry" : "entries"} saved so far and is NOT counted as finalized attendance. Review marks and click “Resume & finalize attendance”.`,
        "warn"
      );
    } else {
      const rev = Number(existingSession.revision) || 1;
      const isInterruptedEdit = Boolean(existingSession.editInProgress);
      const { hasMismatch, expectedCounts } = detectSessionCountMismatch(
        existingSession,
        existingEntries
      );

      if (isInterruptedEdit) {
        if (attendanceModeBadge) {
          attendanceModeBadge.className = "status-badge status-badge--in-progress";
          attendanceModeBadge.textContent = `Completed · Edit interrupted (Rev ${rev})`;
        }
        setSubmitLabel(`Save atomic edit (Revision ${rev + 1})`);
        setConfirmClearState(true, `Confirm saved attendance & clear warning (Revision ${rev + 1})`);
        showTypedAlert(
          attendanceAlert,
          `A previous multi-batch edit stopped before finishing (Revision ${rev}). This form shows only the last saved server state—any unsubmitted changes from the interrupted attempt were not saved. Re-apply any remaining changes and click “Save atomic edit (Revision ${rev + 1})”, or click “Confirm saved attendance & clear warning” if the saved entries are correct.`,
          "warn"
        );
      } else {
        if (attendanceModeBadge) {
          attendanceModeBadge.className = "status-badge status-badge--completed";
          attendanceModeBadge.textContent = `Completed · Revision ${rev} (Edit mode)`;
        }
        setSubmitLabel(`Save atomic edit (Revision ${rev + 1})`);
        setConfirmClearState(false);
        const mismatchNote = hasMismatch
          ? ` Notice: stored summary counts differ from the ${expectedCounts.totalStudents} saved entries (${expectedCounts.presentCount} P / ${expectedCounts.lateCount} L / ${expectedCounts.absentCount} A); saving an edit will reconcile summary totals.`
          : "";
        showTypedAlert(
          attendanceAlert,
          `Attendance for this class and date is already finalized (Revision ${rev}). Accidental duplicate submissions are blocked; saving here will atomically update modified entries and increment the session to Revision ${rev + 1}.${mismatchNote}`,
          hasMismatch ? "warn" : "info"
        );
      }
    }

    if (attendanceEmpty) attendanceEmpty.hidden = true;
    if (attendanceWorkspace) attendanceWorkspace.hidden = false;
    renderAttendanceSheet();
  } catch (err) {
    showTypedAlert(attendanceAlert, attendanceErrorMessage(err), "error");
  }
}

async function openAttendanceFor(classId, dateKey) {
  activateView("attendance", { updateHash: true, focusMain: true });
  if (attendanceClassSelect) attendanceClassSelect.value = classId;
  if (attendanceDateInput) attendanceDateInput.value = dateKey;
  await loadAttendanceWorkspace(classId, dateKey);
}

// ==========================================================
// History View
// ==========================================================

function renderHistoryList() {
  if (!historyListEl || !historyEmptyEl) return;
  const classIdFilter = historyClassFilter?.value || "";
  const statusFilter = historyStatusFilter?.value || "all";

  const filtered = state.recentSessions.filter((s) => {
    if (classIdFilter && s.classId !== classIdFilter) return false;
    if (statusFilter === "completed" && s.submissionStatus !== SESSION_STATUS.COMPLETED) return false;
    if (statusFilter === "in_progress" && s.submissionStatus !== SESSION_STATUS.IN_PROGRESS) return false;
    return true;
  });

  if (historyCountBadge) {
    historyCountBadge.textContent = `${filtered.length} ${filtered.length === 1 ? "session" : "sessions"}`;
  }

  historyListEl.replaceChildren();
  if (filtered.length === 0) {
    historyListEl.hidden = true;
    historyEmptyEl.hidden = false;
    return;
  }

  historyListEl.hidden = false;
  historyEmptyEl.hidden = true;

  for (const session of filtered) {
    const isIncomplete = session.submissionStatus === SESSION_STATUS.IN_PROGRESS;
    const isInterruptedEdit = !isIncomplete && Boolean(session.editInProgress);
    const card = el(
      "article",
      isIncomplete || isInterruptedEdit ? "session-card session-card--in-progress" : "session-card"
    );

    const row = el("div", "session-row");
    const left = el("div");
    const titleRow = el("div", "session-card__title-row");
    titleRow.append(
      el("span", "session-card__title", `${session.className} · ${formatDateKeyLabel(session.dateKey)}`),
      makeSessionStatusBadge(session),
      el("span", "pill-badge pill-badge--muted", `Rev ${session.revision || 1}`)
    );

    let metaText;
    if (isIncomplete) {
      metaText = `${formatInProgressSavedCount(session)} — incomplete submission, not counted in finalized attendance until resumed.`;
    } else if (isInterruptedEdit) {
      metaText = `${session.presentCount} Present · ${session.lateCount} Late · ${session.absentCount} Absent (${session.totalStudents} total) · Previous bulk edit interrupted — review saved entries`;
    } else {
      metaText = `${session.presentCount} Present · ${session.lateCount} Late · ${session.absentCount} Absent (${session.totalStudents} total)${session.notes ? ` · Note: ${session.notes}` : ""}`;
    }
    left.append(titleRow, el("div", "session-card__meta", metaText));

    const actions = el("div", "compact-item__actions");
    const entriesBox = el("div", "session-entries-box");
    entriesBox.hidden = true;

    const inspectBtn = el("button", "btn btn--ghost btn--xs", "View entries");
    inspectBtn.type = "button";
    inspectBtn.addEventListener("click", async () => {
      if (!entriesBox.hidden) {
        entriesBox.hidden = true;
        inspectBtn.textContent = "View entries";
        return;
      }
      inspectBtn.textContent = "Loading…";
      try {
        let entries = state.historyEntriesCache.get(session.sessionId);
        if (!entries) {
          entries = await listSessionEntries(state.profile.uid, session.sessionId);
          state.historyEntriesCache.set(session.sessionId, entries);
        }
        entriesBox.replaceChildren();
        if (entries.length === 0) {
          entriesBox.append(el("div", "session-card__meta", "No individual student entries saved yet."));
        } else {
          for (const entry of entries) {
            const eRow = el("div", "entry-detail-row");
            const eLeft = el("span", "", entry.note ? `${entry.studentName} — ${entry.note}` : entry.studentName);
            const eBadge = el(
              "span",
              `status-badge status-badge--${entry.status}`,
              entry.status[0].toUpperCase() + entry.status.slice(1)
            );
            eRow.append(eLeft, eBadge);
            entriesBox.append(eRow);
          }
        }
        entriesBox.hidden = false;
        inspectBtn.textContent = "Hide entries";
      } catch (err) {
        inspectBtn.textContent = "View entries";
        showTypedAlert(historyAlert, attendanceErrorMessage(err), "error");
      }
    });

    const editOrResumeBtn = el(
      "button",
      isIncomplete || isInterruptedEdit ? "btn btn--primary btn--xs" : "btn btn--ghost btn--xs",
      isIncomplete ? "Resume submission" : isInterruptedEdit ? "Review saved edit" : "Edit attendance"
    );
    editOrResumeBtn.type = "button";
    editOrResumeBtn.addEventListener("click", () =>
      openAttendanceFor(session.classId, session.dateKey)
    );

    actions.append(inspectBtn, editOrResumeBtn);
    row.append(left, actions);
    card.append(row, entriesBox);
    historyListEl.append(card);
  }
}

// ==========================================================
// Data Loading
// ==========================================================

async function refreshClassesAndCounts() {
  const uid = state.profile.uid;
  const classes = await listTeacherClasses(uid, { includeArchived: true });
  state.classes = classes;

  const activeClasses = classes.filter((c) => !c.isArchived);
  await Promise.all(
    activeClasses.map(async (cls) => {
      const count = await countActiveStudents(uid, cls.classId);
      state.activeCountsByClassId.set(cls.classId, count);
    })
  );

  populateClassSelects();
  renderClassesList();
  renderDashboardOverview();
}

async function refreshAttendanceSessions() {
  const uid = state.profile.uid;
  const todayKey = formatLocalDateKey();
  const [todaySessions, recentSessions] = await Promise.all([
    listTodayAttendanceSessions(uid, todayKey),
    listRecentAttendanceSessions(uid, { maxResults: 40 }),
  ]);
  state.todaySessions = todaySessions;
  state.recentSessions = recentSessions;
  state.historyEntriesCache.clear();
  renderDashboardOverview();
  renderHistoryList();
}

async function loadInitialWorkspaceData() {
  hideAlert(workspaceAlert);
  try {
    await Promise.all([refreshClassesAndCounts(), refreshAttendanceSessions()]);
  } catch (err) {
    // Gracefully surface permission-denied / missing-index before rules/indexes are published
    showTypedAlert(
      workspaceAlert,
      err?.code === "permission-denied" || err?.code === "failed-precondition"
        ? "Classes and attendance data could not be loaded yet. Publish the Stage 2B Firestore rules and indexes to Firebase Console when ready."
        : attendanceErrorMessage(err),
      "warn"
    );
    renderDashboardOverview();
    renderClassesList();
    renderHistoryList();
  }
}

// ==========================================================
// Event Bindings
// ==========================================================

function bindNavigation() {
  document.addEventListener("click", (event) => {
    const navLink = event.target.closest("[data-nav]");
    if (!navLink) return;
    event.preventDefault();
    const targetView = navLink.getAttribute("data-nav");
    activateView(targetView, { updateHash: true, focusMain: true });
  });

  window.addEventListener("hashchange", () => {
    activateView(resolveViewFromHash());
  });

  if (drawerToggle) {
    drawerToggle.addEventListener("click", () => {
      const open = drawerToggle.getAttribute("aria-expanded") !== "true";
      setDrawerOpen(open);
    });
  }

  if (drawerClose) drawerClose.addEventListener("click", () => setDrawerOpen(false));
  if (drawerBackdrop) drawerBackdrop.addEventListener("click", () => setDrawerOpen(false));

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") setDrawerOpen(false);
  });

  if (dashboardResumeBtn) {
    dashboardResumeBtn.addEventListener("click", () => {
      const classId = dashboardResumeBtn.dataset.classId;
      const dateKey = dashboardResumeBtn.dataset.dateKey;
      if (classId && dateKey) openAttendanceFor(classId, dateKey);
    });
  }
}

function bindLogout() {
  document.querySelectorAll("[data-logout]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      setBusy(btn, true, "Logging out…");
      try {
        await logoutUser();
        location.replace("login.html");
      } catch {
        setBusy(btn, false);
        if (profileAlert) {
          activateView("profile", { updateHash: true });
          showAlert(profileAlert, "Unable to log out right now. Please try again.", "error");
        }
      }
    });
  });
}

function bindProfileForm() {
  if (!profileForm || !profileAlert || !profileSaveBtn) return;

  profileForm.addEventListener("input", (event) => {
    const fieldName = event.target?.name;
    if (fieldName) clearFieldError(profileForm, fieldName);
  });

  profileForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!state.profile) return;

    hideAlert(profileAlert);
    clearFieldErrors(profileForm);

    const values = readForm(profileForm, ["fullName", "phone", "subject"]);
    const errors = validateProfileUpdate(values);
    if (Object.keys(errors).length > 0) {
      showFieldErrors(profileForm, errors);
      return;
    }

    setBusy(profileSaveBtn, true, "Saving changes…");

    try {
      const updated = await updateOwnProfile(state.profile.uid, values);
      renderProfile(updated || { ...state.profile, ...values });
      showAlert(profileAlert, "Profile updated successfully.", "success");
    } catch (error) {
      showAlert(profileAlert, profileErrorMessage(error), "error");
    } finally {
      setBusy(profileSaveBtn, false);
    }
  });
}

function bindClassesAndRosterForms() {
  if (toggleArchivedClasses) {
    toggleArchivedClasses.addEventListener("change", () => renderClassesList());
  }
  if (openCreateClassBtn) {
    openCreateClassBtn.addEventListener("click", () => openClassForm(null));
  }
  if (cancelClassFormBtn && classForm) {
    cancelClassFormBtn.addEventListener("click", () => {
      classForm.hidden = true;
      state.editingClassId = "";
    });
  }
  if (classForm) {
    classForm.addEventListener("input", (event) => {
      const fieldName = event.target?.name;
      if (fieldName) clearFieldError(classForm, fieldName);
    });
    classForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      hideAlert(classesAlert);
      clearFieldErrors(classForm);

      const values = readForm(classForm, ["name", "subject", "gradeLevel", "academicYear"]);
      const errors = validateClassForm(values);
      if (Object.keys(errors).length > 0) {
        showFieldErrors(classForm, errors);
        return;
      }

      setBusy(classSaveBtn, true, "Saving…");
      try {
        if (state.editingClassId) {
          await updateClass(state.editingClassId, values);
          showTypedAlert(classesAlert, `Updated ${values.name}.`, "success");
        } else {
          const created = await createClass(state.profile.uid, values);
          state.selectedClassId = created.classId;
          state.selectedRoster = [];
          showTypedAlert(classesAlert, `Created ${values.name}.`, "success");
        }
        classForm.hidden = true;
        state.editingClassId = "";
        await refreshClassesAndCounts();
        if (state.selectedClassId) renderRoster();
      } catch (err) {
        showTypedAlert(classesAlert, classErrorMessage(err), "error");
      } finally {
        setBusy(classSaveBtn, false);
      }
    });
  }

  if (openAddStudentBtn) {
    openAddStudentBtn.addEventListener("click", () => openStudentForm(null));
  }
  if (cancelStudentFormBtn && studentForm) {
    cancelStudentFormBtn.addEventListener("click", () => {
      studentForm.hidden = true;
      state.editingStudentId = "";
    });
  }
  if (studentForm) {
    studentForm.addEventListener("input", (event) => {
      const fieldName = event.target?.name;
      if (fieldName) clearFieldError(studentForm, fieldName);
    });
    studentForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!state.selectedClassId) return;
      hideAlert(rosterAlert);
      clearFieldErrors(studentForm);

      const values = readForm(studentForm, ["fullName", "studentCode", "guardianPhone"]);
      const errors = validateStudentForm(values);
      if (Object.keys(errors).length > 0) {
        showFieldErrors(studentForm, errors);
        return;
      }

      setBusy(studentSaveBtn, true, "Saving…");
      try {
        if (state.editingStudentId) {
          await updateStudent(state.selectedClassId, state.editingStudentId, values);
          showTypedAlert(rosterAlert, `Updated ${values.fullName}.`, "success");
        } else {
          await addStudent(state.profile.uid, state.selectedClassId, values);
          showTypedAlert(rosterAlert, `Added ${values.fullName} to the roster.`, "success");
        }
        studentForm.hidden = true;
        state.editingStudentId = "";
        await selectClassForRoster(state.selectedClassId);
      } catch (err) {
        showTypedAlert(rosterAlert, classErrorMessage(err), "error");
      } finally {
        setBusy(studentSaveBtn, false);
      }
    });
  }
}

function bindAttendanceAndHistory() {
  if (attendanceDateInput) {
    const todayKey = formatLocalDateKey();
    attendanceDateInput.value = todayKey;
    attendanceDateInput.max = todayKey;
    attendanceDateInput.addEventListener("change", () => {
      if (attendanceClassSelect?.value) {
        loadAttendanceWorkspace(attendanceClassSelect.value, attendanceDateInput.value);
      }
    });
  }

  if (attendanceClassSelect) {
    attendanceClassSelect.addEventListener("change", () => {
      const dateKey = attendanceDateInput?.value || formatLocalDateKey();
      loadAttendanceWorkspace(attendanceClassSelect.value, dateKey);
    });
  }

  if (markAllPresentBtn) {
    markAllPresentBtn.addEventListener("click", () => {
      for (const row of state.attendance.rows) {
        row.status = ATTENDANCE_STATUS.PRESENT;
      }
      renderAttendanceSheet();
    });
  }

  if (attendanceSubmitBtn) {
    attendanceSubmitBtn.addEventListener("click", async () => {
      hideAlert(attendanceAlert);
      const classId = attendanceClassSelect?.value || "";
      const dateKey = attendanceDateInput?.value || formatLocalDateKey();
      const notes = attendanceNotesInput?.value || "";
      const selectedClass = state.classes.find((c) => c.classId === classId);
      const entries = state.attendance.rows.map((r) => ({
        studentId: r.studentId,
        studentName: r.studentName,
        status: r.status,
        note: r.note,
      }));

      const errors = validateAttendanceSubmission({ classId, dateKey, entries, notes });
      if (Object.keys(errors).length > 0) {
        showTypedAlert(attendanceAlert, Object.values(errors)[0], "error");
        return;
      }

      const existingSession = state.attendance.session;
      const busyLabel = !existingSession
        ? "Submitting attendance…"
        : existingSession.submissionStatus === SESSION_STATUS.IN_PROGRESS
          ? "Resuming & finalizing…"
          : "Saving atomic edit…";

      setBusy(attendanceSubmitBtn, true, busyLabel);
      if (attendanceProgressHint) attendanceProgressHint.textContent = "";

      const onProgress = ({ saved, total, chunk, chunks }) => {
        if (attendanceProgressHint) {
          attendanceProgressHint.textContent = `Saved batch ${chunk} of ${chunks} (${saved}/${total} students)…`;
        }
      };

      try {
        let savedSession;
        if (!existingSession) {
          savedSession = await submitNewAttendance({
            teacherId: state.profile.uid,
            classId,
            className: selectedClass?.name || "Class",
            dateKey,
            entries,
            notes,
            onProgress,
          });
        } else if (existingSession.submissionStatus === SESSION_STATUS.IN_PROGRESS) {
          savedSession = await resumeInProgressAttendance({
            teacherId: state.profile.uid,
            session: existingSession,
            className: selectedClass?.name || existingSession.className,
            entries,
            notes,
            onProgress,
          });
        } else {
          savedSession = await editCompletedAttendance({
            teacherId: state.profile.uid,
            session: existingSession,
            nextEntries: entries,
            className: selectedClass?.name || existingSession.className,
            notes,
            onProgress,
          });
        }

        await refreshAttendanceSessions();
        await loadAttendanceWorkspace(classId, dateKey);
        showTypedAlert(
          attendanceAlert,
          `Attendance finalized (Completed · Revision ${savedSession?.revision || 1}).`,
          "success"
        );
      } catch (err) {
        const errorText = err?.partialEditCommitted
          ? `Saved ${err.savedChanges} of ${err.totalChanges} changes before an error occurred. The remaining ${err.remainingChanges} changes were NOT saved. Reloaded the current saved server state—review entries below before continuing.`
          : attendanceErrorMessage(err);
        // Refresh session state from server after conflict, partial edit, or interrupted >15 submission
        await refreshAttendanceSessions().catch(() => {});
        await loadAttendanceWorkspace(classId, dateKey).catch(() => {});
        showTypedAlert(attendanceAlert, errorText, "error");
      } finally {
        setBusy(attendanceSubmitBtn, false);
        if (attendanceProgressHint) attendanceProgressHint.textContent = "";
      }
    });
  }

  if (attendanceConfirmClearBtn) {
    attendanceConfirmClearBtn.addEventListener("click", async () => {
      const existingSession = state.attendance.session;
      const classId = attendanceClassSelect?.value || "";
      const dateKey = attendanceDateInput?.value || formatLocalDateKey();
      if (!existingSession || !existingSession.editInProgress) return;

      hideAlert(attendanceAlert);
      setBusy(attendanceConfirmClearBtn, true, "Confirming…");
      try {
        const selectedClass = state.classes.find((c) => c.classId === classId);
        const savedSession = await editCompletedAttendance({
          teacherId: state.profile.uid,
          session: existingSession,
          nextEntries: state.attendance.existingEntries,
          className: selectedClass?.name || existingSession.className,
          notes: attendanceNotesInput?.value || existingSession.notes || "",
          confirmClearInterruptedEdit: true,
        });
        await refreshAttendanceSessions();
        await loadAttendanceWorkspace(classId, dateKey);
        showTypedAlert(
          attendanceAlert,
          `Saved attendance confirmed and warning cleared (Completed · Revision ${savedSession?.revision || 1}).`,
          "success"
        );
      } catch (err) {
        await refreshAttendanceSessions().catch(() => {});
        await loadAttendanceWorkspace(classId, dateKey).catch(() => {});
        showTypedAlert(attendanceAlert, attendanceErrorMessage(err), "error");
      } finally {
        setBusy(attendanceConfirmClearBtn, false);
      }
    });
  }

  if (historyClassFilter) {
    historyClassFilter.addEventListener("change", () => renderHistoryList());
  }
  if (historyStatusFilter) {
    historyStatusFilter.addEventListener("change", () => renderHistoryList());
  }
}

async function init() {
  const profile = await requireRole(ROLES.TEACHER);

  renderProfile(profile);
  bindNavigation();
  bindLogout();
  bindProfileForm();
  bindClassesAndRosterForms();
  bindAttendanceAndHistory();

  activateView(resolveViewFromHash());

  if (bootGate) bootGate.hidden = true;
  if (appShell) appShell.hidden = false;

  await loadInitialWorkspaceData();
}

init();
