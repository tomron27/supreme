import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { Icon } from '../art';
import { PopupHeader } from '../PopupHeader';
import { ListMenu } from '../ListMenu';
import { useLocale } from '../i18n/locale';
import { apiEnabled, client } from './supabase';
import { ShareAccessControls } from './ShareAccessControls';
import { canManageList, canShareList, isListRole } from './roles';
import type { ListRole } from './roles';

export type ListSummary = { id: string; name: string; legacy: boolean; role: ListRole };
type ShareRole = Exclude<ListRole, 'owner'>;
export const displayListName = (list: ListSummary, fallback: string) => list.legacy && list.name === 'Shopping list' ? fallback : list.name;
const preferencesKey = (userId: string) => `supreme:lists:v1:${userId}`;
const selectionKey = (userId: string) => `${preferencesKey(userId)}:selected`;
const inviteKey = 'supreme:invite:v1';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function readRememberedLists(userId: string): ListSummary[] | null {
  try {
    const saved = JSON.parse(localStorage.getItem(preferencesKey(userId)) ?? 'null') as ListSummary[] | null;
    return Array.isArray(saved) && saved.every(list => typeof list?.id === 'string' && typeof list?.name === 'string' && isListRole(list.role)) ? saved : null;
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
export type Invitation = { code: string; appOnly: boolean };
export function captureInvitation(): Invitation | null {
  const url = new URL(window.location.href);
  const hash = new URLSearchParams(url.hash.slice(1));
  const appOnly = hash.has('appInvite');
  if (appOnly || hash.has('invite')) {
    const code = hash.get(appOnly ? 'appInvite' : 'invite') ?? '';
    const invitation = uuid.test(code) ? { code, appOnly } : null;
    let saved = false;
    try {
      if (invitation) { sessionStorage.setItem(inviteKey, appOnly ? `app:${code}` : code); saved = true; }
      else sessionStorage.removeItem(inviteKey);
    } catch { /* Leave a valid link in the address bar if it cannot be saved. */ }
    if (!invitation || saved) {
      hash.delete('invite'); hash.delete('appInvite');
      url.hash = hash.toString();
      try { history.replaceState(history.state, '', url.toString()); }
      catch { /* Some browsers disallow URL cleanup. The invitation still works. */ }
    }
    return invitation;
  }
  try {
    const saved = sessionStorage.getItem(inviteKey) ?? '';
    const appOnly = saved.startsWith('app:');
    const code = appOnly ? saved.slice(4) : saved;
    return uuid.test(code) ? { code, appOnly } : null;
  } catch { return null; }
}
export function forgetInvitation() {
  try { sessionStorage.removeItem(inviteKey); } catch { /* Already unavailable. */ }
}
function baseURL() { return new URL('./', `${window.location.origin}${window.location.pathname}`); }
function linkFor(code: string, appOnly = false) { const url = baseURL(); url.hash = new URLSearchParams({ [appOnly ? 'appInvite' : 'invite']: code }).toString(); return url.href; }

export async function listDirectory(): Promise<ListSummary[]> {
  const { data, error } = await client!.rpc('grocery_list_directory').abortSignal(AbortSignal.timeout(8000));
  if (error || !Array.isArray(data) || !data.every(list => typeof list?.id === 'string' && isListRole(list.role))) throw error ?? new Error('No list directory');
  return data as ListSummary[];
}
export async function canCreateList(): Promise<boolean> {
  const { data, error } = await client!.rpc('grocery_can_create_list').abortSignal(AbortSignal.timeout(8000));
  if (error) throw error;
  return data === true;
}

export async function canExportList(listId: string) {
  const result = await client!.rpc('grocery_can_export', { p_list: listId }).abortSignal(AbortSignal.timeout(8000));
  if (result.error) throw result.error;
  return result.data === true;
}

type ShareLink = { code: string; expiresAt: string; mayOnboard: boolean; role: ShareRole };
async function getShareLink(listId: string, role: ShareRole): Promise<ShareLink> {
  const args = {p_list:listId,p_role:role};
  const {data,error}=await (apiEnabled ? client!.rpc('grocery_unified_share_link',args)
    : client!.rpc('grocery_direct_share_link_for_role',{...args,p_create:true})).abortSignal(AbortSignal.timeout(10000));
  if (error) throw error;
  if (!uuid.test(data?.code ?? '') || !Number.isFinite(Date.parse(data?.expiresAt)) || typeof data?.mayOnboard !== 'boolean' || data?.role !== role) throw Error('Invalid invitation');
  return data as ShareLink;
}

export async function joinList(code: string): Promise<string> {
  const result = await client!.rpc('grocery_accept_invite', { p_code: code }).abortSignal(AbortSignal.timeout(10000));
  if (result.error || typeof result.data !== 'string') throw result.error ?? new Error('Invitation not available');
  return result.data;
}

export function CreateListDialog({ onCreated, onDismiss }: { onCreated: (list: ListSummary) => void; onDismiss: () => void }) {
  const { messages: t } = useLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'offline' | 'error' | null>(null);
  useLayoutEffect(() => {
    dialog.current?.showModal();
    (window.matchMedia('(pointer: fine)').matches ? field.current : cancel.current)?.focus({preventScroll:true});
  }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim() || pending.current) return;
    if (!navigator.onLine) { setError('offline'); return; }
    pending.current = true; setBusy(true); setError(null);
    try {
      const result = await client!.rpc('grocery_create_list', { p_name: name }).abortSignal(AbortSignal.timeout(10000));
      if (result.error || typeof result.data !== 'string') throw result.error ?? new Error('Missing list identifier');
      onCreated({ id: result.data, name: name.trim(), role: 'owner', legacy: false });
    } catch { setError('error'); }
    finally { pending.current = false; setBusy(false); }
  }
  return <dialog ref={dialog} className="decision-dialog create-list-dialog" aria-labelledby="create-list-title"
    onClose={onDismiss} onCancel={event=>{if(pending.current)event.preventDefault();}}>
    <PopupHeader id="create-list-title" disabled={busy} onDismiss={()=>{if(!pending.current)dialog.current?.close();}}>{t.createList}</PopupHeader>
    <form className="new-list-form" onSubmit={submit}>
      <label htmlFor="new-list-name">{t.listName}</label>
      <input ref={field} id="new-list-name" required maxLength={60} dir="auto" autoComplete="off" value={name} disabled={busy} onChange={event => setName(event.target.value)}/>
      <div className="decision-actions">
        <button type="submit" className="primary" disabled={!name.trim() || busy}>{t.createListSubmit}</button>
        <button type="button" ref={cancel} autoFocus className="quiet" disabled={busy} onClick={()=>dialog.current?.close()}>{t.cancel}</button>
      </div>
    </form>
    {error && <p role="alert" className="signin-error">{error === 'offline' ? t.listsOffline : t.listsCannotUpdate}</p>}
  </dialog>;
}

export function FriendInviteAction({shareList=false}:{shareList?:boolean}) {
  const {messages:t}=useLocale();
  const launcher=useRef<HTMLButtonElement>(null), dialog=useRef<HTMLDialogElement>(null), manual=useRef<HTMLInputElement>(null);
  const pending=useRef(false), closingForShare=useRef(false);
  const [busy,setBusy]=useState(false);
  const [view,setView]=useState<'start'|'copied'|'manual'|'full'|'spent'|'error'|'offline'>('start');
  const [link,setLink]=useState('');
  useEffect(()=>{if(view==='manual'){manual.current?.focus();manual.current?.select();}},[view]);
  async function copy() {
    if(pending.current)return;
    if(!navigator.onLine){setView('offline');return;}
    pending.current=true;setBusy(true);
    try{
      // Start copying within the user gesture when the browser supports it.
      const lookup=Promise.resolve(client!.rpc('supreme_copy_friend_invite').abortSignal(AbortSignal.timeout(8000))).then(({data,error})=>{
        if(error)throw error;
        if(data?.state==='full'||data?.state==='spent')return {state:data.state as 'full'|'spent'};
        if(data?.state!=='ready'||!uuid.test(data?.code??''))throw Error('No referral');
        return {state:'ready' as const,url:linkFor(data.code,true)};
      });
      let clipboard:Promise<boolean>|undefined;
      if(typeof ClipboardItem!=='undefined'&&navigator.clipboard?.write){
        const text=lookup.then(value=>{if(!value.url)throw Error('No link');return new Blob([value.url],{type:'text/plain'});});
        void text.catch(()=>{});
        try {clipboard=navigator.clipboard.write([new ClipboardItem({'text/plain':text})]).then(()=>true,()=>false);} catch { /* Manual fallback. */ }
      }
      const value=await lookup;
      if(value.state==='full'||value.state==='spent'){setView(value.state);return;}
      if(!value.url)throw Error('No referral');
      try { if(!(clipboard&&await clipboard)) await navigator.clipboard.writeText(value.url); setView('copied'); }
      catch {setLink(value.url);setView('manual');}
    } catch {setView('error');}
    finally{setBusy(false);pending.current=false;}
  }
  function openListSharing(){
    const share=document.querySelector<HTMLButtonElement>('[data-share-current-list]:not(:disabled)');
    if(share){closingForShare.current=true;dialog.current?.close();launcher.current?.closest<HTMLDialogElement>('dialog.compact-settings')?.close();share.click();}
  }
  const title={start:t.friendInvite,copied:t.friendInviteCopied,manual:t.inviteCopyManually,full:t.inviteFullTitle,spent:t.friendInviteSpent,error:t.inviteCopyFailed,offline:t.listsOffline}[view];
  return <div className="app-invite-action friend-invite">
    <button ref={launcher} className="quiet" type="button" aria-haspopup="dialog" onClick={()=>{setView('start');setLink('');dialog.current?.showModal();}}>{t.friendInvite}</button>
    <dialog className="decision-dialog friend-invite-dialog" ref={dialog} aria-labelledby="friend-invite-title"
      onCancel={event=>{if(pending.current)event.preventDefault();}}
      onClose={()=>{if(!closingForShare.current)launcher.current?.focus();closingForShare.current=false;}}>
      <PopupHeader id="friend-invite-title" disabled={busy} onDismiss={()=>{if(!pending.current)dialog.current?.close();}}>{title}</PopupHeader>
      {(view==='copied'||view==='full')&&<span className="empty-directory-icon"><Icon name={view==='copied'?'check':'basket'} size={27}/></span>}
      {(view==='start'||view==='error'||view==='offline')&&<><p>{t.friendInviteExplain}</p><p>{t.friendInviteLimit}</p></>}
      {view==='copied'&&<p role="status">{t.friendInviteSentHint}</p>}
      {view==='full'&&<p>{t.inviteFullHint}</p>}
      {view==='spent'&&<p>{t.friendInviteSpentHint}</p>}
      {view==='manual'&&<label>{t.inviteLink}<input ref={manual} dir="ltr" readOnly value={link} onFocus={event=>event.currentTarget.select()}/></label>}
      {(view==='start'||view==='error'||view==='offline')&&<div className="decision-actions">
        <button className="primary" type="button" disabled={busy} onClick={()=>void copy()}>{t.copyRoleLink}</button>
        {view==='start'&&shareList&&<button className="quiet" type="button" disabled={busy} onClick={openListSharing}>{t.friendInviteShare}</button>}
      </div>}
    </dialog>
  </div>;
}

export function AppInviteAction() {
  const { messages: t } = useLocale();
  const [allowed, setAllowed] = useState(false);
  useEffect(() => {
    let active = true;
    async function check() {
      if (!navigator.onLine) return;
      try {
        const result = await client!.rpc('supreme_can_invite_users').abortSignal(AbortSignal.timeout(8000));
        if (active && !result.error) setAllowed(result.data === true);
      } catch { /* Permission must be confirmed by the server. */ }
    }
    void check();
    window.addEventListener('online', check);
    return () => { active = false; window.removeEventListener('online', check); };
  }, []);
  const dialog = useRef<HTMLDialogElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const manual = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const [loading, setLoading] = useState(false);
  const [state, setState] = useState<{ kind: 'copied' | 'manual' | 'error' | 'offline'; url?: string } | null>(null);
  useEffect(() => {
    if (state && dialog.current && !dialog.current.open) dialog.current.showModal();
    if (state?.kind === 'manual') { manual.current?.focus(); manual.current?.select(); }
  }, [state]);
  if (!allowed) return null;
  async function copyAppInvite() {
    if (busy.current) return;
    if (!navigator.onLine) { setState({kind:'offline'}); return; }
    busy.current = true; setLoading(true);
    try {
      const pending = (async () => {
        const result = await client!.rpc('supreme_create_app_invitation').abortSignal(AbortSignal.timeout(10000));
        if (result.error || !uuid.test(result.data?.code ?? '')) throw result.error ?? Error('Missing invitation');
        return linkFor(result.data.code, true);
      })();
      let copy: Promise<boolean> | undefined;
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        const text = pending.then(url => new Blob([url], {type:'text/plain'}));
        void text.catch(() => {});
        try { copy = navigator.clipboard.write([new ClipboardItem({'text/plain':text})]).then(() => true, () => false); }
        catch { /* Use the text or manual fallback. */ }
      }
      const url = await pending;
      try {
        if (!(copy && await copy)) await navigator.clipboard.writeText(url);
        setState({kind:'copied'});
      } catch { setState({kind:'manual',url}); }
    } catch { setState({kind:'error'}); }
    finally { busy.current = false; setLoading(false); }
  }
  return <div className="app-invite-action">
    <button ref={button} type="button" className="quiet" disabled={loading} onClick={() => void copyAppInvite()}>{t.appInviteAction}</button>
    <dialog className="decision-dialog share-dialog" ref={dialog} aria-labelledby="app-invite-dialog-title"
      aria-describedby={state?.kind === 'copied' || state?.kind === 'manual' ? 'app-invite-dialog-copy' : undefined}
      onClose={() => { setState(null); button.current?.focus(); }}>
      <PopupHeader id="app-invite-dialog-title" autoFocus>{state ? {copied:t.appInviteCopied,manual:t.inviteCopyManually,error:t.inviteCopyFailed,offline:t.listsOffline}[state.kind] : ''}</PopupHeader>
      {(state?.kind === 'copied' || state?.kind === 'manual') && <p id="app-invite-dialog-copy">{t.appInviteValidity}</p>}
      {state?.kind === 'manual' && <div className="share-manual"><label className="sr-only" htmlFor="app-invite-url">{t.inviteLink}</label>
        <input ref={manual} id="app-invite-url" dir="ltr" readOnly value={state.url} onFocus={event => event.currentTarget.select()}/></div>}
    </dialog>
  </div>;
}

