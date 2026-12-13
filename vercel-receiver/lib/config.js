/**
 * Dynamic config: reads from app_config table first, falls back to env vars.
 * SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY always come from env (bootstrap deps).
 * Everything else can be overridden from the DB at runtime without redeployment.
 */
import { supabase } from "./supabase.js";

// Bootstrap keys: always from env — cannot be stored in DB because they're needed to connect to it.
export const BOOTSTRAP_KEYS = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"];

// All other keys: stored in DB, fall back to env.
export const MANAGED_KEYS = [
  "PM_TOKEN",
  "DASHBOARD_USER",
  "DASHBOARD_PASS",
  "SESSION_SECRET",
  "SUPABASE_BUCKET",
  // Agent interval overrides (seconds). Defaults are built into the agent config.json.
  "AGENT_COLLECT_SECONDS",
  "AGENT_SYNC_SECONDS",
  "AGENT_COMMANDS_SECONDS",
  "AGENT_TYPED_MSG_SECONDS",
  "AGENT_SYSTEM_SECONDS",
  // Agent storage toggles (true/false). Screenshots default ON, activity events default OFF.
  "AGENT_STORE_EVENTS",
  "AGENT_STORE_SCREENSHOTS",
  // Comma-separated app names to trigger rapid screenshots (every 2 s) when in front.
  // e.g. "WhatsApp,Telegram,Chrome"
  "AGENT_TRIGGER_APPS",
  // Per-trigger-app screenshot interval in seconds (default 2).
  "AGENT_TRIGGER_SECONDS",
  // Dashboard refresh interval in seconds (how often browser pages reload data).
  "DASHBOARD_REFRESH_SECONDS",
];

export const ALL_KEYS = [...BOOTSTRAP_KEYS, ...MANAGED_KEYS];

const SENSITIVE = new Set(["SUPABASE_SERVICE_ROLE_KEY", "PM_TOKEN", "DASHBOARD_PASS", "SESSION_SECRET"]);

export const INTERVAL_DEFAULTS = {
  AGENT_COLLECT_SECONDS: 2,
  AGENT_SYNC_SECONDS: 1800,
  AGENT_COMMANDS_SECONDS: 10,
  AGENT_TYPED_MSG_SECONDS: 0.3,
  AGENT_SYSTEM_SECONDS: 60,
};

export const STRING_DEFAULTS = {
  AGENT_TRIGGER_APPS: "WhatsApp,Chrome",
};

let _cache = null;
let _cacheAt = 0;
const TTL = 60_000;

export function invalidateConfig() { _cache = null; }

export async function getConfig() {
  if (_cache && Date.now() - _cacheAt < TTL) return _cache;
  try {
    const { data } = await supabase().from("app_config").select("key, value");
    const db = Object.fromEntries((data || []).map(r => [r.key, r.value]));
    _cache = {};
    for (const k of MANAGED_KEYS) _cache[k] = db[k] ?? process.env[k] ?? null;
    _cacheAt = Date.now();
  } catch {
    _cache = Object.fromEntries(MANAGED_KEYS.map(k => [k, process.env[k] ?? null]));
    _cacheAt = Date.now();
  }
  return _cache;
}

export async function setConfig(key, value) {
  if (BOOTSTRAP_KEYS.includes(key)) throw new Error(key + " is a bootstrap key — set it in Vercel env vars, not the DB");
  if (!MANAGED_KEYS.includes(key)) throw new Error("Unknown config key: " + key);
  await supabase().from("app_config").upsert({ key, value, updated_at: new Date().toISOString() });
  invalidateConfig();
}

export async function deleteConfig(key) {
  if (BOOTSTRAP_KEYS.includes(key)) throw new Error(key + " is a bootstrap key — cannot remove from DB (it is never stored there)");
  await supabase().from("app_config").delete().eq("key", key);
  invalidateConfig();
}

export async function getConfigMeta() {
  const { data } = await supabase().from("app_config").select("key, value, updated_at");
  const db = Object.fromEntries((data || []).map(r => [r.key, r]));

  // Bootstrap keys: always env-only, shown read-only
  const bootstrapEntries = BOOTSTRAP_KEYS.map(key => ({
    key,
    sensitive: SENSITIVE.has(key),
    source: "env",
    readonly: true,
    updatedAt: null,
    preview: process.env[key] ? (SENSITIVE.has(key) ? mask(process.env[key]) : process.env[key]) : null,
  }));

  // Managed keys: DB first, env fallback
  const managedEntries = MANAGED_KEYS.map(key => ({
    key,
    sensitive: SENSITIVE.has(key),
    source: db[key] ? "db" : (process.env[key] ? "env" : "missing"),
    readonly: false,
    updatedAt: db[key]?.updated_at ?? null,
    preview: db[key]
      ? (SENSITIVE.has(key) ? mask(db[key].value) : db[key].value)
      : (process.env[key]
          ? (SENSITIVE.has(key) ? mask(process.env[key]) : process.env[key])
          : (STRING_DEFAULTS[key] ?? INTERVAL_DEFAULTS[key]?.toString() ?? null)),
  }));

  return [...bootstrapEntries, ...managedEntries];
}

function mask(v) {
  if (!v) return "";
  if (v.length <= 8) return "••••••••";
  return v.slice(0, 4) + "••••••••" + v.slice(-4);
}
