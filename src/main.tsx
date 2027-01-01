import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';
import { isAndroidApp, isNativeApp } from './lib/servers';
import { restoreNativeLocation } from './lib/router';

if (isNativeApp()) {
  // Reopen the screen the user left (usually the last chat) instead of "/".
  restoreNativeLocation();
}
if (isAndroidApp()) {
  // Used by CSS to turn off browser-style text selection on native controls.
  document.documentElement.dataset.native = 'true';
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(<App />);
}
