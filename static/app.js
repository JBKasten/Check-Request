/**
 * WDW Calls Monitor — frontend
 *
 * Polls /api/calls every 60 s, renders call cards, handles filters,
 * date navigation, pagination, stats, and scraper status.
 */

"use strict";

// ── State ──────────────────────────────────────────────────────────────────
const state = {
  page: 1,
  perPage: 50,
  date: todayET(),        // "YYYY-MM-DD" in US/Eastern
  callType: "",
  agency: "",
  totalPages: 1,
  pollTimer: null,
};

const POLL_INTERVAL_MS = 60_000;

// ── Severity colour map ────────────────────────────────────────────────────
const SEV_CLASSES = {
  FIRE: "sev-fire",
  ARSON: "sev-fire",
  BATTERY: "sev-battery",
  ASSAULT: "sev-battery",
  "VEHICLE CRASH": "sev-crash",
  CRASH: "sev-crash",
  "TRAFFIC ACCIDENT": "sev-crash",
  ROBBERY: "sev-weapon",
  SHOOTING: "sev-weapon",
  WEAPON: "sev-weapon",
  GUN: "sev-weapon",
  MEDICAL: "sev-medical",
  EMS: "sev-medical",
  CARDIAC: "sev-medical",
};

function severityClass(callType) {
  const up = callType.toUpperCase();
  for (const [kw, cls] of Object.entries(SEV_CLASSES)) {
    if (up.includes(kw)) return cls;
  }
  return "";
}

// ── Date helpers ───────────────────────────────────────────────────────────
function todayET() {
  // Get current date in US/Eastern regardless of browser timezone
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}

function formatDateLabel(ymd) {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  const today = new Date(...todayET().split("-").map(Number));
  today.setMonth(today.getMonth()); // fix off-by-one from toLocaleDateString
  const diff = Math.round((today - dt) / 86_400_000);
  const label = dt.toLocaleDateString("en-US", {
    weekday: "short", month: "short", day: "numeric", year: "numeric",
  });
  if (diff === 0) return `Today — ${label}`;
  if (diff === 1) return `Yesterday — ${label}`;
  return label;
}

function offsetDate(ymd, days) {
  const dt = new Date(ymd);
  dt.setDate(dt.getDate() + days);
  return dt.toISOString().slice(0, 10);
}

function formatCallTime(isoString) {
  if (!isoString) return "—";
  const dt = new Date(isoString);
  return dt.toLocaleString("en-US", {
    timeZone: "America/New_York",
    month: "numeric", day: "numeric", year: "2-digit",
    hour: "numeric", minute: "2-digit", hour12: true,
  });
}

