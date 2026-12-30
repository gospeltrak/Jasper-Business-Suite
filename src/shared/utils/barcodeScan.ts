import type { Product } from '../../types';
import type { LanguageType } from '../contexts/LanguageContext';

export type PosBarcodeOutcome = 'added' | 'out-of-stock' | 'not-found' | 'channel-blocked';

export type BarcodeScanFeedback = 'added' | 'not-found' | 'ignored';

/** Small in-memory luminance sample, never stored or sent to a server. */
type CameraScene = Uint8Array;
export function createBarcodeSceneSampler(getVideo: () => HTMLVideoElement | null, expanded: boolean): () => CameraScene | null {
  let canvas: HTMLCanvasElement | null = null;
  let context: CanvasRenderingContext2D | null = null;
  return () => {
    try {
      const video = getVideo();
      if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight || !video.clientWidth || !video.clientHeight) return null;
      if (!canvas) {
        canvas = document.createElement('canvas');
        canvas.width = 24;
        canvas.height = 16;
        context = canvas.getContext('2d', { willReadFrequently: true });
      }
      if (!context) return null;
      const box = getBarcodeScanBox(video.clientWidth, video.clientHeight, expanded);
      const width = box.width * video.videoWidth / video.clientWidth;
      const height = box.height * video.videoHeight / video.clientHeight;
      context.drawImage(video, (video.videoWidth - width) / 2, (video.videoHeight - height) / 2, width, height, 0, 0, 24, 16);
      const rgba = context.getImageData(0, 0, 24, 16).data;
      const scene = new Uint8Array(384);
      for (let i = 0; i < scene.length; i++) scene[i] = (rgba[i * 4] * 77 + rgba[i * 4 + 1] * 150 + rgba[i * 4 + 2] * 29) >> 8;
      return scene;
    } catch { return null; }
  };
}

/** Compare the broad shape of the scene, compensating for auto exposure. */
function cameraSceneChanged(before: CameraScene, after: CameraScene): boolean {
  if (!before.length || before.length !== after.length) return false;
  let sumBefore = 0, sumAfter = 0;
  for (let i = 0; i < before.length; i++) { sumBefore += before[i]; sumAfter += after[i]; }
  const exposureShift = (sumAfter - sumBefore) / before.length;
  let shapeDelta = 0;
  for (let i = 0; i < before.length; i++) shapeDelta += Math.abs(after[i] - before[i] - exposureShift);
  return shapeDelta / before.length + Math.abs(exposureShift) * 0.15 >= 15;
}

/** Accept one barcode per presentation, not per successful frame. A decoder
 * miss alone can be autofocus or motion blur. Coalesce duplicate errors from
 * the mirrored decoder, require sustained absence, and when the camera frame
 * is available also require a sustained visual change before accepting the
 * next barcode. Once a presentation is accepted, all alternate decodes are
 * suppressed until removal evidence. Require three separated matching frames
 * before accepting a new presentation, including unknown products. */
