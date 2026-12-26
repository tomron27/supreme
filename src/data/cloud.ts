import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Action, Operation, Snapshot } from './list';
import { project, toList, toOperation } from './list';
import { applyCloud, client, readCloud, uploadDiagnostics } from './supabase';
import { diag as recordDiagnostic, diagnosticCode, flushDiagnostics } from './diagnostics';

export type SyncStatus = 'loading' | 'synced' | 'syncing' | 'offline' | 'error' | 'denied';
export type Notice = 'conflict' | 'rejected';
type Queued = { seq: number; operation: Operation };
const empty = { active: [], history: [] };
const namespace = (userId: string) => `supreme:shared:v2:${userId}:`;
const legacyNamespace = (userId: string) => `supreme:shared:v1:${userId}:`;
const rawRead = <T>(key: string) => JSON.parse(localStorage.getItem(key) ?? 'null') as T | null;
function keys(prefix: string) {
  return Object.keys(localStorage).filter(key => key.startsWith(prefix));
}
export function clearCloudCache(userId: string) {
  for (const key of [...keys(namespace(userId)), ...keys(legacyNamespace(userId))]) localStorage.removeItem(key);
}

export function clearCloudListCache(userId: string, listId: string, legacy: boolean) {
  try {
    const prefixes = [`${namespace(userId)}${listId}:`, ...(legacy ? [legacyNamespace(userId)] : [])];
    for (const prefix of prefixes) for (const key of keys(prefix)) localStorage.removeItem(key);
  } catch { /* Optional local cache. */ }
}

