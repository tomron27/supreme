import { useEffect, useRef, useState } from 'react';
import { categoryKey, isDepartment } from '../categoryDictionary';
import type { Department, Override } from '../categoryDictionary';
import { client } from './supabase';

const demoKey = 'supreme:category-choices:demo:v1';
const accountKey = (id: string) => `supreme:category-choices:account:v1:${encodeURIComponent(id)}`;
const invalidations = new Map<string, number>();
const epoch = (id: string) => invalidations.get(id) ?? 0;
export function clearCategoryCache(userId: string) {
  // A read or save already in flight must not put the signed-out cache back.
  invalidations.set(userId, epoch(userId) + 1);
  try { localStorage.removeItem(accountKey(userId)); } catch { /* Optional cache. */ }
}

function cleanRows(value: unknown): Map<string,Override> {
  const entries = new Map<string,Override>();
  if (Array.isArray(value)) for (const row of value) {
    if (typeof row?.name === 'string' && typeof row.key === 'string' && typeof row.category === 'string' && isDepartment(row.category) && row.key === categoryKey(row.name)) {
      entries.set(row.key,{name:row.name,key:row.key,category:row.category});
    }
  }
  return entries;
}
function load(key: string) {
  try { return cleanRows(JSON.parse(localStorage.getItem(key) ?? '[]')); }
  catch { return new Map<string,Override>(); }
}
function persist(key: string, entries: Map<string,Override>) {
  localStorage.setItem(key,JSON.stringify([...entries.values()]));
}
function remember(userId: string, entries: Map<string,Override>) {
  try { persist(accountKey(userId), entries); } catch { /* The cloud copy was already saved. */ }
}

type Status = 'loading' | 'ready' | 'offline' | 'failed';
export function useCategories(userId?: string) {
  // Workspace is keyed by user ID. Category state cannot survive a user switch.
  const [entries,setEntries] = useState(() => load(userId ? accountKey(userId) : demoKey));
  const [status,setStatus] = useState<Status>(userId ? (navigator.onLine ? 'loading' : 'offline') : 'ready');
  const [busy,setBusy] = useState(false);
  const [attempt,retry] = useState(0);
  const saving = useRef(false);
  const sessionEpoch = useRef(userId ? epoch(userId) : 0);
  useEffect(() => {
    if (!userId) return;
    let mounted = true;
    let request: AbortController | undefined;
    const active = () => mounted && epoch(userId) === sessionEpoch.current;
    const refresh = () => {
      if (!active()) return;
      request?.abort();
      if (!navigator.onLine) { setStatus('offline'); return; }
      const controller = new AbortController();
      request = controller;
      setStatus('loading');
      void (async () => {
        try {
          const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]);
          const {data,error} = await client!.rpc('grocery_my_categories').abortSignal(signal);
          if (error) throw error;
          if (active() && !controller.signal.aborted) {
            const next = cleanRows(data);
            remember(userId,next);
            setEntries(next);
            setStatus('ready');
          }
        } catch { if (active() && !controller.signal.aborted) setStatus(navigator.onLine ? 'failed' : 'offline'); }
      })();
    };
    refresh();
    window.addEventListener('online', refresh);
    window.addEventListener('offline', refresh);
    return () => {
      mounted = false;
      request?.abort();
      window.removeEventListener('online', refresh);
      window.removeEventListener('offline', refresh);
    };
  },[userId,attempt]);

  async function save(raw: string,category: Department | null) {
    const name = raw.replace(/[\p{Cc}\p{Cf}]/gu,' ').trim().normalize('NFC');
    const key = categoryKey(name);
    if (!key || [...key].length > 80 || [...name].length > 80 || saving.current || status !== 'ready' ||
        (userId && (!navigator.onLine || epoch(userId) !== sessionEpoch.current))) return false;
    saving.current = true; setBusy(true);
    const next = new Map(entries);
    if (category) next.set(key,{key,name,category}); else next.delete(key);
    try {
      if (userId) {
        const {error} = await client!.rpc('grocery_set_my_category',{p_key:key,p_name:name,p_category:category}).abortSignal(AbortSignal.timeout(8000));
        if (error || epoch(userId) !== sessionEpoch.current) return false;
        remember(userId,next);
      } else persist(demoKey,next);
      setEntries(next); return true;
    } catch { return false; }
    finally { saving.current = false; setBusy(false); }
  }
  return {entries,status,busy,save,reload:() => retry(value => value + 1)};
}