export function createCameraBarcodePresentationGate(sampleScene?: () => CameraScene | null) {
  let heldCode: string | null = null;
  let baseline: CameraScene | null = null;
  let candidateCode: string | null = null;
  let candidateCount = 0;
  let candidateLastAt = -Infinity;
  const resetCandidate = () => {
    candidateCode = null; candidateCount = 0; candidateLastAt = -Infinity;
  };
  let consecutiveMisses = 0;
  let firstMissAt = 0;
  let lastMissAt = -Infinity;
  let lastSampleAt = -Infinity;
  let sceneChangedAt: number | null = null;
  let changedSamples = 0;
  const resetMisses = () => {
    consecutiveMisses = 0; firstMissAt = 0; lastMissAt = -Infinity;
    lastSampleAt = -Infinity; sceneChangedAt = null; changedSamples = 0;
  };
  const frame = () => {
    try { return sampleScene?.() ?? null; } catch { return null; }
  };
  return {
    read(raw: string, now: number): boolean {
      const code = raw.trim();
      if (!code || !Number.isFinite(now)) return false;
      // A decode is evidence there is still something in the guide, even if
      // autofocus/mirroring misreads it as a different barcode. Never let B
      // unlock A (A -> B -> A), or dispatch an unknown B for the held item.
      resetMisses();
      if (heldCode !== null) return false;
      if (candidateCode !== code || now - candidateLastAt > 500 || now < candidateLastAt) {
        candidateCode = code;
        candidateCount = 1;
        candidateLastAt = now;
        return false;
      }
      // Repeated callbacks from one video frame do not confirm the reading.
      if (now - candidateLastAt < 70) return false;
      candidateLastAt = now;
      candidateCount++;
      if (candidateCount < 3) return false;
      heldCode = code;
      baseline = frame();
      resetCandidate();
      return true;
    },
    miss(now: number): void {
      if (!Number.isFinite(now)) return;
      if (heldCode === null) {
        if (now - candidateLastAt > 500) resetCandidate();
        return;
      }
      // html5-qrcode may report both the normal and mirrored decode failure.
      if (now - lastMissAt < 70) return;
      if (now - lastMissAt > 500) resetMisses();
      if (consecutiveMisses === 0) firstMissAt = now;
      lastMissAt = now;
      consecutiveMisses++;
      const elapsed = now - firstMissAt;
      if (baseline && elapsed >= 300 && now - lastSampleAt >= 150) {
        lastSampleAt = now;
        const current = frame();
        if (current && cameraSceneChanged(baseline, current)) {
          if (sceneChangedAt === null) sceneChangedAt = now;
          changedSamples++;
        } else {
          sceneChangedAt = null;
          changedSamples = 0;
        }
      }
      const visuallyCleared = baseline && sceneChangedAt !== null
        && changedSamples >= 3 && now - sceneChangedAt >= 300;
      // If pixels cannot be sampled, use a longer conservative empty interval.
      const fallbackCleared = !baseline && elapsed >= 1100;
      if (consecutiveMisses >= 8 && elapsed >= 700 && (visuallyCleared || fallbackCleared)) {
        heldCode = null;
        baseline = null;
        resetCandidate();
        resetMisses();
      }
    },
  };
}

/** Recognize registered products even when their shop stock is zero. */
export function findBarcodeProduct(products: readonly Product[], raw: string): Product | null {
  const code = raw.trim();
  if (!code) return null;
  return products.find(product => String(product.barcode || '').trim() === code)
    || products.find(product => String(product.sku || '').trim().toUpperCase() === code.toUpperCase())
    || null;
}

/** Explicit zero shop stock must never fall through to warehouse/total stock. */
export function getPosShopStock(product: Pick<Product, 'shopStockQty' | 'stockQty'>): number {
  const stock = Number(product.shopStockQty ?? product.stockQty ?? 0);
  return Number.isFinite(stock) ? Math.max(0, stock) : 0;
}

export function fitsPosShopStock(product: Pick<Product, 'shopStockQty' | 'stockQty'>, quantity: number, unitsPerQuantity = 1): boolean {
  return Number.isFinite(quantity) && quantity > 0
    && Number.isFinite(unitsPerQuantity) && unitsPerQuantity > 0
    && quantity * unitsPerQuantity <= getPosShopStock(product) + 1e-8;
}

const MESSAGES: Record<LanguageType, Record<PosBarcodeOutcome, (value: string) => string>> = {
  en: {
    added: value => `${value} added`,
    'out-of-stock': value => `Out of stock — ${value}`,
    'not-found': value => `Product not found — ${value}`,
    'channel-blocked': value => `${value} cannot be sold in this sales channel.`,
  },
  sw: {
    added: value => `${value} imeongezwa`,
    'out-of-stock': value => `Stoki imeisha — ${value}`,
    'not-found': value => `Bidhaa haipo — ${value}`,
    'channel-blocked': value => `${value} haiwezi kuuzwa kwa aina hii ya mauzo.`,
  },
};

export const posBarcodeMessage = (outcome: PosBarcodeOutcome, language: LanguageType, value: string): string =>
  MESSAGES[language][outcome](value);

/** Expand the library's real decoding/shaded guide, bounded by the live feed. */
export function getBarcodeScanBox(width: number, height: number, expanded = false): { width: number; height: number } {
  return {
    width: Math.max(1, Math.min(expanded ? 420 : 230, Math.floor(width * (expanded ? 0.92 : 0.85)))),
    height: Math.max(1, Math.min(expanded ? 220 : 110, Math.floor(height * (expanded ? 0.74 : 0.7)))),
  };
}