export function ListsPanel({ lists, current, actions, exportAction, blocked, onSelect, onOpenCreate, onRenamed, onDeleted, onDeleteUncertain }: {
  lists: ListSummary[]; current: ListSummary; actions?: ReactNode; exportAction?: ReactNode; blocked: boolean; onSelect: (id: string) => void;
  onOpenCreate: (trigger: HTMLButtonElement) => void; onRenamed: (name: string) => void; onDeleted: (id: string) => void; onDeleteUncertain: () => void;
}) {
  const { messages: t } = useLocale();
  const canManage = canManageList(current.role);
  const canShare = canShareList(current.role);
  const renameDialog = useRef<HTMLDialogElement>(null);
  const renameField = useRef<HTMLInputElement>(null);
  const renameButton = useRef<HTMLButtonElement>(null);
  const [renameValue,setRenameValue] = useState('');
  const [renameError,setRenameError] = useState(false);
  const deletion = useRef<HTMLDialogElement>(null);
  const deleteCancel = useRef<HTMLButtonElement>(null);
  const shareDialog = useRef<HTMLDialogElement>(null);
  const shareBackdropPressed = useRef(false);
  const shareButton = useRef<HTMLButtonElement>(null);
  const deletePending = useRef(false);
  const [deleteError, setDeleteError] = useState(false);
  const [busy, setBusy] = useState(false);
  const inShareAction = useRef(false);
  const manual = useRef<HTMLInputElement>(null);
  const shareClose = useRef<HTMLButtonElement>(null);
  const [shareRole, setShareRole] = useState<ShareRole>('editor');
  const [shareMode, setShareMode] = useState<'person'|'agent'>('person');
  const [addressCopied, setAddressCopied] = useState(false);
  const mcpAddress = apiEnabled && typeof window !== 'undefined' ? new URL('/api/mcp', window.location.origin).href : '';
  async function copyAddress() {
    if (!mcpAddress) return;
    try { await navigator.clipboard.writeText(mcpAddress); setAddressCopied(true); setTimeout(()=>setAddressCopied(false),2000); }
    catch { setAddressCopied(false); }
  }
  const [share, setShare] = useState<{ result: 'choose' | 'error' | 'offline' | 'copied' | 'manual'; url?: string } | null>(null);
  useEffect(() => {
    if (!share) return;
    const dialog = shareDialog.current;
    if (dialog && !dialog.open) dialog.showModal();
    if (share.result === 'manual') { manual.current?.focus(); manual.current?.select(); }
    else if (share.result !== 'choose') shareClose.current?.focus();
  }, [share, busy]);
  function endShare() {
    shareBackdropPressed.current = false;
    setShare(null);
    setShareRole('editor');
    shareButton.current?.focus({preventScroll:true});
  }
  function isShareBackdrop(event: {target: EventTarget; currentTarget: HTMLDialogElement; clientX: number; clientY: number}) {
    if (event.target !== event.currentTarget) return false;
    const {left, right, top, bottom} = event.currentTarget.getBoundingClientRect();
    return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
  }
  async function copyLink() {
    if (busy || blocked || inShareAction.current || !canShare) return;
    if (!navigator.onLine) { setShare({result:'offline'}); return; }
    inShareAction.current = true;
    setBusy(true);
    try {
      const pending = getShareLink(current.id,shareRole);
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
  async function renameSelected(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || blocked || !canManage || !renameValue.trim()) return;
    setBusy(true); setRenameError(false);
    try {
      const result = await client!.rpc('grocery_rename_list', {p_list:current.id,p_name:renameValue.trim()}).abortSignal(AbortSignal.timeout(10000));
      if (result.error || typeof result.data !== 'string') throw result.error ?? Error('Invalid rename response');
      renameDialog.current?.close(); onRenamed(result.data);
    } catch { setRenameError(true); }
    finally { setBusy(false); }
  }
  async function deleteSelected() {
    if (busy || blocked || !canManage || deletePending.current || !deletion.current?.open) return;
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
  const shareTitle = share ? {choose:t.shareTitle,copied:t.inviteCopied,manual:t.inviteCopyManually,error:t.inviteCopyFailed,offline:t.listsOffline}[share.result] : '';
  const listActions = <div className="list-quick-actions" role="group" aria-label={t.listActions}>
    {canManage && <button type="button" className="quiet list-icon-action" ref={renameButton} disabled={blocked || busy}
      aria-label={t.renameList} title={t.renameList} aria-haspopup="dialog" onClick={() => {
        setRenameValue(displayListName(current,t.shoppingList)); setRenameError(false); renameDialog.current?.showModal(); renameField.current?.focus({preventScroll:true});
      }}><Icon name="edit" size={17}/></button>}
    {canShare && <button type="button" className="quiet list-icon-action" ref={shareButton} disabled={blocked || busy}
      data-share-current-list aria-label={t.manageInvite} title={t.manageInvite} aria-haspopup="dialog" onClick={() => setShare({result:'choose'})}><Icon name="link" size={17}/></button>}
    {exportAction}
    <button type="button" className="quiet list-icon-action" aria-label={t.createList} title={t.createList}
      aria-haspopup="dialog" disabled={blocked || busy} onClick={event => onOpenCreate(event.currentTarget)}><Icon name="newList" size={17}/></button>
    {canManage && <button type="button" className="quiet list-icon-action list-icon-delete" disabled={blocked || busy}
      aria-label={t.deleteList} title={t.deleteList} aria-haspopup="dialog" onClick={() => {
        setDeleteError(false); deletion.current?.showModal(); deleteCancel.current?.focus({preventScroll:true});
      }}><Icon name="trash" size={17}/></button>}
  </div>;
  return <section className={`list-controls${actions ? ' compact-list-controls' : ''}`} aria-label={t.listPicker}>
    {actions && <h1 className="sr-only">{displayListName(current,t.shoppingList)}</h1>}
    <div className={`list-control-row${canManage ? ' has-owner-actions' : ''}`}>
      <label>
        <span className="sr-only">{t.selectList}</span>
        <select aria-label={t.selectList} value={current.id} disabled={blocked || busy} onChange={event => onSelect(event.target.value)}>
          {lists.map(list => <option key={list.id} value={list.id}>{displayListName(list,t.shoppingList)}</option>)}
        </select>
        {actions && <span className="compact-picker-chevron"><Icon name="chevron" size={16}/></span>}
      </label>
      {listActions}
      {actions && <ListMenu className="compact-top-menu" label={t.moreOptions} icon={<Icon name="more" size={20}/>}>{actions}</ListMenu>}
    </div>
    {canManage && <>
        <dialog className="decision-dialog" ref={renameDialog} aria-labelledby="rename-list-title"
          onClose={() => renameButton.current?.focus({preventScroll:true})} onCancel={event=>{if(busy)event.preventDefault();}}>
          <form className="share-role-form" onSubmit={renameSelected}>
            <PopupHeader id="rename-list-title" disabled={busy}>{t.renameList}</PopupHeader>
            <label>{t.listName}<input ref={renameField} type="text" dir="auto" required maxLength={60} value={renameValue} disabled={busy} onChange={event=>setRenameValue(event.target.value)}/></label>
            {renameError && <p role="alert" className="signin-error">{t.renameListFailed}</p>}
            <div className="decision-actions"><button type="button" className="quiet" disabled={busy} onClick={()=>renameDialog.current?.close()}>{t.cancel}</button>
              <button type="submit" className="primary" disabled={busy || !renameValue.trim()}>{t.save}</button></div>
          </form>
        </dialog>
        <dialog className="decision-dialog list-delete-dialog" ref={deletion} aria-labelledby="delete-list-title" aria-describedby="delete-list-copy"
          onCancel={event => { if (deletePending.current) event.preventDefault(); }}>
          <PopupHeader id="delete-list-title" disabled={busy} onDismiss={()=>{if(!deletePending.current)deletion.current?.close();}}>{t.deleteListQuestion}</PopupHeader>
          <p id="delete-list-copy">{t.deleteListWarning(<bdi dir="auto">{displayListName(current,t.shoppingList)}</bdi>)}</p>
          {deleteError && <p className="signin-error" role="alert">{t.deleteListFailed}</p>}
          <div className="decision-actions">
            <button type="button" ref={deleteCancel} className="quiet delete-cancel" disabled={busy} onClick={() => deletion.current?.close()}>{t.cancel}</button>
            <button type="button" className="primary danger" disabled={busy || blocked} onClick={() => void deleteSelected()}>{t.deleteList}</button>
          </div>
        </dialog>
      </>}
    {blocked && lists.length > 1 && <p className="list-control-note">{t.invitePendingSync}</p>}
    {canShare && <dialog className="decision-dialog share-dialog" ref={shareDialog} aria-labelledby="share-dialog-title"
      onClose={endShare} onCancel={event=>{if(busy)event.preventDefault();}}
      onPointerDown={event => { shareBackdropPressed.current = !inShareAction.current && event.isPrimary && event.button === 0 && isShareBackdrop(event); }}
      onPointerCancel={() => { shareBackdropPressed.current = false; }}
      onClick={event => {
        const backdropTap = shareBackdropPressed.current && isShareBackdrop(event);
        shareBackdropPressed.current = false;
        if (backdropTap && !inShareAction.current) event.currentTarget.close();
      }}>
      <PopupHeader id="share-dialog-title" buttonRef={shareClose} disabled={busy} onDismiss={()=>{if(!inShareAction.current)shareDialog.current?.close();}}>{shareTitle}</PopupHeader>
      {share?.result === 'choose' && <>
        {apiEnabled && <div className="share-tabs" role="tablist" aria-label={t.shareTitle}>
          <button type="button" role="tab" aria-selected={shareMode==='person'} className={shareMode==='person'?'is-on':''} disabled={busy} onClick={()=>setShareMode('person')}>{t.sharePerson}</button>
          <button type="button" role="tab" aria-selected={shareMode==='agent'} className={shareMode==='agent'?'is-on':''} disabled={busy} onClick={()=>setShareMode('agent')}>{t.shareAgent}</button>
        </div>}
        {shareMode==='person' && <form className="share-role-form" onSubmit={event => {event.preventDefault();void copyLink();}}>
          <label>{t.roleLabel}<select autoFocus value={shareRole} disabled={busy} onChange={event => setShareRole(event.target.value === 'reader' ? 'reader' : 'editor')}>
            <option value="editor">{t.roleEditor}</option><option value="reader">{t.roleReader}</option>
          </select></label>
          <div className="decision-actions"><button type="submit" className="primary" disabled={busy}>{t.copyRoleLink}</button></div>
        </form>}
        {apiEnabled && shareMode==='agent' && <div className="share-agent">
          <code dir="ltr">{mcpAddress}</code>
          <button type="button" className="primary" disabled={busy} onClick={()=>void copyAddress()}>{addressCopied ? t.agentConnectCopied : t.agentConnectCopy}</button>
          <a className="share-agent-guide" href="/agent.html" target="_blank" rel="noopener noreferrer">{t.apiDocs}</a>
        </div>}
        {apiEnabled && <ShareAccessControls listId={current.id} disabled={blocked || busy}/>}
      </>}
      {share?.result === 'manual' && <div className="share-manual"><label className="sr-only" htmlFor="list-invite-url">{t.inviteLink}</label>
        <input ref={manual} id="list-invite-url" dir="ltr" readOnly value={share.url} onFocus={event => event.currentTarget.select()}/></div>}
    </dialog>}
  </section>;
}
