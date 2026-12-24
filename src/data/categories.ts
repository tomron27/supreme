import { useEffect, useRef, useState } from 'react';
import { categoryKey, isDepartment } from '../categoryDictionary';
import type { Department, Override } from '../categoryDictionary';
import { client } from './supabase';

const demoKey = 'supreme:category-choices:demo:v1';
function cleanRows(value: unknown): Map<string,Override> {
  const entries = new Map<string,Override>();
  if (Array.isArray(value)) for (const row of value) {
    if (typeof row?.name === 'string' && typeof row.key === 'string' && typeof row.category === 'string' && isDepartment(row.category) && row.key === categoryKey(row.name)) {
      entries.set(row.key,{name:row.name,key:row.key,category:row.category});
    }
  }
  return entries;
}
const loadDemo = () => {
  try { return cleanRows(JSON.parse(localStorage.getItem(demoKey) ?? '[]')); }
  catch { return new Map<string,Override>(); }
};

export function useCategories(signedIn = false) {
  const [entries,setEntries] = useState(() => signedIn ? new Map<string,Override>() : loadDemo());
  const [status,setStatus] = useState<'loading' | 'ready' | 'failed'>(signedIn ? 'loading' : 'ready');
  const [busy,setBusy] = useState(false);
  const [attempt,retry] = useState(0);
  const saving = useRef(false);
  useEffect(() => {
    if (!signedIn) return;
    let mounted = true;
    setStatus('loading');
    void (async () => {
      try {
        const {data,error} = await client!.rpc('grocery_my_categories').abortSignal(AbortSignal.timeout(8000));
        if (error) throw error;
        if (mounted) { setEntries(cleanRows(data));setStatus('ready'); }
      } catch { if (mounted) setStatus('failed'); }
    })();
    return () => { mounted = false; };
  },[signedIn,attempt]);

  async function save(raw: string,category: Department | null) {
    const name = raw.replace(/[\p{Cc}\p{Cf}]/gu,' ').trim().normalize('NFC');
    const key = categoryKey(name);
    if (!key || [...key].length > 80 || [...name].length > 80 || saving.current || status !== 'ready') return false;
    saving.current = true; setBusy(true);
    const next = new Map(entries);
    if (category) next.set(key,{key,name,category}); else next.delete(key);
    try {
      if (signedIn) {
        const {error} = await client!.rpc('grocery_set_my_category',{p_key:key,p_name:name,p_category:category}).abortSignal(AbortSignal.timeout(8000));
        if (error) throw error;
      } else localStorage.setItem(demoKey,JSON.stringify([...next.values()]));
      setEntries(next); return true;
    } catch { return false; }
    finally { saving.current = false; setBusy(false); }
  }
  return {entries,status,busy,save,reload:() => retry(value => value + 1)};
}
