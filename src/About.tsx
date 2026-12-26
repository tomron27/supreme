import { Brand } from './Brand';
import { useLocale } from './i18n/locale';

export function About() {
  const {messages:t,language}=useLocale();
  return <details className="about-section">
    <summary>{t.about}</summary>
    <div className="about-content">
      <Brand/>
      <p className="about-tagline">{t.aboutTagline}</p>
      <p>{language==='he'?<>פיתוח ע״י אינסטינקט ו־<bdi dir="ltr">tomron27</bdi></>:<>Developed by Instinct and <bdi>tomron27</bdi></>}</p>
      <a href="https://github.com/tomron27/supreme" target="_blank" rel="noopener noreferrer">{t.aboutGitHub}</a>
    </div>
  </details>;
}
