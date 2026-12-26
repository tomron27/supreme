import type { ReactNode, Ref } from 'react';
import { Icon } from './art';
import { useLocale } from './i18n/locale';

export function PopupHeader({ id, children, onDismiss, disabled, autoFocus, buttonRef }: {
  id: string;
  children: ReactNode;
  onDismiss?: () => void;
  disabled?: boolean;
  autoFocus?: boolean;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  const { messages: t } = useLocale();
  return <header className="popup-header">
    <button ref={buttonRef} type="button" className="quiet popup-back" aria-label={t.close} disabled={disabled} autoFocus={autoFocus}
      onClick={event => {
        if (onDismiss) onDismiss();
        else event.currentTarget.closest('dialog')?.close();
      }}><Icon name="back" size={22}/></button>
    <h2 id={id}>{children}</h2>
  </header>;
}
