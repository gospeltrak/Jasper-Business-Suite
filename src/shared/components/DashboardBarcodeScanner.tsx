import { useState, useEffect, useRef } from 'react';
import { Product } from '../../types';
import {
  Camera,
  X
} from 'lucide-react';
import { Html5Qrcode } from 'html5-qrcode';
import { useTranslation } from '../contexts/LanguageContext';
import { createCameraBarcodePresentationGate, createBarcodeSceneSampler, findBarcodeProduct, getBarcodeScanBox, type BarcodeScanFeedback } from '../utils/barcodeScan';

type CameraErrorCode = 'permission' | 'not-found' | 'in-use' | 'generic';

// Serializes every camera start/stop across every mount of this component.
// Each open/close of the scanner is a real mount/unmount (the parent only
// renders this component while scanning), and unmount's stopCamera() is
// fire-and-forget (React does not await cleanup functions) -- so closing
// and quickly reopening the scanner could previously let a new start()
// race a still-in-flight stop() for the *same physical camera hardware*,
// which the device then genuinely refuses with "camera already in use"
// even though nothing else is really holding it. Routing every start/stop
// through this single queue, regardless of which mount issued it, makes
// that impossible.
let cameraOpQueue: Promise<unknown> = Promise.resolve();
let scannerAudioContext: AudioContext | null = null;
function queueCameraOp<T>(op: () => Promise<T>): Promise<T> {
  const run = cameraOpQueue.then(op, op);
  cameraOpQueue = run.then(() => undefined, () => undefined);
  return run;
}

interface DashboardBarcodeScannerProps {
  isOpen: boolean;
  onClose: () => void;
  products: Product[];
  onScanSuccess: (scannedText: string, product: Product | null) => void | BarcodeScanFeedback;
  /** Renders as a plain in-page panel instead of a fixed full-screen modal
   * overlay -- used by the POS screen so the real cart stays visible right
   * next to/below the scanner instead of being hidden behind a dialog. */
  inline?: boolean;
  /** Shorter inline camera panel for screens where the cart needs more room. */
  compact?: boolean;
}

