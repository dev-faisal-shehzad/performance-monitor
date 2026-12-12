import { getNotificationSource } from "../notifications/index.js";

// Records OS notifications (the delivered banners from the system notification
// database — macOS Notification Center / Windows Action Center). This reads
// OS-surfaced data only, never an app's internal store. On the first scan it
// silently baselines to the newest existing notification; afterwards only new
// ones raise a `notification` event. Self-throttles to notificationsSeconds.
export const notificationCollector = {
  name: "notification",

  async collect({ repo, config, log = console }) {
    const everyMs = (config.intervals.notificationsSeconds ?? 60) * 1000;
    const last = repo.getState("last_notifications_scan_at");
    if (last && Date.now() - new Date(last).getTime() < everyMs) return;

    const source = getNotificationSource(config);
    if (!source) return;

    const res = await source.read(repo, log);
    repo.setState("last_notifications_scan_at", new Date().toISOString());
    if (!res) return; // could not read (no permission / no DB)

    for (const it of res.items) {
      repo.addEvent(
        "notification",
        { app: it.app, title: it.title, subtitle: it.subtitle, body: it.body },
        it.at ? new Date(it.at) : new Date()
      );
    }
    if (res.cursor != null) repo.setState(res.cursorKey, String(res.cursor));
    if (res.items.length) log.info(`[collect:notification] + ${res.items.length}`);
  },
};
