// Renames every machine, agent and id in a registry before it is written to a
// fixture, keeping each reference between records intact.

import { createHash } from 'node:crypto';
import type { RawRegistry } from '../src/topology/source.ts';

const MACHINES = ['alder', 'birch', 'cedar', 'dogwood', 'elm', 'fir', 'gum', 'hazel'];
const MACHINE_KEYS = new Set(['self', 'host', 'parentHost', 'target']);
const NAME_KEYS = new Set(['name', 'agentName', 'label', 'byName']);
const IDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?<![0-9a-f])(?:[0-9a-f]{32}|[0-9a-f]{16})(?![0-9a-f])/g;

function fakeId(id: string): string {
  const hex = createHash('sha256').update(id).digest('hex');
  if (!id.includes('-')) return hex.slice(0, id.length);
  return [hex.slice(0, 8), hex.slice(8, 12), `4${hex.slice(13, 16)}`, `8${hex.slice(17, 20)}`, hex.slice(20, 32)].join('-');
}

export function anonymize(raw: RawRegistry): RawRegistry {
  const machines = new Map<string, string>([['local', 'local']]);
  const names = new Map<string, string>();
  const machine = (value: string): string => {
    const known = machines.get(value);
    if (known) return known;
    if (value.replace(IDS, '') === '') return fakeId(value);
    const next = MACHINES[machines.size - 1] ?? `machine-${String(machines.size)}`;
    machines.set(value, next);
    return next;
  };
  const name = (value: string): string => {
    // A name built from a session id stays built from it.
    if (value.match(IDS)) return value.replace(IDS, fakeId);
    const next = names.get(value) ?? `agent-${String(names.size + 1).padStart(3, '0')}`;
    names.set(value, next);
    return next;
  };
  const walk = (value: unknown, key: string): unknown => {
    if (Array.isArray(value)) return value.map((entry) => walk(entry, key));
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value).map(([field, entry]) => [key === 'relayMemory' ? machine(field) : field, walk(entry, field)]),
      );
    }
    if (typeof value !== 'string') return value;
    if (key === 'lastError' || key === 'relayLinksError' || key === 'livePanesError') return 'ssh: the connection failed';
    if (MACHINE_KEYS.has(key)) return machine(value);
    if (NAME_KEYS.has(key)) return name(value);
    return value.replace(IDS, fakeId);
  };
  const { identityHandles: _handles, metrics: _metrics, livePanes: _panes, liveSessions: _sessions, ...recorded } = raw;
  return walk({ ...recorded, home: '', unreadable: [] }, '') as RawRegistry;
}
