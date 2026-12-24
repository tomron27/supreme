import { useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useLocale } from '../i18n/locale';
import type { ListSummary } from './lists';
import { client } from './supabase';

type TokenInfo = { id: string; label: string; listId: string; listName: string | null; canWrite: boolean; canShare: boolean; canManage?:boolean; canDeleteHistory?:boolean };
const tokenPattern = /^sup_v1_[0-9a-f]{64}$/;

export function ApiCredentials({ lists, defaultList }: { lists: ListSummary[]; defaultList?: string }) {
  const { messages: t } = useLocale();
  const id = useId();
  const [tokens, setTokens] = useState<TokenInfo[] | null>(null);
  const [pick, setPick] = useState(defaultList || '');
  const [label, setLabel] = useState('');
  const [write, setWrite] = useState(true);
  const [advanced,setAdvanced]=useState(false);
  const [share, setShare] = useState(false);
  const [manage,setManage]=useState(false);
  const [purge,setPurge]=useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [detailsStatus,setDetailsStatus]=useState<{id:string;copied:boolean}|null>(null);
  const [status, setStatus] = useState<'error' | 'limit' | 'copyError' | 'copied' | 'revoked' | null>(null);
  const open = useRef(false);
  const raw = useRef<HTMLTextAreaElement>(null);
  const labelInput=useRef<HTMLInputElement>(null);
  const chosen = lists.find(list => list.id === pick);
  const labelFor = (list:ListSummary) => list.legacy?t.shoppingList:list.name;
  const setupUrl=`${location.origin}/agent.html`;
  const connection = secret ? `Supreme URL: ${setupUrl}\nSupreme access key: ${secret}` : '';
  const listName=(token:TokenInfo)=>{const list=lists.find(l=>l.id===token.listId); return list?labelFor(list):token.listName;};
  const existingDetails=(token:TokenInfo)=>[`Supreme URL: ${setupUrl}`,`Supreme connection: ${token.label}`,
    listName(token)?`Supreme list: ${listName(token)}`:null,'Open the setup URL and use the Supreme access key already saved in your agent vault. If the key is lost, create a replacement connection. No access key is included here.'].filter(Boolean).join('\n');
  const docs = <a href="/agent.html" target="_blank" rel="noopener noreferrer">{t.apiDocs}</a>;

  async function refresh() {
    const result = await client!.rpc('supreme_list_api_tokens').abortSignal(AbortSignal.timeout(8000));
    if (result.error || !Array.isArray(result.data)) throw result.error ?? new Error('Invalid credentials response');
    if (open.current) setTokens(result.data as TokenInfo[]);
  }

  async function mint(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const connectionName=label.trim();
    if (!chosen || busy || secret || !connectionName) return;
    setSecret(null); setStatus(null); setBusy(true);
    try {
      const result = await client!.rpc('supreme_create_scoped_api_token', { p_list: chosen.id, p_label: connectionName, p_write: write,
        p_share: share && chosen.role === 'owner',p_manage:manage,p_delete_history:purge }).abortSignal(AbortSignal.timeout(10000));
      if (result.error) throw result.error;
      if (!result.data || typeof result.data.token !== 'string' || !tokenPattern.test(result.data.token)) throw new Error('Invalid one-time response');
      if (open.current) {
        setSecret(result.data.token); setLabel(''); setWrite(true); setShare(false); setManage(false); setPurge(false); setAdvanced(false);
        try { await refresh(); } catch { setStatus('error'); }
      }
    } catch (error) {
      if (open.current) setStatus((error as {code?: string} | null)?.code === '54000' ? 'limit' : 'error');
    } finally { setBusy(false); }
  }

  async function revoke(tokenId: string) {
    if (busy) return;
    setStatus(null); setSecret(null); setBusy(true);
    try {
      const result = await client!.rpc('supreme_revoke_api_token', { p_token_id: tokenId }).abortSignal(AbortSignal.timeout(10000));
      if (result.error) throw result.error;
      if (open.current) {
        setTokens(previous => previous?.filter(token => token.id !== tokenId) ?? []);
        setStatus(result.data ? 'revoked' : null);
      }
    } catch { if (open.current) setStatus('error'); }
    finally { setBusy(false); }
  }

  async function copy() {
    if (!secret) return;
    try { await navigator.clipboard.writeText(connection); setSecret(null); setStatus('copied'); }
    catch { setStatus('copyError'); requestAnimationFrame(()=>raw.current?.focus()); }
  }

  async function copyExisting(token:TokenInfo) {
    try { await navigator.clipboard.writeText(existingDetails(token)); setDetailsStatus({id:token.id,copied:true}); }
    catch { setDetailsStatus({id:token.id,copied:false}); }
  }

  function prepareReplacement(token:TokenInfo) {
    if (!chosen || chosen.id!==token.listId || busy || secret) return;
    const base=token.label.slice(0,60-t.apiReplacementSuffix.length).trimEnd();
    setLabel(base+t.apiReplacementSuffix);
    setWrite(token.canWrite); setShare(token.canShare && chosen.role==='owner');
    setManage(Boolean(token.canManage)); setPurge(Boolean(token.canDeleteHistory));
    setStatus(null); setDetailsStatus(null);
    requestAnimationFrame(()=>labelInput.current?.focus());
  }

  return <details className="api-settings" onToggle={event => {
    open.current = event.currentTarget.open;
    if (open.current) { setStatus(null); void refresh().catch(() => { if (open.current) setStatus('error'); }); }
    else { setSecret(null); setTokens(null); setStatus(null); setDetailsStatus(null); setLabel(''); setWrite(true); setShare(false); setManage(false); setPurge(false); setAdvanced(false); setPick(defaultList || ''); }
  }}>
    <summary>{t.apiTitle}</summary>
    <p>{t.apiIntro} {docs}</p>
    {lists.length>0 && !secret && <form onSubmit={mint} autoComplete="off">
      {defaultList && chosen && <p className="api-target">{t.apiTarget} <strong><bdi>{labelFor(chosen)}</bdi></strong></p>}
      {!defaultList && <>
        <label htmlFor={`${id}-list`}>{t.apiList}</label>
        <select id={`${id}-list`} value={chosen?.id || ''} disabled={busy} onChange={e => { setPick(e.target.value); setShare(false); setManage(false); setPurge(false); }} required>
          <option value="" disabled>{t.apiChooseList}</option>
          {lists.map(list => <option key={list.id} value={list.id}>{labelFor(list)}</option>)}
        </select>
      </>}
      <label htmlFor={`${id}-label`}>{t.apiLabel}</label>
      <input id={`${id}-label`} ref={labelInput} maxLength={60} value={label} disabled={busy} onChange={e=>setLabel(e.target.value)} required/>
      <p className="api-default">{[write?t.apiDefaultAccess:t.apiRead,manage?t.apiManageShort:'',purge?t.apiDeleteHistoryShort:'',share?t.apiShareShort:''].filter(Boolean).join(' · ')}</p>
      <button className="primary" type="submit" disabled={busy || !chosen || !label.trim()}>{t.apiMint}</button>
      <details className="api-advanced" open={advanced} onToggle={e=>setAdvanced(e.currentTarget.open)}>
        <summary>{t.apiAdvanced}</summary>
        <label className="api-permission"><input type="checkbox" checked={write} disabled={busy} onChange={e=>setWrite(e.target.checked)}/>{t.apiWrite}</label>
        <label className="api-permission"><input type="checkbox" checked={manage} disabled={busy} onChange={e=>setManage(e.target.checked)}/>{t.apiManage}</label>
        <label className="api-permission"><input type="checkbox" checked={purge} disabled={busy} onChange={e=>setPurge(e.target.checked)}/>{t.apiDeleteHistory}</label>
        {chosen?.role==='owner' && <label className="api-permission"><input type="checkbox" checked={share} disabled={busy} onChange={e=>setShare(e.target.checked)}/>{t.apiShare}</label>}
        <p className="api-agent-link"><a href="/agent.html" target="_blank" rel="noopener noreferrer">{t.apiAgentLink}</a> {t.apiAgentLinkHint}</p>
      </details>
    </form>}
    {secret && <section className="api-secret" aria-label={t.apiHandoff}>
      <p className="api-handoff-title"><strong>{t.apiHandoff}</strong></p>
      <ol className="api-handoff-steps"><li>{t.apiOneTime}</li><li>{t.apiPaste}</li></ol>
      {status==='copyError' && <textarea ref={raw} aria-label={t.apiConnection} dir="ltr" readOnly autoComplete="off" spellCheck={false} value={connection} onFocus={e=>e.currentTarget.select()}/>}
      <button type="button" className="primary" onClick={()=>void copy()}>{t.apiCopy}</button>
      <button type="button" className="quiet" onClick={()=>{setSecret(null);setStatus(null);}}>{t.close}</button>
    </section>}
    {status && <p role={status === 'error' || status === 'limit' || status === 'copyError' ? 'alert' : 'status'}>
      {{error:t.apiError,limit:t.apiLimit,copyError:t.apiCopyError,copied:t.apiCopied,revoked:t.apiRevoked}[status]}
    </p>}
    {tokens && tokens.length > 0 && <ul className="api-tokens" aria-label={t.apiTitle}>
      {tokens.map(token => <li key={token.id}>
        <div className="api-token-row">
          <div><strong><bdi>{token.label}</bdi></strong><p><bdi>{listName(token) || t.noAccess}</bdi></p>
            <p>{[t.apiReadShort,token.canWrite?t.apiWriteShort:'',token.canManage?t.apiManageShort:'',token.canDeleteHistory?t.apiDeleteHistoryShort:'',token.canShare?t.apiShareShort:''].filter(Boolean).join(' · ')}</p></div>
          <button className="quiet" type="button" disabled={busy} aria-label={t.apiRevokeNamed(token.label)} onClick={()=>void revoke(token.id)}>{t.apiRevoke}</button>
        </div>
        <details className="api-existing-details">
          <summary>{t.apiConnection}</summary>
          <p>{docs}</p>
          <p>{t.apiExistingHint}</p>
          <button className="quiet" type="button" onClick={()=>void copyExisting(token)}>{t.apiExistingCopy}</button>
          {detailsStatus?.id===token.id && (detailsStatus.copied?<p role="status">{t.apiExistingCopied}</p>:
            <><p role="alert">{t.apiCopyError}</p><textarea aria-label={t.apiConnection} dir="ltr" readOnly value={existingDetails(token)} onFocus={e=>e.currentTarget.select()}/></>)}
          {chosen?.id===token.listId && <button className="quiet" type="button" disabled={busy || Boolean(secret)} onClick={()=>prepareReplacement(token)}>{t.apiReplacement}</button>}
        </details>
      </li>)}
    </ul>}
  </details>;
}
