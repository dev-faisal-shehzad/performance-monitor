import { supabase, BUCKET } from "./supabase.js";

// All data access for the receiver, over Supabase (Postgres + Storage).
// Mirrors the SQLite example server's behaviour: upsert-by-uuid idempotency,
// screenshots in object storage, a small command queue.

// --- events ---

// Upsert a batch; ON CONFLICT(uuid) DO NOTHING via ignoreDuplicates, so a
// retried batch is a no-op. Supabase free tier caps ~1000 rows/request,
// so we chunk into 500-row bulk inserts sent in parallel.
const UPSERT_CHUNK = 500;
export async function upsertEvents(deviceId, events) {
  if (!events.length) return 0;
  const now = new Date().toISOString();
  const rows = events.map((e) => ({
    uuid: e.uuid,
    device_id: deviceId,
    type: e.type,
    captured_at: e.capturedAt,
    payload: e.payload ?? {},
    received_at: now,
  }));
  // Split into chunks and upsert all in parallel
  const chunks = [];
  for (let i = 0; i < rows.length; i += UPSERT_CHUNK) chunks.push(rows.slice(i, i + UPSERT_CHUNK));
  const results = await Promise.all(
    chunks.map((chunk) =>
      supabase().from("events").upsert(chunk, { onConflict: "uuid", ignoreDuplicates: true })
    )
  );
  for (const { error } of results) {
    if (error) throw new Error(`events upsert: ${error.message}`);
  }
  return rows.length;
}

// --- devices (machines reporting into this system) ---

// Upsert on every ingest. first_seen is omitted so it's set once (on insert)
// and left alone afterwards; last_seen/label/platform refresh each time.
export async function upsertDevice({ deviceId, label, platform }) {
  if (!deviceId) return;
  const row = { device_id: deviceId, last_seen: new Date().toISOString() };
  if (label) row.label = label;
  if (platform) row.platform = platform;
  const { error } = await supabase().from("devices").upsert(row, { onConflict: "device_id" });
  if (error) throw new Error(`device upsert: ${error.message}`);
}

export async function getDevices() {
  const { data, error } = await supabase().from("device_list").select("*");
  if (error) throw new Error(`devices select: ${error.message}`);
  return data ?? [];
}

export async function getEvents({ type, device, limit = 100, offset = 0, from, to }) {
  const cap = Math.min(Number(limit) || 100, 2000);
  const skip = Math.max(Number(offset) || 0, 0);
  const sb = supabase();

  // For screenshots: merge events table + assets table so old uploads
  // (before the event-on-upload fix) are still visible.
  if (type === "screenshot") {
    let eq = sb.from("events")
      .select("uuid, device_id, type, captured_at, payload, received_at")
      .eq("type", "screenshot")
      .order("received_at", { ascending: false })
      .limit(cap);
    if (device && device !== "all") eq = eq.eq("device_id", device);
    if (from) eq = eq.gte("received_at", from);
    if (to)   eq = eq.lte("received_at", to);

    let aq = sb.from("assets")
      .select("uuid, device_id, kind, received_at")
      .eq("kind", "screenshot")
      .order("received_at", { ascending: false })
      .limit(cap);
    if (device && device !== "all") aq = aq.eq("device_id", device);
    if (from) aq = aq.gte("received_at", from);
    if (to)   aq = aq.lte("received_at", to);

    // Fetch a larger window so we have enough after dedup; apply offset after merge
    const fetchCap = cap + skip;
    eq = eq.limit(fetchCap);
    aq = aq.limit(fetchCap);

    const [evRes, asRes] = await Promise.all([eq, aq]);
    if (evRes.error) throw new Error(`events select: ${evRes.error.message}`);

    const seen = new Set((evRes.data ?? []).map(r => r.uuid));

    const fromEvents = (evRes.data ?? []).map(r => ({
      uuid: r.uuid,
      device_id: r.device_id,
      type: r.type,
      captured_at: r.captured_at,
      received_at: r.received_at,
      payload: r.payload ?? {},
      asset_uuid: r.payload?.assetUuid ?? r.uuid,
    }));

    const fromAssets = (asRes.error ? [] : (asRes.data ?? []))
      .filter(a => !seen.has(a.uuid))
      .map(a => ({
        uuid: a.uuid,
        device_id: a.device_id,
        type: "screenshot",
        captured_at: a.received_at,
        received_at: a.received_at,
        payload: { assetUuid: a.uuid },
        asset_uuid: a.uuid,
      }));

    return [...fromEvents, ...fromAssets]
      .sort((a, b) => new Date(b.received_at) - new Date(a.received_at))
      .slice(skip, skip + cap);
  }

  // All other event types: query events table only
  let q = sb
    .from("events")
    .select("uuid, device_id, type, captured_at, payload, received_at")
    .order("received_at", { ascending: false })
    .range(skip, skip + cap - 1);
  if (type) q = q.eq("type", type);
  if (device && device !== "all") q = q.eq("device_id", device);
  if (from) q = q.gte("received_at", from);
  if (to)   q = q.lte("received_at", to);
  const { data, error } = await q;
  if (error) throw new Error(`events select: ${error.message}`);
  return (data ?? []).map((r) => ({
    uuid: r.uuid,
    device_id: r.device_id,
    type: r.type,
    captured_at: r.captured_at,
    received_at: r.received_at,
    payload: r.payload ?? {},
    asset_uuid: r.payload?.assetUuid ?? null,
  }));
}

