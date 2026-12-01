import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles/app.css';

async function start() {
  // Browser-only development: stand in for Electron's preload with an in-memory mock.
  // Never included in production builds (import.meta.env.DEV is false there).
  if (import.meta.env.DEV && !window.sightline) {
    const { createMockSightline } = await import('./dev/mockVault');
    const params = new URLSearchParams(window.location.search);
    const mock = createMockSightline({ seed: params.has('demo') });
    await mock.ready;
    window.sightline = mock;
    // Dev helper: simulate the backend detecting the passenger form.
    (window as unknown as { sightlineDemoForm: () => void }).sightlineDemoForm = mock.__emitForm;
    console.info('[sightline] Using the in-memory mock vault. Run sightlineDemoForm() to simulate a detected form. Demo PIN with ?demo: 246810');
  }
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void start();
