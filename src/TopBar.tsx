import type { ReactNode } from 'react';
import { Brand } from './Brand';
import { useLocale } from './i18n/locale';

export function TopBar({ staging = false, compact = false, actions }: { staging?: boolean; compact?: boolean; actions?: ReactNode }) {
  const { messages, other, toggle } = useLocale();
  return <header className="topbar">
    <Brand/>
    {!compact && <div className="topbar-actions">
      {staging && <span className="stage-label">{messages.stagingBuild}</span>}
      <button className="language-switch" type="button" lang={other.language} dir={other.direction}
        aria-label={other.messages.switchTo} onClick={toggle}>{other.messages.languageName}</button>
    </div>}
    {actions}
  </header>;
}

export function AppVersion() {
  const { messages } = useLocale();
  return <p className="app-version">{messages.appVersion} <bdi dir="ltr">{__SUPREME_VERSION__}</bdi></p>;
}
