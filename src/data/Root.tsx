import { useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import App from '../App';
import { TopBar } from '../TopBar';
import { LocaleProvider, useLocale } from '../i18n/locale';
import { clearCloudCache, useCloudList } from './cloud';
import { clearDiagnostics, diag, diagnosticCode, exportDiagnostics } from './diagnostics';
import { useLocalList } from './local';
import { client, cloudMode, finishEmailLink } from './supabase';

function Local() { return <App {...useLocalList()}/>; }

function Diagnostics() {
  const { messages: t } = useLocale();
  const [cleared, setCleared] = useState(false);
  function download() {
    const objectUrl = URL.createObjectURL(new Blob([exportDiagnostics()], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = objectUrl; link.download = 'supreme-diagnostics.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
  return <details className="diagnostics">
    <summary>{t.diagnostics}</summary>
    <p>{t.diagnosticsHint}</p>
    <div className="signin-options">
      <button className="quiet" type="button" onClick={download}>{t.downloadLog}</button>
      <button className="quiet" type="button" onClick={() => { clearDiagnostics(); setCleared(true); }}>{t.clearLog}</button>
    </div>
    {cleared && <p role="status">{t.logCleared}</p>}
  </details>;
}

function Gate({ title, children }: { title: string; children?: ReactNode }) {
  const { messages: t } = useLocale();
  return <main className="shell">
    <TopBar device={t.shared}/>
    <section className="signin" aria-labelledby="signin-title"><h1 id="signin-title">{title}</h1>{children}<Diagnostics/></section>
  </main>;
}

function Login({ linkFailed }: { linkFailed: boolean }) {
  const { messages: t } = useLocale();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'invalidLink' | 'rateLimited' | 'linkSendFailed' | null>(linkFailed ? 'invalidLink' : null);
  const [sent, setSent] = useState(false);

  async function sendLink(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError(null); setBusy(true);
    try {
      diag('auth.link_request', { outcome: 'started' });
      const address = email.trim();
      const { error } = await client!.auth.signInWithOtp({ email: address, options: {
        shouldCreateUser: false, emailRedirectTo: new URL('./', window.location.href).toString(),
      } });
      diag('auth.link_request', { outcome: error ? 'failed' : 'ok', errorCode: error ? diagnosticCode(error) : undefined });
      if (error?.status === 429) { setError('rateLimited'); return; }
      // Don't disclose whether a submitted address has an account.
      if (error && (error.status === 0 || (error.status ?? 0) >= 500)) throw error;
      setEmail(address); setSent(true);
    } catch (error) { diag('auth.link_request', { outcome: 'failed', errorCode: diagnosticCode(error) }); setError('linkSendFailed'); }
    finally { setBusy(false); }
  }

  return <Gate title={t.signInTitle}>
    {!sent ? <>
      <p>{t.signInHint}</p>
      <form onSubmit={sendLink}>
        <label htmlFor="auth-email">{t.email}</label>
        <input id="auth-email" type="email" maxLength={254} autoComplete="email" autoCapitalize="none" spellCheck={false} dir="ltr" required value={email} onChange={event => setEmail(event.target.value)}/>
        <button className="primary" disabled={busy} type="submit">{t.sendLink}</button>
      </form>
    </> : <>
      <p role="status">{t.linkSent(<bdi>{email}</bdi>)}</p>
      <div className="signin-options">
        <button className="quiet" disabled={busy} type="button" onClick={sendLink}>{t.resendLink}</button>
        <button className="quiet" disabled={busy} type="button" onClick={() => { setError(null); setSent(false); }}>{t.changeEmail}</button>
      </div>
    </>}
    {error && <p className="signin-error" role="alert">{t[error]}</p>}
  </Gate>;
}

const offlineOwnerKey = 'supreme:offline-user:v1';
function offlineOwner() {
  if (navigator.onLine) return null;
  try { return localStorage.getItem(offlineOwnerKey); } catch { return null; }
}

function SharedList({ userId }: { userId: string }) {
  const { messages: t } = useLocale();
  const labels = { loading: t.connecting, synced: t.shared, syncing: t.syncing, offline: t.offline, error: t.waitingToSync, denied: t.noAccess };
  const data = useCloudList(userId);
  const [exitError, setExitError] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const canSignOut = !data.pending && !signingOut;
  async function signOut() {
    if (!canSignOut) return;
    setExitError(false);
    setSigningOut(true);
    try {
      diag('auth.signout', { outcome: 'started' });
      const { error } = await client!.auth.signOut({ scope: 'local' });
      // The SDK removes the local session before trying server revocation.
      if (error && (await client!.auth.getSession()).data.session) throw error;
      clearCloudCache(userId);
      diag('auth.signout', { outcome: 'ok' });
    } catch (error) { diag('auth.signout', { outcome: 'failed', errorCode: diagnosticCode(error) }); setExitError(true); }
    finally { setSigningOut(false); }
  }
  const account = <footer className="account">
    {data.ready && <span>{t.shared}</span>}
    <button type="button" className="quiet" disabled={!canSignOut} onClick={signOut}>{t.signOut}</button>
    {data.pending > 0 && <span>{t.signOutAfterSync}</span>}
    {exitError && <span role="alert">{t.signOutFailed}</span>}
  </footer>;
  if (!data.ready) return <Gate title={labels[data.status]}>
    <p role="status">{data.status === 'denied' ? t.notAuthorized :
      data.status === 'offline' ? t.firstSignInOffline :
      data.status === 'error' ? t.loadFailed : t.loadingList}</p>
    {account}
  </Gate>;
  const warning = data.notice || data.status === 'offline' || data.status === 'error';
  return <App {...data} device={labels[data.status]} account={<>{account}<Diagnostics/></>} message={warning ? <div className="sync-message" role="status">
    {data.status === 'offline' || data.status === 'error' ? <p>{data.storageProblem
      ? t.noSyncOrStorage
      : t.offlineContinue}</p> : null}
    {data.notice && <div className="sync-notice"><p>{data.notice === 'conflict'
      ? t.conflict
      : t.rejected}</p><button className="quiet" type="button" onClick={data.dismissNotice}>{t.close}</button></div>}
  </div> : undefined}/>;
}

function CloudRoot() {
  const { messages: t } = useLocale();
  const initial = offlineOwner();
  const [userId, setUserId] = useState<string | null>(initial);
  const [ready, setReady] = useState(Boolean(initial));
  const [linkFailed, setLinkFailed] = useState(false);
  const [linkReady, setLinkReady] = useState(false);
  useEffect(() => {
    let active = true;
    diag('app.start', { outcome: navigator.onLine ? 'online' : 'offline' });
    const noteError = () => diag('app.error', { outcome: 'failed' });
    window.addEventListener('error', noteError);
    window.addEventListener('unhandledrejection', noteError);
    void finishEmailLink().then(ok => {
      if (active) { setLinkFailed(!ok); setLinkReady(true); }
    });
    const { data } = client!.auth.onAuthStateChange((event, session) => {
      const id = session?.user.id ?? (event === 'INITIAL_SESSION' ? offlineOwner() : null);
      if (event === 'INITIAL_SESSION' || event === 'SIGNED_OUT' || event === 'TOKEN_REFRESHED') {
        diag('auth.session', { outcome: id ? 'ok' : 'skipped' });
      }
      if (session?.user.id || event === 'SIGNED_OUT') {
        try {
          if (id) localStorage.setItem(offlineOwnerKey, id);
          else localStorage.removeItem(offlineOwnerKey);
        } catch { /* Cached data is optional. */ }
      }
      setUserId(id);
      setReady(true);
    });
    return () => {
      active = false; data.subscription.unsubscribe();
      window.removeEventListener('error', noteError);
      window.removeEventListener('unhandledrejection', noteError);
    };
  }, []);
  if (!ready || !linkReady) return <Gate title={t.connecting}><p role="status">{t.wait}</p></Gate>;
  return userId ? <SharedList key={userId} userId={userId}/> : <Login linkFailed={linkFailed}/>;
}

function AppMode() {
  const { messages: t } = useLocale();
  if (!cloudMode) return <Local/>;
  if (!client) return <Gate title={t.notConnected}><p>{t.missingConfig}</p></Gate>;
  return <CloudRoot/>;
}

export default function Root() {
  return <LocaleProvider><AppMode/></LocaleProvider>;
}
