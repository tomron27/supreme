import { createClient } from '@supabase/supabase-js';
import type { Operation, Snapshot } from './list';
import { unitOf } from '../model';
import { diag, diagnosticCode } from './diagnostics';

const url = import.meta.env.VITE_SUPABASE_URL?.trim();
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();
export const cloudMode = import.meta.env.MODE === 'staging';
export const apiEnabled = import.meta.env.VITE_SUPREME_AGENT_API === 'enabled';
export const googleEnabled = import.meta.env.VITE_SUPREME_GOOGLE_AUTH === 'enabled';
export const client = cloudMode && url && key ? createClient(url, key, {
  auth: { flowType: 'pkce', detectSessionInUrl: false },
}) : null;

const googleAttemptKey = 'supreme:google-attempt:v1';
export function rememberGoogleAttempt(active: boolean) {
  try {
    if (active) sessionStorage.setItem(googleAttemptKey, String(Date.now()));
    else sessionStorage.removeItem(googleAttemptKey);
  } catch { /* Sign-in can proceed without storing the UI hint. */ }
}
function consumeGoogleAttempt() {
  try {
    const ago = Date.now() - Number(sessionStorage.getItem(googleAttemptKey));
    sessionStorage.removeItem(googleAttemptKey);
    return ago >= 0 && ago < 15 * 60 * 1000;
  } catch { return false; }
}
export type SignInCallback = 'ok' | 'email_error' | 'google_error' | 'invitation_needed';
let emailCallback: Promise<SignInCallback> | undefined;
export function finishEmailLink() {
  return emailCallback ??= (async (): Promise<SignInCallback> => {
    const at = new URL(window.location.href);
    const hash = new URLSearchParams(at.hash.slice(1));
    const code = at.searchParams.get('code');
    const error = ['error', 'error_code', 'error_description'].some(name => at.searchParams.has(name) || hash.has(name));
    if (!code && !error) return 'ok';
    const google = consumeGoogleAttempt();
    const description = at.searchParams.get('error_description') ?? hash.get('error_description') ?? '';
    // Only affect the message shown; signup still depends on the server hook.
    const inviteRequired = error && description.replace(/\s+/gu, ' ').trim() === 'This app requires an invitation and an available account slot.';
    const failure = google ? (inviteRequired ? 'invitation_needed' : 'google_error') : 'email_error';
    const flowId = at.searchParams.get('sb_flow_id');
    for (const name of ['code', 'sb_flow_id', 'error', 'error_code', 'error_description']) at.searchParams.delete(name);
    if (['error', 'error_code', 'error_description'].some(name => hash.has(name))) at.hash = '';
    try { window.history.replaceState(window.history.state, '', at.toString()); }
    catch { /* URL cleanup must not block sign-in. Callback codes are single-use. */ }
    diag('auth.link_callback', { outcome: 'started' });
    if (!code || error) { diag('auth.link_callback', { outcome: 'failed' }); return failure; }
    try {
      const { data, error: exchangeError } = await client!.auth.exchangeCodeForSession(code, flowId ? { flowId } : undefined);
      const ok = !exchangeError && Boolean(data.session);
      diag('auth.link_callback', { outcome: ok ? 'ok' : 'failed', errorCode: exchangeError ? diagnosticCode(exchangeError) : undefined }, ok ? data.session?.user.id : undefined);
      return ok ? 'ok' : failure;
    } catch (err) { diag('auth.link_callback', { outcome: 'failed', errorCode: diagnosticCode(err) }); return failure; }
  })();
}

export async function uploadDiagnostics(userId: string, events: unknown[], build: string, signal: AbortSignal) {
  const { data, error } = await client!.auth.getSession();
  if (error || data.session?.user.id !== userId || signal.aborted) return false;
  // Capture the token from this checked session. A later sign-in cannot swap it
  // for a different shopper's token between the check and the request.
  const response = await fetch(new URL('/rest/v1/rpc/supreme_record_diagnostics', url), {
    method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    headers: { apikey: key!, Authorization: `Bearer ${data.session.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_events: events, p_build: build }),
  });
  return response.ok;
}

export async function readCloud(listId: string, knownRevision: number | null, knownLists: string[] | null, signal: AbortSignal): Promise<(({ snapshot: Snapshot } | { revision: number }) & { directoryChanged?: true }) | null> {
  const result = await client!.rpc('grocery_sync_for', { p_list: listId, p_known_revision: knownRevision, p_known_lists: knownLists })
    .abortSignal(AbortSignal.any([signal, AbortSignal.timeout(12000)]));
  if (result.error) throw result.error;
  return result.data;
}

export async function applyCloud(listId: string, operation: Operation): Promise<{ applied: boolean; snapshot: Snapshot }> {
  if (operation.patch && (operation.kind === 'edit' || operation.kind === 'edit_history')) {
    const result = await client!.rpc('grocery_patch_item_for', {
      p_list: listId, p_operation_id: operation.id, p_kind: operation.kind, p_name: operation.name,
      p_generation: operation.generation, p_patch: operation.patch,
      p_bought_generation: operation.replaceBoughtGeneration ?? null,
    }).abortSignal(AbortSignal.timeout(12000));
    if (result.error) throw result.error;
    return result.data;
  }
  if (operation.kind === 'move_slots') {
    const result = await client!.rpc('grocery_move_slots_for', {
      p_list: listId, p_operation_id: operation.id, p_name: operation.name,
      p_before: operation.before ?? null, p_cohort: operation.cohort,
    }).abortSignal(AbortSignal.timeout(12000));
    if (result.error) throw result.error;
    return result.data;
  }
  if (operation.kind === 'move_history') {
    const result = await client!.rpc('grocery_move_bought_for', {
      p_list: listId, p_operation_id: operation.id, p_name: operation.name, p_generation: operation.generation,
      p_before: operation.before ?? null, p_before_generation: operation.beforeGeneration ?? null,
    }).abortSignal(AbortSignal.timeout(12000));
    if (result.error) throw result.error;
    return result.data;
  }
  const result = await client!.rpc(operation.replaceBoughtGeneration ? 'grocery_replace_bought_for' : 'grocery_apply_for', {
    p_list: listId,
    p_operation_id: operation.id, p_kind: operation.kind, p_name: operation.name,
    p_generation: operation.generation, p_quantity: operation.details?.quantity ?? null,
    p_note: operation.details?.note ?? null, p_new_name: operation.newName ?? null,
    p_unit: operation.details ? unitOf(operation.details) : 'each',
    ...(operation.replaceBoughtGeneration ? { p_bought_generation: operation.replaceBoughtGeneration } : {
      p_before: operation.before ?? null, p_before_generation: operation.beforeGeneration ?? null,
    }),
  }).abortSignal(AbortSignal.timeout(12000));
  if (result.error) throw result.error;
  return result.data;
}
