import { useEffect, useRef, useState } from 'react';
import { useLocale } from '../i18n/locale';
import { client } from './supabase';
import { isAgentRole } from './roles';
import type { AgentRole } from './roles';

type Pending = {id:string; role:AgentRole; expiresAt:string; reserved:boolean};
type Connection = {id:string; role:AgentRole; label:string; createdAt:string; fromShare:boolean; limited:boolean};
type Member = {id:string; role:'owner'|'editor'|'reader'; name:string; email:string};
type Access = {pending:Pending[]; agents:Connection[]; members:Member[]; canManageMembers:boolean};
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const dateValue = (value: unknown): value is string => typeof value==='string' && Number.isFinite(Date.parse(value));
const hasKey = (value: {id?:unknown; role?:unknown}|null)=>!!value && typeof value.id==='string' && uuid.test(value.id) && isAgentRole(value.role);
const isMember = (value: unknown): value is Member => {
  const member = value as Member | null;
  return !!member && typeof member.id==='string' && uuid.test(member.id)
    && (member.role==='owner' || member.role==='editor' || member.role==='reader')
    && typeof member.name==='string' && typeof member.email==='string';
};

export function ShareAccessControls({listId,disabled}:{listId:string;disabled:boolean}) {
  const { messages:t,language }=useLocale();
  const [access,setAccess]=useState<Access|null>(null);
  const [busy,setBusy]=useState(false);
  const [status,setStatus]=useState<'error'|'cancelled'|'disconnected'|'notPending'|'memberChanged'|'memberRemoved'|null>(null);
  const operation=useRef(false);
  const roleLabel={owner:t.roleOwner,editor:t.roleEditor,reader:t.roleReader};
  const day=new Intl.DateTimeFormat(language==='he'?'he-IL':'en',{dateStyle:'medium',timeStyle:'short'});
  const label=(member:Member)=>member.name || member.email;

  useEffect(() => { updateAccess(); }, [listId]);
  async function refresh() {
    const {data,error}=await client!.rpc('grocery_share_controls',{p_list:listId}).abortSignal(AbortSignal.timeout(8000));
    if (error || !Array.isArray(data?.pending) || !Array.isArray(data?.agents)
      || !data.pending.every((v:Pending)=>hasKey(v) && dateValue(v.expiresAt) && typeof v.reserved==='boolean')
      || !data.agents.every((v:Connection)=>hasKey(v) && dateValue(v.createdAt) && typeof v.label==='string' && typeof v.fromShare==='boolean' && typeof v.limited==='boolean')) {
      throw error ?? Error('Invalid sharing response');
    }
    // Members arrived later than the rest of this payload; an older backend
    // simply has none, and the dialog keeps working.
    const members = Array.isArray(data.members) ? data.members : [];
    if (!members.every(isMember)) throw Error('Invalid sharing response');
    setAccess({pending:data.pending,agents:data.agents,members,canManageMembers:data.canManageMembers===true});
  }
  async function change(kind:'pending'|'agents', id:string) {
    if (operation.current || disabled) return;
    operation.current=true;setBusy(true);setStatus(null);
    try {
      const {data,error}=await (kind==='pending'
        ? client!.rpc('grocery_cancel_share_link',{p_list:listId,p_handle:id})
        : client!.rpc('supreme_revoke_api_token',{p_token_id:id})).abortSignal(AbortSignal.timeout(10000));
      if (error || typeof data!=='boolean') throw error ?? Error('Invalid update response');
      if (data) {
        setAccess(previous=>previous ? {...previous,[kind]:previous[kind].filter(entry=>entry.id!==id)} : null);
        setStatus(kind==='pending'?'cancelled':'disconnected');
      } else {
        setStatus('notPending');
        await refresh();
      }
    } catch {setStatus('error');}
    finally {operation.current=false;setBusy(false);}
  }
  async function member(memberId:string, next:'editor'|'reader'|'remove') {
    if (operation.current || disabled) return;
    operation.current=true;setBusy(true);setStatus(null);
    try {
      const {data,error}=await (next==='remove'
        ? client!.rpc('grocery_remove_member',{p_list:listId,p_user:memberId})
        : client!.rpc('grocery_set_member_role',{p_list:listId,p_user:memberId,p_role:next})).abortSignal(AbortSignal.timeout(10000));
      if (error || typeof data!=='boolean') throw error ?? Error('Invalid member response');
      if (!data) { setStatus('error'); await refresh(); return; }
      if (next==='remove') {
        setAccess(previous=>previous ? {...previous,members:previous.members.filter(entry=>entry.id!==memberId)} : null);
        setStatus('memberRemoved');
      } else {
        setAccess(previous=>previous ? {...previous,members:previous.members.map(entry=>entry.id===memberId?{...entry,role:next}:entry)} : null);
        setStatus('memberChanged');
      }
    } catch {setStatus('error');}
    finally {operation.current=false;setBusy(false);}
  }
  function updateAccess() {
    operation.current = true;setBusy(true);setStatus(null);
    void refresh().catch(()=>setStatus('error')).finally(()=>{operation.current=false;setBusy(false);});
  }

  return <div className="share-people" aria-busy={busy}>
    {status && <p role={status==='error'?'alert':'status'}>{{error:t.apiError,cancelled:t.shareCancelled,disconnected:t.apiRevoked,notPending:t.shareNoLongerActive,memberChanged:t.shareMemberChanged,memberRemoved:t.shareMemberRemoved}[status]}</p>}
    {!access && busy && <p role="status">{t.shareAccessLoading}</p>}
    {status==='error' && <button type="button" className="quiet" disabled={busy || disabled} onClick={updateAccess}>{t.shareRetry}</button>}
    {access && access.members.length+access.pending.length+access.agents.length>0 && <ul className="share-list">
      {access.members.map(entry=>{
        const name=label(entry);
        return <li key={entry.id}>
          <span><bdi>{name}</bdi> · {roleLabel[entry.role]}</span>
          {access.canManageMembers && entry.role!=='owner' && <span className="share-member-actions">
            <button type="button" className="quiet share-role" disabled={busy||disabled}
              aria-label={entry.role==='editor'?t.shareMemberMakeReader(name):t.shareMemberMakeEditor(name)}
              onClick={()=>void member(entry.id,entry.role==='editor'?'reader':'editor')}>
              {entry.role==='editor'?roleLabel.reader:roleLabel.editor}
            </button>
            <button type="button" className="quiet share-revoke" disabled={busy||disabled}
              aria-label={t.shareMemberRemove(name)} onClick={()=>void member(entry.id,'remove')}>✕</button>
          </span>}
        </li>;
      })}
      {access.pending.map(invite=><li key={invite.id}>
        <span><bdi>{roleLabel[invite.role]}</bdi> · {t.shareInviteExpiry(day.format(new Date(invite.expiresAt)))}{invite.reserved ? ` · ${t.shareReserved}` : ''}</span>
        <button type="button" className="quiet share-revoke" disabled={busy||disabled} aria-label={t.shareCancelNamed(roleLabel[invite.role])} onClick={()=>void change('pending',invite.id)}>✕</button>
      </li>)}
      {access.agents.map(agent=>{
        const name=agent.fromShare?t.shareConnectedAgent:agent.label;
        return <li key={agent.id}><span><bdi>{name}</bdi> · {roleLabel[agent.role]}{agent.limited ? ` (${t.shareLegacyLimited})` : ''}</span>
          <button type="button" className="quiet share-revoke" disabled={busy||disabled} aria-label={t.apiRevokeNamed(name)} onClick={()=>void change('agents',agent.id)}>✕</button>
        </li>;
      })}
    </ul>}
    {access && !access.members.length && !access.pending.length && !access.agents.length && <p className="share-empty">{t.shareAccessEmpty}</p>}
  </div>;
}
