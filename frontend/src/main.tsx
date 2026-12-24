import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import 'lenis/dist/lenis.css';
import './index.css';
import App from './App.tsx';
import SetPasswordPage from './components/SetPasswordPage.tsx';
import { letWindowsLeave } from './springs';

letWindowsLeave();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {window.location.pathname === '/set-password' ? <SetPasswordPage /> : <App />}
  </StrictMode>
);
