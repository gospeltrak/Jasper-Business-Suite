import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, Check, X } from 'lucide-react';
import { tourFunctions } from './orvix-workspace-tour-functions';
import './orvix-workspace-tour.css';

const menus = {
  overview: ['Home', 'See a summary of sales, expenses and stock for your business.', 'Mwanzo', 'Angalia muhtasari wa mauzo, matumizi na bidhaa za biashara yako.'],
  pos: ['Sell', 'Choose products, enter payment and issue a receipt.', 'Uza', 'Hapa ndipo unapofanya mauzo: chagua bidhaa, pokea malipo na toa risiti.'],
  'sales-list': ['Sales', 'Find recorded sales and open their receipts.', 'Mauzo', 'Tafuta mauzo yaliyorekodiwa na ufungue risiti zake.'],
  products: ['Stock', 'See, add, edit or remove products.', 'Bidhaa zilizopo', 'Hapa unaona bidhaa zako, unasajili mpya na unaweza kubadili au kufuta zilizopo.'],
  __more__: ['More', 'Open the rest of the menus available to your account.', 'Zaidi', 'Fungua menyu nyingine zinazopatikana kwenye akaunti yako.'],
  'purchases-list': ['Buying', 'Record purchases and receive products into stock.', 'Manunuzi', 'Rekodi manunuzi na ingiza bidhaa mpya kwenye stoo.'],
  suppliers: ['Partners', 'Keep supplier and customer details in one place.', 'Wadau', 'Hifadhi taarifa za wasambazaji na wateja sehemu moja.'],
  expenses: ['Expenses', 'Record, edit or delete business expenses.', 'Matumizi', 'Hapa unaandika, unarekebisha au kufuta matumizi ya biashara.'],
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
const core: Menu[] = ['overview', 'sales-list', 'pos', 'products'];
const additional: Menu[] = ['purchases-list', 'suppliers', 'expenses', 'reports', 'deliveries', 'cash-bank-matrix', 'forecasting', 'staff-members', 'branches', 'settings', 'subscription-modal'];
const xl = '(min-width: 1280px)';

type Props = {
  lang: 'sw' | 'en';
  welcome: boolean;
  allowed: string[];
  permissions: string[];
  onLanguage: (lang: 'sw' | 'en') => void;
  onMore: (open: boolean) => void;
  onNavigate: (menu?: string, section?: string) => void;
  onFinish: () => void;
};
type Spot = { top: number; left: number; width: number; height: number };
type Position = { x: number; y: number; arrow: 'left' | 'right' | 'top' | 'bottom'; point: number };
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(min, value), Math.max(min, max));

