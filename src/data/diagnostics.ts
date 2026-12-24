import type { Operation } from './list';

type Outcome = 'started' | 'ok' | 'failed' | 'denied' | 'skipped' | 'applied' | 'noop' | 'retry' | 'offline' | 'online' | 'persistent' | 'memory';
type EventName = 'app.start' | 'app.error' | 'app.pwa' | 'auth.link_request' | 'auth.link_callback' | 'auth.session' | 'auth.signout' |
  'list.action' | 'list.snapshot' | 'list.write' | 'sync.connection' | 'sync.storage' | 'sync.realtime' | 'sync.retry';
type Fields = { outcome?: Outcome; action?: Operation['kind'] | 'restore'; operationId?: string; queueSize?: number; revision?: number; attempt?: number; errorCode?: string };
type Entry = Fields & { id: string; time: string; event: EventName };
const key = 'supreme-diagnostics:v1';
const limit = 160;
const age = 24 * 60 * 60 * 1000;
const exceptional = new Set(['42501','22023','22P02','22P05','over_email_send_rate_limit','over_request_rate_limit',
  'invalid_credentials','otp_expired','flow_state_not_found','bad_code_verifier','user_not_found','signup_disabled','TimeoutError','AbortError']);
const actions = new Set(['add','restore','edit','edit_history','delete','delete_history','buy','remove','undo','move']);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const build = typeof __SUPREME_BUILD__ === 'string' ? __SUPREME_BUILD__ : 'local';
let volatile: Entry[] = [];
const volatileSent = new Set<string>();
let flushing = false;
let nextAttempt = 0;
function compact(rows: Entry[]) {
  const after = Date.now() - age;
  return rows.filter(row => Date.parse(row.time) >= after).slice(-limit);
}
function read(): { rows: Entry[]; sent: string[] } {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as { rows: Entry[]; sent: string[] } | null;
    if (Array.isArray(saved?.rows) && Array.isArray(saved.sent)) return saved;
  } catch { /* Storage is optional. */ }
  return { rows: [], sent: [] };
}
function write(rows: Entry[], sent: string[]) {
  const keep = new Set(rows.map(row => row.id));
  try {
    localStorage.setItem(key, JSON.stringify({ rows, sent: [...new Set(sent)].filter(id => keep.has(id)) }));
    volatile = [];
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
export function diag(event: EventName, fields: Fields = {}) {
  // Never serialize inputs, profiles, sessions, URLs, stacks, or Error objects.
  const newRow: Entry = {
    id: crypto.randomUUID(), time: new Date().toISOString(), event, outcome: fields.outcome,
    action: actions.has(fields.action ?? '') ? fields.action : undefined,
    operationId: uuid.test(fields.operationId ?? '') ? fields.operationId : undefined,
    queueSize: integer(fields.queueSize), revision: integer(fields.revision), attempt: integer(fields.attempt),
    errorCode: exceptional.has(fields.errorCode ?? '') || /^(?:unclassified|http_[45]\d\d)$/.test(fields.errorCode ?? '') ? fields.errorCode : undefined,
  };
  const stored = read();
  volatile = compact([...volatile, newRow]);
  write(compact([...stored.rows, ...volatile]), stored.sent);
}
export function exportDiagnostics() {
  return JSON.stringify({ schema: 1, build, exportedAt: new Date().toISOString(), events: compact([...read().rows, ...volatile]) }, null, 2);
}
export function clearDiagnostics() {
  volatile = []; volatileSent.clear();
  try { localStorage.removeItem(key); } catch { /* Memory was cleared. */ }
}
export async function flushDiagnostics(send: (events: Entry[], build: string) => Promise<boolean>) {
  if (flushing || !navigator.onLine || Date.now() < nextAttempt) return;
  const saved = read();
  const sent = new Set([...saved.sent, ...volatileSent]);
  const unsent = compact([...saved.rows, ...volatile]).filter(row => !sent.has(row.id)).slice(0, 40);
  if (!unsent.length) return;
  flushing = true;
  nextAttempt = Date.now() + 10_000;
  try {
    if (await send(unsent, build)) {
      const latest = read();
      for (const row of unsent) volatileSent.add(row.id);
      if (volatileSent.size > limit * 2) {
        const visible = new Set(compact([...latest.rows, ...volatile]).map(row => row.id));
        for (const id of volatileSent) if (!visible.has(id)) volatileSent.delete(id);
      }
      write(compact([...latest.rows, ...volatile]), [...latest.sent, ...unsent.map(row => row.id)]);
    } else nextAttempt = Date.now() + 60_000;
  } catch { nextAttempt = Date.now() + 60_000; }
  finally { flushing = false; }
}
