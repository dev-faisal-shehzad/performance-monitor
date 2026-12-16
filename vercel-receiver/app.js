import express from "express";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  upsertEvents, getEvents, getStats,
  saveAsset, getAssetFile, deleteAsset, deleteEvent, deleteEvents, deleteAllEvents,
  enqueueCommand, pendingCommands, ackCommand,
  upsertDevice, getDevices,
} from "./lib/store-switcher.js";
import {
  COOKIE_NAME, parseCookies, createSession, readSession,
  sessionCookie, clearSessionCookie,
} from "./lib/session.js";
import { getConfig, getConfigMeta, setConfig, deleteConfig, INTERVAL_DEFAULTS, STRING_DEFAULTS } from "./lib/config.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(__dirname, "public");

const isProd = () => process.env.NODE_ENV === "production";

// --- agent auth: bearer token — reads from DB first, falls back to env ---
async function bearerAuth(req, res, next) {
  const cfg = await getConfig();
  const token = cfg.PM_TOKEN || cfg.GUARDIAN_TOKEN;
  if (!token) return res.status(500).json({ error: "PM_TOKEN not configured" });
  if (req.headers.authorization === `Bearer ${token}`) return next();
  return res.status(401).json({ error: "unauthorized" });
}

// --- dashboard auth: signed-cookie session, login via /login ---
const authConfigured = () => !!(process.env.DASHBOARD_USER && process.env.DASHBOARD_PASS);

async function requireSession(req, res, next) {
  const cfg = await getConfig();
  const configured = !!(cfg.DASHBOARD_USER && cfg.DASHBOARD_PASS);
  if (!configured) {
    if (isProd()) return res.status(500).send("Dashboard auth not configured");
    return next();
  }
  const token = parseCookies(req.headers.cookie)[COOKIE_NAME];
  if (readSession(token)) return next();
  if (req.path.startsWith("/api/") || req.path.startsWith("/assets/")) {
    return res.status(401).json({ error: "unauthorized" });
  }
  return res.redirect("/login");
}

// Push current interval config to all known devices via the commands channel.
async function pushConfigToDevices() {
  try {
    const [cfg, devices] = await Promise.all([getConfig(), getDevices()]);
    const intervals = {
      collectSeconds:      parseFloat(cfg.AGENT_COLLECT_SECONDS)   || INTERVAL_DEFAULTS.AGENT_COLLECT_SECONDS,
      syncSeconds:         parseFloat(cfg.AGENT_SYNC_SECONDS)      || INTERVAL_DEFAULTS.AGENT_SYNC_SECONDS,
      commandsSeconds:     parseFloat(cfg.AGENT_COMMANDS_SECONDS)  || INTERVAL_DEFAULTS.AGENT_COMMANDS_SECONDS,
      typedMessageSeconds: parseFloat(cfg.AGENT_TYPED_MSG_SECONDS) || INTERVAL_DEFAULTS.AGENT_TYPED_MSG_SECONDS,
      systemSeconds:       parseFloat(cfg.AGENT_SYSTEM_SECONDS)    || INTERVAL_DEFAULTS.AGENT_SYSTEM_SECONDS,
    };
    const flags = {
      storeEvents:      cfg.AGENT_STORE_EVENTS      === "true",   // default OFF
      storeScreenshots: cfg.AGENT_STORE_SCREENSHOTS !== "false",  // default ON
    };
    // Trigger-app overrides: comma-separated list → array; interval in seconds.
    const triggerAppsRaw = cfg.AGENT_TRIGGER_APPS ?? STRING_DEFAULTS.AGENT_TRIGGER_APPS ?? "";
    const triggerApps = triggerAppsRaw ? triggerAppsRaw.split(",").map((s) => s.trim()).filter(Boolean) : null;
    const triggerSeconds = cfg.AGENT_TRIGGER_SECONDS ? parseFloat(cfg.AGENT_TRIGGER_SECONDS) : null;
    const extra = {};
    if (triggerApps) extra.triggerApps = triggerApps;
    if (triggerSeconds) extra.triggerSeconds = triggerSeconds;
    for (const d of (devices || [])) {
      await enqueueCommand(d.device_id, "config-update", { intervals, flags, ...extra });
    }
  } catch { /* best effort */ }
}

