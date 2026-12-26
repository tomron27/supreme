import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import App from '../App';
import { Brand } from '../Brand';
import { About } from '../About';
import { Icon } from '../art';
import { AppVersion, TopBar } from '../TopBar';
import { LocaleProvider, useLocale } from '../i18n/locale';
import { clearCategoryCache } from './categories';
import { clearCloudCache, clearCloudListCache, useCloudList } from './cloud';
import { clearDiagnostics, diag, diagnosticCode, exportDiagnostics } from './diagnostics';
import { useLocalList } from './local';
import { client, cloudMode, finishEmailLink, googleEnabled, rememberGoogleAttempt, type SignInCallback } from './supabase';
import { canCreateList, canExportList, displayListName, captureInvitation, AppInviteAction, FriendInviteAction, clearListDirectory, CreateListScreen, forgetInvitation, joinList, listDirectory, ListsPanel, readRememberedLists, readSelectedList, rememberLists, rememberSelectedList } from './lists';
import { consumeAutoJoin, consumeInviteWelcome, GoogleInvite, googleInviteEnabled } from './GoogleInvite';
import type { Invitation, ListSummary } from './lists';
import { canShareList } from './roles';

function Local() { return <App {...useLocalList()}/>; }

function downloadJson(name: string, json: string) {
  const objectUrl = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = objectUrl; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

function Diagnostics({ userId }: { userId?: string }) {
  const { messages: t } = useLocale();
  const [cleared, setCleared] = useState(false);
  return <details className="diagnostics">
    <summary>{t.diagnostics}</summary>
    <p>{t.diagnosticsHint}</p>
    <div className="signin-options">
      <button className="quiet" type="button" onClick={() => downloadJson('supreme-diagnostics.json', exportDiagnostics(userId))}>{t.downloadLog}</button>
      <button className="quiet" type="button" onClick={() => { clearDiagnostics(userId); setCleared(true); }}>{t.clearLog}</button>
    </div>
    {cleared && <p role="status">{t.logCleared}</p>}

  </details>;
}

type Identity = { name?: string; email?: string };
function nameFor(user: { email?: string; user_metadata: Record<string, unknown> }): Identity {
  const clean = (value: unknown) => typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim() : '';
  const name = clean(user.user_metadata.given_name) || (clean(user.user_metadata.full_name) || clean(user.user_metadata.name)).split(/\s+/u)[0];
  return { name: name ? [...name].slice(0,40).join('') : undefined, email: clean(user.email) || undefined };
}
function Greeting({ identity }: { identity?: Identity }) {
  const { messages: t } = useLocale();
  return <p className="signed-in">{identity?.name ? t.greeting(<bdi dir="auto">{identity.name}</bdi>) :
    identity?.email ? t.signedInEmail(<bdi dir="ltr">{identity.email}</bdi>) : t.signedIn}</p>;
}

function Gate({ title, children, login = false, greeting, empty = false, userId }: { title: string; children?: ReactNode; login?: boolean; greeting?: ReactNode; empty?: boolean; userId?: string }) {
  return <main className="shell">
    <TopBar staging/>
    {greeting}
    <section className={login ? 'signin signin-login' : empty ? 'signin empty-directory' : 'signin'} aria-labelledby="signin-title">
      {empty && <div className="empty-directory-icon"><Icon name="basket" size={29}/></div>}
      <h1 id="signin-title">{title}</h1>{children}<Diagnostics userId={userId}/><About/>
    </section>
    <AppVersion/>
  </main>;
}

function Login({ callback, invitation }: { callback: SignInCallback; invitation: Invitation | null }) {
  const { messages: t } = useLocale();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'invalidLink' | 'rateLimited' | 'linkSendFailed' | null>(callback === 'email_error' ? 'invalidLink' : null);
  const [sent, setSent] = useState(false);
  const [existingOnly, setExistingOnly] = useState(false);
  const [googleFailure, setGoogleFailure] = useState(callback === 'google_error');
  const [needsInvitation, setNeedsInvitation] = useState(callback === 'invitation_needed');
  async function loginWithGoogle() {
    if (busy) return;
    setBusy(true); setGoogleFailure(false); setNeedsInvitation(false);
    try {
      rememberGoogleAttempt(true);
      const redirectTo = new URL('./', window.location.href).toString();
      const { error } = await client!.auth.signInWithOAuth({ provider: 'google', options: { redirectTo, queryParams: { prompt: 'select_account' } } });
      if (error) throw error;
    } catch { rememberGoogleAttempt(false); setBusy(false); setGoogleFailure(true); }
  }

  async function sendLink(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError(null); setBusy(true); rememberGoogleAttempt(false);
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

  if (invitation && !existingOnly && googleEnabled && googleInviteEnabled) {
    if (!invitation.appOnly) return <main className="shell">
      <TopBar/>
      <section className="signin signin-login signin-list-invite" aria-labelledby="signin-title">
        <h1 id="signin-title">{t.inviteTitle}</h1>
        <GoogleInvite invitation={invitation} onExisting={()=>setExistingOnly(true)}/>
      </section>
    </main>;
    return <Gate title={t.appInviteTitle} login>
      <GoogleInvite invitation={invitation} onExisting={()=>setExistingOnly(true)}/>
    </Gate>;
  }

  const googleButton = googleEnabled && <button type="button" className="google-login" disabled={busy} onClick={() => void loginWithGoogle()}>
    <img src="/brand/google-g.png" width="20" height="20" alt=""/>
    <span>{invitation ? t.existingGoogle : t.continueGoogle}</span>
  </button>;
  const existingLogin = <> {googleButton}
    {!sent ? <>
      {googleEnabled && <p className="signin-divider"><span>{t.emailAlternative}</span></p>}
      <form className="signin-email" onSubmit={sendLink}>
        <p id="auth-email-hint">{t.signInHint}</p>
        <label htmlFor="auth-email">{t.email}</label>
        <input id="auth-email" aria-describedby="auth-email-hint" type="email" maxLength={254} autoComplete="email" autoCapitalize="none" spellCheck={false} dir="ltr" required value={email} onChange={event => setEmail(event.target.value)}/>
        <button className={googleEnabled ? 'signin-email-button' : 'primary'} disabled={busy} type="submit">{t.sendLink}</button>
      </form>
    </> : <>
      <p role="status">{t.linkSent(<bdi>{email}</bdi>)}</p>
      <div className="signin-options">
        <button className="quiet" disabled={busy} type="button" onClick={sendLink}>{t.resendLink}</button>
        <button className="quiet" disabled={busy} type="button" onClick={() => { setError(null); setSent(false); }}>{t.changeEmail}</button>
      </div>
    </>}
    {error && <p className="signin-error" role="alert">{t[error]}</p>}
  </>;
  return <Gate title={t.signInTitle} login>
    <p className="signin-tagline">{t.signInTagline}</p>
    <p className="signin-audience">{t.signInInviteOnly}</p>
    {invitation && <p className="invite-note">{invitation.appOnly ? t.appInviteReceived : t.inviteSignIn}</p>}
    {invitation && <p className="signup-status">{t.inviteSupportedSite}</p>}
    {needsInvitation && <p className="signup-status" role="status">{t.inviteLinkNeeded}</p>}
    {googleFailure && <p className="signin-error" role="alert">{t.googleFailed}</p>}
    {existingLogin}
  </Gate>;
}

const offlineOwnerKey = 'supreme:offline-user:v1';
function offlineOwner() {
  if (navigator.onLine) return null;
  try { return localStorage.getItem(offlineOwnerKey); } catch { return null; }
}

async function signOutDevice(userId: string) {
  const { error } = await client!.auth.signOut({ scope: 'local' });
  if (error && (await client!.auth.getSession()).data.session) throw error;
  clearCategoryCache(userId);
  clearDiagnostics(userId);
  clearCloudCache(userId);
  clearListDirectory(userId);
}

function SharedList({ userId, current, controls, greeting, directory }: { userId: string; current: ListSummary; controls: (blocked: boolean, actions?: ReactNode, exportAction?: ReactNode) => ReactNode; greeting: ReactNode; directory: Parameters<typeof useCloudList>[3] }) {
  const { messages: t } = useLocale();
  const labels = { loading: t.connecting, synced: t.shoppingList, syncing: t.syncing, offline: t.offline, error: t.waitingToSync, denied: t.noAccess };
  const data = useCloudList(userId, current.id, current.legacy, directory);
  const [exitError, setExitError] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const canSignOut = !data.pending && !signingOut;
  async function signOut() {
    if (!canSignOut) return;
    setExitError(false);
    setSigningOut(true);
    try {
      diag('auth.signout', { outcome: 'started' }, userId);
      // The SDK removes the local session before trying server revocation.
      await signOutDevice(userId);
      diag('auth.signout', { outcome: 'ok' });
    } catch (error) { diag('auth.signout', { outcome: 'failed', errorCode: diagnosticCode(error) }, userId); setExitError(true); }
    finally { setSigningOut(false); }
  }
  const account = <footer className="account">
    <FriendInviteAction shareList={canShareList(current.role)}/>
    <AppInviteAction/>
    <button type="button" className="quiet" disabled={!canSignOut} onClick={signOut}>{t.signOut}</button>
    {data.pending > 0 && <span>{t.signOutAfterSync}</span>}
    {exitError && <span role="alert">{t.signOutFailed}</span>}
  </footer>;
  if (!data.ready) return <Gate title={labels[data.status]} greeting={greeting} userId={userId}>
    <p role="status">{data.status === 'denied' ? t.notAuthorized :
      data.status === 'offline' ? t.firstSignInOffline :
      data.status === 'error' ? t.loadFailed : t.loadingList}</p>
    {controls(Boolean(data.pending))}
    {account}
  </Gate>;
  const warning = data.notice || data.status === 'offline' || data.status === 'error';
  return <App {...data} userId={userId} title={displayListName(current, t.shoppingList)} role={current.role} authorizeExport={() => canExportList(current.id)} controls={(actions, exportAction) => controls(Boolean(data.pending), actions, exportAction)} shared account={<>{greeting}<p className="compact-stage-note">{t.stagingBuild}</p>{account}<Diagnostics userId={userId}/></>} message={warning ? <div className="sync-message" role="status">
    {data.status === 'offline' || data.status === 'error' ? <p>{data.storageProblem
      ? t.noSyncOrStorage
      : t.offlineContinue}</p> : null}
    {data.notice && <div className="sync-notice"><p>{data.notice === 'conflict'
      ? t.conflict
      : t.rejected}</p><button className="quiet" type="button" onClick={data.dismissNotice}>{t.close}</button></div>}
  </div> : undefined}/>;
}

function Workspace({ userId, invitation, clearInvitation, identity }: { userId: string; invitation: Invitation | null; clearInvitation: () => void; identity?: Identity }) {
  const { messages: t } = useLocale();
  const [lists, setLists] = useState<ListSummary[] | null>(() => navigator.onLine ? null : readRememberedLists(userId));
  const directoryRef = useRef(lists ?? readRememberedLists(userId));
  const [canStart, setCanStart] = useState(false);
  const [welcome, setWelcome] = useState(() => consumeInviteWelcome(invitation));
  const [joinedList, setJoinedList] = useState<string | null>(null);
  const [deleted, setDeleted] = useState(false);
  const [selected, setSelected] = useState(() => readSelectedList(userId));
  const [directoryFailed, setDirectoryFailed] = useState(false);
  const [leaveError, setLeaveError] = useState(false);
  const [joining, setJoining] = useState(false);
  const [creating, setCreating] = useState(false);
  const greeting = <Greeting identity={identity}/>;
  const [inviteError, setInviteError] = useState<'rejected' | 'offline' | 'network' | null>(null);
  const blocked = useRef(false);
  const request = useRef(0);
  const current = lists?.find(list => list.id === selected) ?? lists?.[0];

  function updateDirectory(next: ListSummary[]) {
    const keep = new Set(next.map(list => list.id));
    for (const removed of directoryRef.current ?? []) if (!keep.has(removed.id)) clearCloudListCache(userId, removed.id, removed.legacy);
    directoryRef.current = next;
    setLists(next); rememberLists(userId, next);
  }
  async function refresh() {
    if (!navigator.onLine) { setLists(previous => previous ?? readRememberedLists(userId)); return; }
    const version = ++request.current;
    try {
      const directory = await listDirectory();
      if (request.current !== version) return;
      updateDirectory(directory); setDirectoryFailed(false);
      if (!directory.length) {
        if (!navigator.onLine) return;
        const allowed = await canCreateList();
        if (request.current === version) setCanStart(allowed);
      }
    } catch { if (request.current === version) setDirectoryFailed(true); }
  }
  useEffect(() => {
    void refresh();
    const onVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
    const onDirectoryChanged = (event: StorageEvent) => {
      const remembered = readRememberedLists(userId);
      if (event.key === `supreme:lists:v1:${userId}` && remembered && JSON.stringify(remembered) !== JSON.stringify(directoryRef.current)) void refresh();
    };
    window.addEventListener('storage', onDirectoryChanged);
    window.addEventListener('online', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    // With a selected list, the minute heartbeat already detects membership
    // changes anywhere in this directory. Keep the quick discovery loop for an
    // empty workspace, and reconcile list metadata every five minutes otherwise.
    let minutes = 0;
    const timer = setInterval(() => {
      minutes = (minutes + 1) % 5;
      if (!directoryRef.current?.length || minutes === 0) onVisible();
    }, 60_000);
    return () => { request.current++; clearInterval(timer); window.removeEventListener('storage', onDirectoryChanged); window.removeEventListener('online', onVisible); document.removeEventListener('visibilitychange', onVisible); };
  }, [userId]);
  function select(id: string) {
    if (blocked.current) return;
    setSelected(id); rememberSelectedList(userId, id);
  }
  async function accept() {
    if (!invitation || joining || blocked.current) return;
    setInviteError(null);
    if (!navigator.onLine) { setInviteError('offline'); return; }
    setJoining(true);
    try {
      const id = await joinList(invitation.code);
      // Do not discard an edit made in the current list while acceptance was in flight.
      select(id);
      setJoinedList(id);
      clearInvitation();
      await refresh();
    } catch (error) {
      setInviteError((error as { code?: string } | null)?.code === '42501' ? 'rejected' : 'network');
    } finally { setJoining(false); }
  }
  useEffect(() => { if (invitation?.appOnly) clearInvitation(); }, [invitation]);
  const appInvite = <AppInviteAction/>;
  useEffect(() => {
    if (invitation && lists && !blocked.current && consumeAutoJoin(invitation)) void accept();
  }, [invitation, lists]);
  const pendingInvite = (locked: boolean) => invitation && !invitation.appOnly && <aside className="invite-card" aria-label={t.inviteTitle}>
    <strong>{t.inviteTitle}</strong>
    <div className="list-control-row">
      <button type="button" className="primary" disabled={joining || locked} onClick={() => void accept()}>{t.inviteAccept}</button>
      <button type="button" className="quiet" disabled={joining} onClick={() => { setInviteError(null); clearInvitation(); }}>{t.close}</button>
    </div>
    {inviteError && <p role="alert">{{ rejected: t.inviteRejected, offline: t.listsOffline, network: t.listsCannotUpdate }[inviteError]}</p>}
  </aside>;
  if (creating && lists) return <Gate title={t.createList} greeting={greeting} userId={userId}>
    <CreateListScreen onBack={() => setCreating(false)} onCreated={list => {
      setWelcome(false);
      request.current++;
      const next = [...(directoryRef.current ?? []), list];
      updateDirectory(next); select(list.id); setCreating(false); setDeleted(false); void refresh();
    }}/>
  </Gate>;
  if (current && lists) return <SharedList key={current.id} userId={userId} current={current} greeting={greeting}
    directory={{ known: () => directoryRef.current?.map(list => list.id).sort() ?? null, changed: () => void refresh() }} controls={(isBlocked, actions, exportAction) => {
    blocked.current = isBlocked;
    return <>{pendingInvite(isBlocked)}{joinedList===current.id&&<aside className="invite-card invite-joined"><Icon name="check" size={17}/><div role="status"><strong>{t.inviteOpenedList}</strong><p><bdi>{displayListName(current,t.shoppingList)}</bdi></p></div><button type="button" className="quiet" onClick={()=>{setJoinedList(null);document.getElementById('active-title')?.focus();}}>{t.inviteOpenList}</button></aside>}<ListsPanel lists={lists} current={current} actions={actions} exportAction={exportAction} blocked={isBlocked || joining} onSelect={select}
      onOpenCreate={() => { if (!blocked.current) setCreating(true); }} onRenamed={name => {
        request.current++;
        updateDirectory((directoryRef.current ?? []).map(list => list.id === current.id ? {...list, name} : list));
        void refresh();
      }} onDeleteUncertain={() => { void refresh(); }}
      onDeleted={id => {
        request.current++;
        const next = (directoryRef.current ?? []).filter(list => list.id !== id);
        updateDirectory(next);
        const fallback = next[0]?.id ?? null;
        setSelected(fallback); rememberSelectedList(userId, fallback); setDeleted(true); setCanStart(true);
        void refresh();
      }}/>{deleted && <p role="status" className="list-control-note">{t.listDeleted}</p>}</>;
  }}/>;
  blocked.current = false;
  if (!invitation && !directoryFailed && lists && canStart) return <Gate title={welcome?t.inviteWelcome:t.emptyDirectoryTitle} greeting={greeting} userId={userId} empty>
    {welcome&&<p role="status" className="empty-directory-status"><Icon name="check" size={17}/>{t.inviteWelcomeHint}</p>}
    <button type="button" className="primary empty-directory-create" onClick={() => setCreating(true)}><Icon name="plus" size={19}/>{t.createList}</button>
    <FriendInviteAction/>
    <AppInviteAction/>
    {deleted && <p className="empty-directory-status" role="status"><Icon name="check" size={17}/>{t.listDeleted}</p>}
    <div className="empty-directory-account">
      <button type="button" className="quiet" onClick={() => void signOutDevice(userId).catch(() => setLeaveError(true))}>{t.signOut}</button>
      {leaveError && <p role="alert">{t.signOutFailed}</p>}
    </div>
  </Gate>;
  const title = invitation && !invitation.appOnly ? t.inviteTitle : directoryFailed ? t.loadFailed : lists ? (canStart ? t.emptyDirectoryTitle : t.noAccess) : t.connecting;
  return <Gate title={title} greeting={greeting} userId={userId}>{pendingInvite(false) || <p role="status">{directoryFailed ? t.listsCannotUpdate : lists ? (canStart ? t.emptyDirectoryHint : t.notAuthorized) : t.loadingList}</p>}
    <FriendInviteAction/>
    {appInvite}
    {canStart && lists && <button type="button" className="primary" onClick={() => setCreating(true)}>{t.createList}</button>}
    {deleted && <p role="status">{t.listDeleted}</p>}
    <button type="button" className="quiet" onClick={() => void signOutDevice(userId).catch(() => setLeaveError(true))}>{t.signOut}</button>
    {leaveError && <p role="alert">{t.signOutFailed}</p>}
  </Gate>;
}

const splashDeadlineMs = 1050;
function coldSplash() {
  const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  return navigation?.type === 'navigate' && performance.now() < splashDeadlineMs;
}

function Splash() {
  const { messages: t } = useLocale();
  return <main className="splash" aria-label={t.connecting}>
    <Brand/>
    <p>{t.signInTagline}</p>
  </main>;
}

function CloudRoot() {
  const { messages: t } = useLocale();
  const initial = offlineOwner();
  const [userId, setUserId] = useState<string | null>(initial);
  const lastAccount = useRef(initial);
  const [identity, setIdentity] = useState<Identity>();
  const [ready, setReady] = useState(Boolean(initial));
  const [callback, setCallback] = useState<SignInCallback>('ok');
  const [linkReady, setLinkReady] = useState(false);
  const [showSplash, setShowSplash] = useState(coldSplash);
  useEffect(() => {
    if (!showSplash || (ready && linkReady)) return;
    // Start-up work is never gated by the splash. Slow starts return to the normal loading screen.
    const timer = window.setTimeout(() => setShowSplash(false), Math.max(0, splashDeadlineMs - performance.now()));
    return () => window.clearTimeout(timer);
  }, [showSplash, ready, linkReady]);
  const [invitation, setInvitation] = useState(captureInvitation);
  function clearInvitation() { forgetInvitation(); setInvitation(null); }
  useEffect(() => {
    const onInvitation = () => setInvitation(captureInvitation());
    window.addEventListener('hashchange', onInvitation);
    return () => window.removeEventListener('hashchange', onInvitation);
  }, []);
  useEffect(() => {
    let active = true;
    diag('app.start', { outcome: navigator.onLine ? 'online' : 'offline' });
    const noteError = () => diag('app.error', { outcome: 'failed' });
    window.addEventListener('error', noteError);
    window.addEventListener('unhandledrejection', noteError);
    void finishEmailLink().then(result => {
      if (active) { setCallback(result); setLinkReady(true); }
    });
    const { data } = client!.auth.onAuthStateChange((event, session) => {
      const id = session?.user.id ?? (event === 'INITIAL_SESSION' ? offlineOwner() : null);
      if (lastAccount.current && lastAccount.current !== id) {
        clearCategoryCache(lastAccount.current);
        clearDiagnostics(lastAccount.current);
      }
      lastAccount.current = id;
      if (event === 'INITIAL_SESSION' || event === 'SIGNED_OUT' || event === 'TOKEN_REFRESHED') {
        diag('auth.session', { outcome: id ? 'ok' : 'skipped' }, id ?? undefined);
      }
      if (session?.user.id || event === 'SIGNED_OUT') {
        try {
          if (id) localStorage.setItem(offlineOwnerKey, id);
          else localStorage.removeItem(offlineOwnerKey);
        } catch { /* Cached data is optional. */ }
      }
      setUserId(id);
      setIdentity(session?.user ? nameFor(session.user) : undefined);
      setReady(true);
    });
    return () => {
      active = false; data.subscription.unsubscribe();
      window.removeEventListener('error', noteError);
      window.removeEventListener('unhandledrejection', noteError);
    };
  }, []);
  if (!ready || !linkReady) return showSplash ? <Splash/> : <Gate title={t.connecting}><p role="status">{t.wait}</p></Gate>;
  return userId ? <Workspace key={userId} userId={userId} identity={identity} invitation={invitation} clearInvitation={clearInvitation}/> :
    <Login callback={callback} invitation={invitation}/>;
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
