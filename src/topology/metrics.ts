// A machine's own reading: load, memory, swap and I/O stall, taken here and
// nowhere else. The view shows it beside the machine's name, and every
// collector samples the machine it runs on, so no machine is asked for another
// machine's numbers and nothing polls a machine from outside.

import fs from 'node:fs/promises';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** One reading of the machine this process runs on. Counts are bytes. */
export interface MachineMetrics {
  load1: number;
  load5: number;
  load15: number;
  /** Logical CPUs, so a load can be read as a share of capacity. */
  cores: number;
  memUsed?: number;
  memTotal?: number;
  swapUsed?: number;
  swapTotal?: number;
  /** Share of wall time a task waited on I/O, in per cent, when the kernel reports it. */
  ioStall?: number;
  /** When the reading was taken, on the reading machine's clock. */
  at: string;
}

/** The three load averages from a `/proc/loadavg` line. */
export function parseLoadAverage(text: string): { load1: number; load5: number; load15: number } | undefined {
  const parts = text.trim().split(/\s+/);
  const [load1, load5, load15] = parts.slice(0, 3).map(Number);
  if (![load1, load5, load15].every((value) => typeof value === 'number' && Number.isFinite(value))) return undefined;
  return { load1: load1 as number, load5: load5 as number, load15: load15 as number };
}

/**
 * Memory in bytes from `/proc/meminfo`. Used memory is total minus available,
 * which is the figure the kernel itself says a new workload could use.
 */
export function parseMemInfo(text: string): { memUsed: number; memTotal: number; swapUsed: number; swapTotal: number } | undefined {
  const values = new Map<string, number>();
  for (const line of text.split('\n')) {
    const match = /^([A-Za-z]+):\s+(\d+)(?:\s+kB)?\s*$/.exec(line.trim());
    if (match) values.set(match[1] as string, Number(match[2]) * 1024);
  }
  const total = values.get('MemTotal');
  const available = values.get('MemAvailable');
  if (total === undefined || available === undefined) return undefined;
  const swapTotal = values.get('SwapTotal') ?? 0;
  const swapFree = values.get('SwapFree') ?? swapTotal;
  return { memTotal: total, memUsed: Math.max(0, total - available), swapTotal, swapUsed: Math.max(0, swapTotal - swapFree) };
}

/** The `some avg10` share of `/proc/pressure/io`, in per cent. */
export function parseIoPressure(text: string): number | undefined {
  for (const line of text.split('\n')) {
    if (!line.startsWith('some')) continue;
    const match = /avg10=([0-9.]+)/.exec(line);
    if (match) return Number(match[1]);
  }
  return undefined;
}

async function readText(file: string): Promise<string | undefined> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch {
    return undefined;
  }
}

/** Swap in bytes from macOS `vm.swapusage`, which prints "used = 512.00M". */
function parseSwapUsage(text: string): { swapUsed: number; swapTotal: number } | undefined {
  const used = /used\s*=\s*([0-9.]+)([KMG])/i.exec(text);
  const total = /total\s*=\s*([0-9.]+)([KMG])/i.exec(text);
  if (!used || !total) return undefined;
  const scale: Record<string, number> = { K: 1024, M: 1024 ** 2, G: 1024 ** 3 };
  return {
    swapUsed: Number(used[1]) * (scale[(used[2] as string).toUpperCase()] ?? 1),
    swapTotal: Number(total[1]) * (scale[(total[2] as string).toUpperCase()] ?? 1),
  };
}

/**
 * Reads this machine's numbers. Linux answers from the kernel's own files; a
 * Mac has no `/proc`, so load and memory come from the system's totals and swap
 * from `vm.swapusage`. A reading without load averages is no reading at all.
 */
export async function sampleMetrics(now: () => Date = () => new Date()): Promise<MachineMetrics | undefined> {
  const cores = os.cpus().length;
  const at = now().toISOString();
  if (process.platform === 'darwin') {
    const [load1, load5, load15] = os.loadavg() as [number, number, number];
    if (![load1, load5, load15].every((value) => Number.isFinite(value))) return undefined;
    const memTotal = os.totalmem();
    const swap = await run('sysctl', ['-n', 'vm.swapusage'], { timeout: 1000 }).then(
      ({ stdout }) => parseSwapUsage(stdout),
      () => undefined,
    );
    return {
      load1,
      load5,
      load15,
      cores,
      memTotal,
      memUsed: Math.max(0, memTotal - os.freemem()),
      ...(swap ?? {}),
      at,
    };
  }
  const [loadavg, meminfo, pressure] = await Promise.all([
    readText('/proc/loadavg'),
    readText('/proc/meminfo'),
    readText('/proc/pressure/io'),
  ]);
  const load = loadavg === undefined ? undefined : parseLoadAverage(loadavg);
  if (!load) return undefined;
  const memory = meminfo === undefined ? undefined : parseMemInfo(meminfo);
  const ioStall = pressure === undefined ? undefined : parseIoPressure(pressure);
  return { ...load, cores, ...(memory ?? {}), ...(ioStall === undefined ? {} : { ioStall }), at };
}
