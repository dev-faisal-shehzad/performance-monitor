import si from "systeminformation";
import { uptime } from "node:os";

const MB = (b) => Math.round((b || 0) / 1048576);
const GB = (b) => +((b || 0) / 1073741824).toFixed(1);
const r1 = (n) => +(n || 0).toFixed(1);

// Turns the raw metrics into a "why is it slow/hanging" verdict. Levels:
// ok / elevated / high, with plain-language reasons (load vs cores, RAM full,
// swapping, the worst CPU hog).
function assess({ load, mem, cores, topProcs }) {
  const reasons = [];
  let level = "ok";
  const bump = (l) => { if (l === "high" || (l === "elevated" && level === "ok")) level = l; };

  const perCore = cores ? load.avgLoad / cores : 0;
  if (load.currentLoad >= 90 || perCore >= 1.0) {
    bump("high");
    reasons.push(`CPU ${load.currentLoad.toFixed(0)}% busy (load ${load.avgLoad.toFixed(2)} across ${cores} cores)`);
  } else if (load.currentLoad >= 70 || perCore >= 0.7) {
    bump("elevated");
    reasons.push(`CPU ${load.currentLoad.toFixed(0)}% busy`);
  }

  if (mem.usedPct >= 90) {
    bump("high");
    reasons.push(`RAM ${mem.usedPct.toFixed(0)}% used (only ${mem.availableMB} MB free)`);
  } else if (mem.usedPct >= 80) {
    bump("elevated");
    reasons.push(`RAM ${mem.usedPct.toFixed(0)}% used`);
  }

  if (mem.swapUsedMB > 512) {
    bump("high");
    reasons.push(`Swapping ${(mem.swapUsedMB / 1024).toFixed(1)} GB — RAM exhausted, disk thrash likely`);
  }

  const hog = topProcs[0];
  if (level !== "ok" && hog && hog.cpuPct >= 40) reasons.push(`'${hog.name}' using ${hog.cpuPct.toFixed(0)}% CPU`);

  if (level === "ok") reasons.push("Running normally");
  return { level, reasons };
}

// Records a `system_stats` snapshot: CPU cores/cache/load, RAM + swap, disk use,
// top processes, uptime, and a pressure verdict. Self-throttled to
// intervals.systemSeconds. Pure OS telemetry of the device.
export const systemCollector = {
  name: "system",

  async collect({ repo, config, log = console }) {
    const everyMs = (config.intervals.systemSeconds ?? 60) * 1000;
    const last = repo.getState("last_system_scan_at");
    if (last && Date.now() - new Date(last).getTime() < everyMs) return;

    try {
      const [load, mem, fs, cache, cpu, procs] = await Promise.all([
        si.currentLoad(), si.mem(), si.fsSize(), si.cpuCache(), si.cpu(), si.processes(),
      ]);

      const cores = cpu.physicalCores || cpu.cores || 1;
      const usedBytes = mem.active ?? mem.used;
      const freeBytes = mem.available ?? mem.free;
      const memOut = {
        totalMB: MB(mem.total), usedMB: MB(usedBytes), availableMB: MB(freeBytes),
        usedPct: r1((100 * usedBytes) / mem.total),
        swapUsedMB: MB(mem.swapused), swapTotalMB: MB(mem.swaptotal),
      };
      const loadOut = {
        avgLoad: r1(load.avgLoad), currentLoad: r1(load.currentLoad),
        perCore: (load.cpus || []).map((c) => Math.round(c.load || 0)),
      };
      const topProcesses = (procs.list || [])
        .slice().sort((a, b) => (b.cpu || 0) - (a.cpu || 0))
        .slice(0, config.system?.topProcesses ?? 5)
        .map((p) => ({ name: p.name, pid: p.pid, cpuPct: r1(p.cpu), memPct: r1(p.mem) }));
      const disks = fs
        .filter((d) => d.size > 0 && (d.mount === "/" || d.mount?.startsWith("/System") === false))
        .map((d) => ({ mount: d.mount, sizeGB: GB(d.size), usedGB: GB(d.used), usePct: r1(d.use) }));

      const pressure = assess({ load: loadOut, mem: memOut, cores, topProcs: topProcesses });

      repo.addEvent("system_stats", {
        cpu: {
          model: `${cpu.manufacturer} ${cpu.brand}`.trim(),
          physicalCores: cpu.physicalCores, logicalCores: cpu.cores, speedGHz: cpu.speed,
          cache: { l1d: cache.l1d, l1i: cache.l1i, l2: cache.l2, l3: cache.l3 },
        },
        load: loadOut, mem: memOut, disks, topProcesses,
        uptimeSec: Math.round(uptime()),
        pressure,
      });
      repo.setState("last_system_scan_at", new Date().toISOString());
      log.info(`[collect:system] ${pressure.level} · CPU ${loadOut.currentLoad}% · RAM ${memOut.usedPct}%`);
    } catch (err) {
      log.error(`[collect:system] ${err.message}`);
    }
  },
};
