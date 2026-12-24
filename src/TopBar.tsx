import { Brand } from './Brand';
import { useLocale } from './i18n/locale';

export function TopBar({ demo = false, staging = false }: { demo?: boolean; staging?: boolean }) {
  const { messages, other, toggle } = useLocale();
  return <header className="topbar">
    <Brand/>
    <div className="topbar-actions">
      {demo && <div className="device"><span className="dot" aria-hidden="true"/>{messages.localDevice}</div>}
      {staging && <span className="stage-label">{messages.stagingBuild}</span>}
      <button className="language-switch" type="button" lang={other.language} dir={other.direction}
        aria-label={other.messages.switchTo} onClick={toggle}>{other.messages.languageName}</button>
    </div>
  </header>;
}
