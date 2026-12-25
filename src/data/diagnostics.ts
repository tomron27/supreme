import type { Operation } from './list';

type Outcome = 'started' | 'ok' | 'failed' | 'denied' | 'skipped' | 'applied' | 'noop' | 'retry' | 'offline' | 'online' | 'persistent' | 'memory';
type EventName = 'app.start' | 'app.error' | 'app.pwa' | 'auth.link_request' | 'auth.link_callback' | 'auth.session' | 'auth.signout' |
  'list.action' | 'list.snapshot' | 'list.write' | 'sync.connection' | 'sync.storage' | 'sync.realtime' | 'sync.retry';
type Fields = { outcome?: Outcome; action?: Operation['kind'] | 'restore'; operationId?: string; queueSize?: number; revision?: number; attempt?: number; errorCode?: string };
type Entry = Fields & { id: string; time: string; event: EventName };
const legacyKey = 'supreme-diagnostics:v1';
const storageKey = (userId?: string) => userId ? `supreme-diagnostics:v2:account:${encodeURIComponent(userId)}` : 'supreme-diagnostics:v2:guest';
const limit = 160;
const age = 24 * 60 * 60 * 1000;
const exceptional = new Set(['42501','22023','22P02','22P05','over_email_send_rate_limit','over_request_rate_limit',
  'invalid_credentials','otp_expired','flow_state_not_found','bad_code_verifier','user_not_found','signup_disabled','TimeoutError','AbortError']);
const actions = new Set(['add','restore','edit','edit_history','delete','delete_history','buy','remove','undo','move']);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const build = typeof __SUPREME_BUILD__ === 'string' ? __SUPREME_BUILD__ : 'local';
type Buffer = { key: string; volatile: Entry[]; sent: Set<string>; flushing: boolean; nextAttempt: number };
const buffers = new Map<string, Buffer>();
function buffer(userId?: string) {
  const key = storageKey(userId);
  let current = buffers.get(key);
  if (!current) {
    // No account can be assigned to previously unscoped events.
    try { localStorage.removeItem(legacyKey); } catch { /* Optional storage. */ }
    current = { key, volatile: [], sent: new Set(), flushing: false, nextAttempt: 0 };
    buffers.set(key, current);
  }
  return current;
}
function compact(rows: Entry[]) {
  const after = Date.now() - age;
  return rows.filter(row => Date.parse(row.time) >= after).slice(-limit);
}
function read(key: string): { rows: Entry[]; sent: string[] } {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as { rows: Entry[]; sent: string[] } | null;
    if (Array.isArray(saved?.rows) && Array.isArray(saved.sent)) return saved;
  } catch { /* Storage is optional. */ }
  return { rows: [], sent: [] };
}
function write(target: Buffer, rows: Entry[], sent: string[]) {
  const keep = new Set(rows.map(row => row.id));
  try {
    localStorage.setItem(target.key, JSON.stringify({ rows, sent: [...new Set(sent)].filter(id => keep.has(id)) }));
    target.volatile = [];
  } catch { /* The caller retains new events in memory. */ }
}
const integer = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= 2_000_000_000 ? n : undefined;
export function diagnosticCode(error: unknown) {
  if (typeof error !== 'object' || error === null) return 'unclassified';
  const obj = error as { code?: unknown; name?: unknown; status?: unknown };
  for (const candidate of [obj.code, obj.name]) if (typeof candidate === 'string' && exceptional.has(candidate)) return candidate;
  if (typeof obj.status === 'number' && Number.isInteger(obj.status) && obj.status >= 400 && obj.status <= 599) return `http_${obj.status}`;
  return 'unclassified';
}
export function diag(event: EventName, fields: Fields = {}, userId?: string) {
  // Never serialize inputs, profiles, sessions, URLs, stacks, or Error objects.
  const newRow: Entry = {
    id: crypto.randomUUID(), time: new Date().toISOString(), event, outcome: fields.outcome,
    action: actions.has(fields.action ?? '') ? fields.action : undefined,
    operationId: uuid.test(fields.operationId ?? '') ? fields.operationId : undefined,
    queueSize: integer(fields.queueSize), revision: integer(fields.revision), attempt: integer(fields.attempt),
    errorCode: exceptional.has(fields.errorCode ?? '') || /^(?:unclassified|http_[45]\d\d)$/.test(fields.errorCode ?? '') ? fields.errorCode : undefined,
  };
  const target = buffer(userId);
  const stored = read(target.key);
  target.volatile = compact([...target.volatile, newRow]);
  write(target, compact([...stored.rows, ...target.volatile]), stored.sent);
}
export function exportDiagnostics(userId?: string) {
  const target = buffer(userId);
  return JSON.stringify({ schema: 1, build, exportedAt: new Date().toISOString(), events: compact([...read(target.key).rows, ...target.volatile]) }, null, 2);
}
export function clearDiagnostics(userId?: string) {
  const key = storageKey(userId);
  buffers.delete(key);
  try { localStorage.removeItem(key); } catch { /* Memory was cleared. */ }
}
export async function flushDiagnostics(userId: string, send: (events: Entry[], build: string) => Promise<boolean>) {
  const target = buffer(userId);
  if (target.flushing || !navigator.onLine || Date.now() < target.nextAttempt) return;
  const saved = read(target.key);
  const sent = new Set([...saved.sent, ...target.sent]);
  const unsent = compact([...saved.rows, ...target.volatile]).filter(row => !sent.has(row.id)).slice(0, 40);
  if (!unsent.length) return;
  target.flushing = true;
  target.nextAttempt = Date.now() + 10_000;
  try {
    const ok = await send(unsent, build);
    if (buffers.get(target.key) !== target) return; // Cleared while the request was in flight.
    if (ok) {
      const latest = read(target.key);
      for (const row of unsent) target.sent.add(row.id);
      if (target.sent.size > limit * 2) {
        const visible = new Set(compact([...latest.rows, ...target.volatile]).map(row => row.id));
        for (const id of target.sent) if (!visible.has(id)) target.sent.delete(id);
      }
      write(target, compact([...latest.rows, ...target.volatile]), [...latest.sent, ...unsent.map(row => row.id)]);
    } else target.nextAttempt = Date.now() + 60_000;
  } catch { target.nextAttempt = Date.now() + 60_000; }
  finally { target.flushing = false; }
}