export default function DashboardBarcodeScanner({
  isOpen,
  onClose,
  products,
  onScanSuccess,
  inline = false,
  compact = false
}: DashboardBarcodeScannerProps) {
  const { lang } = useTranslation();
  const [useBeep] = useState(true);
  const [cameraErrorCode, setCameraErrorCode] = useState<CameraErrorCode | null>(null);
  const [cameraRetrying, setCameraRetrying] = useState(false);

  const scannerRef = useRef<Html5Qrcode | null>(null);
  const scannerContainerRef = useRef<HTMLDivElement>(null);
  const scanHandlersRef = useRef({ products, onScanSuccess });
  scanHandlersRef.current = { products, onScanSuccess };
  // Set on unmount so a start() still awaiting the queue (or the camera
  // permission prompt) releases the camera immediately once it does get a
  // stream, instead of leaving it open after the user already closed.
  const closedRef = useRef(false);

  // Preserve the POS success and not-found tones for other scanner contexts.
  const playBeep = (outcome: 'added' | 'not-found') => {
    if (!useBeep) return;
    try {
      const AC = window.AudioContext || (window as any).webkitAudioContext;
      if (!AC) return;
      if (!scannerAudioContext || scannerAudioContext.state === 'closed') scannerAudioContext = new AC();
      const audioCtx = scannerAudioContext;
      if (!audioCtx) return;
      const oscillator = audioCtx.createOscillator();
      const gainNode = audioCtx.createGain();
      const now = audioCtx.currentTime;
      const success = outcome === 'added';
      const duration = success ? 0.08 : 0.4;
      oscillator.connect(gainNode);
      gainNode.connect(audioCtx.destination);
      oscillator.type = success ? 'sine' : 'triangle';
      oscillator.frequency.setValueAtTime(success ? 800 : 200, now);
      if (!success) oscillator.frequency.exponentialRampToValueAtTime(140, now + duration);
      gainNode.gain.setValueAtTime(0, now);
      gainNode.gain.linearRampToValueAtTime(success ? 0.5 : 0.4, now + 0.01);
      gainNode.gain.linearRampToValueAtTime(0, now + duration);
      oscillator.onended = () => { oscillator.disconnect(); gainNode.disconnect(); };
      oscillator.start(now);
      oscillator.stop(now + duration);
      if (audioCtx.state === 'suspended') void audioCtx.resume().catch(() => {});
    } catch { /* Audio is optional when the platform blocks playback. */ }
  };

  // Unified Trigger Logic (Camera, Manual, Hardware)
  const handleItemBarcodeTrigger = (codeHex: string) => {
    const trimmed = codeHex.trim();
    if (!trimmed || closedRef.current) return;
    const foundProduct = findBarcodeProduct(scanHandlersRef.current.products, trimmed);

    // Inline POS owns its acceptance and exact success/warning/error sounds.
    // Other inline carts return an explicit outcome so a rejected or ignored
    // scan never plays a success sound. Product-form scans capture a code.
    const outcome = scanHandlersRef.current.onScanSuccess(trimmed, foundProduct);
    if (outcome === 'added' || outcome === 'not-found') playBeep(outcome);
    else if (!inline && outcome !== 'ignored') playBeep('added');
  };

  // Camera Lifecycle
  useEffect(() => {
    closedRef.current = false;
    if (isOpen && scannerContainerRef.current) {
      startCamera();
    }
    return () => {
      closedRef.current = true;
      stopCamera();
    };
  }, [isOpen, inline]);

  // When a user changes site camera permission in the browser and returns,
  // retry once automatically. Where Permissions API is unsupported, the
  // explicit Retry button is always available.
  useEffect(() => {
    if (!isOpen || cameraErrorCode !== 'permission') return;
    let cancelled = false;
    const retryIfGranted = async () => {
      if (document.visibilityState !== 'visible' || !navigator.permissions?.query) return;
      try {
        const permission = await navigator.permissions.query({ name: 'camera' as PermissionName });
        if (!cancelled && permission.state === 'granted') void startCamera();
      } catch { /* Safari may not support camera permission queries */ }
    };
    document.addEventListener('visibilitychange', retryIfGranted);
    window.addEventListener('focus', retryIfGranted);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', retryIfGranted);
      window.removeEventListener('focus', retryIfGranted);
    };
  }, [isOpen, cameraErrorCode]);

  const startCamera = () => queueCameraOp(async () => {
    if (closedRef.current || scannerRef.current?.isScanning) return;
    try {
      setCameraRetrying(true);
      setCameraErrorCode(null);
      // Clean up an unsuccessful previous start before reopening the camera.
      // All operations remain in the global queue to avoid hardware races.
      if (scannerRef.current) {
        try {
          if (scannerRef.current.isScanning) await scannerRef.current.stop();
          await scannerRef.current.clear();
        } catch { /* recover from an old failed start */ }
        scannerRef.current = null;
      }
      const html5QrCode = new Html5Qrcode("reader");
      scannerRef.current = html5QrCode;
      const sampleScene = createBarcodeSceneSampler(() => scannerContainerRef.current?.querySelector('video') ?? null, inline);
      const presentation = createCameraBarcodePresentationGate(sampleScene);

      const config = {
        fps: 10,
        // Expand the actual clear decoding area in POS, including the
        // library's shaded guide; keep it inside the live camera dimensions.
        qrbox: (width: number, height: number) => getBarcodeScanBox(width, height, inline),
        aspectRatio: 1.333334
      };

      await html5QrCode.start(
        { facingMode: "environment" },
        config,
        (decodedText) => {
          if (closedRef.current || scannerRef.current !== html5QrCode) return;
          // Keep the camera open, but accept one item per presentation.
          // Holding a barcode in view must never keep incrementing the cart.
          if (presentation.read(decodedText, performance.now())) handleItemBarcodeTrigger(decodedText);
        },
        () => {
          if (closedRef.current || scannerRef.current !== html5QrCode) return;
          presentation.miss(performance.now());
        }
      );

      // The scanner was closed while we were waiting for the camera
      // permission prompt / stream to open -- release it right away
      // instead of leaving it running behind a closed panel.
      if (closedRef.current) {
        await html5QrCode.stop().catch(() => {});
        try { html5QrCode.clear(); } catch { /* already cleared */ }
        scannerRef.current = null;
      }
    } catch (err: any) {
      if (closedRef.current) return;
      console.error('Camera init error:', err);
      // html5-qrcode wraps the real DOMException into a plain describing
      // string ("Error getting userMedia, error = NotAllowedError: ...")
      // instead of rethrowing it, so the only reliable signal left is that
      // name appearing inside the stringified error -- there is no .name
      // property to read directly here.
      const text = String(err?.message ?? err ?? '');
      if (/NotAllowedError|PermissionDeniedError|SecurityError|Permission denied/i.test(text)) {
        setCameraErrorCode('permission');
      } else if (/NotFoundError|DevicesNotFoundError/i.test(text)) {
        setCameraErrorCode('not-found');
      } else if (/NotReadableError|TrackStartError/i.test(text)) {
        setCameraErrorCode('in-use');
      } else {
        setCameraErrorCode('generic');
      }
    } finally {
      if (!closedRef.current) setCameraRetrying(false);
    }
  });

  const stopCamera = () => queueCameraOp(async () => {
    if (scannerRef.current && scannerRef.current.isScanning) {
      try {
        await scannerRef.current.stop();
        await scannerRef.current.clear();
      } catch (err) {
        console.warn('Error stopping camera:', err);
      }
    }
    scannerRef.current = null;
  });

  // Hardware Scanner Listener (HID Keyboard Emulation)
  useEffect(() => {
    if (!isOpen) return;

    let buffer = '';
    let lastKeyTime = 0;

    const handleKeyDown = (e: KeyboardEvent) => {
      const now = Date.now();
      // Hardware scanners enter text extremely fast (< 30ms per char)
      if (now - lastKeyTime > 100) {
        buffer = ''; // Reset buffer if too slow (human typing)
      }
      lastKeyTime = now;

      if (e.key === 'Enter') {
        if (buffer.length > 2) {
          handleItemBarcodeTrigger(buffer);
          buffer = '';
        }
      } else if (e.key.length === 1) {
        buffer += e.key;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, inline]);

  if (!isOpen) return null;

  const errorCopy = cameraErrorCode ? (lang === 'sw' ? {
    permission: { title: 'Ruhusa ya kamera imezuiwa', message: 'Ruhusu Kamera kwenye ruhusa za tovuti hii katika kivinjari, kisha bonyeza Jaribu tena. Pia unaweza kutumia scanner ya USB au Bluetooth.' },
    'not-found': { title: 'Hakuna kamera iliyopatikana', message: 'Kifaa hiki hakina kamera inayoweza kutumika kuscan. Tumia scanner ya USB au Bluetooth.' },
    'in-use': { title: 'Kamera inatumika', message: 'Programu nyingine kwenye kifaa hiki inatumia kamera. Ifunge kisha jaribu tena.' },
    generic: { title: 'Hakuna connection ya kamera', message: 'Imeshindikana kuunganisha kamera. Jaribu tena, au tumia scanner ya USB au Bluetooth.' },
  }[cameraErrorCode] : {
    permission: { title: 'Camera access is off', message: 'Allow Camera in this site’s browser permissions, then tap Try again. You can also use a USB or Bluetooth scanner.' },
    'not-found': { title: 'No camera found', message: 'This device has no usable camera. Use a USB or Bluetooth scanner instead.' },
    'in-use': { title: 'Camera already in use', message: 'Another app on this device is using the camera. Close it and try again.' },
    generic: { title: 'No camera connection', message: 'Could not connect to the camera. Try again, or use a USB or Bluetooth scanner.' },
  }[cameraErrorCode]) : null;

  const content = (
    <>
        <div className="p-2">
          {/* The open centre rectangle is the library's actual enlarged
             shaded-overlay decoding guide (see qrbox in startCamera); it stays
             empty/clear so the live camera feed shows through while it
             works, and turns into the error panel below only on failure. */}
          <div className={`relative w-full ${inline ? (compact ? 'h-40 sm:h-48 lg:h-52' : 'h-64 sm:h-72 lg:h-80') : 'h-40'} bg-slate-950 rounded-2xl overflow-hidden flex items-center justify-center`}>
            <button
              onClick={onClose}
              aria-label={lang === 'sw' ? 'Funga skana' : 'Close scanner'}
              className="absolute top-2 right-2 z-30 p-1.5 bg-slate-900/80 hover:bg-slate-800 text-slate-300 hover:text-white rounded-full transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>

            {/* The decoder changes its corner colours on every read/miss.
                Keep the guide visually neutral rather than flashing green. */}
            <style>{'.orvix-camera-reader #qr-shaded-region > div { background-color: #fff !important; transition: none !important; animation: none !important; }'}</style>

            <div
              id="reader"
              ref={scannerContainerRef}
              className="orvix-camera-reader absolute inset-0 w-full h-full [&_video]:absolute [&_video]:inset-0 [&_video]:w-full [&_video]:h-full [&_video]:object-cover"
            />

            {errorCopy && (
              <div className="absolute inset-0 z-10 bg-slate-950 flex flex-col items-center justify-center p-4 text-center text-slate-400 space-y-2">
                <Camera className="w-8 h-8 text-slate-600 stroke-[1.25]" />
                <div className="space-y-1 max-w-xs">
                  <p className="text-xs font-bold text-slate-300">{errorCopy.title}</p>
                  <p className="text-[10px] text-slate-500 leading-normal">{errorCopy.message}</p>
                </div>
              </div>
            )}
          </div>
          {errorCopy && (
            <div className="flex items-center justify-center gap-2 px-2 pb-2 pt-3">
              <button
                type="button"
                disabled={cameraRetrying}
                onClick={() => { void startCamera(); }}
                className="min-h-10 rounded-lg border border-slate-200 bg-white px-4 text-xs font-semibold text-slate-800 shadow-sm hover:bg-slate-50 disabled:opacity-50"
              >
                {cameraRetrying ? (lang === 'sw' ? 'Inajaribu…' : 'Retrying…') : (lang === 'sw' ? 'Jaribu tena' : 'Try again')}
              </button>
            </div>
          )}
        </div>
    </>
  );

  if (inline) {
    return (
      <div className="relative bg-white border border-slate-200 rounded-3xl shadow-sm w-full overflow-hidden flex flex-col">
        {content}
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-sm font-sans">
      <div className="relative bg-white border border-slate-200 rounded-3xl shadow-2xl w-full max-w-lg overflow-hidden flex flex-col max-h-[90vh]">
        {content}
      </div>
    </div>
  );
}

