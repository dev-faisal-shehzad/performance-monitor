// Supabase Realtime subscription — receives commands instantly when dashboard
// inserts a row, instead of waiting for the poll interval.
// Falls back gracefully if supabaseUrl/supabaseAnonKey are not configured.
import { createClient } from "@supabase/supabase-js";
import WebSocket from "ws";

export async function startRealtime({ config, onCommand, onStatus, log = console }) {
  const url  = config.supabaseUrl;
  const key  = config.supabaseAnonKey;
  if (!url || !key) {
    log.info("[realtime] not configured — using poll-only mode");
    return null;
  }

  const supabase = createClient(url, key, {
    global: { fetch },
    realtime: { params: { eventsPerSecond: 10 }, webSocketImplementation: WebSocket },
  });

  const channel = supabase
    .channel(`commands:${config.deviceId}`)
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "commands", filter: `device_id=eq.${config.deviceId}` },
      (payload) => {
        const cmd = payload.new;
        if (!cmd?.type) return;
        log.info(`[realtime] command: ${cmd.type}`);
        onCommand(cmd);
      }
    )
    .subscribe((status, err) => {
      if (status === "SUBSCRIBED") {
        log.info("[realtime] connected — commands arrive instantly, poll disabled");
        onStatus?.(true);
      } else if (status === "CHANNEL_ERROR") {
        log.warn(`[realtime] error: ${err?.message ?? status} — falling back to poll`);
        onStatus?.(false);
      } else if (status === "CLOSED") {
        log.info("[realtime] disconnected — falling back to poll");
        onStatus?.(false);
      }
    });

  return channel;
}
