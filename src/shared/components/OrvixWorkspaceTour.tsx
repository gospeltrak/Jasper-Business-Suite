import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, Check, Compass, Globe2, X } from 'lucide-react';
import { tourFunctions } from './orvix-workspace-tour-functions';
import './orvix-workspace-tour.css';

const menus = {
  overview: ['Home', 'See a summary of sales, expenses and stock for your business.', 'Mwanzo', 'Angalia muhtasari wa mauzo, matumizi na bidhaa za biashara yako.'],
  pos: ['Sell', 'Choose products, enter payment and issue a receipt.', 'Uza', 'Chagua bidhaa, rekodi malipo na toa risiti.'],
  'sales-list': ['Sales', 'Find recorded sales and open their receipts.', 'Mauzo', 'Tafuta mauzo yaliyorekodiwa na ufungue risiti zake.'],
  products: ['Stock', 'Add products, set prices and check quantities in stock.', 'Bidhaa', 'Sajili bidhaa, weka bei na angalia idadi iliyopo.'],
  __more__: ['More', 'Open the rest of the menus available to your account.', 'Zaidi', 'Fungua menyu nyingine zinazopatikana kwenye akaunti yako.'],
  'purchases-list': ['Buying', 'Record purchases and receive products into stock.', 'Manunuzi', 'Rekodi manunuzi na ingiza bidhaa mpya kwenye stoo.'],
  suppliers: ['Partners', 'Keep supplier and customer details in one place.', 'Wadau', 'Hifadhi taarifa za wasambazaji na wateja sehemu moja.'],
  expenses: ['Expenses', 'Record what the business spends, such as rent and transport.', 'Matumizi', 'Rekodi matumizi ya biashara kama kodi ya pango na usafiri.'],
  reports: ['Reports', 'Review your sales, expenses and stock for the dates you choose.', 'Ripoti', 'Chagua tarehe na uangalie mauzo, matumizi na bidhaa.'],
  deliveries: ['Delivery', 'Prepare delivery notes and keep track of deliveries.', 'Usafirishaji', 'Andaa hati za usafirishaji na fuatilia mizigo inayopelekwa.'],
  'cash-bank-matrix': ['Money & Bank', 'Track amounts moving through cash and other payment accounts.', 'Fedha na Benki', 'Fuatilia pesa zinazoingia na kutoka kwenye akaunti za malipo.'],
  forecasting: ['Forecasting', 'Use recorded trends to help plan your next stock purchases.', 'Mipango', 'Tumia mwenendo wa mauzo na bidhaa kupanga manunuzi yajayo.'],
  'staff-members': ['Staff', 'Manage staff accounts and who can access each part of ORVIX.', 'Wafanyakazi', 'Simamia akaunti za wafanyakazi na sehemu wanazoruhusiwa kutumia.'],
  branches: ['Branches', 'Open branch settings and manage separate workspaces.', 'Matawi', 'Fungua mipangilio ya matawi na simamia biashara kwa kila tawi.'],
  settings: ['Settings', 'Set your business details, logo, payment methods and preferences.', 'Mipangilio', 'Weka taarifa za biashara, nembo, njia za malipo na mapendeleo.'],
  'subscription-modal': ['Subscription', 'Check your current package and available renewal options.', 'Kifurushi', 'Angalia kifurushi chako cha sasa na njia za kukihuisha.'],
} as const;
type Menu = keyof typeof menus;
const core: Menu[] = ['overview', 'pos', 'sales-list', 'products'];
const additional: Menu[] = ['purchases-list', 'suppliers', 'expenses', 'reports', 'deliveries', 'cash-bank-matrix', 'forecasting', 'staff-members', 'branches', 'settings', 'subscription-modal'];
const xl = '(min-width: 1280px)';

type Props = {
  lang: 'sw' | 'en';
  welcome: boolean;
  allowed: string[];
  permissions: string[];
  onLanguage: (lang: 'sw' | 'en') => void;
  onMore: (open: boolean) => void;
  onFinish: () => void;
};
type Spot = { top: number; left: number; width: number; height: number };
type Position = { x: number; y: number; arrow: 'left' | 'right' | 'top' | 'bottom'; point: number };
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(min, value), Math.max(min, max));

