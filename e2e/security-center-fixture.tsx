import { createRoot } from 'react-dom/client';
import SecurityActivityView from '../src/modules/platform-admin/components/SecurityActivityView';
import '../src/index.css';

// Simulated data only. A srcdoc frame uses real browser viewport media queries
// at the target width, without modifying any production bundle or route.
const device = new URLSearchParams(window.location.search).get('device');
const dimensions = device === 'phone' ? { width: 390, height: 844 } : device === 'tablet' ? { width: 810, height: 1080 } : null;
const root = createRoot(document.getElementById('root')!);
if (dimensions) {
  const script = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src;
  const css = document.querySelector<HTMLLinkElement>('link[rel="stylesheet"]')?.href;
  const source = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    (css ? '<link rel="stylesheet" href="' + css + '">' : '') +
    '</head><body style="margin:0;background:#020617"><div id="root"></div><script type="module" src="' + script + '"><'+'/script></body></html>';
  root.render(<main className="min-h-screen bg-slate-950 p-3 text-slate-200 text-center">
    <p className="mb-2 text-xs">Isolated {device} viewport · {dimensions.width} × {dimensions.height} · simulated data</p>
    <iframe title={device + ' Security Center viewport'} srcDoc={source} width={dimensions.width} height={dimensions.height}
      style={{display:'block', margin:'0 auto', background:'#020617', border:'1px solid #334155', borderRadius:16}}/>
  </main>);
} else {
  root.render(
    <main className="dark min-h-screen bg-slate-950 font-sans text-white px-3 py-4 sm:px-8">
      <div className="mx-auto max-w-4xl">
        <p className="mb-3 text-xs font-medium text-slate-400">ORVIX Super Admin · Isolated UI test · Simulated data</p>
        <SecurityActivityView onNavigate={tab => { document.getElementById('fixture-navigation')!.textContent = 'Opened: ' + tab; }} />
        <p id="fixture-navigation" aria-live="polite" className="mt-2 text-xs text-slate-400"></p>
      </div>
    </main>
  );
}