export async function getStats() {
  const sb = supabase();
  const [{ count: totalEvents }, byType, devices, assets] = await Promise.all([
    sb.from("events").select("*", { count: "exact", head: true }),
    sb.from("event_type_counts").select("*"),
    sb.from("device_summary").select("*"),
    sb.from("asset_summary").select("*").maybeSingle(),
  ]);
  for (const r of [byType, devices, assets]) if (r.error) throw new Error(r.error.message);
  const dev = (devices.data ?? []).map((d) => ({ device_id: d.device_id, n: d.n, last: d.last }));
  const lastReceived = dev.reduce((m, d) => (d.last && d.last > m ? d.last : m), null);
  return {
    totalEvents: totalEvents ?? 0,
    byType: byType.data ?? [],
    devices: dev,
    screenshots: assets.data?.n ?? 0,
    storageBytes: Number(assets.data?.bytes ?? 0),
    lastReceived,
  };
}

// --- assets (screenshots in Storage) ---

export async function saveAsset({ uuid, deviceId, kind, sha256, bytes, buffer, contentType, capturedAt }) {
  const sb = supabase();
  const ext = (contentType || "").includes("jpeg") ? "jpg" : (contentType || "").includes("png") ? "png" : "bin";
  const path = `${deviceId || "unknown"}/${uuid}.${ext}`;

  const up = await sb.storage.from(BUCKET).upload(path, buffer, {
    contentType: contentType || "image/jpeg",
    upsert: false,
  });
  // "already exists" (Duplicate) means a retried upload — treat as success.
  if (up.error && !/exist|duplicate/i.test(up.error.message)) {
    throw new Error(`storage upload: ${up.error.message}`);
  }
  const now = new Date().toISOString();
  const [assetRes, eventRes] = await Promise.all([
    sb.from("assets").upsert(
      { uuid, device_id: deviceId, kind: kind || "screenshot", sha256, bytes, storage_path: path },
      { onConflict: "uuid", ignoreDuplicates: true }
    ),
    sb.from("events").upsert(
      {
        uuid,
        device_id: deviceId,
        type: kind || "screenshot",
        captured_at: capturedAt || now,
        payload: { assetUuid: uuid },
        received_at: now,
      },
      { onConflict: "uuid", ignoreDuplicates: true }
    ),
  ]);
  if (assetRes.error) throw new Error(`asset upsert: ${assetRes.error.message}`);
  if (eventRes.error) throw new Error(`event upsert for asset: ${eventRes.error.message}`);
  return path;
}

export async function getAssetFile(uuid) {
  const sb = supabase();
  const { data: row, error } = await sb.from("assets").select("storage_path").eq("uuid", uuid).maybeSingle();
  if (error) throw new Error(error.message);
  if (!row?.storage_path) return null;
  const dl = await sb.storage.from(BUCKET).download(row.storage_path);
  if (dl.error || !dl.data) return null;
  const buffer = Buffer.from(await dl.data.arrayBuffer());
  const contentType = dl.data.type || (row.storage_path.endsWith(".png") ? "image/png" : "image/jpeg");
  return { buffer, contentType };
}

async function _deleteAssetForEvents(uuids) {
  if (!uuids?.length) return;
  const sb = supabase();
  // Find any assets linked to these events
  const { data: events } = await sb.from("events").select("payload").in("uuid", uuids);
  const assetUuids = [...new Set((events || []).map(e => e.payload?.assetUuid).filter(Boolean))];
  if (!assetUuids.length) return;
  // Get storage paths and delete from bucket
  const { data: assets } = await sb.from("assets").select("uuid, storage_path, device_id").in("uuid", assetUuids);
  if (assets?.length) {
    const paths = assets.map(a => a.storage_path).filter(Boolean);
    if (paths.length) await sb.storage.from(BUCKET).remove(paths).catch(() => {});
    await sb.from("assets").delete().in("uuid", assetUuids);
    // Tell each device to drop its local copy
    for (const a of assets) {
      if (a.device_id) await enqueueCommand(a.device_id, "delete-asset", { uuid: a.uuid }).catch(() => {});
    }
  }
}

