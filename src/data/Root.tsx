import { useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import App from '../App';
import { Brand } from '../Brand';
import { clearCloudCache, useCloudList } from './cloud';
import { clearDiagnostics, diag, diagnosticCode, exportDiagnostics } from './diagnostics';
import { useLocalList } from './local';
import { client, cloudMode, finishEmailLink } from './supabase';

function Local() { return <App {...useLocalList()}/>; }

function Diagnostics() {
  const [cleared, setCleared] = useState(false);
  function download() {
    const objectUrl = URL.createObjectURL(new Blob([exportDiagnostics()], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = objectUrl; link.download = 'supreme-diagnostics.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
  return <details className="diagnostics">
    <summary>יומן תקלות</summary>
    <p>היומן כולל פעולות ומצבי חיבור, בלי רשימת הקניות או כתובות מייל.</p>
    <div className="signin-options">
      <button className="quiet" type="button" onClick={download}>הורדת יומן</button>
      <button className="quiet" type="button" onClick={() => { clearDiagnostics(); setCleared(true); }}>ניקוי מהמכשיר</button>
    </div>
    {cleared && <p role="status">היומן נוקה מהמכשיר.</p>}
  </details>;
}

function Gate({ title, children }: { title: string; children?: ReactNode }) {
  return <main className="shell">
    <header className="topbar"><Brand/><div className="device"><span className="dot"/>רשימה משותפת</div></header>
    <section className="signin" aria-labelledby="signin-title"><h1 id="signin-title">{title}</h1>{children}<Diagnostics/></section>
  </main>;
}

function Login({ linkFailed }: { linkFailed: boolean }) {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState(linkFailed
    ? 'קישור הכניסה כבר לא תקף או נפתח בדפדפן אחר. אפשר לבקש קישור חדש.' : '');
  const [sent, setSent] = useState(false);

  async function sendLink(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setErrorText(''); setBusy(true);
    try {
      diag('auth.link_request', { outcome: 'started' });
      const address = email.trim();
      const { error } = await client!.auth.signInWithOtp({ email: address, options: {
        shouldCreateUser: false, emailRedirectTo: new URL('./', window.location.href).toString(),
      } });
      diag('auth.link_request', { outcome: error ? 'failed' : 'ok', errorCode: error ? diagnosticCode(error) : undefined });
      if (error?.status === 429) { setErrorText('אי אפשר לשלוח קישור נוסף כרגע. אפשר לנסות שוב מאוחר יותר.'); return; }
      // Don't disclose whether a submitted address has an account.
      if (error && (error.status === 0 || (error.status ?? 0) >= 500)) throw error;
      setEmail(address); setSent(true);
    } catch (error) { diag('auth.link_request', { outcome: 'failed', errorCode: diagnosticCode(error) }); setErrorText('לא הצלחנו לשלוח קישור עכשיו. כדאי לבדוק את החיבור ולנסות שוב.'); }
    finally { setBusy(false); }
  }

  return <Gate title="כניסה לרשימת הקניות">
    {!sent ? <>
      <p>נשלח קישור כניסה חד-פעמי לכתובת המייל שהוגדרה לרשימה. לא צריך סיסמה.</p>
      <form onSubmit={sendLink}>
        <label htmlFor="auth-email">כתובת מייל</label>
        <input id="auth-email" type="email" maxLength={254} autoComplete="email" autoCapitalize="none" spellCheck={false} dir="ltr" required value={email} onChange={event => setEmail(event.target.value)}/>
        <button className="primary" disabled={busy} type="submit">שליחת קישור כניסה</button>
      </form>
    </> : <>
      <p role="status">אם הכתובת <bdi>{email}</bdi> מורשית, יגיע אליה קישור כניסה. פתחו אותו באותו מכשיר ובאותו דפדפן.</p>
      <div className="signin-options">
        <button className="quiet" disabled={busy} type="button" onClick={sendLink}>שליחת קישור מחדש</button>
        <button className="quiet" disabled={busy} type="button" onClick={() => { setErrorText(''); setSent(false); }}>שינוי כתובת מייל</button>
      </div>
    </>}
    {errorText && <p className="signin-error" role="alert">{errorText}</p>}
  </Gate>;
}

const offlineOwnerKey = 'supreme:offline-user:v1';
function offlineOwner() {
  if (navigator.onLine) return null;
  try { return localStorage.getItem(offlineOwnerKey); } catch { return null; }
}
const label = { loading: 'מתחבר לרשימה', synced: 'רשימה משותפת', syncing: 'מסנכרן שינויים', offline: 'ללא חיבור', error: 'ממתין לסנכרון', denied: 'אין גישה לרשימה' };

function SharedList({ userId }: { userId: string }) {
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
    {data.ready && <span>רשימה משותפת</span>}
    <button type="button" className="quiet" disabled={!canSignOut} onClick={signOut}>יציאה</button>
    {data.pending > 0 && <span>אפשר לצאת אחרי שהשינויים יסתנכרנו.</span>}
    {exitError && <span role="alert">לא הצלחנו לצאת. אפשר לנסות שוב.</span>}
  </footer>;
  if (!data.ready) return <Gate title={label[data.status]}>
    <p role="status">{data.status === 'denied' ? 'חשבון זה לא מורשה לרשימה. אפשר לצאת ולהיכנס עם כתובת שאושרה.' :
      data.status === 'offline' ? 'בכניסה הראשונה צריך חיבור לאינטרנט.' :
      data.status === 'error' ? 'לא הצלחנו לטעון את הרשימה. ננסה שוב כשהחיבור יחזור.' : 'טוען את רשימת הקניות…'}</p>
    {account}
  </Gate>;
  const warning = data.notice || data.status === 'offline' || data.status === 'error';
  return <App {...data} device={label[data.status]} account={<>{account}<Diagnostics/></>} message={warning ? <div className="sync-message" role="status">
    {data.status === 'offline' || data.status === 'error' ? <p>{data.storageProblem
      ? 'אין כרגע סנכרון או שמירה במכשיר. כדאי להשאיר את הדף פתוח.'
      : 'אפשר להמשיך לקנות. השינויים יסתנכרנו כשהחיבור יחזור.'}</p> : null}
    {data.notice && <div className="sync-notice"><p>{data.notice === 'conflict'
      ? 'פריט השתנה במכשיר אחר. שינוי אחד לא הוחל; הרשימה מעודכנת.'
      : 'שינוי אחד לא התקבל. אפשר לבדוק את הפריט ולנסות שוב.'}</p><button className="quiet" type="button" onClick={data.dismissNotice}>סגירה</button></div>}
  </div> : undefined}/>;
}

function CloudRoot() {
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
  if (!ready || !linkReady) return <Gate title="מתחבר לרשימה"><p role="status">רק רגע…</p></Gate>;
  return userId ? <SharedList key={userId} userId={userId}/> : <Login linkFailed={linkFailed}/>;
}

export default function Root() {
  if (!cloudMode) return <Local/>;
  if (!client) return <Gate title="הרשימה עדיין לא מחוברת"><p>חסרות הגדרות חיבור לשרת.</p></Gate>;
  return <CloudRoot/>;
}
