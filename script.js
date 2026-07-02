import { initializeApp } from "https://www.gstatic.com/firebasejs/12.15.0/firebase-app.js";
import {
  getFirestore,
  doc,
  setDoc,
  onSnapshot,
} from "https://www.gstatic.com/firebasejs/12.15.0/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyDQMT_1SP2IzljU1x0uP_TY7CIm7zdO-g0",
  authDomain: "noona-todo-backend-a0cd2.firebaseapp.com",
  projectId: "noona-todo-backend-a0cd2",
  storageBucket: "noona-todo-backend-a0cd2.firebasestorage.app",
  messagingSenderId: "693271227121",
  appId: "1:693271227121:web:5d2f3b01ff00595902d750",
};

const firebaseApp = initializeApp(firebaseConfig);
const db = getFirestore(firebaseApp);

// Single shared document — no login, so this is the same data for anyone
// who has the Firebase config. Fine for personal/single-user use.
const SHARED_DOC_PATH = ["app", "state"];

(function () {
  "use strict";

  const OLD_TASKS_KEY = "taskflow_tasks_v1";
  const OLD_STATE_KEY = "taskflow_state_v2";
  const DAY_MS = 86400000;

  // ---- Sync status element ----

  const syncStatusEl = document.getElementById("sync-status");

  // ---- App elements ----

  const categoryForm = document.getElementById("category-form");
  const categoryIdInput = document.getElementById("category-id");
  const categoryNameInput = document.getElementById("category-name-input");
  const categoryDeadlineInput = document.getElementById("category-deadline-input");
  const categorySubmitBtn = document.getElementById("category-submit-btn");
  const categoryCancelBtn = document.getElementById("category-cancel-btn");

  const categoriesContainer = document.getElementById("categories-container");
  const categoriesEmpty = document.getElementById("categories-empty");

  const overallPctEl = document.getElementById("overall-pct");
  const attentionBanner = document.getElementById("attention-banner");
  const dashboardGrid = document.getElementById("dashboard-grid");
  const dashboardEmpty = document.getElementById("dashboard-empty");

  const continueModal = document.getElementById("continue-modal");
  const continueModalTitle = document.getElementById("continue-modal-title");
  const continueYesBtn = document.getElementById("continue-yes");
  const continueNoBtn = document.getElementById("continue-no");

  // ---- State ----

  let state = { categories: [], tasks: [] };
  const sharedDocRef = doc(db, ...SHARED_DOC_PATH);

  // ---- In-memory UI state (not persisted) ----

  let editingCategoryId = null;
  let extendOpenFor = null; // task id currently showing inline extend row
  let pendingContinueTaskId = null;
  const categoryFilters = {}; // categoryId -> 'all' | 'overdue' | 'no-deadline'
  const categoryDoneCollapsed = {}; // categoryId -> bool

  // ---- Utilities ----

  function uid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return "id" + Date.now() + Math.random().toString(16).slice(2);
  }

  function clamp(v, min, max) {
    return Math.min(max, Math.max(min, v));
  }

  function escapeHtml(str) {
    const div = document.createElement("div");
    div.textContent = str == null ? "" : str;
    return div.innerHTML;
  }

  // ---- Firestore sync (single shared document, no login) ----

  function migrateLocalData() {
    try {
      const rawState = localStorage.getItem(OLD_STATE_KEY);
      if (rawState) {
        const parsed = JSON.parse(rawState);
        if (parsed && Array.isArray(parsed.categories) && Array.isArray(parsed.tasks)) {
          return parsed;
        }
      }
    } catch (e) {
      console.error("Failed to read legacy state", e);
    }
    try {
      const rawTasks = localStorage.getItem(OLD_TASKS_KEY);
      if (rawTasks) {
        const oldTasks = JSON.parse(rawTasks);
        if (Array.isArray(oldTasks) && oldTasks.length) {
          const generalId = uid();
          return {
            categories: [
              { id: generalId, name: "General Tasks", deadline: "", createdAt: new Date().toISOString(), collapsed: false },
            ],
            tasks: oldTasks.map((t) => Object.assign({}, t, { categoryId: generalId })),
          };
        }
      }
    } catch (e) {
      console.error("Failed to read legacy tasks", e);
    }
    return { categories: [], tasks: [] };
  }

  function setSyncStatus(text, kind) {
    syncStatusEl.textContent = text;
    syncStatusEl.classList.remove("ok", "error");
    if (kind) syncStatusEl.classList.add(kind);
  }

  onSnapshot(
    sharedDocRef,
    (snap) => {
      if (snap.exists()) {
        const data = snap.data();
        state = {
          categories: Array.isArray(data.categories) ? data.categories : [],
          tasks: Array.isArray(data.tasks) ? data.tasks : [],
        };
      } else {
        state = migrateLocalData();
        persist();
      }
      setSyncStatus("Synced", "ok");
      render();
    },
    (err) => {
      console.error("Firestore sync error", err);
      setSyncStatus("Sync error: " + (err.code || err.message || "unknown"), "error");
    }
  );

  function persist() {
    setDoc(sharedDocRef, state).catch((err) => {
      console.error("Failed to save to Firestore", err);
      setSyncStatus("Save failed: " + (err.code || err.message || "unknown"), "error");
    });
  }

  // ---- Date helpers ----

  function formatDateTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    return d.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  }

  function toLocalInputValue(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function daysRemaining(dateStr) {
    if (!dateStr) return null;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const deadline = new Date(dateStr + "T00:00:00");
    return Math.round((deadline.getTime() - today.getTime()) / DAY_MS);
  }

  // ---- Task logic ----

  function isOverdue(task) {
    if (!task.deadline || task.status !== "active") return false;
    return new Date(task.deadline).getTime() < Date.now();
  }

  function canExtend(task) {
    if (task.status !== "active" || !task.deadline) return false;
    return new Date(task.deadline).getTime() > Date.now();
  }

  function displayStatus(task) {
    if (task.status === "done") return "done";
    if (isOverdue(task)) return "overdue";
    if (task.wasExtended) return "extended";
    return "active";
  }

  // Suggests a follow-up title by incrementing the last number in the
  // original title (e.g. "Read 19 CFR 111" -> "Read 19 CFR 112").
  function suggestNextTitle(title) {
    const match = title.match(/\d+(?!.*\d)/);
    if (!match) return "";
    const numStr = match[0];
    const next = String(Number(numStr) + 1).padStart(numStr.length, "0");
    return title.slice(0, match.index) + next + title.slice(match.index + numStr.length);
  }

  // ---- Category stats & pacing ----

  function computeCategoryStats(category, tasks) {
    const catTasks = tasks.filter((t) => t.categoryId === category.id);
    const total = catTasks.length;
    const completed = catTasks.filter((t) => t.status === "done").length;
    const pct = total ? Math.round((completed / total) * 100) : 0;
    const dRemaining = daysRemaining(category.deadline);

    let pacing = { label: null, color: "gray" };
    let expectedPct = null;

    if (category.deadline && total > 0) {
      const start = new Date(category.createdAt).getTime();
      const end = new Date(category.deadline + "T23:59:59").getTime();
      const now = Date.now();
      const expectedFraction = end > start ? clamp((now - start) / (end - start), 0, 1) : 1;
      expectedPct = Math.round(expectedFraction * 100);
      const actualFraction = completed / total;

      if (now > end) {
        pacing = actualFraction >= 1 ? { label: "Completed", color: "green" } : { label: "Overdue", color: "red" };
      } else {
        const gap = expectedFraction - actualFraction;
        if (gap <= 0.05) {
          pacing = { label: actualFraction > expectedFraction + 0.05 ? "Ahead" : "On Track", color: "green" };
        } else if (gap <= 0.2) {
          pacing = { label: "Behind", color: "yellow" };
        } else {
          pacing = { label: "Behind", color: "red" };
        }
      }
    }

    return { total, completed, pct, daysRemaining: dRemaining, pacing, expectedPct };
  }

  function computeOverall(categories, tasks) {
    let totalAll = 0;
    let completedAll = 0;
    let worst = null;
    let worstGap = -Infinity;

    const perCategory = categories.map((cat) => {
      const stats = computeCategoryStats(cat, tasks);
      totalAll += stats.total;
      completedAll += stats.completed;
      if (stats.expectedPct != null && (stats.pacing.color === "red" || stats.pacing.color === "yellow")) {
        const gap = stats.expectedPct - stats.pct;
        if (gap > worstGap) {
          worstGap = gap;
          worst = cat;
        }
      }
      return { cat, stats };
    });

    const overallPct = totalAll ? Math.round((completedAll / totalAll) * 100) : 0;
    return { overallPct, perCategory, mostBehind: worst };
  }

  // ---- Category form (add / edit) ----

  function resetCategoryForm() {
    categoryForm.reset();
    categoryIdInput.value = "";
    categorySubmitBtn.textContent = "Add Category";
    categoryCancelBtn.classList.add("hidden");
    editingCategoryId = null;
  }

  function startEditCategory(category) {
    editingCategoryId = category.id;
    categoryIdInput.value = category.id;
    categoryNameInput.value = category.name;
    categoryDeadlineInput.value = category.deadline || "";
    categorySubmitBtn.textContent = "Save Changes";
    categoryCancelBtn.classList.remove("hidden");
    categoryForm.scrollIntoView({ behavior: "smooth", block: "center" });
    categoryNameInput.focus();
  }

  categoryForm.addEventListener("submit", function (e) {
    e.preventDefault();
    const name = categoryNameInput.value.trim();
    if (!name) return;
    const deadline = categoryDeadlineInput.value || "";
    const editingId = categoryIdInput.value;

    if (editingId) {
      const cat = state.categories.find((c) => c.id === editingId);
      if (cat) {
        cat.name = name;
        cat.deadline = deadline;
      }
    } else {
      state.categories.push({
        id: uid(),
        name,
        deadline,
        createdAt: new Date().toISOString(),
        collapsed: false,
      });
    }

    persist();
    resetCategoryForm();
    render();
  });

  categoryCancelBtn.addEventListener("click", resetCategoryForm);

  // ---- Continue modal ----

  function openContinueModal(task) {
    pendingContinueTaskId = task.id;
    continueModalTitle.textContent = task.title;
    continueModal.classList.remove("hidden");
  }

  function closeContinueModal() {
    pendingContinueTaskId = null;
    continueModal.classList.add("hidden");
  }

  continueYesBtn.addEventListener("click", () => {
    const task = state.tasks.find((t) => t.id === pendingContinueTaskId);
    closeContinueModal();
    if (task) startContinuation(task);
  });

  continueNoBtn.addEventListener("click", closeContinueModal);

  function startContinuation(parentTask) {
    const category = state.categories.find((c) => c.id === parentTask.categoryId);
    if (category && category.collapsed) {
      category.collapsed = false;
      persist();
    }
    render();

    const formEl = categoriesContainer.querySelector(`.subtask-form[data-category-id="${parentTask.categoryId}"]`);
    if (!formEl) return;
    fillSubtaskForm(formEl, {
      id: "",
      parentId: parentTask.id,
      title: suggestNextTitle(parentTask.title),
      deadline: "",
      notes: "",
    });
    const banner = formEl.querySelector(".continuation-banner");
    const bannerTitle = formEl.querySelector(".continuation-title");
    if (banner && bannerTitle) {
      bannerTitle.textContent = parentTask.title;
      banner.classList.remove("hidden");
    }
    formEl.scrollIntoView({ behavior: "smooth", block: "center" });
    formEl.querySelector(".subtask-title-input").focus();
  }

  function fillSubtaskForm(formEl, task) {
    formEl.querySelector(".subtask-id-input").value = task.id || "";
    formEl.querySelector(".subtask-parent-input").value = task.parentId || "";
    formEl.querySelector(".subtask-title-input").value = task.title || "";
    formEl.querySelector(".subtask-deadline-input").value = toLocalInputValue(task.deadline);
    formEl.querySelector(".subtask-notes-input").value = task.notes || "";
    const submitBtn = formEl.querySelector(".subtask-submit-btn");
    const cancelBtn = formEl.querySelector(".subtask-cancel-btn");
    if (task.id) {
      submitBtn.textContent = "Save Changes";
      cancelBtn.classList.remove("hidden");
    } else {
      submitBtn.textContent = "Add Sub-task";
      cancelBtn.classList.add("hidden");
    }
  }

  function resetSubtaskForm(formEl) {
    formEl.reset();
    formEl.querySelector(".subtask-id-input").value = "";
    formEl.querySelector(".subtask-parent-input").value = "";
    formEl.querySelector(".subtask-submit-btn").textContent = "Add Sub-task";
    formEl.querySelector(".subtask-cancel-btn").classList.add("hidden");
    const banner = formEl.querySelector(".continuation-banner");
    if (banner) banner.classList.add("hidden");
  }

  // ---- Delegated events on categories container ----

  categoriesContainer.addEventListener("submit", function (e) {
    const formEl = e.target.closest(".subtask-form");
    if (!formEl) return;
    e.preventDefault();

    const categoryId = formEl.dataset.categoryId;
    const title = formEl.querySelector(".subtask-title-input").value.trim();
    if (!title) return;
    const deadlineRaw = formEl.querySelector(".subtask-deadline-input").value;
    const deadline = deadlineRaw ? new Date(deadlineRaw).toISOString() : "";
    const notes = formEl.querySelector(".subtask-notes-input").value.trim();
    const editingId = formEl.querySelector(".subtask-id-input").value;
    const parentId = formEl.querySelector(".subtask-parent-input").value || null;

    if (editingId) {
      const task = state.tasks.find((t) => t.id === editingId);
      if (task) {
        task.title = title;
        task.deadline = deadline;
        task.notes = notes;
      }
    } else {
      state.tasks.push({
        id: uid(),
        categoryId,
        title,
        notes,
        deadline,
        parentId,
        status: "active",
        wasExtended: false,
        createdAt: new Date().toISOString(),
        closedAt: null,
      });
    }
    persist();
    render();
  });

  categoriesContainer.addEventListener("click", function (e) {
    const btn = e.target.closest("button");
    if (!btn) return;

    const categoryCard = e.target.closest(".category-card");
    const taskCard = e.target.closest(".task-card");

    if (btn.classList.contains("collapse-toggle")) {
      const cat = state.categories.find((c) => c.id === categoryCard.dataset.id);
      if (cat) {
        cat.collapsed = !cat.collapsed;
        persist();
        render();
      }
      return;
    }

    if (btn.classList.contains("cat-edit-btn")) {
      const cat = state.categories.find((c) => c.id === categoryCard.dataset.id);
      if (cat) startEditCategory(cat);
      return;
    }

    if (btn.classList.contains("cat-delete-btn")) {
      const cat = state.categories.find((c) => c.id === categoryCard.dataset.id);
      if (!cat) return;
      const taskCount = state.tasks.filter((t) => t.categoryId === cat.id).length;
      const msg = taskCount
        ? `Delete "${cat.name}" and its ${taskCount} sub-task${taskCount === 1 ? "" : "s"}?`
        : `Delete "${cat.name}"?`;
      if (confirm(msg)) {
        state.categories = state.categories.filter((c) => c.id !== cat.id);
        state.tasks = state.tasks.filter((t) => t.categoryId !== cat.id);
        persist();
        if (editingCategoryId === cat.id) resetCategoryForm();
        render();
      }
      return;
    }

    if (btn.classList.contains("done-toggle")) {
      const catId = categoryCard.dataset.id;
      categoryDoneCollapsed[catId] = !categoryDoneCollapsed[catId];
      render();
      return;
    }

    if (btn.classList.contains("filter-btn")) {
      const catId = categoryCard.dataset.id;
      categoryFilters[catId] = btn.dataset.filter;
      render();
      return;
    }

    if (btn.classList.contains("subtask-cancel-btn")) {
      resetSubtaskForm(e.target.closest(".subtask-form"));
      render();
      return;
    }

    if (btn.classList.contains("clear-continuation")) {
      const formEl = e.target.closest(".subtask-form");
      formEl.querySelector(".subtask-parent-input").value = "";
      formEl.querySelector(".continuation-banner").classList.add("hidden");
      return;
    }

    // Task-level actions
    if (!taskCard) return;
    const taskId = taskCard.dataset.id;
    const task = state.tasks.find((t) => t.id === taskId);
    if (!task) return;

    if (btn.classList.contains("close-btn")) {
      task.status = "done";
      task.closedAt = new Date().toISOString();
      persist();
      render();
      openContinueModal(task);
    } else if (btn.classList.contains("delete-btn")) {
      const hasChildren = state.tasks.some((t) => t.parentId === taskId);
      const msg = hasChildren
        ? "Delete this sub-task? Its follow-up sub-task will remain but lose the link back to it."
        : "Delete this sub-task?";
      if (confirm(msg)) {
        state.tasks = state.tasks.filter((t) => t.id !== taskId);
        persist();
        render();
      }
    } else if (btn.classList.contains("edit-btn")) {
      const formEl = categoriesContainer.querySelector(`.subtask-form[data-category-id="${task.categoryId}"]`);
      if (formEl) {
        fillSubtaskForm(formEl, task);
        formEl.querySelector(".continuation-banner").classList.add("hidden");
        formEl.scrollIntoView({ behavior: "smooth", block: "center" });
        formEl.querySelector(".subtask-title-input").focus();
      }
    } else if (btn.classList.contains("extend-toggle-btn")) {
      extendOpenFor = extendOpenFor === taskId ? null : taskId;
      render();
    } else if (btn.classList.contains("extend-save-btn")) {
      const input = taskCard.querySelector(".extend-input");
      if (!input || !input.value) return;
      const newDeadline = new Date(input.value);
      const current = new Date(task.deadline);
      if (newDeadline.getTime() <= current.getTime()) {
        alert("The new deadline must be later than the current deadline.");
        return;
      }
      task.deadline = newDeadline.toISOString();
      task.wasExtended = true;
      persist();
      extendOpenFor = null;
      render();
    } else if (btn.classList.contains("extend-cancel-btn")) {
      extendOpenFor = null;
      render();
    }
  });

  // ---- Rendering: sub-task cards ----

  function badgeForDeadline(task) {
    if (!task.deadline) return `<span class="badge badge-none">No deadline</span>`;
    if (task.status === "active" && isOverdue(task)) {
      return `<span class="badge badge-overdue">Overdue &middot; was ${formatDateTime(task.deadline)}</span>`;
    }
    return `<span class="badge badge-deadline">Due ${formatDateTime(task.deadline)}</span>`;
  }

  function buildTaskCardHtml(task, allTasks) {
    const status = displayStatus(task);
    const parent = task.parentId ? allTasks.find((t) => t.id === task.parentId) : null;
    const child = allTasks.find((t) => t.parentId === task.id);

    let metaBadges = badgeForDeadline(task);
    if (task.status === "done") {
      metaBadges += `<span class="badge badge-closed">Done ${formatDateTime(task.closedAt)}</span>`;
    }
    if (status === "extended") {
      metaBadges += `<span class="badge badge-extended">Extended</span>`;
    }
    if (parent) {
      metaBadges += `<span class="badge badge-parent">&#8618; follow-up of "${escapeHtml(parent.title)}"</span>`;
    }
    if (child) {
      metaBadges += `<span class="badge badge-parent">&#8618; continued by "${escapeHtml(child.title)}"</span>`;
    }

    const canExt = canExtend(task);
    const isExtending = extendOpenFor === task.id;

    let actionsHtml;
    if (task.status === "active") {
      let extendTitle = "Extend deadline";
      let extendDisabled = "disabled";
      if (task.deadline && canExt) {
        extendDisabled = "";
        extendTitle = "Extend deadline";
      } else if (!task.deadline) {
        extendTitle = "Add a deadline first (via Edit) to extend it";
      } else {
        extendTitle = "Can't extend: deadline already passed. Edit the task instead.";
      }
      actionsHtml = `
        <button class="icon-btn success close-btn" title="Mark as done">&#10003; Close</button>
        <button class="icon-btn extend-toggle-btn" title="${extendTitle}" ${extendDisabled}>&#8635; Extend</button>
        <button class="icon-btn edit-btn" title="Edit sub-task">Edit</button>
        <button class="icon-btn danger delete-btn" title="Delete sub-task">Delete</button>
      `;
    } else {
      actionsHtml = `<button class="icon-btn danger delete-btn" title="Delete sub-task">Delete</button>`;
    }

    return `
      <li class="task-card${isOverdue(task) ? " overdue" : ""}${task.status === "done" ? " done" : ""}" data-id="${task.id}">
        <div class="task-top">
          <div>
            <p class="task-title">${escapeHtml(task.title)}</p>
            ${task.notes ? `<p class="task-notes">${escapeHtml(task.notes)}</p>` : ""}
          </div>
          <div class="task-actions">${actionsHtml}</div>
        </div>
        <div class="task-meta">${metaBadges}</div>
        ${
          isExtending
            ? `<div class="task-meta" style="margin-top:10px; gap:6px;">
                <input type="datetime-local" class="extend-input" value="${toLocalInputValue(task.deadline)}">
                <button class="icon-btn success extend-save-btn">Save</button>
                <button class="icon-btn extend-cancel-btn">Cancel</button>
              </div>`
            : ""
        }
      </li>
    `;
  }

  // ---- Rendering: category card ----

  function buildCategoryCardHtml(category, allTasks) {
    const stats = computeCategoryStats(category, allTasks);
    const catTasks = allTasks.filter((t) => t.categoryId === category.id);

    let active = catTasks.filter((t) => t.status === "active");
    const done = catTasks
      .filter((t) => t.status === "done")
      .sort((a, b) => (b.closedAt || "").localeCompare(a.closedAt || ""));

    const filter = categoryFilters[category.id] || "all";
    if (filter === "overdue") active = active.filter(isOverdue);
    else if (filter === "no-deadline") active = active.filter((t) => !t.deadline);

    active.sort((a, b) => {
      const aOver = isOverdue(a);
      const bOver = isOverdue(b);
      if (aOver !== bOver) return aOver ? -1 : 1;
      if (!a.deadline && !b.deadline) return a.createdAt.localeCompare(b.createdAt);
      if (!a.deadline) return 1;
      if (!b.deadline) return -1;
      return a.deadline.localeCompare(b.deadline);
    });

    const daysLabel =
      stats.daysRemaining == null
        ? "No deadline"
        : stats.daysRemaining < 0
        ? `${Math.abs(stats.daysRemaining)} day${Math.abs(stats.daysRemaining) === 1 ? "" : "s"} overdue`
        : stats.daysRemaining === 0
        ? "Due today"
        : `${stats.daysRemaining} day${stats.daysRemaining === 1 ? "" : "s"} left`;

    const pacingBadge = stats.pacing.label
      ? `<span class="pacing-badge ${stats.pacing.color}">${stats.pacing.label}</span>`
      : `<span class="pacing-badge gray">${category.deadline ? "No tasks yet" : "No deadline"}</span>`;

    const timelineHtml =
      stats.expectedPct != null
        ? `<div class="timeline">
            <div class="timeline-track">
              <div class="timeline-expected-marker" style="left:${stats.expectedPct}%"></div>
            </div>
            <div class="timeline-labels">
              <span>Start</span>
              <span>Expected ${stats.expectedPct}% &middot; Actual ${stats.pct}%</span>
              <span>Deadline</span>
            </div>
          </div>`
        : "";

    const doneCollapsed = !!categoryDoneCollapsed[category.id];

    const activeCardsHtml = active.map((t) => buildTaskCardHtml(t, allTasks)).join("");
    const doneCardsHtml = done.map((t) => buildTaskCardHtml(t, allTasks)).join("");

    return `
      <section class="category-card" data-id="${category.id}">
        <div class="category-header">
          <button class="collapse-toggle${category.collapsed ? " collapsed" : ""}" title="Expand/collapse">&#9660;</button>
          <div class="category-title-block">
            <h2 class="category-name">${escapeHtml(category.name)}</h2>
            <div class="category-sub-stats">${stats.completed}/${stats.total} sub-tasks &middot; ${stats.pct}% complete &middot; ${daysLabel}</div>
          </div>
          ${pacingBadge}
          <div class="category-actions">
            <button class="icon-btn cat-edit-btn" title="Edit category">Edit</button>
            <button class="icon-btn danger cat-delete-btn" title="Delete category">Delete</button>
          </div>
        </div>
        <div class="progress-bar-track">
          <div class="progress-bar-fill ${stats.pacing.color}" style="width:${stats.pct}%"></div>
        </div>
        ${timelineHtml}
        <div class="category-body${category.collapsed ? " hidden" : ""}">
          <form class="subtask-form" data-category-id="${category.id}">
            <div class="subtask-form-card">
              <input type="hidden" class="subtask-id-input">
              <input type="hidden" class="subtask-parent-input">
              <div class="continuation-banner hidden">
                Continuing from: <span class="continuation-title"></span>
                <button type="button" class="clear-continuation">&times;</button>
              </div>
              <div class="form-row-split" style="margin-bottom:8px;">
                <input type="text" class="subtask-title-input" placeholder="New sub-task title" required maxlength="120">
              </div>
              <div class="form-row-split">
                <label class="field">
                  <span>Deadline</span>
                  <input type="datetime-local" class="subtask-deadline-input">
                </label>
                <label class="field field-grow">
                  <span>Notes (optional)</span>
                  <input type="text" class="subtask-notes-input" placeholder="Details..." maxlength="240">
                </label>
              </div>
              <div class="form-actions">
                <button type="submit" class="btn btn-primary subtask-submit-btn">Add Sub-task</button>
                <button type="button" class="btn btn-ghost hidden subtask-cancel-btn">Cancel</button>
              </div>
            </div>
          </form>

          <div class="section-header">
            <h3>Active <span class="count-badge">${catTasks.filter((t) => t.status === "active").length}</span></h3>
            <div class="filters">
              <button class="filter-btn${filter === "all" ? " active" : ""}" data-filter="all">All</button>
              <button class="filter-btn${filter === "overdue" ? " active" : ""}" data-filter="overdue">Overdue</button>
              <button class="filter-btn${filter === "no-deadline" ? " active" : ""}" data-filter="no-deadline">No Deadline</button>
            </div>
          </div>
          <ul class="task-list">${activeCardsHtml}</ul>
          ${active.length === 0 ? `<p class="empty-state">No active sub-tasks.</p>` : ""}

          <div class="section-header collapsible done-toggle-row">
            <h3><button type="button" class="done-toggle" style="background:none;border:none;cursor:pointer;font:inherit;color:inherit;padding:0;">Done <span class="count-badge">${done.length}</span></button></h3>
            <span class="chevron${doneCollapsed ? " collapsed" : ""}">&#9660;</span>
          </div>
          <ul class="task-list done-list${doneCollapsed ? " hidden" : ""}">${doneCardsHtml}</ul>
          ${done.length === 0 ? `<p class="empty-state">Nothing finished yet.</p>` : ""}
        </div>
      </section>
    `;
  }

  // ---- Rendering: dashboard ----

  function renderDashboard(categories, tasks) {
    const overall = computeOverall(categories, tasks);
    overallPctEl.textContent = overall.overallPct + "%";

    dashboardEmpty.classList.toggle("hidden", categories.length > 0);

    if (overall.mostBehind) {
      attentionBanner.classList.remove("hidden");
      attentionBanner.textContent = `Needs attention: "${overall.mostBehind.name}" is falling behind pace.`;
    } else {
      attentionBanner.classList.add("hidden");
    }

    dashboardGrid.innerHTML = overall.perCategory
      .map(({ cat, stats }) => {
        return `
          <div class="mini-cat-card">
            <div class="mini-cat-top">
              <span class="mini-cat-name">${escapeHtml(cat.name)}</span>
              <span class="dot ${stats.pacing.color}"></span>
            </div>
            <div class="mini-cat-pct">${stats.pct}% complete &middot; ${stats.completed}/${stats.total}</div>
            <div class="progress-bar-track">
              <div class="progress-bar-fill ${stats.pacing.color}" style="width:${stats.pct}%"></div>
            </div>
          </div>
        `;
      })
      .join("");
  }

  // ---- Main render ----

  function render() {
    const categories = state.categories.slice().sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const tasks = state.tasks;

    renderDashboard(categories, tasks);

    categoriesContainer.innerHTML = categories.map((cat) => buildCategoryCardHtml(cat, tasks)).join("");
    categoriesEmpty.classList.toggle("hidden", categories.length > 0);
  }

  render();
})();
