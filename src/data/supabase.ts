import { createClient } from '@supabase/supabase-js';
import type { Operation, Snapshot } from './list';
import { unitOf } from '../model';

const url = import.meta.env.VITE_SUPABASE_URL?.trim();
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();
export const cloudMode = import.meta.env.MODE === 'staging';
export const client = cloudMode && url && key ? createClient(url, key, {
  auth: { flowType: 'pkce', detectSessionInUrl: false },
}) : null;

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
