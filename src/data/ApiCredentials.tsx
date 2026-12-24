import { useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useLocale } from '../i18n/locale';
import type { ListSummary } from './lists';
import { client } from './supabase';

type TokenInfo = { id: string; label: string; listId: string; listName: string | null; canWrite: boolean; canShare: boolean; expiresAt: string };
const tokenPattern = /^sup_v1_[0-9a-f]{64}$/;

export function ApiCredentials({ lists, defaultList }: { lists: ListSummary[]; defaultList?: string }) {
  const { language, messages: t } = useLocale();
  const id = useId();
  const [tokens, setTokens] = useState<TokenInfo[] | null>(null);
  const [pick, setPick] = useState(defaultList || '');
  const [label, setLabel] = useState('');
  const [write, setWrite] = useState(false);
  const [share, setShare] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<'error' | 'limit' | 'copyError' | 'copied' | 'revoked' | null>(null);
  const open = useRef(false);
  const raw = useRef<HTMLInputElement>(null);
  const chosen = lists.find(list => list.id === pick) || lists[0];
  const date = new Intl.DateTimeFormat(language, { dateStyle: 'medium' });

  async function refresh() {
    const result = await client!.rpc('supreme_list_api_tokens').abortSignal(AbortSignal.timeout(8000));
    if (result.error || !Array.isArray(result.data)) throw result.error ?? new Error('Invalid credentials response');
    if (open.current) setTokens(result.data as TokenInfo[]);
  }

  async function mint(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!chosen || busy || !label.trim()) return;
    setSecret(null); setStatus(null); setBusy(true);
    try {
      const result = await client!.rpc('supreme_create_api_token', { p_list: chosen.id, p_label: label.trim(), p_write: write,
        p_share: share && chosen.role === 'owner' }).abortSignal(AbortSignal.timeout(10000));
      if (result.error) throw result.error;
      if (!result.data || typeof result.data.token !== 'string' || !tokenPattern.test(result.data.token)) throw new Error('Invalid one-time response');
      if (open.current) {
        setSecret(result.data.token); setLabel(''); setWrite(false); setShare(false);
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
    try { await navigator.clipboard.writeText(secret); setSecret(null); setStatus('copied'); }
    catch { raw.current?.focus(); raw.current?.select(); setStatus('copyError'); }
  }

  return <details className="api-settings" onToggle={event => {
    open.current = event.currentTarget.open;
    if (open.current) { setStatus(null); void refresh().catch(() => { if (open.current) setStatus('error'); }); }
    else { setSecret(null); setTokens(null); setStatus(null); }
  }}>
    <summary>{t.apiTitle}</summary>
    <p>{t.apiIntro} <a href="/agent-api.md">{t.apiDocs}</a></p>
    {chosen && <form onSubmit={mint} autoComplete="off">
      <label htmlFor={`${id}-list`}>{t.apiList}</label>
      <select id={`${id}-list`} value={chosen.id} disabled={busy} onChange={e => { setPick(e.target.value); setShare(false); setSecret(null); }}>
        {lists.map(list => <option key={list.id} value={list.id}>{list.legacy ? t.shoppingList : list.name}</option>)}
      </select>
      <label htmlFor={`${id}-label`}>{t.apiLabel}</label>
      <input id={`${id}-label`} maxLength={60} value={label} disabled={busy} onChange={e => setLabel(e.target.value)} required/>
      <p>{t.apiRead}</p>
      <label className="api-permission"><input type="checkbox" checked={write} disabled={busy} onChange={e => setWrite(e.target.checked)}/>{t.apiWrite}</label>
      {chosen.role === 'owner' && <label className="api-permission"><input type="checkbox" checked={share} disabled={busy} onChange={e => setShare(e.target.checked)}/>{t.apiShare}</label>}
      <button className="primary" type="submit" disabled={busy || !label.trim()}>{t.apiMint}</button>
    </form>}
    {secret && <section className="api-secret" aria-label={t.apiOneTime}>
      <label htmlFor={`${id}-secret`}>{t.apiOneTime}</label>
      <input ref={raw} id={`${id}-secret`} dir="ltr" readOnly autoComplete="off" spellCheck={false} value={secret}/>
      <button type="button" className="quiet" onClick={() => void copy()}>{t.apiCopy}</button>
      <button type="button" className="quiet" onClick={() => setSecret(null)}>{t.close}</button>
    </section>}
    {status && <p role={status === 'error' || status === 'limit' || status === 'copyError' ? 'alert' : 'status'}>
      {{error:t.apiError,limit:t.apiLimit,copyError:t.apiCopyError,copied:t.apiCopied,revoked:t.apiRevoked}[status]}
    </p>}
    {tokens && tokens.length > 0 && <ul className="api-tokens" aria-label={t.apiTitle}>
      {tokens.map(token => <li key={token.id}>
        <div><strong><bdi>{token.label}</bdi></strong><p><bdi>{lists.find(l => l.id === token.listId)?.legacy ? t.shoppingList : token.listName || t.noAccess}</bdi> · <bdi>{date.format(new Date(token.expiresAt))}</bdi></p>
          <p>{[t.apiReadShort,token.canWrite ? t.apiWriteShort : '',token.canShare ? t.apiShareShort : ''].filter(Boolean).join(' · ')}</p></div>
        <button className="quiet" type="button" disabled={busy} aria-label={t.apiRevokeNamed(token.label)} onClick={() => void revoke(token.id)}>{t.apiRevoke}</button>
      </li>)}
    </ul>}
  </details>;
}
