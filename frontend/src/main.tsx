import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import 'lenis/dist/lenis.css';
import './index.css';
import Gate from './Gate.tsx';
import SetPasswordPage from './components/SetPasswordPage.tsx';
import { letWindowsLeave } from './springs';
import { resolveTheme, savedTheme } from './theme';

declare global {
  interface Window {
    haInstallPrompt?: { prompt: () => Promise<void> };
  }
}

document.documentElement.dataset.theme = resolveTheme(savedTheme());
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  window.haInstallPrompt = e as unknown as { prompt: () => Promise<void> };
});
letWindowsLeave();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {window.location.pathname === '/set-password' ? <SetPasswordPage /> : <Gate />}
  </StrictMode>
);
