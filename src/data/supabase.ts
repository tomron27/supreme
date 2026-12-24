import { createClient } from '@supabase/supabase-js';
import type { Operation, Snapshot } from './list';
import { unitOf } from '../model';

const url = import.meta.env.VITE_SUPABASE_URL?.trim();
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();
export const cloudMode = import.meta.env.MODE === 'staging';
export const client = cloudMode && url && key ? createClient(url, key, {
  auth: { flowType: 'pkce', detectSessionInUrl: false },
}) : null;

let emailCallback: Promise<boolean> | undefined;
export function finishEmailLink() {
  return emailCallback ??= (async () => {
    const at = new URL(window.location.href);
    const hash = new URLSearchParams(at.hash.slice(1));
    const code = at.searchParams.get('code');
    const error = ['error', 'error_code', 'error_description'].some(name => at.searchParams.has(name) || hash.has(name));
    if (!code && !error) return true;
    const flowId = at.searchParams.get('sb_flow_id');
    for (const name of ['code', 'sb_flow_id', 'error', 'error_code', 'error_description']) at.searchParams.delete(name);
    if (['error', 'error_code', 'error_description'].some(name => hash.has(name))) at.hash = '';
    window.history.replaceState(window.history.state, '', at.toString());
    if (!code || error) return false;
    try {
      const { data, error: exchangeError } = await client!.auth.exchangeCodeForSession(code, flowId ? { flowId } : undefined);
      return !exchangeError && Boolean(data.session);
    } catch { return false; }
  })();
}

export async function readCloud(): Promise<Snapshot | null> {
  const result = await client!.rpc('grocery_snapshot').abortSignal(AbortSignal.timeout(12000));
  if (result.error) throw result.error;
  return result.data;
}

export async function applyCloud(operation: Operation): Promise<{ applied: boolean; snapshot: Snapshot }> {
  const result = await client!.rpc('grocery_apply', {
    p_operation_id: operation.id, p_kind: operation.kind, p_name: operation.name,
    p_generation: operation.generation, p_quantity: operation.details?.quantity ?? null,
    p_note: operation.details?.note ?? null, p_new_name: operation.newName ?? null,
    p_unit: operation.details ? unitOf(operation.details) : 'each',
  }).abortSignal(AbortSignal.timeout(12000));
  if (result.error) throw result.error;
  return result.data;
}
