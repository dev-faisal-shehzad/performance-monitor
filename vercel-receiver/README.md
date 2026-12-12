# guardian-receiver (Vercel + Supabase)

An always-on, HTTPS receiver + dashboard for performance-monitor — whose headline job
is **system health & performance monitoring**, alongside a light activity record
— for when the child's device and the parent are on **different
networks/locations** (the LAN `server-example` can't be reached across networks).
It runs as a single Vercel serverless function (an Express app) and stores data
in **Supabase** — Postgres
for events/metadata, Storage for screenshots — because Vercel has **no persistent
filesystem** (so the SQLite + local-`uploads/` design of `server-example` can't
run there).

Same agent API as `server-example`, so the agent code is unchanged; the only
agent change is pointing `server.ingestUrl` at the Vercel URL. The dashboard is
the same three pages (Overview, Screenshots, Activity) plus a login page and
multi-machine support.

## Free-tier reality check

- **Vercel Hobby is non-commercial** — personal parental use is fine.
- **Supabase free**: 500 MB Postgres + 1 GB Storage (at time of writing). Screenshots
  are ~90 KB each; raise `intervals.screenshotSeconds` in the agent if you're
  tight on space, and rely on the agent's local retention pruning.
- The agent **polls commands every 3 s** by default — wasteful on serverless.
  Set `intervals.commandsSeconds` to `30`–`60` in the agent's `config.json`.
- Serverless request body limit is 4.5 MB — compressed screenshots are far under.

## 1. Supabase

1. Create a project at supabase.com.
2. **SQL Editor** → paste and run [`schema.sql`](schema.sql).
3. **Storage** → New bucket → name `screenshots`, **Public = off** (private).
4. **Settings → API** → copy the **Project URL** and the **`service_role`** key.
   The service role key bypasses row-level security — it is server-only, never
   goes in the agent or the browser.

## 2. Deploy to Vercel

Import this `vercel-receiver/` directory as a Vercel project (set it as the root
directory), or from here:

```bash
npm i -g vercel
vercel        # link/create the project
vercel --prod # deploy
```

Set these **Environment Variables** (Vercel → Project → Settings), then redeploy:

| Variable | Value |
|---|---|
| `SUPABASE_URL` | your project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | the `service_role` key |
| `SUPABASE_BUCKET` | `screenshots` |
| `GUARDIAN_TOKEN` | a long random string (must match the agent) |
| `DASHBOARD_USER` / `DASHBOARD_PASS` | login for the dashboard (**required** — the URL is public) |
| `SESSION_SECRET` | long random value to sign the login cookie (falls back to `GUARDIAN_TOKEN`) |

The dashboard has a **login page** (`/login`): sign in with `DASHBOARD_USER` /
`DASHBOARD_PASS` and you get a signed, HTTP-only session cookie (7 days); "Sign
out" is in the top bar. The agent endpoints use the `GUARDIAN_TOKEN` bearer
instead. Vercel serves it all over HTTPS automatically.

## 3. Point the agent at it

On the child's device, in `config.json`:

```json
{
  "server": {
    "ingestUrl": "https://YOUR-APP.vercel.app/api/v1/ingest",
    "enrollmentToken": "the-same-GUARDIAN_TOKEN"
  },
  "intervals": { "commandsSeconds": 60 }
}
```

`assetUploadUrl` and `commandsUrl` are derived from `ingestUrl` automatically.
Restart the agent. Open `https://YOUR-APP.vercel.app` and sign in.

## Multiple machines in one system

Several child machines can report into one deployment. Each machine's
`config.json` just needs its **own** `deviceId` and a friendly `deviceLabel`,
with the **same** `server.ingestUrl` and `enrollmentToken`:

```json
{ "deviceId": "sons-laptop",   "deviceLabel": "Son's Laptop",   "server": { "ingestUrl": "https://YOUR-APP.vercel.app/api/v1/ingest", "enrollmentToken": "shared-token" } }
{ "deviceId": "daughters-pc",  "deviceLabel": "Daughter's PC",  "server": { "ingestUrl": "https://YOUR-APP.vercel.app/api/v1/ingest", "enrollmentToken": "shared-token" } }
```

Each machine is upserted into a `devices` table on every sync. The dashboard's
**Overview** shows a *Machines* panel (status dot, platform, event count,
last-seen); click one to see its health and permissions. The **Activity** and
**Screenshots** pages filter to the selected machine, and **Capture now / Sync
now / Restart** target that machine specifically (the selection is shared across
pages).

## Local testing

```bash
cp .env.example .env     # fill in Supabase URL + service role key + a token
npm install
npm run dev              # http://localhost:4000
```

Without Supabase values the static dashboard and auth still work; the data routes
return a clear "SUPABASE_… must be set" error.

## Status / caveats

- Routing and both auth layers are tested. The **Supabase reads/writes and
  Storage upload/download have not been run against a live project yet** — verify
  after your first deploy (send a test event, confirm it appears, confirm a
  screenshot thumbnail loads).
- This keeps `server-example` (SQLite, LAN) as the local/offline option; this
  Vercel app is the cross-network option.
