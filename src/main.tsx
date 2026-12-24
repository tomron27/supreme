import { createRoot } from 'react-dom/client';
import Root from './data/Root';
import './styles.css';

createRoot(document.getElementById('root')!).render(<Root />);
if (import.meta.env.PROD && location.protocol !== 'file:' && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      // The online app still works if this browser blocks offline caching.
    });
  });
}
