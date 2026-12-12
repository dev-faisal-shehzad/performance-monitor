// Picks local SQLite (PM_LOCAL_MODE=1) or Supabase (default / Vercel).
const mod = process.env.PM_LOCAL_MODE
  ? await import("./store-local.js")
  : await import("./store.js");

export const {
  upsertEvents, upsertDevice, getDevices,
  getEvents, getStats,
  saveAsset, getAssetFile, deleteAsset,
  deleteEvent, deleteEvents, deleteAllEvents,
  enqueueCommand, pendingCommands, ackCommand,
  getConfig, setConfig, deleteConfig,
} = mod;
