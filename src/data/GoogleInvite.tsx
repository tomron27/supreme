import { useEffect, useRef, useState } from 'react';
import { useLocale } from '../i18n/locale';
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

export function GoogleInvite({invitation}:{invitation:Invitation}) {
  const { messages:t, language }=useLocale();
  const button=useRef<HTMLDivElement>(null);
  const inProgress=useRef(false);
  const [state,setState]=useState<'loading' | 'idle' | 'signingIn' | 'browserError' | 'couldNotSignIn'>('loading');
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    if (!clientId || !button.current) return;
    const element=button.current;
    let active=true;
    element.replaceChildren(); setState('loading'); markAutoJoin(null);
    let nonce: string;
    try { nonce=hex(crypto.getRandomValues(new Uint8Array(32))); }
    catch { setState('browserError'); return; }
    async function signIn(credential:string) {
      if (!active || inProgress.current) return;
      inProgress.current=true; setState('signingIn');
      try {
        const result=await fetch('/api/v1/internal/google-invite',{
          method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',redirect:'error',
          signal:AbortSignal.timeout(12000),
          body:JSON.stringify({kind:invitation.appOnly?'app':'list',code:invitation.code,credential,nonce}),
        });
        if (!result.ok || !active) throw Error('Google sign-in unavailable');
        markAutoJoin(invitation);
        const {data,error}=await client!.auth.signInWithIdToken({provider:'google',token:credential,nonce});
        if (error || !data.session) throw Error('Google sign-in did not finish');
      } catch {
        markAutoJoin(null);
        if(active)setState('couldNotSignIn');
      } finally { inProgress.current=false; }
    }
    void Promise.resolve().then(() => {
      if (!crypto.subtle) throw Error('Google sign-in unavailable');
      return Promise.all([provider(), crypto.subtle.digest('SHA-256', new TextEncoder().encode(nonce))]);
    }).then(([google,hash])=>{
      if (!active) return;
      google.initialize({client_id:clientId,nonce:hex(new Uint8Array(hash)),auto_select:false,use_fedcm_for_button:true,
        callback:result=>{ if(result.credential)void signIn(result.credential); }});
      google.renderButton(element,{theme:'outline',size:'large',type:'standard',text:'continue_with',locale:language,width:Math.max(200,Math.min(380,Math.floor(element.getBoundingClientRect().width)))});
      setState('idle');
    }).catch(()=>{ if(active)setState('browserError'); });
    return ()=>{ active=false; element.replaceChildren(); };
  },[invitation,language,attempt]);
  return <div className="google-invite-panel">
    <div ref={button} hidden={state==='browserError'} aria-busy={state==='loading'||state==='signingIn'}/>
    {(state==='loading'||state==='signingIn')&&<p role="status">{t.wait}</p>}
    {state==='browserError'&&<><p role="status">{t.inviteBrowserUnavailable}</p>
      <button type="button" className="quiet" onClick={()=>setAttempt(a=>a+1)}>{t.retryGoogle}</button></>}
    {state==='couldNotSignIn'&&<p role="status" className="signup-status">{t.inviteGoogleUnavailable}</p>}
  </div>;
}