type DirectorySync = { known: () => string[] | null; changed: () => void };
function createStore(userId: string, listId: string, legacy: boolean, directory: DirectorySync) {
  const prefix = `${namespace(userId)}${listId}:`;
  const cacheKey = `${prefix}snapshot`;
  const queuePrefix = `${prefix}op:`;
  const opKey = (id: string) => `${queuePrefix}${id}`;
  let base: Snapshot | null = null;
  let projected: Snapshot | null = null;
  let queue: Queued[] = [];
  // Keep working in this tab even if storage runs out. Show a warning; don't
  // claim these edits survive a reload until they have been sent to Postgres.
  const volatile = new Map<string, Queued>();
  const acknowledged = new Set<string>();
  let status: SyncStatus = 'loading';
  let storageProblem = false;
  let notice: Notice | null = null;
  let running = false;
  let checkRequested = false;
  let remoteRevision = -1;
  let stopped = false;
  let lifetime = new AbortController();
  const diag = (event: Parameters<typeof recordDiagnostic>[0], fields: Parameters<typeof recordDiagnostic>[1]) => {
    if (!stopped) recordDiagnostic(event, fields, userId);
  };
  let failures = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  function readDisk() {
    const saved = rawRead<Snapshot>(cacheKey);
    if (saved?.id === listId && (!base || saved.revision > base.revision)) base = saved;
    const merged = new Map(volatile);
    for (const key of keys(queuePrefix)) {
      const entry = rawRead<Queued>(key);
      if (entry) merged.set(entry.operation.id, entry);
    }
    queue = [...merged.values()].filter(entry => !acknowledged.has(entry.operation.id))
      .sort((a, b) => a.seq - b.seq || a.operation.id.localeCompare(b.operation.id));
  }
  function storageFailed() {
    if (!storageProblem) diag('sync.storage', { outcome: 'failed' });
    storageProblem = true;
  }
  function refreshDisk() {
    try { readDisk(); } catch { storageFailed(); }
  }
  if (legacy) {
    try {
      const previous = legacyNamespace(userId);
      const old = rawRead<Snapshot>(`${previous}snapshot`);
      // The directory identifies the original list; never import a different list's data.
      if (old?.id === listId) {
        const newer = rawRead<Snapshot>(cacheKey);
        if (!newer || newer.revision < old.revision) localStorage.setItem(cacheKey, JSON.stringify(old));
        for (const key of keys(`${previous}op:`)) {
          const op = rawRead<Queued>(key);
          if (op && !localStorage.getItem(opKey(op.operation.id))) localStorage.setItem(opKey(op.operation.id), JSON.stringify(op));
          localStorage.removeItem(key);
        }
        localStorage.removeItem(`${previous}snapshot`);
      }
    } catch { storageFailed(); }
  }
  refreshDisk();
  function derive() {
    projected = base ? queue.reduce((list, entry) => project(list, entry.operation), base) : null;
    return { list: projected ? toList(projected) : empty, ready: Boolean(projected), status, storageProblem, notice, pending: queue.length };
  }
  let view = derive();
  function publish() {
    view = derive();
    listeners.forEach(listener => listener());
  }
  function accept(snapshot: Snapshot) {
    if (snapshot.id !== listId) throw new Error('List response did not match the requested list');
    if (!base || snapshot.revision >= base.revision) base = snapshot;
    try {
      const saved = rawRead<Snapshot>(cacheKey);
      if (saved && saved.id === base.id && saved.revision > base.revision) base = saved;
      else if (!saved || saved.id !== base.id || saved.revision < base.revision) localStorage.setItem(cacheKey, JSON.stringify(base));
    } catch { storageFailed(); }
  }
  function ack(entry: Queued) {
    const id = entry.operation.id;
    volatile.delete(id);
    try { localStorage.removeItem(opKey(id)); }
    catch { storageFailed(); acknowledged.add(id); }
    queue = queue.filter(item => item.operation.id !== id);
  }
  function deny() {
    diag('list.snapshot', { outcome: 'denied' });
    base = projected = null;
    queue = [];
    remoteRevision = -1;
    checkRequested = false;
    const wasDenied = status === 'denied';
    status = 'denied';
    // Keep unsent actions isolated to this account, but never show its old
    // snapshot after the API explicitly says it is no longer a member.
    try { localStorage.removeItem(cacheKey); } catch { storageFailed(); }
    publish();
    if (!wasDenied) directory.changed();
  }
  let lastSnapshotRevision: number | undefined;
  const hasNewerRevision = () => remoteRevision > (base?.revision ?? -1);
  async function sync(check = false) {
    if (stopped) return;
    checkRequested ||= check;
    if (running) return;
    clearTimeout(retryTimer);
    if (!navigator.onLine) { if (status !== 'denied') status = 'offline'; publish(); return; }
    running = true;
    let failed = false;
    try {
      if (status !== 'denied') refreshDisk();
      if (queue.length && status !== 'denied') { status = 'syncing'; publish(); }
      while (base && queue.length) {
        const entry = queue[0];
        const meta = { operationId: entry.operation.id, action: entry.operation.kind, queueSize: queue.length };
        diag('list.write', { ...meta, outcome: 'started', attempt: failures + 1 });
        try {
          const result = await applyCloud(listId, entry.operation);
          if (stopped) return;
          accept(result.snapshot);
          diag('list.write', { ...meta, outcome: result.applied ? 'applied' : 'noop', revision: result.snapshot.revision });
          if (!result.applied && !['add', 'move_history'].includes(entry.operation.kind)) notice = 'conflict';
        } catch (err) {
          if (stopped) return;
          const code = (err as { code?: string } | null)?.code;
          diag('list.write', { ...meta, outcome: code === '42501' ? 'denied' : 'failed', errorCode: diagnosticCode(err) });
          if (code === '42501') { deny(); return; }
          if (code !== '22023' && code !== '22P02' && code !== '22P05') throw err;
          notice = 'rejected';
        }
        ack(entry);
        refreshDisk();
        publish();
      }
      // A write returns an authorized full snapshot already. Only read again
      // for bootstrap, an independent health check, or a newer server revision.
      if (!base || checkRequested || hasNewerRevision()) {
        const knownLists = checkRequested ? directory.known() : null;
        checkRequested = false;
        const target = remoteRevision;
        const known = base?.revision ?? null;
        const result = await readCloud(listId, known, knownLists, lifetime.signal);
        if (stopped) return;
        if (!result) { deny(); return; }
        if (result.directoryChanged) directory.changed();
        if ('snapshot' in result) accept(result.snapshot);
        else if (known === null || result.revision !== known) throw new Error('Unexpected list revision');
        if (!base || base.revision < target) throw new Error('Waiting for the latest list revision');
        if (base.revision !== lastSnapshotRevision || failures) {
          diag('list.snapshot', { outcome: 'ok', revision: base.revision, queueSize: queue.length });
          lastSnapshotRevision = base.revision;
        }
      }
      const signal = lifetime.signal;
      void flushDiagnostics(userId, (events, build) => uploadDiagnostics(userId, events, build, signal));
      refreshDisk();
      status = queue.length ? 'syncing' : 'synced';
      failures = 0;
      publish();
    } catch (error) {
      if (stopped) return;
      failed = true;
      checkRequested = true;
      diag('sync.retry', { outcome: 'retry', attempt: failures + 1, queueSize: queue.length, errorCode: diagnosticCode(error) });
      status = navigator.onLine ? 'error' : 'offline';
      publish();
      retryTimer = setTimeout(() => void sync(), Math.min(15000, 1200 * 2 ** Math.min(failures++, 4)));
    } finally {
      running = false;
      if (!stopped && !failed && status !== 'denied' && (queue.length || checkRequested || hasNewerRevision())) void sync();
    }
  }
  function storageChanged(event: StorageEvent) {
    if (stopped || (event.key !== null && !event.key.startsWith(prefix))) return;
    // Ignore other tabs' notifications once membership is explicitly denied.
    if (status === 'denied') return;
    refreshDisk();
    publish();
    if (event.key === null || (event.key === cacheKey && event.newValue === null)) void sync(true);
    else if (queue.length) void sync();
  }
  // A one-minute lightweight check preserves the old revocation window even
  // when Realtime cannot deliver a change to someone who lost membership.
  const onVisible = () => { if (document.visibilityState === 'visible') void sync(true); };
  const onConnection = () => { diag('sync.connection', { outcome: navigator.onLine ? 'online' : 'offline', queueSize: queue.length }); void sync(true); };
  return {
    getSnapshot: () => view,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    dismissNotice() { notice = null; publish(); },
    dispatch(action: Action) {
      if (stopped || !projected || status === 'denied') { diag('list.action', { outcome: 'skipped', action: action.kind }); return; }
      refreshDisk();
      const current = base ? queue.reduce((list, entry) => project(list, entry.operation), base) : null;
      const operation = current ? toOperation(current, action) : undefined;
      if (!operation) {
        diag('list.action', { outcome: 'noop', action: action.kind });
        if (action.kind !== 'add') notice = 'conflict';
        publish();
        return;
      }
      const entry = { seq: Math.max(Date.now(), (queue.at(-1)?.seq ?? 0) + 1), operation };
      let persisted = true;
      try { localStorage.setItem(opKey(operation.id), JSON.stringify(entry)); }
      catch { persisted = false; volatile.set(operation.id, entry); storageFailed(); }
      const restored = operation.kind === 'add' && operation.generation !== null;
      queue.push(entry);
      diag('list.action', { action: restored ? 'restore' : operation.kind, operationId: operation.id, outcome: persisted ? 'persistent' : 'memory', queueSize: queue.length });
      status = navigator.onLine ? 'syncing' : 'offline';
      publish();
      void sync();
    },
    start() {
      stopped = false;
      lifetime = new AbortController();
      const channel = client!.channel(`grocery-list-revisions:${listId}`)
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'grocery_lists', filter: `id=eq.${listId}` }, (payload) => {
          const value = payload.new.revision;
          const revision = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
          if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
            diag('sync.realtime', { outcome: 'ok' });
            void sync(true);
            return;
          }
          diag('sync.realtime', { outcome: 'ok', revision });
          remoteRevision = Math.max(remoteRevision, revision);
          if (hasNewerRevision()) void sync();
        })
        .subscribe(subscribeStatus => {
          if (subscribeStatus === 'SUBSCRIBED') { diag('sync.realtime', { outcome: 'online' }); void sync(true); }
          else if (subscribeStatus === 'CHANNEL_ERROR' || subscribeStatus === 'TIMED_OUT') diag('sync.realtime', { outcome: 'failed' });
          else if (subscribeStatus === 'CLOSED') diag('sync.realtime', { outcome: 'offline' });
        });
      window.addEventListener('online', onConnection);
      window.addEventListener('offline', onConnection);
      window.addEventListener('storage', storageChanged);
      document.addEventListener('visibilitychange', onVisible);
      const timer = setInterval(onVisible, 60_000);
      void sync(true);
      return () => {
        stopped = true;
        lifetime.abort();
        clearInterval(timer);
        clearTimeout(retryTimer);
        window.removeEventListener('online', onConnection);
        window.removeEventListener('offline', onConnection);
        window.removeEventListener('storage', storageChanged);
        document.removeEventListener('visibilitychange', onVisible);
        void client!.removeChannel(channel);
      };
    },
  };
}

export function useCloudList(userId: string, listId: string, legacy: boolean, directory: DirectorySync) {
  const [store] = useState(() => createStore(userId, listId, legacy, directory));
  useEffect(() => store.start(), [store]);
  const view = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return { ...view, dispatch: store.dispatch, dismissNotice: store.dismissNotice };
}
