import { useEffect, useRef, useState } from 'react';
import { useLocale } from '../i18n/locale';
import { Icon } from '../art';
import type { Invitation } from './lists';
import { client } from './supabase';

type IdentityButton = {
  initialize(options: {client_id:string; nonce:string; auto_select:false; use_fedcm_for_button:true;
    callback(result:{credential?:string}):void}):void;
  renderButton(node:HTMLElement,options:{theme:'outline';size:'large';type:'standard';text:'continue_with';locale:string;width:number}):void;
};
type GoogleBrowser = Window & { google?: { accounts?: {id?: IdentityButton} } };
const browser = window as GoogleBrowser;
const clientId = import.meta.env.VITE_SUPREME_GOOGLE_INVITE_CLIENT_ID?.trim();
export const googleInviteEnabled = /^[0-9]+-[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId ?? '');
const joinIntentKey='supreme:invite-join:v1';
const welcomeKey='supreme:invite-welcome:v1';
export function consumeInviteWelcome(invitation: Invitation | null): boolean {
  try {
    const match=invitation?.appOnly===true && sessionStorage.getItem(welcomeKey)===invitation.code;
    sessionStorage.removeItem(welcomeKey); return match;
  } catch { return false; }
}
function markWelcome(invitation:Invitation|null) {
  try { if(invitation) sessionStorage.setItem(welcomeKey,invitation.code); else sessionStorage.removeItem(welcomeKey); } catch { /* Optional UX. */ }
}
let loading: Promise<IdentityButton> | undefined;

function provider(): Promise<IdentityButton> {
  const ready = browser.google?.accounts?.id;
  if (ready) return Promise.resolve(ready);
  return loading ??= new Promise<IdentityButton>((resolve,reject) => {
    const script=document.createElement('script');
    script.src='https://accounts.google.com/gsi/client'; script.async=true;
    const finish=(error?:Error) => {
      clearTimeout(timer);
      const api=browser.google?.accounts?.id;
      if (api && !error) resolve(api);
      else { script.remove(); reject(error ?? Error('Google sign-in unavailable')); }
    };
    const timer=setTimeout(()=>finish(Error('Google sign-in unavailable')),9000);
    script.addEventListener('load',()=>finish(),{once:true});
    script.addEventListener('error',()=>finish(Error('Google sign-in unavailable')),{once:true});
    document.head.appendChild(script);
  }).catch(error=> { loading=undefined; throw error; });
}

function markAutoJoin(invitation:Invitation|null) {
  try {
    if (invitation?.appOnly === false) sessionStorage.setItem(joinIntentKey,invitation.code);
    else sessionStorage.removeItem(joinIntentKey);
  } catch { /* The recipient can still accept manually. */ }
}
export function consumeAutoJoin(invitation:Invitation):boolean {
  try {
    const code=sessionStorage.getItem(joinIntentKey);
    if (code!==invitation.code || invitation.appOnly) return false;
    sessionStorage.removeItem(joinIntentKey); return true;
  } catch { return false; }
}
const hex=(bytes:Uint8Array)=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');

