import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useLocale } from '../i18n/locale';
import { client } from './supabase';

export type ListSummary = { id: string; name: string; legacy: boolean; role: 'owner' | 'editor' };
const preferencesKey = (userId: string) => `supreme:lists:v1:${userId}`;
const selectionKey = (userId: string) => `${preferencesKey(userId)}:selected`;
const inviteKey = 'supreme:invite:v1';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function readRememberedLists(userId: string): ListSummary[] | null {
  try {
    const saved = JSON.parse(localStorage.getItem(preferencesKey(userId)) ?? 'null') as ListSummary[] | null;
    return Array.isArray(saved) && saved.every(list => typeof list?.id === 'string' && typeof list?.name === 'string') ? saved : null;
  } catch { return null; }
}
export function rememberLists(userId: string, lists: ListSummary[]) {
  try { localStorage.setItem(preferencesKey(userId), JSON.stringify(lists)); } catch { /* Optional offline directory. */ }
}
export function readSelectedList(userId: string) {
  try { return localStorage.getItem(selectionKey(userId)); } catch { return null; }
}
export function rememberSelectedList(userId: string, id: string | null) {
  try { if (id) localStorage.setItem(selectionKey(userId), id); else localStorage.removeItem(selectionKey(userId)); } catch { /* Optional preference. */ }
}
export function clearListDirectory(userId: string) {
  try { localStorage.removeItem(preferencesKey(userId)); localStorage.removeItem(selectionKey(userId)); } catch { /* Optional cache. */ }
}
export function captureInvitation(): string | null {
  const url = new URL(window.location.href);
  const hash = new URLSearchParams(url.hash.slice(1));
  if (hash.has('invite')) {
    const token = hash.get('invite') ?? '';
    hash.delete('invite');
    url.hash = hash.toString();
    history.replaceState(history.state, '', url.toString());
    if (uuid.test(token)) {
      try { sessionStorage.setItem(inviteKey, token); } catch { /* The current screen can still offer it. */ }
      return token;
    }
  }
  try { const saved = sessionStorage.getItem(inviteKey); return saved && uuid.test(saved) ? saved : null; }
  catch { return null; }
}
export function forgetInvitation() {
  try { sessionStorage.removeItem(inviteKey); } catch { /* Already unavailable. */ }
}
function baseURL() { return new URL('./', `${window.location.origin}${window.location.pathname}`); }
function linkFor(code: string) { const url = baseURL(); url.hash = new URLSearchParams({ invite: code }).toString(); return url.href; }

export async function listDirectory(): Promise<ListSummary[]> {
  const { data, error } = await client!.rpc('grocery_list_directory').abortSignal(AbortSignal.timeout(8000));
  if (error || !Array.isArray(data)) throw error ?? new Error('No list directory');
  return data as ListSummary[];
}
export async function canCreateList(): Promise<boolean> {
  const { data, error } = await client!.rpc('grocery_can_create_list').abortSignal(AbortSignal.timeout(8000));
  if (error) throw error;
  return data === true;
}

export async function joinList(code: string): Promise<string> {
  const result = await client!.rpc('grocery_accept_invite', { p_code: code }).abortSignal(AbortSignal.timeout(10000));
  if (result.error || typeof result.data !== 'string') throw result.error ?? new Error('Invitation not available');
  return result.data;
}

export function CreateListScreen({ onCreated, onBack }: { onCreated: (list: ListSummary) => void; onBack: () => void }) {
  const { messages: t } = useLocale();
  const field = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'offline' | 'error' | null>(null);
  useEffect(() => { if (window.matchMedia('(pointer: fine)').matches) field.current?.focus(); }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim() || busy) return;
    if (!navigator.onLine) { setError('offline'); return; }
    setBusy(true); setError(null);
    try {
      const result = await client!.rpc('grocery_create_list', { p_name: name }).abortSignal(AbortSignal.timeout(10000));
      if (result.error || typeof result.data !== 'string') throw result.error ?? new Error('Missing list identifier');
      onCreated({ id: result.data, name: name.trim(), role: 'owner', legacy: false });
    } catch { setError('error'); }
    finally { setBusy(false); }
  }
  return <>
    <p>{t.createListHint}</p>
    <form className="new-list-form" onSubmit={submit}>
      <label htmlFor="new-list-name">{t.listName}</label>
      <input ref={field} id="new-list-name" required maxLength={60} dir="auto" autoComplete="off" value={name} disabled={busy} onChange={event => setName(event.target.value)}/>
      <div className="new-list-actions">
        <button type="submit" className="primary" disabled={!name.trim() || busy}>{t.createListSubmit}</button>
        <button type="button" className="quiet" disabled={busy} onClick={onBack}>{t.backToLists}</button>
      </div>
    </form>
    {error && <p role="alert" className="signin-error">{error === 'offline' ? t.listsOffline : t.listsCannotUpdate}</p>}
  </>;
}

