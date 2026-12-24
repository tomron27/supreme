import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useLocale } from '../i18n/locale';
import type { ListSummary } from './lists';
import { client } from './supabase';

type TokenInfo = { id:string; label:string; listId:string; listName:string|null; canWrite:boolean; canShare:boolean; canManage?:boolean; canDeleteHistory?:boolean };
const setupPattern=/^sup_setup_[0-9a-f]{64}$/;

export function ApiCredentials({lists,defaultList}:{lists:ListSummary[];defaultList?:string}) {
  const {messages:t}=useLocale();
  const id=useId();
  const [tokens,setTokens]=useState<TokenInfo[]|null>(null);
  const [pick,setPick]=useState(defaultList||'');
  const [label,setLabel]=useState('');
  const [write,setWrite]=useState(true);
  const [share,setShare]=useState(false);
  const [manage,setManage]=useState(false);
  const [purge,setPurge]=useState(false);
  const [fallback,setFallback]=useState<string|null>(null);
  const [busy,setBusy]=useState(false);
  const [status,setStatus]=useState<'error'|'limit'|'pairLimit'|'copyError'|'copied'|'revoked'|null>(null);
  const open=useRef(false);
  const inFlight=useRef(false);
  const advanced=useRef<HTMLDetailsElement>(null);
  const chosen=lists.find(l=>l.id===pick);
  const display=(l:ListSummary)=>l.legacy?t.shoppingList:l.name;
  const permissions=(w:boolean,m:boolean,p:boolean,s:boolean)=>[t.apiReadShort,w?t.apiWriteShort:'',m?t.apiManageShort:'',p?t.apiDeleteHistoryShort:'',s?t.apiShareShort:''].filter(Boolean).join(' · ');
  const resetForm=()=>{setLabel('');setWrite(true);setShare(false);setManage(false);setPurge(false);if(advanced.current)advanced.current.open=false;};
  useEffect(()=>{
    if(!fallback)return;
    const timer=setTimeout(()=>{setFallback(null);setStatus(null);},300_000);
    return ()=>clearTimeout(timer);
  },[fallback]);

  async function refresh() {
    const result=await client!.rpc('supreme_list_api_tokens').abortSignal(AbortSignal.timeout(8000));
    if(result.error || !Array.isArray(result.data))throw result.error??Error('Invalid connection response');
    if(open.current)setTokens(result.data as TokenInfo[]);
  }

  async function copySetup(issue:()=>PromiseLike<{data:{code?:unknown}|null;error:unknown}>,creating=false) {
    if(inFlight.current)return;
    inFlight.current=true;setBusy(true);setStatus(null);setFallback(null);
    const text=Promise.resolve(issue()).then(({data,error})=>{
      if(error)throw error;
      if(typeof data?.code!=='string'||!setupPattern.test(data.code))throw Error('Invalid setup response');
      return `${t.apiSetupInstruction}\n${location.origin}/agent.html#setup=${data.code}`;
    });
    let copy:Promise<void>;
    try {
      // Start the clipboard write in the click handler. Safari can require
      // the activation before the request issuing the link has completed.
      copy=typeof ClipboardItem==='function'&&typeof navigator.clipboard?.write==='function'
        ? navigator.clipboard.write([new ClipboardItem({'text/plain':text.then(value=>new Blob([value],{type:'text/plain'}))})])
        : text.then(value=>navigator.clipboard.writeText(value));
    } catch {copy=text.then(value=>navigator.clipboard.writeText(value));}
    const [link,copied]=await Promise.allSettled([text,copy]);
    if(open.current) {
      if(link.status==='rejected') {
        setStatus((link.reason as {code?:string}|null)?.code==='54000'?(creating?'limit':'pairLimit'):'error');
      } else {
        if(creating){resetForm();void refresh().catch(()=>{});}
        if(copied.status==='fulfilled')setStatus('copied');
        else{setFallback(link.value);setStatus('copyError');}
      }
    }
    inFlight.current=false;setBusy(false);
  }

  function mint(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const connectionName=label.trim();
    if(!chosen||!connectionName)return;
    void copySetup(()=>client!.rpc('supreme_create_agent_connection',{p_list:chosen.id,p_label:connectionName,p_write:write,
      p_share:share&&chosen.role==='owner',p_manage:manage,p_delete_history:purge}).abortSignal(AbortSignal.timeout(10000)),true);
  }

  async function revoke(tokenId:string) {
    if(inFlight.current)return;
    inFlight.current=true;setStatus(null);setFallback(null);setBusy(true);
    try {
      const result=await client!.rpc('supreme_revoke_api_token',{p_token_id:tokenId}).abortSignal(AbortSignal.timeout(10000));
      if(result.error)throw result.error;
      if(open.current){setTokens(previous=>previous?.filter(token=>token.id!==tokenId)??[]);setStatus(result.data?'revoked':null);}
    } catch {if(open.current)setStatus('error');}
    finally {inFlight.current=false;setBusy(false);}
  }

  return <details className="api-settings" onToggle={event=>{
    if(event.target!==event.currentTarget)return;
    open.current=event.currentTarget.open;
    if(open.current){setStatus(null);void refresh().catch(()=>{if(open.current)setStatus('error');});}
    else{setTokens(null);setStatus(null);setFallback(null);resetForm();setPick(defaultList||'');}
  }}>
    <summary>{t.apiTitle}</summary>
    {lists.length>0&&<form onSubmit={mint} autoComplete="off">
      {defaultList&&chosen&&<p className="api-target">{t.apiTarget} <strong><bdi>{display(chosen)}</bdi></strong></p>}
      {!defaultList&&<>
        <label htmlFor={`${id}-list`}>{t.apiList}</label>
        <select id={`${id}-list`} value={chosen?.id||''} disabled={busy} onChange={e=>{setPick(e.target.value);setShare(false);setManage(false);setPurge(false);}} required>
          <option value="" disabled>{t.apiChooseList}</option>
          {lists.map(list=><option key={list.id} value={list.id}>{display(list)}</option>)}
        </select>
      </>}
      <label htmlFor={`${id}-label`}>{t.apiLabel}</label>
      <input id={`${id}-label`} maxLength={60} value={label} disabled={busy} onChange={e=>setLabel(e.target.value)} required/>
      <p className="api-default">{t.apiAccess} {permissions(write,manage,purge,share)}</p>
      <button className="primary" type="submit" disabled={busy||!chosen||!label.trim()}>{t.apiMint}</button>
      <details className="api-advanced" ref={advanced}>
        <summary>{t.apiAdvanced}</summary>
        <label className="api-permission"><input type="checkbox" checked={write} disabled={busy} onChange={e=>setWrite(e.target.checked)}/>{t.apiWrite}</label>
        <label className="api-permission"><input type="checkbox" checked={manage} disabled={busy} onChange={e=>setManage(e.target.checked)}/>{t.apiManage}</label>
        <label className="api-permission"><input type="checkbox" checked={purge} disabled={busy} onChange={e=>setPurge(e.target.checked)}/>{t.apiDeleteHistory}</label>
        {chosen?.role==='owner'&&<label className="api-permission"><input type="checkbox" checked={share} disabled={busy} onChange={e=>setShare(e.target.checked)}/>{t.apiShare}</label>}
        <p className="api-agent-link"><a href="/agent.html" target="_blank" rel="noopener noreferrer">{t.apiDocs}</a></p>
      </details>
    </form>}
    {status&&<p role={status==='copied'||status==='revoked'?'status':'alert'}>
      {{error:t.apiError,limit:t.apiLimit,pairLimit:t.apiPairLimit,copyError:t.apiCopyError,copied:t.apiCopied,revoked:t.apiRevoked}[status]}
    </p>}
    {fallback&&<section className="api-secret" aria-label={t.apiAgentLink}>
      <textarea aria-label={t.apiAgentLink} dir="ltr" readOnly autoComplete="off" spellCheck={false} value={fallback} onFocus={e=>e.currentTarget.select()}/>
      <button className="quiet" type="button" onClick={()=>{setFallback(null);setStatus(null);}}>{t.close}</button>
    </section>}
    {tokens&&tokens.length>0&&<ul className="api-tokens" aria-label={t.apiTitle}>
      {tokens.map(token=>{
        const list=lists.find(l=>l.id===token.listId);
        return <li key={token.id}>
          <div className="api-token-row"><div><strong><bdi>{token.label}</bdi></strong><p><bdi>{list?display(list):t.noAccess}</bdi></p>
            <p>{permissions(token.canWrite,Boolean(token.canManage),Boolean(token.canDeleteHistory),token.canShare)}</p></div></div>
          <div className="api-actions">
            <button type="button" className="quiet api-agent-link" disabled={busy||!list} onClick={()=>void copySetup(()=>client!.rpc('supreme_issue_agent_setup',{p_connection:token.id}).abortSignal(AbortSignal.timeout(10000)))}>{t.apiAgentLink}</button>
            <button type="button" className="quiet" disabled={busy} aria-label={t.apiRevokeNamed(token.label)} onClick={()=>void revoke(token.id)}>{t.apiRevoke}</button>
          </div>
        </li>;
      })}
    </ul>}
  </details>;
}
