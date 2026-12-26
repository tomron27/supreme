import type { Ref } from 'react';
import inlineBanner from '../docs/images/supreme-banner.svg?inline';
import hostedBanner from '../docs/images/supreme-banner.svg?no-inline';
import { useLocale } from './i18n/locale';

// Share the exact artwork used at the top of the project's GitHub README.
const banner = import.meta.env.MODE === 'staging' ? hostedBanner : inlineBanner;

function AboutContent() {
  const {messages:t,language}=useLocale();
  return <div className="about-content">
    <img className="about-banner" src={banner} alt="Supreme" width={1120} height={350}/>
    <p className="about-tagline">{t.aboutTagline}</p>
    <p>{language==='he'?<>פיתוח ע״י אינסטינקט ו־<bdi dir="ltr">tomron27</bdi></>:<>Developed by Instinct and <bdi>tomron27</bdi></>}</p>
    <a href="https://github.com/tomron27/supreme" target="_blank" rel="noopener noreferrer">{t.aboutGitHub}</a>
  </div>;
}

export function About() {
  const {messages:t}=useLocale();
  return <details className="about-section"><summary>{t.about}</summary><AboutContent/></details>;
}

export function AboutDialog({dialog,onClose}:{dialog:Ref<HTMLDialogElement>;onClose:()=>void}) {
  const {messages:t}=useLocale();
  return <dialog className="decision-dialog about-dialog" ref={dialog} aria-labelledby="main-about-title" onClose={onClose}>
    <h2 id="main-about-title">{t.about}</h2>
    <AboutContent/>
    <form method="dialog" className="decision-actions"><button className="quiet" autoFocus>{t.close}</button></form>
  </dialog>;
}
