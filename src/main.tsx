import { createRoot } from 'react-dom/client';
import Root from './data/Root';
import { diag, diagnosticCode } from './data/diagnostics';
import './styles.css';

createRoot(document.getElementById('root')!).render(<Root />);
if (import.meta.env.PROD && location.protocol !== 'file:' && 'serviceWorker' in navigator) {
  const register = () => {
    navigator.serviceWorker.register('./sw.js').then(() => {
      if (import.meta.env.MODE === 'staging') diag('app.pwa', { outcome: 'ok' });
    }).catch(error => {
      if (import.meta.env.MODE === 'staging') diag('app.pwa', { outcome: 'failed', errorCode: diagnosticCode(error) });
    });
  };
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}