export function GoogleInvite({invitation,onExisting}:{invitation:Invitation;onExisting:()=>void}) {
  const { messages:t, language }=useLocale();
  const button=useRef<HTMLDivElement>(null);
  const inProgress=useRef(false);
  const [state,setState]=useState<'loading' | 'idle' | 'signingIn' | 'browserError' | 'couldNotSignIn' | 'full' | 'unavailable' | 'pause'>('loading');
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    if (!clientId || !button.current) return;
    const element=button.current;
    let active=true;
    element.replaceChildren(); setState('loading'); markAutoJoin(null); markWelcome(null);
    let nonce: string;
    try { nonce=hex(crypto.getRandomValues(new Uint8Array(32))); }
    catch { setState('browserError'); return; }
    async function signIn(credential:string) {
      if (!active || inProgress.current) return;
      inProgress.current=true; setState('signingIn');
      const prepare=()=>fetch('/api/v1/internal/google-invite',{
        method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',redirect:'error',
        signal:AbortSignal.timeout(12000),
        body:JSON.stringify({kind:invitation.appOnly?'app':'list',code:invitation.code,credential,nonce}),
      });
      const status=async(response:Response)=>{
        if(response.status===429) return 'pause';
        const body=await response.json().catch(()=>null);
        if(response.status===409 && body?.error==='signup_full') return 'full';
        if(response.status===403 && body?.error==='invite_unavailable') return 'unavailable';
        return response.ok ? (body?.newAccount===true ? 'new' : 'existing') : 'failed';
      };
      try {
        const result=await status(await prepare());
        if (!active) return;
        if(result==='full'||result==='unavailable'||result==='pause'){setState(result);return;}
        if(result==='failed')throw Error('Google sign-in unavailable');
        markAutoJoin(invitation);
        if(result==='new' && invitation.appOnly)markWelcome(invitation);
        const {data,error}=await client!.auth.signInWithIdToken({provider:'google',token:credential,nonce});
        if (error || !data.session) {
          markAutoJoin(null); markWelcome(null);
          if(error?.status===429){if(active)setState('pause');return;}
          // The last seat may have been taken between preparation and insertion.
          if(result==='new'){
            const latest=await status(await prepare());
            if(latest==='full'||latest==='unavailable'||latest==='pause'){if(active)setState(latest);return;}
          }
          throw Error('Google sign-in did not finish');
        }
      } catch {
        markAutoJoin(null); markWelcome(null);
        if(active)setState('couldNotSignIn');
      } finally { inProgress.current=false; }
    }
    void Promise.resolve(client!.rpc('supreme_invitation_open',{p_code:invitation.code,p_app_only:invitation.appOnly}).abortSignal(AbortSignal.timeout(3500)))
    .then(async opened => {
      if(!active)return;
      if(!opened.error && opened.data===false){setState('unavailable');return;}
      // If preflight is unavailable, the verified Google gateway still decides.
      if (!crypto.subtle) throw Error('Google sign-in unavailable');
      const [google,hash]=await Promise.all([provider(), crypto.subtle.digest('SHA-256', new TextEncoder().encode(nonce))]);
      if (!active) return;
      google.initialize({client_id:clientId,nonce:hex(new Uint8Array(hash)),auto_select:false,use_fedcm_for_button:true,
        callback:result=>{ if(result.credential)void signIn(result.credential); }});
      google.renderButton(element,{theme:'outline',size:'large',type:'standard',text:'continue_with',locale:language,width:Math.max(200,Math.min(380,Math.floor(element.getBoundingClientRect().width)))});
      setState('idle');
    }).catch(()=>{ if(active)setState('browserError'); });
    return ()=>{ active=false; element.replaceChildren(); };
  },[invitation,language,attempt]);
  const blocked=state==='full'||state==='unavailable'||state==='pause';
  return <div className="google-invite-panel">
    <div ref={button} hidden={state==='browserError'||blocked} aria-busy={state==='loading'||state==='signingIn'}/>
    {(state==='loading'||state==='signingIn')&&<p role="status">{t.wait}</p>}
    {state==='browserError'&&<><p role="status">{t.inviteBrowserUnavailable}</p>
      <button type="button" className="quiet" onClick={()=>setAttempt(a=>a+1)}>{t.retryGoogle}</button></>}
    {state==='couldNotSignIn'&&<p role="status" className="signup-status">{t.inviteGoogleUnavailable}</p>}
    {blocked&&<section className="invite-outcome" aria-live="polite">
      {(state==='full'||state==='pause')&&<span className="empty-directory-icon"><Icon name="basket" size={29}/></span>}
      <h2>{state==='full'?t.inviteFullTitle:state==='unavailable'?t.inviteUnavailableTitle:t.invitePauseTitle}</h2>
      <p>{state==='full'?t.inviteFullHint:state==='unavailable'?t.inviteUnavailableHint:t.invitePauseHint}</p>
      {state==='pause'&&<button type="button" className="quiet" onClick={()=>setAttempt(a=>a+1)}>{t.retryGoogle}</button>}
    </section>}
    {state!=='loading'&&<button type="button" className="quiet invite-existing" disabled={state==='signingIn'} onClick={onExisting}>{t.inviteExistingSignIn}</button>}
  </div>;
}
