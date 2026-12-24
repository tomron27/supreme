import { Brand } from './Brand';
import { useLocale } from './i18n/locale';

export function TopBar({ device }: { device: string }) {
  const { other, toggle } = useLocale();
  return <header className="topbar">
    <Brand/>
    <div className="topbar-actions">
      <div className="device"><span className="dot"/>{device}</div>
      <button className="language-switch" type="button" lang={other.language} dir={other.direction}
        aria-label={other.messages.switchTo} onClick={toggle}>{other.messages.languageName}</button>
    </div>
  </header>;
}
