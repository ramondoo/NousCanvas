// Current host resource readings for the admin dashboard.
//
// Disk and memory are point-in-time values. CPU utilization is a delta over a
// short sampling window (os.cpus() only exposes cumulative counters), which is
// precise enough for a dashboard that refreshes once a minute.
import fs from 'node:fs';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { dataDir } from '../config.js';

/** Percent with one decimal, or null when the denominator is unusable. */
function percent(part, total) {
  if (!(total > 0)) return null;
  return Math.round(Math.min(100, Math.max(0, 100 * part / total)) * 10) / 10;
}

/** Filesystem usage for the data directory (uploads live there too). */
function diskStats() {
  try {
    const s = fs.statfsSync(dataDir);
    const total = Number(s.blocks) * Number(s.bsize);
    const free = Number(s.bavail) * Number(s.bsize);
    if (!(total > 0)) return null;
    const used = Math.max(0, total - free);
    return { path: dataDir, total, used, free, usedPercent: percent(used, total) };
  } catch {
    return null;
  }
}

/**
 * Available memory. Linux exposes the cache-aware MemAvailable; macOS only has
 * `vm_stat` (free + inactive + speculative pages), and `os.freemem()` alone
 * would count reclaimable cache as used. Anything unparsable falls back to
 * freemem, so a missing binary never breaks the dashboard.
 */
function memoryAvailable(total) {
  try {
    const raw = fs.readFileSync('/proc/meminfo', 'utf8');
    const match = raw.match(/^MemAvailable:\s+(\d+)\s+kB/m);
    if (match) return Math.min(total, Number(match[1]) * 1024);
  } catch {}
  if (process.platform === 'darwin') {
    const mac = darwinMemoryAvailable(total);
    if (mac != null) return mac;
  }
  return os.freemem();
}

function darwinMemoryAvailable(total) {
  try {
    const out = spawnSync('vm_stat', [], { encoding: 'utf8', timeout: 1000 });
    if (out.status !== 0 || !out.stdout) return null;
    const sizeMatch = out.stdout.match(/page size of (\d+) bytes/);
    const pageSize = sizeMatch ? Number(sizeMatch[1]) : 4096;
    const pages = (label) => {
      const match = out.stdout.match(new RegExp('^' + label + ':\\s+(\\d+)', 'm'));
      return match ? Number(match[1]) : 0;
    };
    const free = (pages('Pages free') + pages('Pages inactive') + pages('Pages speculative')) * pageSize;
    if (!(free >= 0)) return null;
    return Math.min(total, free);
  } catch {
    return null;
  }
}

function cpuTimes() {
  return os.cpus().reduce((acc, cpu) => {
    const t = cpu.times;
    acc.idle += t.idle;
    acc.total += t.user + t.nice + t.sys + t.irq + t.idle;
    return acc;
  }, { idle: 0, total: 0 });
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function systemStats({ cpuSampleMs = 120 } = {}) {
  const before = cpuTimes();
  if (cpuSampleMs > 0) await wait(cpuSampleMs);
  const after = cpuTimes();
  const idleDelta = after.idle - before.idle;
  const totalDelta = after.total - before.total;

  const totalMem = os.totalmem();
  const available = Math.min(totalMem, memoryAvailable(totalMem));
  const usedMem = Math.max(0, totalMem - available);
  const load = os.loadavg();

  return {
    generatedAt: Date.now(),
    uptimeSec: Math.round(process.uptime()),
    disk: diskStats(),
    memory: {
      total: totalMem,
      available,
      used: usedMem,
      usedPercent: percent(usedMem, totalMem)
    },
    cpu: {
      cores: os.cpus().length,
      // null only when the platform reports no counter movement in the window.
      usedPercent: totalDelta > 0 ? percent(totalDelta - idleDelta, totalDelta) : null,
      loadavg: [load[0], load[1], load[2]].map((n) => Math.round(n * 100) / 100)
    }
  };
}
