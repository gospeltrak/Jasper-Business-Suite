import { useLayoutEffect, useRef } from 'react';

export const ORVIX_SPLASH_MS = 740;

// The original final silhouette. Both sampled edges trace this same path
// in opposite directions, so settling onto the Bézier outline does not jump.
const FINAL = 'M755 274 Q760 279 755 287 L661 419 Q656 427 646 423 A194 194 0 1 0 765 568 Q762 557 776 557 H865 Q899 557 933 501 Q945 485 950 505 A383 383 0 1 1 755 274 Z';
const OUTER = 'M755 274 A383 383 0 1 0 950 505 Q945 485 933 501';
const INNER = 'M755 274 Q760 279 755 287 L661 419 Q656 427 646 423 A194 194 0 1 0 765 568 Q762 557 776 557 H865 Q899 557 933 501';
const ACCENT = 'M840 245 H1048 Q1065 245 1055 260 L880 505 Q872 518 856 518 H645 Q630 518 640 503 L822 257 Q830 245 840 245Z';
const BAR = 'M220 525 H1020 V715 H220 Z';
const STEPS = 96;
const easeInOutCubic = (raw: number) => {
  const t = Math.max(0, Math.min(1, raw));
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
};

function sample(mark: SVGSVGElement, d: string) {
  const path = mark.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', d);
  const length = path.getTotalLength();
  return Array.from({ length: STEPS + 1 }, (_, i) => path.getPointAtLength((i / STEPS) * length));
}

// Roll a solid strip into a ring instead of lerping the two edges through
// one another. The last stretch follows the approved outline exactly.
function circleCenter(a: DOMPoint, b: DOMPoint, c: DOMPoint) {
  const x1 = b.x - a.x, y1 = b.y - a.y;
  const x2 = c.x - a.x, y2 = c.y - a.y;
  const r1 = (x1 * x1 + y1 * y1) / 2;
  const r2 = (x2 * x2 + y2 * y2) / 2;
  const det = x1 * y2 - y1 * x2;
  return { x: a.x + (r1 * y2 - y1 * r2) / det, y: a.y + (x1 * r2 - r1 * x2) / det };
}
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function createBend(outer: DOMPoint[], inner: DOMPoint[]) {
  const center = circleCenter(outer[22], outer[44], outer[66]);
  const theta = (p: DOMPoint) => Math.atan2(p.y - center.y, p.x - center.x);
  const first = theta(outer[0]);
  let sweep = 0;
  for (let i = 1; i <= STEPS; i++) sweep += wrap(theta(outer[i]) - theta(outer[i - 1]));
  const middle = first + sweep / 2;
  const heading = wrap(middle - Math.PI / 2);
  const radius = (383 + 194) / 2;
  const midX = center.x + radius * Math.cos(middle);
  const midY = center.y + radius * Math.sin(middle);

  return (t: number) => {
    const turn = sweep * t;
    const tangent = heading * t;
    const length = mix(800, radius * Math.abs(sweep), t);
    const resolveShape = easeInOutCubic((t - .73) / .27);
    const half = mix(95, (383 - 194) / 2, t);
    const x = mix(620, midX, t);
    const y = mix(620, midY, t);
    const top: string[] = [];
    const bottom: string[] = [];
    for (let i = 0; i <= STEPS; i++) {
      const u = i / STEPS - .5;
      const a = tangent + turn * u;
      const sin = Math.sin(a), cos = Math.cos(a);
      const px = x + (Math.abs(turn) < 1e-6 ? length * u : length * (sin - Math.sin(tangent)) / turn);
      const py = y + (Math.abs(turn) < 1e-6 ? 0 : length * (Math.cos(tangent) - cos) / turn);
      top.push(`${mix(px + sin * half, inner[i].x, resolveShape).toFixed(2)},${mix(py - cos * half, inner[i].y, resolveShape).toFixed(2)}`);
      bottom.push(`${mix(px - sin * half, outer[i].x, resolveShape).toFixed(2)},${mix(py + cos * half, outer[i].y, resolveShape).toFixed(2)}`);
    }
    return 'M' + top.concat(bottom.reverse()).join(' L') + ' Z';
  };
}

export default function OrvixSplashMark() {
  const svg = useRef<SVGSVGElement>(null);
  const ring = useRef<SVGPathElement>(null);
  const accent = useRef<SVGPathElement>(null);

  useLayoutEffect(() => {
    const mark = svg.current;
    const black = ring.current;
    const green = accent.current;
    if (!mark || !black || !green) return;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let frameId = 0;

    function settle() {
      black?.setAttribute('d', FINAL);
      green?.setAttribute('opacity', '1');
      green?.removeAttribute('transform');
    }
    function stopForReducedMotion() {
      if (motion.matches) {
        cancelAnimationFrame(frameId);
        settle();
      }
    }
    if (motion.matches) { settle(); return; }

    const outer = sample(mark, OUTER);
    const inner = sample(mark, INNER);
    const bend = createBend(outer, inner);
    const start = performance.now();
    let ringSettled = false;
    let accentSettled = false;
    // Anchor scale to the accent itself, not to the SVG corner.
    const cx = 846;
    const cy = 381;
    black.setAttribute('d', BAR);
    green.setAttribute('opacity', '0');
    green.setAttribute('transform', `translate(${cx * .03} ${cy * .03}) scale(.97)`);

    function frame(now: number) {
      if (!black || !green) return;
      const elapsed = now - start;
      const t = easeInOutCubic((elapsed - 25) / 530);
      const a = easeInOutCubic((elapsed - 515) / 135);
      if (t < 1) {
        black.setAttribute('d', bend(t));
      } else if (!ringSettled) {
        black.setAttribute('d', FINAL);
        ringSettled = true;
      }
      if (a < 1) {
        const remainder = .03 * (1 - a);
        green.setAttribute('opacity', a.toFixed(4));
        green.setAttribute('transform', `translate(${(cx * remainder).toFixed(4)} ${(cy * remainder).toFixed(4)}) scale(${(1 - remainder).toFixed(5)})`);
      } else if (!accentSettled) {
        green.setAttribute('opacity', '1');
        green.removeAttribute('transform');
        accentSettled = true;
      }
      if (!ringSettled || !accentSettled) frameId = requestAnimationFrame(frame);
    }

    motion.addEventListener?.('change', stopForReducedMotion);
    frameId = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(frameId);
      motion.removeEventListener?.('change', stopForReducedMotion);
    };
  }, []);

  return (
    <svg ref={svg} viewBox="0 0 1240 1240" width="128" height="128" aria-hidden="true" focusable="false"
      style={{ display: 'block', maxWidth: '55vw', height: 'auto' }}>
      <path ref={ring} d={BAR} fill="#171717" />
      <path ref={accent} d={ACCENT} fill="#00CC39" opacity="0" />
    </svg>
  );
}

export function OrvixRouteLoading() {
  return (
    <div data-orvix-route-loading="" role="status" aria-label="ORVIX" className="grid min-h-[100dvh] place-items-center bg-white">
      <svg viewBox="0 0 1240 1240" width="96" height="96" aria-hidden="true">
        <path d={FINAL} fill="#171717" />
        <path d={ACCENT} fill="#00CC39" />
      </svg>
    </div>
  );
}
