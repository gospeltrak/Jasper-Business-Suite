import { createRoot } from 'react-dom/client';
import SecurityActivityView from '../src/modules/platform-admin/components/SecurityActivityView';
import '../src/index.css';

createRoot(document.getElementById('root')!).render(
  <main className="dark min-h-screen bg-slate-950 font-sans text-white px-3 py-4 sm:px-8">
    <div className="mx-auto max-w-4xl">
      <p className="mb-3 text-xs font-medium text-slate-400">ORVIX Super Admin · Isolated UI test · Simulated data</p>
      <SecurityActivityView onNavigate={tab => { document.getElementById('fixture-navigation')!.textContent = 'Opened: ' + tab; }} />
      <p id="fixture-navigation" aria-live="polite" className="mt-2 text-xs text-slate-400"></p>
    </div>
  </main>
);