export function createApp() {
  const app = express();
  app.disable("x-powered-by");

  // ================= WRITE endpoints (agent; bearer token) =================

  app.post("/api/v1/ingest", bearerAuth, express.json({ limit: "8mb" }), async (req, res) => {
    try {
      const { deviceId, deviceLabel, events = [] } = req.body || {};
      const received = await upsertEvents(deviceId, events);
      // Register/refresh the machine so multiple devices show up as one system.
      const platform = events.find((e) => e?.payload?.platform)?.payload?.platform;
      await upsertDevice({ deviceId, label: deviceLabel, platform });
      console.info(`[recv] ${deviceId}: ${received} events`);
      res.json({ ok: true, received });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.put(
    "/api/v1/assets/:uuid",
    bearerAuth,
    express.raw({ type: () => true, limit: "20mb" }),
    async (req, res) => {
      try {
        const uuid = req.params.uuid;
        const buffer = req.body;
        const deviceId = req.headers["x-device-id"] || "unknown";
        await saveAsset({
          uuid, deviceId,
          kind: req.headers["x-kind"] || "screenshot",
          sha256: req.headers["x-sha256"] || "",
          bytes: buffer?.length || 0,
          buffer,
          contentType: req.headers["content-type"] || "image/jpeg",
          capturedAt: req.headers["x-captured-at"] || null,
        });
        console.info(`[recv] ${deviceId}: asset ${uuid} (${buffer?.length || 0} bytes)`);
        res.json({ ok: true, uuid });
      } catch (err) {
        res.status(400).json({ ok: false, error: err.message });
      }
    }
  );

  // Agent fetches its remote config on first boot (no local cache yet).
  app.get("/api/v1/agent-config", bearerAuth, async (_req, res) => {
    try {
      const cfg = await getConfig();
      res.json({
        intervals: {
          collectSeconds:      parseFloat(cfg.AGENT_COLLECT_SECONDS)   || INTERVAL_DEFAULTS.AGENT_COLLECT_SECONDS,
          syncSeconds:         parseFloat(cfg.AGENT_SYNC_SECONDS)      || INTERVAL_DEFAULTS.AGENT_SYNC_SECONDS,
          commandsSeconds:     parseFloat(cfg.AGENT_COMMANDS_SECONDS)  || INTERVAL_DEFAULTS.AGENT_COMMANDS_SECONDS,
          typedMessageSeconds: parseFloat(cfg.AGENT_TYPED_MSG_SECONDS) || INTERVAL_DEFAULTS.AGENT_TYPED_MSG_SECONDS,
          systemSeconds:       parseFloat(cfg.AGENT_SYSTEM_SECONDS)    || INTERVAL_DEFAULTS.AGENT_SYSTEM_SECONDS,
        },
        flags: {
          storeEvents:      cfg.AGENT_STORE_EVENTS      === "true",   // default OFF
          storeScreenshots: cfg.AGENT_STORE_SCREENSHOTS !== "false",  // default ON
        },
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.get("/api/v1/commands", bearerAuth, async (req, res) => {
    try {
      const deviceId = req.headers["x-device-id"] || "";
      res.json({ commands: await pendingCommands(deviceId) });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/v1/commands/:id/ack", bearerAuth, async (req, res) => {
    try {
      await ackCommand(Number(req.params.id));
      res.json({ ok: true, id: Number(req.params.id) });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ================= Auth (login / logout) =================

  // Auth status check — public endpoint, returns {loggedIn, authRequired}
  app.get("/api/auth/status", async (req, res) => {
    const cfg = await getConfig();
    const configured = !!(cfg.DASHBOARD_USER && cfg.DASHBOARD_PASS);
    if (!configured) return res.json({ loggedIn: true, authRequired: false });
    const token = parseCookies(req.headers.cookie)[COOKIE_NAME];
    res.json({ loggedIn: !!readSession(token), authRequired: true });
  });

  app.get("/login", (_req, res) => {
    if (!authConfigured() && !isProd()) return res.redirect("/");
    res.sendFile(join(PUBLIC, "login.html"));
  });

  app.post("/login", express.urlencoded({ extended: false }), async (req, res) => {
    const { username, password } = req.body || {};
    const cfg = await getConfig();
    if (cfg.DASHBOARD_USER && username === cfg.DASHBOARD_USER && password === cfg.DASHBOARD_PASS) {
      res.setHeader("Set-Cookie", sessionCookie(createSession(username), isProd()));
      return res.redirect("/");
    }
    return res.redirect("/login?e=1");
  });

  app.get("/logout", (_req, res) => {
    res.setHeader("Set-Cookie", clearSessionCookie(isProd()));
    res.redirect("/login");
  });

  // ================= READ endpoints + dashboard (session) =================
  app.use(requireSession);

  // Public: dashboard pages fetch this to know the auto-refresh interval.
  app.get("/api/dashboard-config", async (_req, res) => {
    try {
      const cfg = await getConfig();
      const refreshSeconds = parseInt(cfg.DASHBOARD_REFRESH_SECONDS ?? "1800", 10) || 1800;
      res.json({ refreshSeconds });
    } catch { res.json({ refreshSeconds: 1800 }); }
  });

  app.get("/api/stats", async (_req, res) => {
    try { res.json(await getStats()); }
    catch (err) { res.status(500).json({ error: err.message }); }
  });

  app.get("/api/devices", async (_req, res) => {
    try { res.json(await getDevices()); }
    catch (err) { res.status(500).json({ error: err.message }); }
  });

  app.get("/api/events", async (req, res) => {
    try { res.json(await getEvents({ type: req.query.type, device: req.query.device, limit: req.query.limit, offset: req.query.offset, from: req.query.from, to: req.query.to })); }
    catch (err) { res.status(500).json({ error: err.message }); }
  });

  app.post("/api/command", express.json(), async (req, res) => {
    // In local mode, proxy commands directly to the pm CLI
    if (process.env.PM_LOCAL_MODE) {
      const { execFile } = await import("node:child_process");
      const { type } = req.body || {};
      const args = (type === "capture" || type === "collect") ? ["collect"]
        : type === "sync"    ? ["sync"]
        : type === "restart" ? ["service", "restart"]
        : null;
      if (!args) return res.json({ ok: true, local: true });
      return execFile(process.env.PM_BIN || "pm", args, { timeout: 60000 }, (err, stdout) => {
        if (err) return res.status(500).json({ ok: false, error: err.message });
        res.json({ ok: true, output: stdout });
      });
    }
    try {
      const { type, deviceId } = req.body || {};
      const result = await enqueueCommand(deviceId, type);
      res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.delete("/api/events/:uuid", async (req, res) => {
    try { await deleteEvent(req.params.uuid); res.json({ ok: true, uuid: req.params.uuid }); }
    catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  app.delete("/api/events", express.json(), async (req, res) => {
    try {
      const { uuids, all, device, type } = req.body || {};
      if (all) {
        await deleteAllEvents({ device, type });
        return res.json({ ok: true, all: true });
      }
      if (!Array.isArray(uuids) || !uuids.length) return res.status(400).json({ ok: false, error: "uuids or all required" });
      await deleteEvents(uuids);
      res.json({ ok: true, deleted: uuids.length });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  app.delete("/api/assets/:uuid", async (req, res) => {
    try { await deleteAsset(req.params.uuid); res.json({ ok: true, uuid: req.params.uuid }); }
    catch (err) { res.status(500).json({ error: err.message }); }
  });

  app.get("/assets/img/:uuid", async (req, res) => {
    try {
      const file = await getAssetFile(req.params.uuid);
      if (!file) return res.status(404).end();
      res.set("content-type", file.contentType);
      res.set("cache-control", "private, max-age=86400, immutable");
      res.end(file.buffer);
    } catch (err) {
      res.status(500).end(err.message);
    }
  });

  // ================= Config management =================
  app.get("/api/config", async (_req, res) => {
    try { res.json(await getConfigMeta()); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post("/api/config/:key", express.json(), async (req, res) => {
    try {
      const { value } = req.body || {};
      if (value === undefined) return res.status(400).json({ error: "value required" });
      await setConfig(req.params.key, value);
      await pushConfigToDevices();
      res.json({ ok: true, key: req.params.key });
    } catch (e) { res.status(400).json({ error: e.message }); }
  });

  app.delete("/api/config/:key", async (req, res) => {
    try {
      await deleteConfig(req.params.key);
      await pushConfigToDevices();
      res.json({ ok: true, key: req.params.key });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Explicit routes for each dashboard page (Vercel CDN doesn't honour express.static extensions)
  // Overview (/) is public; all other pages require login
  for (const page of ["screenshots", "text", "information", "machines"]) {
    app.get(`/${page}`, requireSession, (_req, res) => res.sendFile(join(PUBLIC, `${page}.html`)));
  }

  // API routes behind session auth
  app.use("/api/stats",          requireSession);
  app.use("/api/devices",        requireSession);
  app.use("/api/events",         requireSession);
  app.use("/api/command",        requireSession);
  app.use("/api/config",         requireSession);

  // static dashboard (extensions:['html'] -> /information serves information.html)
  app.use(express.static(PUBLIC, { extensions: ["html"], setHeaders: (r) => r.setHeader("cache-control", "no-store") }));

  app.use((_req, res) => res.status(404).send("not found"));
  return app;
}