export async function deleteEvent(uuid) {
  await _deleteAssetForEvents([uuid]);
  await supabase().from("events").delete().eq("uuid", uuid);
}

export async function deleteEvents(uuids) {
  if (!uuids?.length) return;
  await _deleteAssetForEvents(uuids);
  await supabase().from("events").delete().in("uuid", uuids);
}

export async function deleteAllEvents({ device, type } = {}) {
  const sb = supabase();
  const screenshots = !type || type === "screenshot";

  if (screenshots) {
    // Delete ALL screenshot assets from storage — covers assets-table rows AND orphan files
    let aq = sb.from("assets").select("storage_path, device_id");
    if (device && device !== "all") aq = aq.eq("device_id", device);
    const { data: assets } = await aq;
    const paths = (assets || []).map(a => a.storage_path).filter(Boolean);
    if (paths.length) await sb.storage.from(BUCKET).remove(paths).catch(() => {});

    // Purge orphan storage files by listing device folders in bucket
    const { data: folders } = await sb.storage.from(BUCKET).list("").catch(() => ({ data: null }));
    if (folders) {
      const targetFolders = device && device !== "all"
        ? folders.filter(f => f.id === null && f.name === device)
        : folders.filter(f => f.id === null);
      for (const folder of targetFolders) {
        let more = true; let offset = 0;
        while (more) {
          const { data: files } = await sb.storage.from(BUCKET).list(folder.name, { limit: 1000, offset }).catch(() => ({ data: null }));
          if (!files?.length) { more = false; break; }
          const filePaths = files.map(f => `${folder.name}/${f.name}`);
          await sb.storage.from(BUCKET).remove(filePaths).catch(() => {});
          offset += files.length;
          if (files.length < 1000) more = false;
        }
      }
    }

    let assetDel = sb.from("assets").delete().neq("uuid", "");
    if (device && device !== "all") assetDel = assetDel.eq("device_id", device);
    await assetDel;
  }

  let del = sb.from("events").delete().neq("uuid", "");
  if (device && device !== "all") del = del.eq("device_id", device);
  if (type) del = del.eq("type", type);
  await del;
}

export async function deleteAsset(uuid) {
  const sb = supabase();
  const { data: row } = await sb.from("assets").select("storage_path, device_id").eq("uuid", uuid).maybeSingle();

  // Build candidate paths: from the DB record (exact) + constructed fallbacks
  // for files that may have been uploaded without an assets table row.
  const paths = new Set();
  if (row?.storage_path) paths.add(row.storage_path);

  // If DB has no record (orphan), search all device folders for this uuid
  if (!row?.storage_path) {
    const { data: folders } = await sb.storage.from(BUCKET).list("").catch(() => ({ data: null }));
    if (folders) {
      const searches = folders
        .filter(f => f.id === null) // folders have id=null
        .map(folder =>
          sb.storage.from(BUCKET).list(folder.name, { search: uuid })
            .then(({ data: files }) => (files || []).forEach(f => paths.add(`${folder.name}/${f.name}`)))
            .catch(() => {})
        );
      await Promise.all(searches);
    }
    // Also try constructed paths with common extensions as a last resort
    for (const ext of ["jpg", "png", "bin"]) {
      paths.add(`${row?.device_id || "unknown"}/${uuid}.${ext}`);
    }
  }

  if (paths.size) {
    const { error } = await sb.storage.from(BUCKET).remove([...paths]);
    if (error) console.error(`[deleteAsset] storage remove error: ${error.message}`);
  }
  await sb.from("assets").delete().eq("uuid", uuid);
  await sb.from("events").delete().filter("payload->>assetUuid", "eq", uuid);
  if (row?.device_id) await enqueueCommand(row.device_id, "delete-asset", { uuid });
}

// --- commands ---

const COMMAND_TYPES = new Set(["capture", "sync", "restart", "update", "delete-asset"]);

export async function enqueueCommand(deviceId, type, payload = null) {
  if (!COMMAND_TYPES.has(type)) return { ok: false, error: "unknown command" };
  const { data, error } = await supabase()
    .from("commands")
    .insert({ device_id: deviceId || null, type, payload, status: "pending" })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  return { ok: true, id: data.id, type };
}

export async function pendingCommands(deviceId) {
  // device_id NULL/'' = broadcast to any device, else match this device.
  const { data, error } = await supabase()
    .from("commands")
    .select("id, type, payload, device_id")
    .eq("status", "pending")
    .order("id", { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? [])
    .filter((c) => !c.device_id || c.device_id === "" || c.device_id === deviceId)
    .map((c) => ({ id: c.id, type: c.type, payload: c.payload ?? null }));
}

export async function ackCommand(id) {
  const { error } = await supabase()
    .from("commands")
    .update({ status: "acked", acked_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw new Error(error.message);
}
