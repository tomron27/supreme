import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useLocale } from '../i18n/locale';
import { displayListName } from './lists';
import type { ListSummary } from './lists';
import { canShareList, isAgentRole } from './roles';
import type { AgentRole } from './roles';
import { client } from './supabase';

type TokenInfo = { id:string; label:string; listId:string; listName:string|null; canWrite:boolean; canShare:boolean; canManage?:boolean; canDeleteHistory?:boolean; canExport?:boolean; role:AgentRole };
const setupPattern=/^sup_setup_[0-9a-f]{64}$/;

export function ApiCredentials({lists,defaultList}:{lists:ListSummary[];defaultList?:string}) {
  const {messages:t}=useLocale();
  const id=useId();
  const [tokens,setTokens]=useState<TokenInfo[]|null>(null);
  const [pick,setPick]=useState(defaultList||'');
  const [label,setLabel]=useState('');
  const [role,setRole]=useState<AgentRole>('editor');
  const [fallback,setFallback]=useState<string|null>(null);
  const [busy,setBusy]=useState(false);
  const [status,setStatus]=useState<'error'|'limit'|'pairLimit'|'copyError'|'copied'|'revoked'|null>(null);
  const open=useRef(false);
  const inFlight=useRef(false);
  const writableLists=lists.filter(l=>canShareList(l.role));
  const chosen=writableLists.find(l=>l.id===pick);
  const display=(l:ListSummary)=>displayListName(l,t.shoppingList);
  const roles={editor:t.roleEditor,reader:t.roleReader};
  const permissions=(w:boolean,m:boolean,p:boolean,s:boolean)=>[t.apiReadShort,w?t.apiWriteShort:'',m?t.apiManageShort:'',p?t.apiDeleteHistoryShort:'',s?t.apiShareShort:''].filter(Boolean).join(' · ');
  const resetForm=()=>{setLabel('');setRole('editor');};
  useEffect(()=>{
    if(!fallback)return;
    const timer=setTimeout(()=>{setFallback(null);setStatus(null);},300_000);
    return ()=>clearTimeout(timer);
  },[fallback]);

  async function refresh() {
    const result=await client!.rpc('supreme_list_api_tokens').abortSignal(AbortSignal.timeout(8000));
    if(result.error || !Array.isArray(result.data) || !result.data.every(token=>isAgentRole(token?.role)))throw result.error??Error('Invalid connection response');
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
    void copySetup(()=>client!.rpc('supreme_create_agent_connection_for_role',{p_list:chosen.id,p_label:connectionName,p_role:role}).abortSignal(AbortSignal.timeout(10000)),true);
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
    {(defaultList ? Boolean(chosen) : writableLists.length>0)&&<form onSubmit={mint} autoComplete="off">
      {defaultList&&chosen&&<p className="api-target">{t.apiTarget} <strong><bdi>{display(chosen)}</bdi></strong></p>}
      {!defaultList&&<>
        <label htmlFor={`${id}-list`}>{t.apiList}</label>
        <select id={`${id}-list`} value={chosen?.id||''} disabled={busy} onChange={e=>{setPick(e.target.value);setRole('editor');}} required>
          <option value="" disabled>{t.apiChooseList}</option>
          {writableLists.map(list=><option key={list.id} value={list.id}>{display(list)}</option>)}
        </select>
      </>}
      <label htmlFor={`${id}-label`}>{t.apiLabel}</label>
      <input id={`${id}-label`} maxLength={60} value={label} disabled={busy} onChange={e=>setLabel(e.target.value)} required/>
      <label htmlFor={`${id}-role`}>{t.roleLabel}</label>
      <select id={`${id}-role`} value={role} disabled={busy} onChange={e=>setRole(e.target.value==='reader'?'reader':'editor')}>
        <option value="editor">{roles.editor}</option><option value="reader">{roles.reader}</option>
      </select>
      <p className="api-default">{role==='editor'?t.roleEditorHelp:t.roleReaderHelp}</p>
      <button className="primary" type="submit" disabled={busy||!chosen||!label.trim()}>{t.apiMint}</button>
      <p className="api-agent-link"><a href="/agent.html" target="_blank" rel="noopener noreferrer">{t.apiDocs}</a></p>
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
            <p>{roles[token.role]}{token.role==='editor'&&!token.canExport ? ` (${permissions(token.canWrite,Boolean(token.canManage),Boolean(token.canDeleteHistory),token.canShare)})` : ''}</p></div></div>
          <div className="api-actions">
            <button type="button" className="quiet api-agent-link" disabled={busy||!list||!canShareList(list.role)} onClick={()=>void copySetup(()=>client!.rpc('supreme_issue_agent_setup',{p_connection:token.id}).abortSignal(AbortSignal.timeout(10000)))}>{t.apiAgentLink}</button>
            <button type="button" className="quiet" disabled={busy} aria-label={t.apiRevokeNamed(token.label)} onClick={()=>void revoke(token.id)}>{t.apiRevoke}</button>
          </div>
        </li>;
      })}
    </ul>}
  </details>;
}
