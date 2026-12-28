import { useRef, useState } from 'react';
import { useLocale } from '../i18n/locale';
import { apiEnabled, client } from './supabase';
import { isAgentRole } from './roles';
import type { AgentRole } from './roles';

type Pending = {id:string; role:AgentRole; expiresAt:string; reserved:boolean};
type Connection = {id:string; role:AgentRole; label:string; createdAt:string; fromShare:boolean; limited:boolean};
type Access = {pending:Pending[]; agents:Connection[]};
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const dateValue = (value: unknown): value is string => typeof value==='string' && Number.isFinite(Date.parse(value));
const hasKey = (value: {id?:unknown; role?:unknown}|null)=>!!value && typeof value.id==='string' && uuid.test(value.id) && isAgentRole(value.role);

export function ShareAccessControls({listId,disabled}:{listId:string;disabled:boolean}) {
  const { messages:t,language }=useLocale();
  const [access,setAccess]=useState<Access|null>(null);
  const [busy,setBusy]=useState(false);
  const [status,setStatus]=useState<'error'|'cancelled'|'disconnected'|'notPending'|null>(null);
  const [copied,setCopied]=useState(false);
  const details=useRef<HTMLDetailsElement>(null);
  const operation=useRef(false);
  const roleLabel={editor:t.roleEditor,reader:t.roleReader};
  const day=new Intl.DateTimeFormat(language==='he'?'he-IL':'en',{dateStyle:'medium',timeStyle:'short'});
  const mcpAddress = apiEnabled && typeof window!=='undefined' ? new URL('/api/mcp', window.location.origin).href : '';
  async function copyAddress() {
    if (!mcpAddress) return;
    try { await navigator.clipboard.writeText(mcpAddress); setCopied(true); setTimeout(()=>setCopied(false),2000); }
    catch { setCopied(false); }
  }

  async function refresh() {
    const {data,error}=await client!.rpc('grocery_share_controls',{p_list:listId}).abortSignal(AbortSignal.timeout(8000));
    if (error || !Array.isArray(data?.pending) || !Array.isArray(data?.agents)
      || !data.pending.every((v:Pending)=>hasKey(v) && dateValue(v.expiresAt) && typeof v.reserved==='boolean')
      || !data.agents.every((v:Connection)=>hasKey(v) && dateValue(v.createdAt) && typeof v.label==='string' && typeof v.fromShare==='boolean' && typeof v.limited==='boolean')) {
      throw error ?? Error('Invalid sharing response');
    }
    if (details.current?.open) setAccess(data);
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
  function updateAccess() {
    operation.current = true;setBusy(true);setStatus(null);
    void refresh().catch(()=>{if(details.current?.open)setStatus('error');}).finally(()=>{operation.current=false;setBusy(false);});
  }

  return <details className="share-access" ref={details} onToggle={event=>{
    if(event.target!==event.currentTarget || !event.currentTarget.open || operation.current)return;
    updateAccess();
  }}>
    <summary>{t.shareAccessTitle}</summary>
    <div aria-busy={busy}>
      {status && <p role={status==='error'?'alert':'status'}>{{error:t.apiError,cancelled:t.shareCancelled,disconnected:t.apiRevoked,notPending:t.shareNoLongerActive}[status]}</p>}
      {!access && busy && <p role="status">{t.shareAccessLoading}</p>}
      {status==='error' && <button type="button" className="quiet" disabled={busy || disabled} onClick={updateAccess}>{t.shareRetry}</button>}
      {access && <>
        {access.pending.length>0 && <section aria-labelledby="share-pending-title">
          <h3 id="share-pending-title">{t.sharePendingTitle}</h3>
          <ul>{access.pending.map(invite=><li key={invite.id}>
            <div><b>{roleLabel[invite.role]}</b><span>{t.shareInviteExpiry(day.format(new Date(invite.expiresAt)))}</span>{invite.reserved && <span>{t.shareReserved}</span>}</div>
            <button type="button" className="quiet share-revoke" disabled={busy||disabled} aria-label={t.shareCancelNamed(roleLabel[invite.role])} onClick={()=>void change('pending',invite.id)}>{t.shareCancel}</button>
          </li>)}</ul>
        </section>}
        {access.agents.length>0 && <section aria-labelledby="share-agents-title">
          <h3 id="share-agents-title">{t.shareAgentsTitle}</h3>
          <ul>{access.agents.map(agent=>{
            const name=agent.fromShare?t.shareConnectedAgent:agent.label;
            return <li key={agent.id}><div><b><bdi>{name}</bdi></b>
              <span>{roleLabel[agent.role]}{agent.limited ? ` (${t.shareLegacyLimited})` : ''} · {day.format(new Date(agent.createdAt))}</span></div>
              <button type="button" className="quiet share-revoke" disabled={busy||disabled} aria-label={t.apiRevokeNamed(name)} onClick={()=>void change('agents',agent.id)}>{t.apiRevoke}</button>
            </li>;
          })}</ul>
        </section>}
        {!access.pending.length && !access.agents.length && <p>{t.shareAccessEmpty}</p>}
      </>}
      {mcpAddress && <section className="share-connect" aria-labelledby="share-connect-title">
        <h3 id="share-connect-title">{t.agentConnectTitle}</h3>
        <p>{t.agentConnectHint}</p>
        <div className="share-connect-address">
          <code dir="ltr">{mcpAddress}</code>
          <button type="button" className="quiet" onClick={()=>void copyAddress()}>{copied ? t.agentConnectCopied : t.agentConnectCopy}</button>
        </div>
        <p className="share-connect-fallback">{t.agentConnectFallback} <a href="/agent.html" target="_blank" rel="noopener noreferrer">{t.apiDocs}</a></p>
      </section>}
    </div>
  </details>;
}
