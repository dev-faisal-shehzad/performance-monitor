/* Shared helpers + theme toggle for all Performance Monitor pages. Loaded before each
   page's own script, which reuses these globals. */
const fmt = (iso) => iso ? new Date(iso).toLocaleString() : "—";
const ago = (iso) => {
  if (!iso) return "—";
  const s = Math.round((Date.now() - new Date(iso)) / 1000);
  if (s < 60) return s + "s ago";
  if (s < 3600) return Math.round(s/60) + "m ago";
  if (s < 86400) return Math.round(s/3600) + "h ago";
  return Math.round(s/86400) + "d ago";
};
const mb = (b) => (b/1048576).toFixed(1) + " MB";
const gb = (mbVal) => (mbVal/1024).toFixed(1);
const mib = (b) => (b/1048576).toFixed(0);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

/* theme toggle: Auto → Light → Dark, persisted */
const THEMES = ["auto", "light", "dark"];
const ICON = {
  auto: '<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="8" stroke="currentColor" stroke-width="1.8"/><path d="M12 4a8 8 0 0 0 0 16Z" fill="currentColor"/></svg>',
  light:'<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="4.5" stroke="currentColor" stroke-width="1.8"/><path d="M12 2.5v2.5M12 19v2.5M4.2 4.2l1.8 1.8M18 18l1.8 1.8M2.5 12H5M19 12h2.5M4.2 19.8 6 18M18 6l1.8-1.8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  dark: '<svg viewBox="0 0 24 24" fill="none"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
};
function applyTheme(mode) {
  if (mode === "auto") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", mode);
  const btn = document.getElementById("theme");
  if (btn) btn.innerHTML = ICON[mode] + mode[0].toUpperCase() + mode.slice(1);
}
let theme = localStorage.getItem("guardian-theme") || "auto";
applyTheme(theme);
{
  const btn = document.getElementById("theme");
  if (btn) btn.onclick = () => {
    theme = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];
    localStorage.setItem("guardian-theme", theme);
    applyTheme(theme);
  };
}

/* shared brand + nav markup for the top bar */
const BRAND_SVG = `<svg class="glyph" viewBox="0 0 24 24" fill="none" aria-hidden="true">
  <rect x="3" y="3" width="18" height="18" rx="5" fill="var(--brand-soft)" stroke="var(--brand)" stroke-width="1.6"/>
  <path d="M6.3 13.6h2.4l1.6-4.2 2.5 6.4 1.5-3.5h2.9" stroke="var(--brand)" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/* in-app confirmation dialog — replaces the browser's window.confirm */
function uiConfirm(message, { ok = "Confirm", cancel = "Cancel", danger = false } = {}) {
  return new Promise((resolve) => {
    const old = document.querySelector(".confirm-ov");
    if (old) old.remove();
    const ov = document.createElement("div");
    ov.className = "confirm-ov";
    ov.innerHTML = `<div class="confirm-box" role="dialog" aria-modal="true">
      <div class="confirm-msg"></div>
      <div class="confirm-actions">
        <button type="button" class="cbtn confirm-cancel"></button>
        <button type="button" class="cbtn confirm-ok${danger ? " danger" : ""}"></button>
      </div></div>`;
    ov.querySelector(".confirm-msg").textContent = message;
    ov.querySelector(".confirm-cancel").textContent = cancel;
    ov.querySelector(".confirm-ok").textContent = ok;
    document.body.appendChild(ov);
    const done = (v) => { document.removeEventListener("keydown", onKey); ov.remove(); resolve(v); };
    const onKey = (e) => { if (e.key === "Escape") done(false); else if (e.key === "Enter") done(true); };
    ov.querySelector(".confirm-ok").onclick = () => done(true);
    ov.querySelector(".confirm-cancel").onclick = () => done(false);
    ov.onclick = (e) => { if (e.target === ov) done(false); };
    document.addEventListener("keydown", onKey);
    ov.querySelector(".confirm-ok").focus();
  });
}

/* ---- shared device selection across pages ---- */
function getDevice() {
  try {
    const p = new URLSearchParams(location.search).get("device");
    if (p) return p;
    return "all";
  } catch { return "all"; }
}
function setDevice(id) { /* no-op: device selection is not persisted */ }

/* ---- inject "Sign out" into the top bar on every page ---- */
(function injectChrome() {
  const top = document.querySelector(".top");
  if (!top) return;
  const right = document.createElement("div");
  right.className = "top-right";
  const theme = top.querySelector("#theme");
  top.appendChild(right);
  if (theme) right.appendChild(theme); // keep theme toggle (and its handler) in the cluster
  const out = document.createElement("a");
  out.href = "/logout";
  out.className = "logoutbtn";
  out.textContent = "Sign out";
  right.appendChild(out);
})();

// Fetch dashboard refresh interval from server config and store globally.
// Pages use window.__refreshMs via setInterval(load, window.__refreshMs || 1800000).
fetch("/api/dashboard-config").then(r => r.json()).then(d => {
  window.__refreshMs = (d.refreshSeconds || 1800) * 1000;
}).catch(() => { window.__refreshMs = 1800000; });