// ── API helpers ────────────────────────────────────────────────────────────
async function apiFetch(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// ── Render calls ──────────────────────────────────────────────────────────
function renderCalls(data) {
  const container = document.getElementById("calls-container");
  const countEl = document.getElementById("feed-count");

  state.totalPages = data.pages || 1;

  countEl.textContent = `${data.total.toLocaleString()} call${data.total !== 1 ? "s" : ""}`;

  if (!data.calls || data.calls.length === 0) {
    container.innerHTML = `<div class="empty-state">No calls found for this date / filter.</div>`;
    renderPagination(data.total);
    return;
  }

  container.innerHTML = data.calls
    .map((c) => {
      const sev = severityClass(c.call_type);
      const status = c.status ? `<div class="call-status">${esc(c.status)}</div>` : "";
      return `
        <div class="call-card ${sev}">
          <div class="call-time">${formatCallTime(c.call_datetime)}</div>
          <div class="call-type">${esc(c.call_type)}</div>
          <div class="call-agency">${esc(c.agency)}</div>
          <div class="call-location">📍 ${esc(c.location)}</div>
          ${status}
        </div>`;
    })
    .join("");

  renderPagination(data.total);
}

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderPagination(total) {
  const pg = document.getElementById("pagination");
  const pages = Math.ceil(total / state.perPage);
  if (pages <= 1) { pg.innerHTML = ""; return; }

  const MAX_BTNS = 7;
  let html = `<button class="page-btn" ${state.page === 1 ? "disabled" : ""}
    onclick="goPage(${state.page - 1})">‹ Prev</button>`;

  let start = Math.max(1, state.page - Math.floor(MAX_BTNS / 2));
  let end = Math.min(pages, start + MAX_BTNS - 1);
  if (end - start < MAX_BTNS - 1) start = Math.max(1, end - MAX_BTNS + 1);

  if (start > 1) html += `<button class="page-btn" onclick="goPage(1)">1</button><span style="color:var(--text-muted)">…</span>`;
  for (let p = start; p <= end; p++) {
    html += `<button class="page-btn ${p === state.page ? "active" : ""}" onclick="goPage(${p})">${p}</button>`;
  }
  if (end < pages) html += `<span style="color:var(--text-muted)">…</span><button class="page-btn" onclick="goPage(${pages})">${pages}</button>`;

  html += `<button class="page-btn" ${state.page === pages ? "disabled" : ""}
    onclick="goPage(${state.page + 1})">Next ›</button>`;
  pg.innerHTML = html;
}

window.goPage = function (p) {
  state.page = p;
  loadCalls();
  document.querySelector(".feed-section").scrollIntoView({ behavior: "smooth" });
};

// ── Load calls from API ────────────────────────────────────────────────────
async function loadCalls() {
  const container = document.getElementById("calls-container");
  container.innerHTML = `<div class="loading-spinner"></div>`;

  const params = new URLSearchParams({
    page: state.page,
    per_page: state.perPage,
    date: state.date,
  });
  if (state.callType) params.set("call_type", state.callType);
  if (state.agency)   params.set("agency", state.agency);

  try {
    const data = await apiFetch(`/api/calls?${params}`);
    renderCalls(data);
  } catch (err) {
    container.innerHTML = `<div class="error-banner">Failed to load calls: ${esc(err.message)}</div>`;
  }
}

// ── Load stats ─────────────────────────────────────────────────────────────
async function loadStats() {
  try {
    const s = await apiFetch("/api/stats");
    document.getElementById("stat-today").textContent = s.total_today.toLocaleString();
    document.getElementById("stat-week").textContent  = s.total_last_7_days.toLocaleString();
    document.getElementById("stat-total").textContent = s.total_all_time.toLocaleString();
    document.getElementById("stat-top-type").textContent =
      s.top_call_types_7d?.[0]?.type || "—";

    const list = document.getElementById("top-type-list");
    if (s.top_call_types_7d?.length) {
      list.innerHTML = s.top_call_types_7d
        .map(
          (t) =>
            `<li><span>${esc(t.type)}</span><span class="type-count">${t.count}</span></li>`
        )
        .join("");
    } else {
      list.innerHTML = "<li>No data yet</li>";
    }
  } catch (_) { /* silent */ }
}

// ── Load scraper status ────────────────────────────────────────────────────
async function loadStatus() {
  const el = document.getElementById("status-content");
  try {
    const s = await apiFetch("/api/status");
    const lastRun = s.last_run
      ? new Date(s.last_run).toLocaleString("en-US", { timeZone: "America/New_York" })
      : "Never";
    const okClass = s.last_run_success === false ? "status-warn" : "status-ok";
    el.innerHTML = `
      <div class="${okClass}">● ${s.last_run_success === false ? "Error" : "OK"}</div>
      <div>Last run: ${lastRun}</div>
      <div>Interval: ${s.scrape_interval_seconds}s</div>
      <div>In DB: ${(s.total_calls_in_db || 0).toLocaleString()} calls</div>
      ${s.last_run_error ? `<div class="status-warn" title="${esc(s.last_run_error)}">⚠ ${esc(s.last_run_error.slice(0, 80))}…</div>` : ""}
    `;
    document.getElementById("last-update-label").textContent =
      "Updated " + new Date().toLocaleTimeString("en-US", { timeZone: "America/New_York" });
  } catch (_) {
    el.innerHTML = `<div class="status-warn">Status unavailable</div>`;
  }
}

// ── Manual scrape ──────────────────────────────────────────────────────────
async function manualScrape() {
  const btn = document.getElementById("btn-manual-scrape");
  btn.disabled = true;
  btn.textContent = "Scraping…";
  try {
    await fetch("/api/scrape", { method: "POST" });
    await Promise.all([loadCalls(), loadStats(), loadStatus()]);
  } finally {
    btn.disabled = false;
    btn.textContent = "↺ Refresh Now";
  }
}

// ── Date navigation ────────────────────────────────────────────────────────
function updateDateNav() {
  document.getElementById("date-current-label").textContent = formatDateLabel(state.date);
  document.getElementById("feed-title").textContent =
    state.date === todayET() ? "Today's Calls" : formatDateLabel(state.date);
  // Disable "Next Day" when we're already at today
  document.getElementById("btn-next-day").disabled = state.date >= todayET();
}

// ── Auto-refresh ───────────────────────────────────────────────────────────
function startPolling() {
  clearInterval(state.pollTimer);
  state.pollTimer = setInterval(() => {
    if (state.date === todayET()) loadCalls();   // only refresh live view
    loadStats();
    loadStatus();
  }, POLL_INTERVAL_MS);
}

// ── Init ───────────────────────────────────────────────────────────────────
function init() {
  // Set date input default
  document.getElementById("filter-date").value = state.date;

  updateDateNav();

  // Filters
  document.getElementById("btn-apply-filters").addEventListener("click", () => {
    state.date     = document.getElementById("filter-date").value || todayET();
    state.callType = document.getElementById("filter-type").value.trim();
    state.agency   = document.getElementById("filter-agency").value;
    state.page = 1;
    updateDateNav();
    loadCalls();
  });

  document.getElementById("btn-clear-filters").addEventListener("click", () => {
    state.date     = todayET();
    state.callType = "";
    state.agency   = "";
    state.page = 1;
    document.getElementById("filter-date").value  = state.date;
    document.getElementById("filter-type").value  = "";
    document.getElementById("filter-agency").value = "";
    updateDateNav();
    loadCalls();
  });

  // Date nav buttons
  document.getElementById("btn-prev-day").addEventListener("click", () => {
    state.date = offsetDate(state.date, -1);
    state.page = 1;
    document.getElementById("filter-date").value = state.date;
    updateDateNav();
    loadCalls();
  });
  document.getElementById("btn-next-day").addEventListener("click", () => {
    if (state.date < todayET()) {
      state.date = offsetDate(state.date, 1);
      state.page = 1;
      document.getElementById("filter-date").value = state.date;
      updateDateNav();
      loadCalls();
    }
  });

  // Manual scrape button
  document.getElementById("btn-manual-scrape").addEventListener("click", manualScrape);

  // Initial data load
  loadCalls();
  loadStats();
  loadStatus();

  // Start auto-refresh
  startPolling();
}

document.addEventListener("DOMContentLoaded", init);
