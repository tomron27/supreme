import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Action, Operation, Snapshot } from './list';
import { project, toList, toOperation } from './list';
import { applyCloud, client, readCloud } from './supabase';

export type SyncStatus = 'loading' | 'synced' | 'syncing' | 'offline' | 'error' | 'denied';
export type Notice = 'conflict' | 'rejected';
type Queued = { seq: number; operation: Operation };
const empty = { active: [], history: [] };
const namespace = (userId: string) => `supreme:shared:v1:${userId}:`;
const rawRead = <T>(key: string) => JSON.parse(localStorage.getItem(key) ?? 'null') as T | null;
function keys(prefix: string) {
  return Object.keys(localStorage).filter(key => key.startsWith(prefix));
}
export function clearCloudCache(userId: string) {
  for (const key of keys(namespace(userId))) localStorage.removeItem(key);
}

function createStore(userId: string) {
  const prefix = namespace(userId);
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
  let rerun = false;
  let stopped = false;
  let failures = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  function readDisk() {
    const saved = rawRead<Snapshot>(cacheKey);
    if (saved && (!base || (saved.id === base.id && saved.revision > base.revision))) base = saved;
    const merged = new Map(volatile);
    for (const key of keys(queuePrefix)) {
      const entry = rawRead<Queued>(key);
      if (entry) merged.set(entry.operation.id, entry);
    }
    queue = [...merged.values()].filter(entry => !acknowledged.has(entry.operation.id))
      .sort((a, b) => a.seq - b.seq || a.operation.id.localeCompare(b.operation.id));
  }
  function refreshDisk() {
    try { readDisk(); } catch { storageProblem = true; }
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
    if (!base || snapshot.id !== base.id || snapshot.revision >= base.revision) base = snapshot;
    try {
      const saved = rawRead<Snapshot>(cacheKey);
      if (saved && saved.id === base.id && saved.revision > base.revision) base = saved;
      else if (!saved || saved.id !== base.id || saved.revision < base.revision) localStorage.setItem(cacheKey, JSON.stringify(base));
    } catch { storageProblem = true; }
  }
  function ack(entry: Queued) {
    const id = entry.operation.id;
    volatile.delete(id);
    try { localStorage.removeItem(opKey(id)); }
    catch { storageProblem = true; acknowledged.add(id); }
    queue = queue.filter(item => item.operation.id !== id);
  }
  function deny() {
    base = projected = null;
    queue = [];
    status = 'denied';
    // Keep unsent actions isolated to this account, but never show its old
    // snapshot after the API explicitly says it is no longer a member.
    try { localStorage.removeItem(cacheKey); } catch { storageProblem = true; }
    publish();
  }
  async function sync() {
    if (stopped) return;
    if (running) { rerun = true; return; }
    clearTimeout(retryTimer);
    if (!navigator.onLine) { if (status !== 'denied') status = 'offline'; publish(); return; }
    running = true;
    try {
      if (status !== 'denied') refreshDisk();
      if (queue.length && status !== 'denied') { status = 'syncing'; publish(); }
      while (base && queue.length) {
        const entry = queue[0];
        try {
          const result = await applyCloud(entry.operation);
          if (stopped) return;
          accept(result.snapshot);
          if (!result.applied && entry.operation.kind !== 'add') notice = 'conflict';
        } catch (err) {
          if (stopped) return;
          const code = (err as { code?: string }).code;
          if (code === '42501') { deny(); return; }
          if (code !== '22023' && code !== '22P02' && code !== '22P05') throw err;
          notice = 'rejected';
        }
        ack(entry);
        refreshDisk();
        publish();
      }
      const snapshot = await readCloud();
      if (stopped) return;
      if (!snapshot) { deny(); return; }
      accept(snapshot);
      refreshDisk();
      status = queue.length ? 'syncing' : 'synced';
      failures = 0;
      publish();
      if (queue.length) rerun = true;
    } catch {
      if (stopped) return;
      status = navigator.onLine ? 'error' : 'offline';
      publish();
      retryTimer = setTimeout(() => void sync(), Math.min(15000, 1200 * 2 ** Math.min(failures++, 4)));
      rerun = false;
    } finally {
      running = false;
      if (rerun) { rerun = false; void sync(); }
    }
  }
  function storageChanged(event: StorageEvent) {
    if (stopped || (event.key !== null && !event.key.startsWith(prefix))) return;
    // Ignore other tabs' notifications once membership is explicitly denied.
    if (status === 'denied') return;
    refreshDisk();
    publish();
    void sync();
  }
  const onVisible = () => { if (document.visibilityState === 'visible') void sync(); };
  const onConnection = () => { void sync(); };
  return {
    getSnapshot: () => view,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    dismissNotice() { notice = null; publish(); },
    dispatch(action: Action) {
      if (stopped || !projected || status === 'denied') return;
      refreshDisk();
      const current = base ? queue.reduce((list, entry) => project(list, entry.operation), base) : null;
      const operation = current ? toOperation(current, action) : undefined;
      if (!operation) {
        if (action.kind !== 'add') notice = 'conflict';
        publish();
        return;
      }
      const entry = { seq: Math.max(Date.now(), (queue.at(-1)?.seq ?? 0) + 1), operation };
      try { localStorage.setItem(opKey(operation.id), JSON.stringify(entry)); }
      catch { volatile.set(operation.id, entry); storageProblem = true; }
      queue.push(entry);
      status = navigator.onLine ? 'syncing' : 'offline';
      publish();
      void sync();
    },
    start() {
      stopped = false;
      const channel = client!.channel('grocery-list-revisions')
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'grocery_lists' }, () => void sync())
        .subscribe(subscribeStatus => { if (subscribeStatus === 'SUBSCRIBED') void sync(); });
      window.addEventListener('online', onConnection);
      window.addEventListener('offline', onConnection);
      window.addEventListener('storage', storageChanged);
      document.addEventListener('visibilitychange', onVisible);
      const timer = setInterval(onVisible, 60000);
      void sync();
      return () => {
        stopped = true;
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

export function useCloudList(userId: string) {
  const [store] = useState(() => createStore(userId));
  useEffect(() => store.start(), [store]);
  const view = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return { ...view, dispatch: store.dispatch, dismissNotice: store.dismissNotice };
}