export function ListsPanel({ lists, current, blocked, onSelect, onOpenCreate, onDeleted, onDeleteUncertain }: {
  lists: ListSummary[]; current: ListSummary; blocked: boolean; onSelect: (id: string) => void;
  onOpenCreate: () => void; onDeleted: (id: string) => void; onDeleteUncertain: () => void;
}) {
  const { messages: t } = useLocale();
  const [shareOpen, setShareOpen] = useState(false);
  const deletion = useRef<HTMLDialogElement>(null);
  const deletePending = useRef(false);
  const [deleteError, setDeleteError] = useState(false);
  const [address, setAddress] = useState('');
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<'error' | 'offline' | 'copied' | 'revoked' | null>(null);
  function toggleShare() {
    setShareOpen(wasOpen => !wasOpen);
    setStatus(null);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || blocked) return;
    if (!navigator.onLine) { setStatus('offline'); return; }
    setBusy(true); setStatus(null);
    try {
      const result = await client!.rpc('grocery_create_invite', { p_list: current.id, p_email: address }).abortSignal(AbortSignal.timeout(10000));
      if (result.error || typeof result.data !== 'string') throw result.error ?? new Error('Missing result');
      setCode(result.data);
    } catch { setStatus('error'); }
    finally { setBusy(false); }
  }
  async function revoke() {
    if (!code || busy) return;
    if (!navigator.onLine) { setStatus('offline'); return; }
    setBusy(true); setStatus(null);
    try {
      const result = await client!.rpc('grocery_revoke_invite', { p_list: current.id, p_code: code }).abortSignal(AbortSignal.timeout(10000));
      if (result.error || result.data !== true) throw result.error ?? new Error('Invitation already unavailable');
      setCode(null); setStatus('revoked');
    } catch { setStatus('error'); }
    finally { setBusy(false); }
  }
  async function deleteSelected() {
    if (busy || blocked || current.role !== 'owner' || deletePending.current || !deletion.current?.open) return;
    setDeleteError(false);
    if (!navigator.onLine) { setStatus('offline'); setDeleteError(true); return; }
    deletePending.current = true;
    setBusy(true);
    try {
      const result = await client!.rpc('grocery_delete_list', { p_list: current.id }).abortSignal(AbortSignal.timeout(10000));
      if (result.error || result.data !== true) throw result.error ?? new Error('List was not deleted');
      deletion.current?.close();
      onDeleted(current.id);
    } catch { setDeleteError(true); onDeleteUncertain(); }
    finally { deletePending.current = false; setBusy(false); }
  }
  const invitation = code ? linkFor(code) : '';
  return <section className="list-controls" aria-label={t.listPicker}>
    <div className="list-control-row">
      <label>
        <span className="sr-only">{t.selectList}</span>
        <select aria-label={t.selectList} value={current.id} disabled={blocked || busy} onChange={event => onSelect(event.target.value)}>
          {lists.map(list => <option key={list.id} value={list.id}>{list.legacy ? t.shoppingList : list.name}</option>)}
        </select>
      </label>
      <button type="button" className="quiet new-list-link" disabled={blocked || busy} onClick={onOpenCreate}>{t.createList}</button>
      {current.role === 'owner' && <>
        <button type="button" className="quiet" aria-expanded={shareOpen} disabled={blocked || busy} onClick={toggleShare}>{t.manageInvite}</button>
        <button type="button" className="quiet list-delete" disabled={blocked || busy} onClick={() => {
          setDeleteError(false); deletion.current?.showModal();
        }}>{t.deleteList}</button>
        <dialog className="decision-dialog" ref={deletion} aria-labelledby="delete-list-title" aria-describedby="delete-list-copy"
          onCancel={event => { if (deletePending.current) event.preventDefault(); }}>
          <h2 id="delete-list-title">{t.deleteListQuestion}</h2>
          <p id="delete-list-copy">{t.deleteListWarning(<bdi dir="auto">{current.legacy ? t.shoppingList : current.name}</bdi>)}</p>
          {deleteError && <p className="signin-error" role="alert">{t.deleteListFailed}</p>}
          <div className="decision-actions">
            <button type="button" autoFocus className="quiet" disabled={busy} onClick={() => deletion.current?.close()}>{t.cancel}</button>
            <button type="button" className="primary danger" disabled={busy || blocked} onClick={() => void deleteSelected()}>{t.deleteList}</button>
          </div>
        </dialog>
      </>}
    </div>
    {blocked && lists.length > 1 && <p className="list-control-note">{t.invitePendingSync}</p>}
    {shareOpen && <>
      <form className="list-control-form" onSubmit={submit}>
        <label htmlFor="list-invite-address">{t.inviteAddress}</label>
        <input id="list-invite-address" required type="email" maxLength={254} dir="ltr" spellCheck={false}
          value={address} onChange={event => { setAddress(event.target.value); setCode(null); setStatus(null); }}/>
        <button type="submit" className="primary" disabled={busy || blocked}>{t.createInvite}</button>
      </form>
      {code && <div className="list-invite-link">
        <label htmlFor="list-invite-url">{t.inviteLink}</label><input id="list-invite-url" dir="ltr" readOnly value={invitation} onFocus={event => event.currentTarget.select()}/>
        <p>{t.inviteHelp}</p>
        <div className="list-control-row">
          <button type="button" className="quiet" onClick={async () => {
            try { await navigator.clipboard.writeText(invitation); setStatus('copied'); }
            catch { const field = document.querySelector<HTMLInputElement>('#list-invite-url'); field?.focus(); field?.select(); }
          }}>{t.copyInvite}</button>
          <button type="button" className="quiet" disabled={busy} onClick={() => void revoke()}>{t.revokeInvite}</button>
        </div>
      </div>}
    </>}
    {status && <p role="status" className="list-control-note">{{ error: t.listsCannotUpdate, offline: t.listsOffline, copied: t.inviteCopied, revoked: t.inviteRevoked }[status]}</p>}
  </section>;
}
