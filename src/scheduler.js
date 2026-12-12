import { runAllCollectors } from "./collectors/index.js";
import { typedMessageCollector } from "./collectors/typed-message.js";
import { readActiveWindow } from "./collectors/active-window.js";
import { maybeClickCapture } from "./collectors/screenshot.js";
import { startClickWatcher } from "./click-watch.js";
import { pollCommands, loadLocalIntervals } from "./commands.js";
import { startRealtime } from "./realtime.js";

// Dev-friendly in-process scheduler: samples collectors often, syncs hourly.
// In production prefer an OS-managed trigger (launchd / systemd timer) so the
// agent is restarted if it dies — see README. This loop is fine for testing
// and for a long-running foreground process.
export class Scheduler {
  constructor(repo, syncClient, config, log = console) {
    this.repo = repo;
    this.syncClient = syncClient;
    this.config = config;
    this.log = log;
    this._timers = [];
    this.clickWatcher = null;
  }

  start() {
    // Merge any remote overrides stored locally in SQLite over config.json defaults.
    const intervals = loadLocalIntervals(this.repo, this.config);
    this.config._scheduler = this;
    this._startTimers(intervals);

    // Start Supabase Realtime for instant command delivery.
    // Track connection state so the poll timer skips when Realtime is healthy.
    this._realtimeConnected = false;
    startRealtime({
      config: this.config,
      log: this.log,
      onCommand: (cmd) => pollCommands._runOne?.({ cmd, repo: this.repo, config: this.config, sync: this.syncClient, log: this.log }),
      onStatus: (connected) => { this._realtimeConnected = connected; },
    }).catch(() => {});

    this.clickWatcher = startClickWatcher({
      log: this.log,
      onMouseDown: () => {
        readActiveWindow({ log: this.log })
          .then((win) => maybeClickCapture({ repo: this.repo, config: this.config, log: this.log, win }))
          .catch((e) => this.log.error(`[click-capture] ${e.message}`));
      },
    });
  }

  _startTimers(intervals) {
    for (const t of this._timers) clearInterval(t);
    this._timers = [];

    const collectMs = (intervals.collectSeconds ?? 2) * 1000;
    const syncMs = (intervals.syncSeconds ?? 1800) * 1000;
    const commandsMs = (intervals.commandsSeconds ?? 10) * 1000;
    const typedMs = (intervals.typedMessageSeconds ?? 0.3) * 1000;

    this._timers.push(
      setInterval(() => {
        runAllCollectors(this.repo, this.config, this.log).catch((e) =>
          this.log.error(`[collect] ${e.message}`)
        );
      }, collectMs),

      setInterval(() => {
        this.syncClient.syncOnce().catch((e) => this.log.error(`[sync] ${e.message}`));
      }, syncMs),

      setInterval(() => {
        // Skip polling when Realtime WebSocket is healthy — it delivers commands instantly.
        if (this._realtimeConnected) return;
        pollCommands({ repo: this.repo, config: this.config, sync: this.syncClient, log: this.log })
          .catch((e) => this.log.error(`[commands] ${e.message}`));
      }, commandsMs),

      setInterval(() => {
        typedMessageCollector
          .collect({ repo: this.repo, config: this.config, log: this.log })
          .catch((e) => this.log.error(`[typed-message] ${e.message}`));
      }, typedMs),
    );

    this.log.info(
      `[scheduler] intervals — collect ${intervals.collectSeconds ?? 2}s, sync ${intervals.syncSeconds ?? 1800}s, commands ${intervals.commandsSeconds ?? 10}s, typed-msg ${intervals.typedMessageSeconds ?? 0.3}s`
    );
  }

  // Called when a config-update command arrives — restarts all timers with new values.
  applyIntervals(intervals) {
    this.log.info("[scheduler] applying remote interval config");
    this._startTimers(intervals);
  }

  stop() {
    for (const t of this._timers) clearInterval(t);
    this._timers = [];
    this.clickWatcher?.stop();
    this.clickWatcher = null;
  }
}
