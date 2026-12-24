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

export async function prepareShareSignup(code: string, email: string): Promise<boolean> {
  const result = await client!.rpc('grocery_prepare_share_signup', { p_code: code, p_email: email }).abortSignal(AbortSignal.timeout(10000));
  if (result.error) throw result.error;
  return result.data === true;
}

type ShareLink = { code: string; expiresAt: string; mayOnboard: boolean };
async function getShareLink(listId: string, create: boolean): Promise<ShareLink | null> {
  const {data, error} = await client!.rpc('grocery_direct_share_link', { p_list: listId, p_create: create }).abortSignal(AbortSignal.timeout(10000));
  if (error) throw error;
  if (!data && !create) return null;
  if (!uuid.test(data?.code ?? '') || !Number.isFinite(Date.parse(data?.expiresAt)) || typeof data?.mayOnboard !== 'boolean') throw Error('Invalid invitation');
  return data as ShareLink;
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
  const deletion = useRef<HTMLDialogElement>(null);
  const shareDialog = useRef<HTMLDialogElement>(null);
  const shareButton = useRef<HTMLButtonElement>(null);
  const deletePending = useRef(false);
  const [deleteError, setDeleteError] = useState(false);
  const [busy, setBusy] = useState(false);
  const inShareAction = useRef(false);
  const manual = useRef<HTMLInputElement>(null);
  const [share, setShare] = useState<{ result: 'error' | 'offline' | 'copied' | 'manual'; url?: string } | null>(null);
  useEffect(() => {
    if (!share) return;
    const dialog = shareDialog.current;
    if (dialog && !dialog.open) dialog.showModal();
    if (share.result === 'manual') { manual.current?.focus(); manual.current?.select(); }
  }, [share]);
  function endShare() { setShare(null); shareButton.current?.focus(); }
  async function copyLink() {
    if (busy || blocked || inShareAction.current || current.role !== 'owner') return;
    if (!navigator.onLine) { setShare({result:'offline'}); return; }
    inShareAction.current = true;
    setBusy(true);
    try {
      const pending = getShareLink(current.id,true);
      let copy: Promise<boolean> | undefined;
      // Some browsers require the clipboard call itself to stay inside the click.
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        const text = pending.then(value => {
          if (!value) throw Error('No invitation returned');
          return new Blob([linkFor(value.code)], {type:'text/plain'});
        });
        void text.catch(() => {});
        try { copy = navigator.clipboard.write([new ClipboardItem({'text/plain':text})]).then(() => true, () => false); }
        catch { /* Use the text or manual fallback. */ }
      }
      const value = await pending;
      if (!value) throw Error('No invitation returned');
      const url = linkFor(value.code);
      try {
        if (!(copy && await copy)) await navigator.clipboard.writeText(url);
        setShare({result:'copied'});
      } catch { setShare({result:'manual',url}); }
    } catch { setShare({result:'error'}); }
    finally { inShareAction.current = false; setBusy(false); }
  }
  async function deleteSelected() {
    if (busy || blocked || current.role !== 'owner' || deletePending.current || !deletion.current?.open) return;
    setDeleteError(false);
    if (!navigator.onLine) { setDeleteError(true); return; }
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
  const shareTitle = share ? {copied:t.inviteCopied,manual:t.inviteCopyManually,error:t.inviteCopyFailed,offline:t.listsOffline}[share.result] : '';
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
        <button type="button" className="quiet share-link-action" ref={shareButton} disabled={blocked || busy} onClick={() => void copyLink()}>{t.manageInvite}</button>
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
    {current.role === 'owner' && <dialog className="decision-dialog share-dialog" ref={shareDialog} aria-labelledby="share-dialog-title"
      aria-describedby={share?.result === 'copied' ? 'share-dialog-copy' : undefined} onClose={endShare}>
      <h2 id="share-dialog-title">{shareTitle}</h2>
      {share?.result === 'copied' && <p id="share-dialog-copy">{t.shareValidity}</p>}
      {share?.result === 'manual' && <div className="share-manual"><label className="sr-only" htmlFor="list-invite-url">{t.inviteLink}</label>
        <input ref={manual} id="list-invite-url" dir="ltr" readOnly value={share.url} onFocus={event => event.currentTarget.select()}/></div>}
      <div className="decision-actions">
        <button type="button" autoFocus className="primary" onClick={() => shareDialog.current?.close()}>{t.close}</button>
      </div>
    </dialog>}
  </section>;
}