export default function OrvixWorkspaceTour({ lang, welcome, allowed, permissions, onLanguage, onMore, onFinish }: Props) {
  const sw = lang === 'sw';
  const [phase, setPhase] = useState<'language' | 'welcome' | 'steps'>('language');
  const choosingLanguage = phase === 'language';
  const intro = phase !== 'steps';
  const [desktop, setDesktop] = useState(() => matchMedia(xl).matches);
  const [index, setIndex] = useState(0);
  const [spot, setSpot] = useState<Spot | null>(null);
  const [namedAnchor, setNamedAnchor] = useState<{ selector: string; label: string } | null>(null);
  const [position, setPosition] = useState<Position | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const card = useRef<HTMLElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const functionsList = useRef<HTMLUListElement>(null);
  const title = useId();
  const description = useId();

  const moreSteps = additional.filter(id => (desktop || id !== 'branches') && allowed.includes(id));
  const steps = [
    ...core.filter(id => allowed.includes(id)),
    ...(!desktop && moreSteps.length ? ['__more__' as const] : []),
    ...moreSteps,
  ];
  const active = clamp(index, 0, steps.length - 1);
  const step = steps[active];
  const inMore = !intro && !desktop && step !== undefined && additional.includes(step);
  const selector = !intro && step ? `[data-orvix-tour-anchor="${desktop ? 'desktop' : inMore ? 'more' : 'mobile'}:${step}"]` : null;

  useEffect(() => {
    const mq = matchMedia(xl);
    const sync = () => setDesktop(mq.matches);
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node) return;
    node.showModal();
    document.documentElement.dataset.orvixTourOpen = 'true';
    return () => {
      node.close();
      delete document.documentElement.dataset.orvixTourOpen;
    };
  }, []);

  useLayoutEffect(() => onMore(inMore), [inMore, onMore]);
  useEffect(() => {
    if (functionsList.current) functionsList.current.scrollTop = 0;
    primary.current?.focus({ preventScroll: true });
  }, [step, phase]);

  useLayoutEffect(() => {
    if (!selector) { setSpot(null); setPosition(null); return; }
    let frame = 0;
    const draw = () => {
      const el = document.querySelector<HTMLElement>(selector);
      const panel = card.current;
      if (!el || !panel || !el.getClientRects().length) { setSpot(null); setPosition(null); return; }
      const label = el.dataset.orvixTourName;
      if (label) setNamedAnchor(current => current?.selector === selector && current.label === label ? current : { selector, label });
      const b = el.getBoundingClientRect();
      const maxWidth = window.innerWidth;
      const maxHeight = window.innerHeight;
      const left = Math.max(4, b.left - 4);
      const top = Math.max(4, b.top - 4);
      const right = Math.min(maxWidth - 4, b.right + 4);
      const bottom = Math.min(maxHeight - 4, b.bottom + 4);
      if (right <= left || bottom <= top) { setSpot(null); setPosition(null); return; }
      setSpot({ top, left, width: right - left, height: bottom - top });
      const { width, height } = panel.getBoundingClientRect();
      const cx = (left + right) / 2;
      const cy = (top + bottom) / 2;
      const gap = 14;
      if (desktop && right + width + gap + 12 <= maxWidth) {
        const y = clamp(cy - height / 2, 12, maxHeight - height - 12);
        setPosition({ x: right + gap, y, arrow: 'left', point: clamp(cy - y, 14, height - 14) });
      } else {
        const fitsAbove = top - height - gap >= 12;
        const fitsBelow = bottom + gap + height <= maxHeight - 12;
        const above = fitsAbove || (!fitsBelow && top > maxHeight - bottom);
        const y = clamp(above ? top - height - gap : bottom + gap, 12, maxHeight - height - 12);
        const x = clamp(cx - width / 2, 12, maxWidth - width - 12);
        setPosition({ x, y, arrow: above ? 'bottom' : 'top', point: clamp(cx - x, 14, width - 14) });
      }
    };
    const redraw = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(draw); };
    document.querySelector<HTMLElement>(selector)?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    redraw();
    const timers = [90, 200, 340].map(delay => window.setTimeout(redraw, delay));
    const observer = new ResizeObserver(redraw);
    if (card.current) observer.observe(card.current);
    window.addEventListener('resize', redraw);
    window.addEventListener('scroll', redraw, true);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      timers.forEach(window.clearTimeout);
      window.removeEventListener('resize', redraw);
      window.removeEventListener('scroll', redraw, true);
    };
  }, [selector, desktop, lang]);

  const last = active === steps.length - 1;
  const words = step ? menus[step] : null;
  const actions = step ? (tourFunctions[step] || [])
    .filter(item => !item.permission || permissions.includes(item.permission))
    .map(item => item[lang]) : [];
  const advance = () => {
    if (choosingLanguage) return setPhase(welcome ? 'welcome' : 'steps');
    if (intro) return setPhase('steps');
    if (last) return onFinish();
    setIndex(active + 1);
  };
  return (
    <dialog ref={dialog} className="orvix-tour" lang={lang} translate="no" aria-labelledby={title} aria-describedby={description}
      onCancel={event => { event.preventDefault(); onFinish(); }}>
      <div className={spot && !intro ? 'orvix-tour-spot' : 'orvix-tour-dim'} style={spot && !intro ? spot : undefined} aria-hidden="true" />
      <section ref={card} className="orvix-tour-card" data-center={!position || intro ? 'true' : undefined}
        style={!intro && position ? { left: position.x, top: position.y } : undefined}>
        {!intro && position && <span className="orvix-tour-tip" data-side={position.arrow} aria-hidden="true"
          style={position.arrow === 'left' || position.arrow === 'right' ? { top: position.point } : { left: position.point }} />}
        <button type="button" className="orvix-tour-close" aria-label={sw ? 'Funga mwongozo' : 'Close guide'} onClick={onFinish}><X size={18} aria-hidden="true" /></button>
        <div className="orvix-tour-icon">
          {choosingLanguage ? <Globe2 size={19} aria-hidden="true" /> : <Compass size={19} aria-hidden="true" />}
        </div>
        {!intro && <p className="orvix-tour-count">{sw ? 'Hatua' : 'Step'} {active + 1} / {steps.length}</p>}
        <h2 id={title}>{choosingLanguage
          ? (sw ? 'Chagua lugha' : 'Choose your language')
          : intro ? (sw ? 'Karibu ORVIX' : 'Welcome to ORVIX')
          : (namedAnchor?.selector === selector ? namedAnchor?.label : words?.[sw ? 2 : 0])}</h2>
        <p id={description}>{choosingLanguage
          ? (sw ? 'Mfumo na mwongozo vitatumia lugha utakayochagua.' : 'ORVIX and this guide will use the language you choose.')
          : intro ? (sw ? 'Mwongozo huu unaonyesha kila menyu unayoweza kufungua na kazi zake.' : 'Explore the menus available to your account and see what you can do in each one.')
          : words?.[sw ? 3 : 1]}</p>
        {choosingLanguage && (
          <div className="orvix-tour-languages" role="group" aria-label={sw ? 'Lugha ya ORVIX' : 'ORVIX language'}>
            {(['en', 'sw'] as const).map(value => (
              <button type="button" key={value} lang={value} aria-pressed={lang === value} onClick={() => onLanguage(value)}>
                {value === 'en' ? 'English' : 'Kiswahili'}
                {lang === value && <Check size={15} aria-hidden="true" />}
              </button>
            ))}
          </div>
        )}
        {!intro && actions.length > 0 && (
          <div className="orvix-tour-functions">
            <h3>{sw ? 'Kazi za menyu hii' : 'What you can do here'} <span>{actions.length}</span></h3>
            <ul className="orvix-tour-function-list" ref={functionsList} tabIndex={0}
              aria-label={sw ? 'Kazi za menyu hii' : 'Menu functions'}>
              {actions.map(([label, explanation]) => <li key={label}><strong>{label}</strong><span>{explanation}</span></li>)}
            </ul>
          </div>
        )}
        <div className="orvix-tour-actions">
          <button type="button" className="orvix-tour-secondary" onClick={onFinish}>{sw ? 'Ruka' : 'Skip'}</button>
          {!intro && active > 0 && <button type="button" className="orvix-tour-secondary" onClick={() => setIndex(active - 1)}>{sw ? 'Nyuma' : 'Back'}</button>}
          <button ref={primary} type="button" className="orvix-tour-primary"
            onClick={advance}>
            {choosingLanguage ? (sw ? 'Endelea kwa Kiswahili' : 'Continue in English')
              : intro ? (sw ? 'Anza mwongozo' : 'Start tour')
              : last ? (sw ? 'Maliza' : 'Done') : (sw ? 'Endelea' : 'Next')}
            {!last || intro ? <ArrowRight size={16} aria-hidden="true" /> : null}
          </button>
        </div>
      </section>
    </dialog>
  );
}
