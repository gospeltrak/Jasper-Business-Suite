import { useCallback, useEffect, useRef, useState } from 'react';
import { OrvixRouteLoading } from '../../shared/components/OrvixSplashMark';
import { useTranslation } from '../../shared/contexts/LanguageContext';

interface LandingPageProps {
  onNavigate: (route: string) => void;
  onReady: (ready: boolean) => void;
  isDark?: boolean;
  onToggleTheme?: () => void;
}

const LANDING_DOCUMENT = '/orvix-landing/index.html';

export default function LandingPage({ onNavigate, onReady }: LandingPageProps) {
  const { lang, setLang } = useTranslation();
  const [frameStatus, setFrameStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [frameAttempt, setFrameAttempt] = useState(0);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const cleanupRef = useRef<() => void>(() => undefined);

  const connectLandingNavigation = useCallback(() => {
    cleanupRef.current();
    const frameDocument = frameRef.current?.contentDocument;
    if (!frameDocument) return;

    const handleClick = (event: MouseEvent) => {
      const target = event.target as Element | null;
      const languageOption = target?.closest<HTMLButtonElement>('[data-lang]');
      const selectedLanguage = languageOption?.dataset.lang;
      if (selectedLanguage && ['en', 'sw'].includes(selectedLanguage)) {
        setLang(selectedLanguage as 'en' | 'sw');
        return;
      }

      const link = target?.closest<HTMLAnchorElement>('a');
      if (!link) return;

      const href = link.getAttribute('href') || '';
      const isTrialAction = link.classList.contains('btn') && (
        href === '#trial' || href.startsWith('mailto:info@orvix.africa')
      );

      if (isTrialAction) {
        event.preventDefault();
        onNavigate('/login?register=true');
        return;
      }

      if (href === '#affiliate') {
        event.preventDefault();
        onNavigate('/affiliate');
        return;
      }

      if (href === '#login') {
        event.preventDefault();
        onNavigate('/login');
      }
    };

    frameDocument.addEventListener('click', handleClick);
    cleanupRef.current = () => frameDocument.removeEventListener('click', handleClick);
  }, [onNavigate, setLang]);

  useEffect(() => () => cleanupRef.current(), []);

  useEffect(() => {
    onReady(frameStatus !== 'loading');
    if (frameStatus !== 'loading') return;
    const timeout = window.setTimeout(() => setFrameStatus('error'), 9000);
    return () => window.clearTimeout(timeout);
  }, [frameStatus, frameAttempt, onReady]);

  const revealRenderedLanding = useCallback(() => {
    if (!frameRef.current?.contentDocument?.querySelector('#root .header')) return false;
    connectLandingNavigation();
    frameRef.current.contentWindow?.postMessage({
      type: 'orvix-language-sync',
      language: lang,
    }, window.location.origin);
    setFrameStatus('ready');
    return true;
  }, [connectLandingNavigation, lang]);

  useEffect(() => {
    const handleLandingLanguage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== frameRef.current?.contentWindow) return;
      if (event.data?.type === 'orvix-landing-rendered') { revealRenderedLanding(); return; }
      if (event.data?.type !== 'orvix-language-change') return;
      if (!['en', 'sw'].includes(event.data.language)) return;
      setLang(event.data.language);
    };
    window.addEventListener('message', handleLandingLanguage);
    return () => window.removeEventListener('message', handleLandingLanguage);
  }, [setLang, revealRenderedLanding]);

  useEffect(() => {
    frameRef.current?.contentWindow?.postMessage({
      type: 'orvix-language-sync',
      language: lang,
    }, window.location.origin);
  }, [lang]);

  return (
    <main className="relative min-h-[100dvh] bg-white" aria-label="Orvix website">
      {frameStatus === 'loading' && <div className="absolute inset-0 z-10"><OrvixRouteLoading /></div>}
      {frameStatus === 'error' && (
        <div className="absolute inset-0 z-10 grid min-h-[100dvh] content-center justify-items-center gap-4 bg-white px-6 text-center">
          <p>{lang === 'sw' ? 'Ukurasa haujafunguka.' : 'The page couldn’t open.'}</p>
          <button type="button" className="rounded-lg bg-emerald-700 px-4 py-2 text-white"
            onClick={() => { setFrameStatus('loading'); setFrameAttempt(attempt => attempt + 1); }}>
            {lang === 'sw' ? 'Jaribu tena' : 'Try again'}
          </button>
        </div>
      )}
      <iframe
        key={frameAttempt}
        ref={frameRef}
        src={LANDING_DOCUMENT}
        title="Orvix POS and inventory management"
        tabIndex={frameStatus === 'ready' ? undefined : -1}
        onLoad={() => { if (!revealRenderedLanding() && frameRef.current?.contentDocument?.URL !== 'about:blank') setFrameStatus('error'); }}
        onError={() => setFrameStatus('error')}
        className="block min-h-[100dvh] w-full border-0 bg-white"
        style={{ height: '100dvh' }}
      />
    </main>
  );
}