export default function OrvixWorkspaceTour({ lang, welcome, allowed, permissions, onLanguage, onMore, onNavigate, onFinish }: Props) {
  const sw = lang === 'sw';
  const [phase, setPhase] = useState<'language' | 'welcome' | 'steps'>('language');
  const choosingLanguage = phase === 'language';
  const intro = phase !== 'steps';
  const [desktop, setDesktop] = useState(() => matchMedia(xl).matches);
  const [index, setIndex] = useState(0);
  const [spot, setSpot] = useState<Spot | null>(null);
  const [namedAnchor, setNamedAnchor] = useState<{ selector: string; label: string } | null>(null);
  const [seenStep, setSeenStep] = useState<string>();
  const [lateStep, setLateStep] = useState<string>();
  const [focusedPoint, setFocusedPoint] = useState<string>();
  const [position, setPosition] = useState<Position | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const card = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const navigate = useRef(onNavigate);
  useLayoutEffect(() => { navigate.current = onNavigate; }, [onNavigate]);
  const title = useId();
  const description = useId();

  const moreSteps = additional.filter(id => (desktop || id !== 'branches') && allowed.includes(id));
  const steps = [
    ...core.filter(id => allowed.includes(id)),
    ...(!desktop && moreSteps.length ? ['__more__' as const] : []),
    ...moreSteps,
  ];
  const guide = steps.flatMap(menu => {
    const actions = tourFunctions[menu].filter(action => !action.permission || permissions.includes(action.permission));
    const [enTitle, enBody, swTitle, swBody] = menus[menu];
    const preview = { menu, preview: true, action: { en: [enTitle, enBody] as const, sw: [swTitle, swBody] as const, section: undefined, focus: undefined } };
    const inside = actions.map(action => ({ menu, action, preview: false }));
    if (menu === '__more__') return [preview];
    return menu === 'overview' ? inside : [preview, ...inside];
  });
  const active = clamp(index, 0, guide.length - 1);
  const menu = guide[active]?.menu;
  const action = guide[active]?.action;
  const previewMenu = guide[active]?.preview === true;
  const section = action?.section;
  const inMore = !intro && !desktop && previewMenu && !!menu && additional.includes(menu);
  const navSurface = desktop ? 'desktop' : inMore ? 'more' : 'mobile';
  const navSelector = !intro && menu ? `[data-orvix-tour-anchor="${navSurface}:${menu}"]` : null;
  const detailSelector = !intro && section ? `[data-orvix-tour-detail="${menu}:${section}"]` : null;
  const pointSelector = !intro && action?.focus ? `[data-orvix-tour-point~="${menu}:${action.focus}"]` : null;
  const selector = pointSelector || detailSelector || navSelector;
  const stepId = menu ? `${menu}:${active}` : '';
  const awaiting = !intro && seenStep !== stepId;
  const canMove = !awaiting || lateStep === stepId;
  const watchWorkspace = !previewMenu && menu !== 'subscription-modal';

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
    if (!intro && menu) navigate.current(previewMenu ? undefined : menu, section);
  }, [intro, menu, section, previewMenu]);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [active, phase, awaiting]);

  useLayoutEffect(() => {
    if (!selector) { setSpot(null); setPosition(null); return; }
    let frame = 0;
    let anchor: HTMLElement | null = null;
    const started = performance.now();
    const workspace = document.getElementById('workspace-content');
    const visible = (query: string | null) => query ? Array.from(document.querySelectorAll<HTMLElement>(query)).find(node => {
      if (!node.getClientRects().length) return false;
      const css = getComputedStyle(node);
      return css.visibility !== 'hidden' && css.display !== 'none';
    }) : undefined;
    setSpot(null);
    setPosition(null);
    setFocusedPoint(undefined);
    const draw = () => {
      const elapsed = performance.now() - started;
      const pageLoading = watchWorkspace && (workspace?.dataset.orvixTourPage !== menu || workspace?.querySelector('[data-orvix-tour-loading]'));
      if (pageLoading) {
        if (elapsed >= 11000) setLateStep(stepId);
        return;
      }
      const primaryTarget = visible(selector);
      // Some controls only exist with real data or permissions. Point to the
      // containing section if that control isn't available, never fake a record.
      if (!primaryTarget && elapsed < 650) return;
      const fallback = visible(detailSelector) || visible(navSelector) || (watchWorkspace ? workspace?.querySelector<HTMLElement>('h1, h2, h3') : null);
      const el = primaryTarget || fallback;
      setSeenStep(stepId);
      const chosen = primaryTarget && action?.focus ? `${menu}:${action.focus}` : el?.dataset.orvixTourPoint || el?.dataset.orvixTourDetail || el?.dataset.orvixTourAnchor;
      setFocusedPoint(chosen);
      if (el && el !== anchor) {
        anchor = el;
        el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      }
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
      const bottom = Math.min(maxHeight - 4, b.bottom + 4, top + 78);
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
    redraw();
    const contentObserver = new MutationObserver(redraw);
    if (workspace && watchWorkspace) contentObserver.observe(workspace, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-orvix-tour-page','data-orvix-tour-detail','data-orvix-tour-point'] });
    const timers = [90, 260, 680, 11050].map(delay => window.setTimeout(redraw, delay));
    const observer = new ResizeObserver(redraw);
    if (card.current) observer.observe(card.current);
    window.addEventListener('resize', redraw);
    window.addEventListener('scroll', redraw, true);
    return () => {
      observer.disconnect();
      contentObserver.disconnect();
      cancelAnimationFrame(frame);
      timers.forEach(window.clearTimeout);
      window.removeEventListener('resize', redraw);
      window.removeEventListener('scroll', redraw, true);
    };
  }, [selector, desktop, lang, stepId, menu, watchWorkspace, detailSelector, navSelector, action?.focus]);

  const last = active + 1 >= guide.length;
  const words = action?.[lang];
  const contextLabel = menu ? (namedAnchor?.selector === navSelector ? namedAnchor.label : menus[menu][sw ? 2 : 0]) : '';
  const advance = () => {
    if (choosingLanguage) return setPhase(welcome ? 'welcome' : 'steps');
    if (intro) return setPhase('steps');
    if (!canMove) return;
    if (last) return onFinish();
    setIndex(active + 1);
  };
  return (
    <dialog ref={dialog} className="orvix-tour" data-orvix-guide-focus={!awaiting ? focusedPoint : undefined} data-orvix-guide-stage={!intro ? (previewMenu ? "menu" : "inside") : undefined} lang={lang} translate="no" aria-labelledby={title} aria-describedby={description}
      onCancel={event => { event.preventDefault(); onFinish(); }}>
      <div className={spot && !intro && !awaiting ? 'orvix-tour-spot' : 'orvix-tour-dim'} style={spot && !intro && !awaiting ? spot : undefined} data-drawing={previewMenu && spot && !awaiting ? 'true' : undefined} aria-hidden="true">
        {previewMenu && spot && !awaiting && (
          <svg key={stepId} className="orvix-tour-outline" viewBox={`0 0 ${spot.width} ${spot.height}`} aria-hidden="true">
            <rect x="1" y="1" rx="9" width={Math.max(0, spot.width - 2)} height={Math.max(0, spot.height - 2)} pathLength="1" />
          </svg>
        )}
      </div>
      <section ref={card} className="orvix-tour-card" data-center={!position || intro || awaiting ? 'true' : undefined}
        style={!intro && !awaiting && position ? { left: position.x, top: position.y } : undefined}>
        {!intro && !awaiting && position && <span className="orvix-tour-tip" data-side={position.arrow} aria-hidden="true"
          style={position.arrow === 'left' || position.arrow === 'right' ? { top: position.point } : { left: position.point }} />}
        <button type="button" className="orvix-tour-close" aria-label={sw ? 'Funga mwongozo' : 'Close guide'} onClick={onFinish}><X size={18} aria-hidden="true" /></button>
        {intro && <img className="orvix-tour-brand" src="/pwa/orvix-v2/icon-192.png" alt="ORVIX" width="32" height="32" />}
        {!intro && <p className="orvix-tour-count"><span>{contextLabel}</span><span>{active + 1}/{guide.length}</span></p>}
        <h2 id={title} ref={heading} tabIndex={-1}>{choosingLanguage
          ? (sw ? 'Chagua lugha' : 'Choose a language')
          : intro ? (sw ? 'Karibu ORVIX' : 'Welcome to ORVIX')
          : awaiting ? (sw ? 'Inafungua sehemu…' : 'Opening this section…') : words?.[0]}</h2>
        <p id={description}>{choosingLanguage
          ? (sw ? 'ORVIX itatumia lugha hii.' : 'ORVIX will use this language.')
          : intro ? (sw ? 'Tembea kwenye menyu, hatua kwa hatua.' : 'Explore your menus, one step at a time.')
          : awaiting ? (canMove ? (sw ? 'Sehemu hii haijafunguka. Unaweza kwenda hatua inayofuata.' : 'This section has not opened. You can go to the next step.') : (sw ? 'Subiri kidogo.' : 'One moment.')) : words?.[1]}</p>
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
        <div className="orvix-tour-actions">
          <button type="button" className="orvix-tour-secondary" onClick={onFinish}>{sw ? 'Ruka' : 'Skip'}</button>
          {!intro && active > 0 && <button type="button" className="orvix-tour-secondary" onClick={() => setIndex(active - 1)}>{sw ? 'Nyuma' : 'Back'}</button>}
          <button type="button" className="orvix-tour-primary"
            disabled={!canMove} onClick={advance}>
            {choosingLanguage ? (sw ? 'Endelea' : 'Continue')
              : intro ? (sw ? 'Anza mwongozo' : 'Start tour')
              : last ? (sw ? 'Maliza' : 'Done') : (sw ? 'Inayofuata' : 'Next')}
            {!last || intro ? <ArrowRight size={16} aria-hidden="true" /> : null}
          </button>
        </div>
      </section>
    </dialog>
  );
}
