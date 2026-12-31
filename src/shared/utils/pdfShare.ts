import jsPDF from 'jspdf';
import { toCanvas as htmlToCanvas } from 'html-to-image';
import { buildWhatsAppLink } from './whatsapp';
import { posReceiptLabel, posReceiptPaymentMode, posReceiptWalkInCustomer, posReceiptQuantity, posReceiptDate, posReceiptTime } from './posReceiptI18n';

const sanitizeFileName = (name: string) =>
  name.replace(/[^\w.-]+/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');

// Places a logo inside a fixed box, preserving its aspect ratio (never
// stretching/squishing it) and always on a solid white backing rectangle.
// Thermal printers (and some PDF-to-raster print pipelines) flatten
// transparent PNG pixels to black/noise instead of the paper's white —
// baking real white pixels behind the logo first avoids that, and keeping
// the true aspect ratio stops the logo looking squashed on receipts.
const placeContainedImage = (
  pdf: jsPDF,
  src: string,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number
): boolean => {
  if (!src || !src.startsWith('data:image/')) return false;
  try {
    pdf.setFillColor('#ffffff');
    pdf.rect(boxX, boxY, boxW, boxH, 'F');

    let naturalW = boxW;
    let naturalH = boxH;
    try {
      const props = pdf.getImageProperties(src);
      if (props?.width && props?.height) {
        naturalW = props.width;
        naturalH = props.height;
      }
    } catch { /* fall back to filling the box as-is */ }

    const ratio = Math.min(boxW / naturalW, boxH / naturalH);
    const drawW = naturalW * ratio;
    const drawH = naturalH * ratio;
    const drawX = boxX + (boxW - drawW) / 2;
    const drawY = boxY + (boxH - drawH) / 2;

    // Format from the actual data URL MIME subtype, not a loose substring
    // guess — a mismatch (e.g. a transparent PNG embedded as JPEG) is a
    // known cause of jsPDF rendering the logo as pixelated noise or solid
    // black. No compression argument (jsPDF's default) for the same
    // reason: 'FAST' has known issues compositing PNG alpha channels,
    // which is what produced the black-box artifact instead of the white
    // backing rect showing through transparent pixels.
    const mimeSubtype = (src.match(/^data:image\/([a-zA-Z0-9+.-]+);/)?.[1] || '').toLowerCase();
    const imageFormat = mimeSubtype.includes('png') ? 'PNG'
      : (mimeSubtype.includes('jpeg') || mimeSubtype.includes('jpg')) ? 'JPEG'
      : mimeSubtype.includes('webp') ? 'WEBP'
      : mimeSubtype.includes('gif') ? 'GIF'
      : 'PNG';
    pdf.addImage(src, imageFormat, drawX, drawY, drawW, drawH);
    return true;
  } catch {
    return false;
  }
};

const downloadBlob = (blob: Blob, fileName: string) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
};

export const printPdfFile = (pdfFile: File) => {
  if (pdfFile.type !== 'application/pdf' || !pdfFile.name.toLowerCase().endsWith('.pdf')) {
    throw new Error('Printable document must be a real PDF file.');
  }
  const url = URL.createObjectURL(pdfFile);
  const printWindow = window.open(url, '_blank');
  if (!printWindow) {
    downloadBlob(pdfFile, pdfFile.name);
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return;
  }
  setTimeout(() => {
    try {
      printWindow.focus();
      printWindow.print();
    } catch {
      downloadBlob(pdfFile, pdfFile.name);
    }
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }, 900);
};

// ─── Real PDF receipt generator (no screenshot) ───────────────────────────────
// Builds the receipt as actual PDF text and lines using jsPDF drawing API.
// Result is a real searchable PDF, not an image of HTML.

export interface ReceiptData {
  businessName: string;
  businessAddress?: string;
  businessPhone?: string;
  businessEmail?: string;
  businessCity?: string;
  businessLogo?: string;
  receiptId: string;
  timestamp: string;
  cashierName?: string;
  customerName?: string;
  customerPhone?: string;
  customerAddress?: string;
  paymentMethod: string;
  paymentBreakdown?: Array<{ method: string; amount: number }>;
  items: Array<{
    name: string;
    qty: number;
    price: number;
    total: number;
    unit?: string;
  }>;
  subtotal: number;
  tax?: number;
  vatStatus?: 'vat' | 'non-vat';
  discount?: number;
  deliveryCost?: number;
  productTotal: number;
  grandTotal: number;
  currency: string;
  amountPaid?: number;
  change?: number;
  vatNumber?: string;
  footer?: string;
  documentTitle?: string;
  status?: string;
  preparedByRole?: string;
  terms?: string[];
  // Defaults to the tenant's current app language (localStorage 'jasper_lang')
  // when omitted, so callers don't all need to thread it through explicitly.
  language?: 'en' | 'sw';
}

// This generator draws text directly via jsPDF (no DOM), so it can't rely on
// the app-wide LanguageContext DOM translator. A small, self-contained label
// set covers the fixed strings on the document; free-text fields (item
// names, customer names, notes) are never translated -- they're the
// tenant's own data, verbatim.
type ReceiptLabelKey =
  | 'a4Receipt' | 'posReceipt' | 'no' | 'date' | 'preparedBy' | 'cashier' | 'customer'
  | 'paid' | 'pending' | 'billTo' | 'from' | 'walkInCustomer' | 'sales' | 'item'
  | 'description' | 'qty' | 'unitPrice' | 'total' | 'subtotal' | 'discount' | 'vatTax'
  | 'delivery' | 'balance' | 'balanceDue' | 'change' | 'authorizedPerson' | 'staff'
  | 'authorizedSignature' | 'termsConditions' | 'poweredBy' | 'payment' | 'thankYou';

const RECEIPT_LABELS: Record<ReceiptLabelKey, { en: string; sw: string }> = {
  a4Receipt: { en: 'A4 RECEIPT', sw: 'RISITI A4' },
  posReceipt: { en: 'SALES RECEIPT', sw: 'RISITI YA MAUZO' },
  no: { en: 'No', sw: 'Na' },
  date: { en: 'Date', sw: 'Tarehe' },
  preparedBy: { en: 'Prepared by', sw: 'Imeandaliwa na' },
  cashier: { en: 'Cashier', sw: 'Mhudumu' },
  customer: { en: 'Customer', sw: 'Mteja' },
  paid: { en: 'PAID', sw: 'IMELIPWA' },
  pending: { en: 'PENDING', sw: 'INASUBIRI' },
  billTo: { en: 'BILL TO', sw: 'ANKARA KWA' },
  from: { en: 'FROM', sw: 'KUTOKA' },
  walkInCustomer: { en: 'Walk-In Customer', sw: 'Mteja wa Papo Hapo' },
  sales: { en: 'Sales', sw: 'Mauzo' },
  item: { en: 'ITEM', sw: 'BIDHAA' },
  description: { en: 'DESCRIPTION', sw: 'MAELEZO' },
  qty: { en: 'QTY', sw: 'IDADI' },
  unitPrice: { en: 'UNIT PRICE', sw: 'BEI KWA KIMOJA' },
  total: { en: 'TOTAL', sw: 'JUMLA' },
  subtotal: { en: 'Subtotal', sw: 'Jumla Ndogo' },
  discount: { en: 'Discount', sw: 'Punguzo' },
  vatTax: { en: 'VAT / Tax', sw: 'VAT / Kodi' },
  delivery: { en: 'Delivery', sw: 'Delivari' },
  balance: { en: 'Balance', sw: 'Salio' },
  balanceDue: { en: 'Balance due', sw: 'Salio Linalodaiwa' },
  change: { en: 'Change', sw: 'Chenji' },
  authorizedPerson: { en: 'Authorized Person', sw: 'Mtu Aliyeidhinishwa' },
  staff: { en: 'Staff', sw: 'Mfanyakazi' },
  authorizedSignature: { en: 'Authorized Signature', sw: 'Sahihi Iliyoidhinishwa' },
  termsConditions: { en: 'TERMS & CONDITIONS', sw: 'MASHARTI NA VIGEZO' },
  poweredBy: { en: 'Powered by Orvix.africa', sw: 'Imeandaliwa na Orvix.africa' },
  payment: { en: 'Payment', sw: 'Malipo' },
  thankYou: { en: 'Thank you for shopping with us.', sw: 'Asante kwa kununua nasi.' },
};

function resolveReceiptLanguage(explicit?: 'en' | 'sw'): 'en' | 'sw' {
  if (explicit === 'sw' || explicit === 'en') return explicit;
  try {
    const stored = window.localStorage?.getItem('jasper_lang');
    if (stored === 'sw') return 'sw';
  } catch { /* localStorage unavailable */ }
  return 'en';
}

function receiptLabelFor(lang: 'en' | 'sw') {
  return (key: ReceiptLabelKey) => RECEIPT_LABELS[key][lang];
}

export function createReceiptPdfFromData(data: ReceiptData): File {
  const lang = resolveReceiptLanguage(data.language);
  const L = receiptLabelFor(lang);
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const W = pdf.internal.pageSize.getWidth();
  const H = pdf.internal.pageSize.getHeight();
  const margin = 32;
  const navy = '#0f172a';
  const muted = '#64748b';
  const pale = '#f8fafc';
  const indigo = '#4f46e5';
  const text = (value: string, x: number, y: number, options: { align?: 'left'|'center'|'right'; size?: number; bold?: boolean; color?: string } = {}) => {
    pdf.setFont('helvetica', options.bold ? 'bold' : 'normal');
    pdf.setFontSize(options.size || 8);
    pdf.setTextColor(options.color || navy);
    pdf.text(String(value), x, y, { align: options.align || 'left' });
  };
  const fmt = (amount: number) => `${data.currency} ${Math.abs(amount || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
  const roundedBox = (x: number, y: number, w: number, h: number, radius: number, fill: string, stroke?: string) => {
    pdf.setFillColor(fill);
    if (stroke) pdf.setDrawColor(stroke);
    pdf.roundedRect(x, y, w, h, radius, radius, stroke ? 'FD' : 'F');
  };

  // Header — same arrangement as the approved A4 template.
  const logoAdded = placeContainedImage(pdf, data.businessLogo || '', margin, 34, 88, 42);
  if (!logoAdded) {
    roundedBox(margin, 35, 34, 34, 8, indigo);
    text(data.businessName.charAt(0).toUpperCase(), margin + 17, 58, { align: 'center', size: 18, bold: true, color: '#ffffff' });
  }
  text(data.businessName, margin, 101, { size: 16, bold: true });
  let businessY = 117;
  [data.businessCity, data.businessAddress, data.businessPhone ? `Tel: ${data.businessPhone}` : '', data.businessEmail].filter(Boolean).forEach(value => {
    text(String(value), margin, businessY, { size: 8, color: muted });
    businessY += 12;
  });

  const title = (data.documentTitle || L('a4Receipt')).toUpperCase();
  const titleWidth = Math.max(112, Math.min(178, title.length * 8 + 28));
  roundedBox(W - margin - titleWidth, 32, titleWidth, 28, 10, indigo);
  text(title, W - margin - titleWidth / 2, 51, { align: 'center', size: 11, bold: true, color: '#ffffff' });
  const metaX = W - margin;
  text(`${L('no')}:  ${data.receiptId}`, metaX, 78, { align: 'right', size: 8, bold: true });
  text(`${L('date')}:  ${new Date(data.timestamp).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}`, metaX, 94, { align: 'right', size: 8, color: muted });
  if (data.cashierName) text(`${L('preparedBy')}:  ${data.cashierName}`, metaX, 110, { align: 'right', size: 8, color: muted });
  const isPaidStatus = (data.status || '').toUpperCase() === 'PAID' || (!data.status && (data.amountPaid ?? 0) >= data.grandTotal);
  const status = isPaidStatus ? L('paid') : L('pending');
  roundedBox(W - margin - 64, 121, 64, 18, 7, isPaidStatus ? '#ecfdf5' : '#fffbeb', isPaidStatus ? '#a7f3d0' : '#fde68a');
  text(`• ${status}`, W - margin - 32, 133.5, { align: 'center', size: 7, bold: true, color: isPaidStatus ? '#047857' : '#b45309' });

  // Bill To / From panel.
  roundedBox(margin, 178, W - margin * 2, 80, 12, pale, '#e2e8f0');
  text(L('billTo'), margin + 16, 202, { size: 7, bold: true, color: '#94a3b8' });
  text(data.customerName || L('walkInCustomer'), margin + 16, 224, { size: 11, bold: true });
  if (data.customerPhone) text(data.customerPhone, margin + 16, 239, { size: 8, color: muted });
  text(L('from'), W / 2 + 8, 202, { size: 7, bold: true, color: '#94a3b8' });
  text(data.businessName, W / 2 + 8, 224, { size: 11, bold: true });
  text(data.preparedByRole || data.paymentMethod || L('sales'), W / 2 + 8, 239, { size: 8, color: muted });

  // Items table, with automatic extra A4 pages when an invoice is long.
  let y = 284;
  const drawTableHeader = () => {
    roundedBox(margin, y, W - margin * 2, 30, 9, navy);
    text('#', margin + 14, y + 19, { size: 7, bold: true, color: '#ffffff' });
    text(L('description'), margin + 44, y + 19, { size: 7, bold: true, color: '#ffffff' });
    text(L('qty'), W - 250, y + 19, { size: 7, bold: true, color: '#ffffff', align: 'center' });
    text(L('unitPrice'), W - 130, y + 19, { size: 7, bold: true, color: '#ffffff', align: 'right' });
    text(L('total'), W - margin - 12, y + 19, { size: 7, bold: true, color: '#ffffff', align: 'right' });
    y += 46;
  };
  drawTableHeader();
  data.items.forEach((item, index) => {
    if (y > 690) {
      pdf.addPage();
      y = 38;
      drawTableHeader();
    }
    const nameLines = pdf.splitTextToSize(item.name || 'Item', 210).slice(0, 2);
    text(String(index + 1), margin + 14, y, { size: 8, color: '#94a3b8' });
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8); pdf.setTextColor(navy);
    pdf.text(nameLines, margin + 44, y);
    text(`${item.qty}${item.unit ? ` ${item.unit}` : ''}`, W - 250, y, { size: 8, align: 'center' });
    text(fmt(item.price), W - 130, y, { size: 8, align: 'right', color: muted });
    text(fmt(item.total), W - margin - 12, y, { size: 8, align: 'right', bold: true });
    y += Math.max(28, nameLines.length * 11 + 10);
  });

  const totalsX = W - margin - 220;
  y = Math.max(y + 8, 390);
  const totalRow = (label: string, value: string, color = muted) => {
    text(label, totalsX, y, { size: 8, color });
    text(value, W - margin, y, { size: 8, align: 'right', bold: true });
    y += 22;
  };
  const isVatDoc = data.vatStatus === 'vat' || (!data.vatStatus && (data.tax || 0) > 0);
  totalRow(L('subtotal'), fmt(data.subtotal));
  if ((data.discount || 0) > 0) totalRow(L('discount'), `-${fmt(data.discount || 0)}`, '#b45309');
  if (isVatDoc) totalRow(L('vatTax'), fmt(data.tax || 0));
  if ((data.deliveryCost || 0) > 0) totalRow(L('delivery'), fmt(data.deliveryCost || 0));
  roundedBox(totalsX, y - 7, W - margin - totalsX, 38, 9, navy);
  text(L('total'), totalsX + 14, y + 17, { size: 10, bold: true, color: '#ffffff' });
  text(fmt(data.grandTotal), W - margin - 14, y + 17, { align: 'right', size: 11, bold: true, color: '#ffffff' });
  y += 52;
  const balance = Math.max(0, data.grandTotal - (data.amountPaid || 0));
  totalRow(L('balance'), fmt(balance));

  // Signatures, terms and footer.
  const signatureY = Math.max(585, y + 34);
  pdf.setDrawColor('#cbd5e1');
  pdf.line(margin, signatureY, margin + 255, signatureY);
  pdf.line(W - margin - 255, signatureY, W - margin, signatureY);
  text(data.cashierName || L('authorizedPerson'), margin, signatureY + 16, { size: 8, bold: true });
  text(data.preparedByRole || L('staff'), margin, signatureY + 29, { size: 7, color: '#94a3b8' });
  text(L('authorizedSignature'), W - margin, signatureY + 16, { align: 'right', size: 7, color: '#94a3b8' });
  const terms = data.terms?.filter(Boolean) || [];
  if (terms.length) {
    const termsY = signatureY + 72;
    pdf.setDrawColor('#f1f5f9'); pdf.line(margin, termsY - 18, W - margin, termsY - 18);
    text(L('termsConditions'), margin, termsY, { size: 7, bold: true, color: '#94a3b8' });
    terms.slice(0, 4).forEach((term, index) => text(`${index + 1}. ${term}`, margin, termsY + 19 + index * 17, { size: 8, color: muted }));
  }
  pdf.setDrawColor('#f1f5f9'); pdf.line(margin, H - 66, W - margin, H - 66);
  text(data.footer || L('poweredBy'), W / 2, H - 48, { align: 'center', size: 6, color: '#cbd5e1' });

  const cleanName = sanitizeFileName(`a4-receipt-${data.receiptId}.pdf`);
  return new File([pdf.output('blob')], cleanName, { type: 'application/pdf' });
}

// ─── Real PDF POS receipt generator (narrow thermal-width, dynamic height) ────
// Same "no screenshot" vector approach as the A4 generator above, but sized
// like an actual POS/till receipt (80mm-equivalent width) instead of a full
// A4 page, and with a layout built for that narrow column.

function drawPosReceipt(pdf: jsPDF, data: ReceiptData, width: number): number {
  const lang = resolveReceiptLanguage(data.language);
  const L = receiptLabelFor(lang);
  const margin = 10;
  const contentWidth = width - margin * 2;
  const navy = '#0f172a';
  const muted = '#64748b';
  let y = 16;

  const center = (value: string, yPos: number, opts: { size?: number; bold?: boolean; color?: string } = {}) => {
    pdf.setFont('helvetica', opts.bold ? 'bold' : 'normal');
    pdf.setFontSize(opts.size || 7.5);
    pdf.setTextColor(opts.color || navy);
    pdf.text(value, width / 2, yPos, { align: 'center' });
  };
  const left = (value: string, x: number, yPos: number, opts: { size?: number; bold?: boolean; color?: string; align?: 'left' | 'right' } = {}) => {
    pdf.setFont('helvetica', opts.bold ? 'bold' : 'normal');
    pdf.setFontSize(opts.size || 7.5);
    pdf.setTextColor(opts.color || navy);
    pdf.text(value, x, yPos, { align: opts.align || 'left' });
  };
  const dashedLine = (yPos: number) => {
    pdf.setDrawColor('#94a3b8');
    pdf.setLineDashPattern([1.5, 1.5], 0);
    pdf.line(margin, yPos, width - margin, yPos);
    pdf.setLineDashPattern([], 0);
  };
  const fmt = (amount: number) => `${data.currency} ${Math.abs(amount || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;

  // Logo — small, centered, on a solid white backing so it reads cleanly
  // on a real thermal printer instead of turning into black/garbled noise,
  // and scaled to fit without squashing its real aspect ratio.
  const logoBoxW = 70;
  const logoBoxH = 44;
  if (placeContainedImage(pdf, data.businessLogo || '', (width - logoBoxW) / 2, y, logoBoxW, logoBoxH)) {
    y += logoBoxH + 6;
  }

  center(data.businessName.toUpperCase(), y, { size: 10.5, bold: true });
  y += 13;
  [data.businessCity, data.businessAddress, data.businessPhone ? `Tel: ${data.businessPhone}` : '', data.businessEmail].filter(Boolean).forEach(line => {
    center(String(line), y, { size: 6.8, color: muted });
    y += 10;
  });
  y += 4;
  dashedLine(y);
  y += 12;

  const originalTitle = data.documentTitle;
  const title = (['pos receipt', 'sales receipt'].includes(originalTitle?.trim().toLowerCase() || '')
    ? L('posReceipt') : (originalTitle || L('posReceipt'))).toUpperCase();
  center(title, y, { size: 8.5, bold: true });
  y += 12;
  left(`${L('no')}: ${data.receiptId}`, margin, y, { size: 7 });
  left(
    `${posReceiptDate(data.timestamp, lang)} ${posReceiptTime(data.timestamp, lang)}`,
    width - margin, y, { size: 7, align: 'right', color: muted }
  );
  y += 11;
  if (data.cashierName) { left(`${L('cashier')}: ${data.cashierName}`, margin, y, { size: 7, color: muted }); y += 11; }
  if (data.customerName) { left(`${L('customer')}: ${posReceiptWalkInCustomer(data.customerName, lang)}`, margin, y, { size: 7, color: muted }); y += 11; }
  y += 3;
  dashedLine(y);
  y += 12;

  pdf.setFont('helvetica', 'bold'); pdf.setFontSize(6.8); pdf.setTextColor(muted);
  pdf.text(L('item'), margin, y);
  pdf.text(L('total'), width - margin, y, { align: 'right' });
  y += 10;
  dashedLine(y);
  y += 10;

  data.items.forEach(item => {
    const nameLines = pdf.splitTextToSize(item.name || 'Item', contentWidth);
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(7.4); pdf.setTextColor(navy);
    pdf.text(nameLines, margin, y);
    y += nameLines.length * 9;
    const qtyLine = `${posReceiptQuantity(`${item.qty}${item.unit ? ` ${item.unit}` : ''}`, lang)} x ${fmt(item.price)}`;
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(7); pdf.setTextColor(muted);
    pdf.text(qtyLine, margin, y);
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(7.4); pdf.setTextColor(navy);
    pdf.text(fmt(item.total), width - margin, y, { align: 'right' });
    y += 13;
  });

  y += 2;
  dashedLine(y);
  y += 12;

  const totalRow = (label: string, value: string, opts: { bold?: boolean; size?: number } = {}) => {
    left(label, margin, y, { size: opts.size || 7.5, bold: opts.bold, color: opts.bold ? navy : muted });
    left(value, width - margin, y, { size: opts.size || 7.5, bold: true, align: 'right' });
    y += 12;
  };
  const isVatDoc = data.vatStatus === 'vat' || (!data.vatStatus && (data.tax || 0) > 0);
  totalRow(L('subtotal'), fmt(data.subtotal));
  if ((data.discount || 0) > 0) totalRow(L('discount'), `-${fmt(data.discount || 0)}`);
  if (isVatDoc) totalRow(L('vatTax'), fmt(data.tax || 0));
  if ((data.deliveryCost || 0) > 0) totalRow(L('delivery'), fmt(data.deliveryCost || 0));
  y += 2;
  dashedLine(y);
  y += 12;
  totalRow(L('total'), fmt(data.grandTotal), { bold: true, size: 9.5 });
  y += 2;
  if (data.amountPaid !== undefined) totalRow(L('paid'), fmt(data.amountPaid));
  const balance = Math.max(0, data.grandTotal - (data.amountPaid || 0));
  if (balance > 0) totalRow(L('balanceDue'), fmt(balance));
  else if ((data.change || 0) > 0) totalRow(L('change'), fmt(data.change || 0));
  left(`${posReceiptLabel('mode', lang)}: ${posReceiptPaymentMode(data.paymentMethod, lang)}`, margin, y, { size: 7, color: muted });
  y += 11;
  if (data.paymentMethod === 'Multi-Channel' && Array.isArray(data.paymentBreakdown) && data.paymentBreakdown.length > 0) {
    data.paymentBreakdown.forEach(part => {
      left(`  ${posReceiptPaymentMode(part.method, lang)}`, margin, y, { size: 6.8, color: muted });
      left(fmt(part.amount), width - margin, y, { size: 6.8, color: muted, align: 'right' });
      y += 10;
    });
  }
  y += 3;

  dashedLine(y);
  y += 14;
  center(L('thankYou'), y, { size: 7, bold: true });
  y += 12;
  center(data.footer || L('poweredBy'), y, { size: 6, color: muted });
  y += 10;

  return y;
}

export function createPosReceiptPdfFromData(data: ReceiptData): File {
  const width = 226; // ~80mm thermal-receipt width at 72dpi, matches real till paper
  const measurePdf = new jsPDF({ orientation: 'portrait', unit: 'pt', format: [width, 3000] });
  const measuredHeight = drawPosReceipt(measurePdf, data, width);

  const pdf = new jsPDF({ orientation: 'portrait', unit: 'pt', format: [width, Math.ceil(measuredHeight) + 16] });
  drawPosReceipt(pdf, data, width);

  const cleanName = sanitizeFileName(`pos-receipt-${data.receiptId}.pdf`);
  return new File([pdf.output('blob')], cleanName, { type: 'application/pdf' });
}

// ─── Share result types ───────────────────────────────────────────────────────

export type ShareResult =
  | { method: 'native-share' }
  | { method: 'downloaded'; phone: string };

// ─── Share receipt PDF via WhatsApp ───────────────────────────────────────────

export async function sharePosReceiptPdf(
  data: ReceiptData,
  phone: string,
  message?: string
): Promise<ShareResult> {
  const pdfFile = createPosReceiptPdfFromData(data);
  const lang = resolveReceiptLanguage(data.language);
  const waMessage = message || (lang === 'sw'
    ? `Habari${data.customerName ? ` ${posReceiptWalkInCustomer(data.customerName, lang)}` : ''}, tafadhali pokea risiti yako kutoka ${data.businessName}. Asante!`
    : `Hello${data.customerName ? ` ${data.customerName}` : ''}, please find your receipt attached from ${data.businessName}. Thank you!`);
  const cleanPhone = phone.replace(/[^\d]/g, '');
  const files = [pdfFile];

  // MOBILE: Web Share API — opens OS share sheet, user taps WhatsApp
  // navigator.canShare is assumed shareable when absent or when it itself
  // throws (seen on some non-conformant mobile browsers/WebViews) -- the
  // actual navigator.share() call right below is already guarded by its own
  // try/catch with a download+wa.me fallback, so this only widens which
  // devices get a chance at the native file-attach share sheet instead of
  // skipping straight to download-only.
  const canShareFile = (() => {
    if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') return false;
    if (typeof navigator.canShare !== 'function') return true;
    try {
      return navigator.canShare({ files });
    } catch {
      return true;
    }
  })();

  if (canShareFile) {
    try {
      await navigator.share({ files, title: pdfFile.name, text: waMessage });
      return { method: 'native-share' };
    } catch (e: any) {
      if (e?.name === 'AbortError') throw new Error('Share cancelled');
      console.warn('[pdfShare] Native share failed, falling back:', e);
    }
  }

  // DESKTOP: download + open WhatsApp
  downloadBlob(pdfFile, pdfFile.name);
  if (cleanPhone) {
    const waUrl = buildWhatsAppLink(waMessage, cleanPhone);
    setTimeout(() => window.open(waUrl, '_blank', 'noopener,noreferrer'), 600);
  }
  return { method: 'downloaded', phone: cleanPhone };
}

type PdfShareOptions = {
  elementId: string;
  fileName: string;
  phone?: string;
  message?: string;
  format?: 'a4' | 'receipt';
  includeHidden?: boolean;
  /**
   * Visual A4 capture uses html-to-image. Set false for report-style documents
   * so modern CSS color functions cannot break export; the fallback produces
   * a searchable, table-aware jsPDF document instead.
   */
  visual?: boolean;
  branding?: {
    businessName: string;
    logo?: string;
    address?: string;
    phone?: string;
    email?: string;
    documentTitle?: string;
    dateRange?: string;
    generatedBy?: string;
    /** Tenant's chosen brand color (Invoice Settings), hex string. */
    brandColor?: string;
  };
};

const isElementVisible = (el: Element) => {
  const style = window.getComputedStyle(el);
  return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
};

const cleanText = (value: string) =>
  value.replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

const collectDirectText = (el: Element) => {
  const parts: string[] = [];
  el.childNodes.forEach((node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = cleanText(node.textContent || '');
      if (text) parts.push(text);
    }
  });
  return parts.join(' ');
};

// Like collectDirectText, but walks the whole subtree -- used for a
// "label/value" row cell that itself contains multiple stacked lines (e.g.
// a title plus a subtitle, each its own element). Raw `Element.textContent`
// concatenates every descendant text node with nothing between them, which
// silently runs separate lines together ("Total RevenueCalculated over
// period"); this instead treats each text node as its own word/phrase and
// joins them with a single space, the same way collectDirectText already
// does for a single level.
const collectAllText = (el: Element) => {
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = cleanText(node.textContent || '');
      if (text) parts.push(text);
      return;
    }
    node.childNodes.forEach(walk);
  };
  walk(el);
  return parts.join(' ');
};

const appendWrappedText = (
  pdf: jsPDF,
  textValue: string,
  x: number,
  y: number,
  maxWidth: number,
  options: { fontSize?: number; bold?: boolean; color?: string; lineGap?: number } = {}
) => {
  const fontSize = options.fontSize || 9;
  pdf.setFont('helvetica', options.bold ? 'bold' : 'normal');
  pdf.setFontSize(fontSize);
  pdf.setTextColor(options.color || '#0f172a');
  const lines = pdf.splitTextToSize(cleanText(textValue), maxWidth);
  pdf.text(lines, x, y);
  return y + lines.length * (fontSize + (options.lineGap ?? 2));
};

const ensurePageSpace = (
  pdf: jsPDF,
  y: number,
  needed: number,
  pageTop: number,
  pageBottom = pageTop
) => {
  const pageHeight = pdf.internal.pageSize.getHeight();
  if (y + needed <= pageHeight - pageBottom) return y;
  pdf.addPage();
  return pageTop;
};

const drawTable = (
  pdf: jsPDF,
  table: HTMLTableElement,
  yStart: number,
  horizontalMargin: number,
  pageTop: number,
  pageBottom: number,
  includeHidden = false
) => {
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const contentWidth = pageWidth - horizontalMargin * 2;
  const rows = Array.from(table.querySelectorAll('tr'))
    .filter(row => includeHidden || isElementVisible(row))
    .map(row => Array.from(row.children)
      .filter(cell => includeHidden || isElementVisible(cell))
      .map(cell => cleanText(cell.textContent || ''))
    )
    .filter(cells => cells.some(Boolean));

  if (!rows.length) return yStart;

  // Mirror each column's real text-right/text-center alignment from the
  // source header cells, instead of forcing every column to the left —
  // numeric columns otherwise read as an unaligned wall of digits.
  const headerRowEl = Array.from(table.querySelectorAll('tr')).find(row => includeHidden || isElementVisible(row));
  const columnAligns: Array<'left' | 'center' | 'right'> = headerRowEl
    ? Array.from(headerRowEl.children)
      .filter(cell => includeHidden || isElementVisible(cell))
      .map(cell => {
        const cellClass = cell.className.toString();
        if (cellClass.includes('text-right')) return 'right';
        if (cellClass.includes('text-center')) return 'center';
        return 'left';
      })
    : [];

  const columnCount = Math.max(...rows.map(row => row.length));
  const colWidth = contentWidth / Math.max(columnCount, 1);
  let y = yStart;
  const measureRow = (row: string[]) => {
    const wrappedCells = Array.from({ length: columnCount }, (_, index) => {
      pdf.setFontSize(7.5);
      return pdf.splitTextToSize(row[index] || '', colWidth - 6);
    });
    const rowHeight = Math.max(18, ...wrappedCells.map(lines => lines.length * 9 + 8));
    return { wrappedCells, rowHeight };
  };
  const renderRow = (row: string[], rowIndex: number, isHeader = false) => {
    const { wrappedCells, rowHeight } = measureRow(row);
    pdf.setFillColor(isHeader ? '#111111' : rowIndex % 2 ? '#ffffff' : '#f3f4f6');
    pdf.rect(horizontalMargin, y - 10, contentWidth, rowHeight, 'F');
    pdf.setDrawColor('#d1d5db');
    pdf.line(horizontalMargin, y - 10, horizontalMargin + contentWidth, y - 10);

    wrappedCells.forEach((lines, colIndex) => {
      pdf.setFont('helvetica', isHeader ? 'bold' : 'normal');
      pdf.setFontSize(isHeader ? 7.5 : 7);
      pdf.setTextColor(isHeader ? '#ffffff' : '#111827');
      const align = columnAligns[colIndex] || 'left';
      const cellX = align === 'right'
        ? horizontalMargin + (colIndex + 1) * colWidth - 4
        : align === 'center'
          ? horizontalMargin + colIndex * colWidth + colWidth / 2
          : horizontalMargin + colIndex * colWidth + 3;
      pdf.text(lines, cellX, y, { align });
    });
    y += rowHeight;
  };

  rows.forEach((row, rowIndex) => {
    const { rowHeight } = measureRow(row);
    if (y + rowHeight > pageHeight - pageBottom) {
      pdf.addPage();
      y = pageTop;
      if (rowIndex > 0) renderRow(rows[0], 0, true);
    }
    renderRow(row, rowIndex, rowIndex === 0);
  });

  return y + 8;
};

const resolveImageDataUrl = async (src?: string) => {
  if (!src) return '';
  if (src.startsWith('data:image/')) return src;
  try {
    const response = await fetch(src, { mode: 'cors', cache: 'force-cache' });
    if (!response.ok) return '';
    const blob = await response.blob();
    return await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
      reader.onerror = () => resolve('');
      reader.readAsDataURL(blob);
    });
  } catch {
    return '';
  }
};

const applyBrandedReportChrome = async (
  pdf: jsPDF,
  branding: NonNullable<PdfShareOptions['branding']>
) => {
  const pageCount = pdf.getNumberOfPages();
  const logoData = await resolveImageDataUrl(branding.logo);
  const generatedAt = new Date().toLocaleString();

  for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
    pdf.setPage(pageNumber);
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const left = 38;
    const right = pageWidth - 38;

    // White backing behind the logo (same convention as the receipt/A4
    // generators) keeps a transparent-background logo legible, and the logo
    // is the one full-color element on an otherwise black-and-grey page.
    const logoRendered = logoData ? placeContainedImage(pdf, logoData, left, 24, 52, 34) : false;
    if (!logoRendered) {
      pdf.setFillColor('#111111');
      pdf.roundedRect(left, 24, 34, 34, 8, 8, 'F');
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(17);
      pdf.setTextColor('#ffffff');
      pdf.text((branding.businessName || 'B').charAt(0).toUpperCase(), left + 17, 47, { align: 'center' });
    }

    const identityX = logoData ? left + 62 : left + 44;
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(14);
    pdf.setTextColor('#0f172a');
    pdf.text(branding.businessName || 'Business', identityX, 34);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.5);
    pdf.setTextColor(branding.brandColor || '#64748b');
    const identity = [branding.address, branding.phone, branding.email].filter(Boolean).join('  •  ');
    if (identity) pdf.text(pdf.splitTextToSize(identity, Math.max(120, pageWidth * 0.43)), identityX, 48);

    const title = (branding.documentTitle || 'BUSINESS REPORT').toUpperCase();
    const titleWidth = Math.min(220, Math.max(110, title.length * 6.2 + 28));
    pdf.setFillColor('#0f172a');
    pdf.roundedRect(right - titleWidth, 23, titleWidth, 28, 8, 8, 'F');
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(9.5);
    pdf.setTextColor('#ffffff');
    pdf.text(title, right - titleWidth / 2, 41.5, { align: 'center' });
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.5);
    pdf.setTextColor(branding.brandColor || '#64748b');
    const meta = branding.dateRange || `Generated ${generatedAt}`;
    pdf.text(meta, right, 64, { align: 'right' });
    if (branding.generatedBy) pdf.text(`Prepared by ${branding.generatedBy}`, right, 76, { align: 'right' });

    pdf.setDrawColor('#e2e8f0');
    pdf.setLineWidth(0.6);
    pdf.line(left, 88, right, 88);
    pdf.line(left, pageHeight - 42, right, pageHeight - 42);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7);
    pdf.setTextColor('#94a3b8');
    pdf.text('CONFIDENTIAL BUSINESS REPORT', left, pageHeight - 25);
    pdf.text(`${branding.businessName}  •  Page ${pageNumber} of ${pageCount}`, right, pageHeight - 25, { align: 'right' });
    pdf.setFontSize(6);
    pdf.setTextColor('#cbd5e1');
    pdf.text('Powered by Orvix', pageWidth / 2, pageHeight - 25, { align: 'center' });
  }
};

const waitForDocumentAssets = async (root: HTMLElement) => {
  if (document.fonts?.ready) await document.fonts.ready;
  await Promise.all(Array.from(root.querySelectorAll('img')).map(async (image) => {
    if (image.complete) {
      try { await image.decode(); } catch { /* the capture will use the available image */ }
      return;
    }
    await new Promise<void>((resolve) => {
      image.addEventListener('load', () => resolve(), { once: true });
      image.addEventListener('error', () => resolve(), { once: true });
      setTimeout(resolve, 3000);
    });
  }));
};

// Documents (receipts, invoices, delivery notes, reports) must always render
// light regardless of the tenant's dashboard dark-mode setting. The clone is
// appended under document.body, which still sits inside <html class="dark">
// when dark mode is on, so any dark: utility class present -- today or added
// later -- would otherwise render with dark colors in the captured PDF.
const stripDarkModeClasses = (root: HTMLElement) => {
  // getAttribute/setAttribute (not .className) so this also works for SVG
  // icons, whose className is an SVGAnimatedString rather than a plain string.
  const strip = (el: Element) => {
    if (!el.getAttribute('class')?.includes('dark:')) return;
    const next = (el.getAttribute('class') || '')
      .split(' ')
      .filter((cls) => !cls.startsWith('dark:'))
      .join(' ');
    el.setAttribute('class', next);
  };
  strip(root);
  root.querySelectorAll('[class*="dark:"]').forEach(strip);
};

const createVisualA4Pdf = async (source: HTMLElement) => {
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  Object.assign(host.style, {
    position: 'fixed',
    left: '-10000px',
    top: '0',
    width: '794px',
    background: '#ffffff',
    zIndex: '-1',
    pointerEvents: 'none',
  });

  const clone = source.cloneNode(true) as HTMLElement;
  clone.removeAttribute('id');
  stripDarkModeClasses(clone);
  Object.assign(clone.style, {
    display: 'block',
    width: '794px',
    minHeight: '1123px',
    height: 'auto',
    maxHeight: 'none',
    margin: '0',
    transform: 'none',
    transformOrigin: 'top left',
    boxShadow: 'none',
    overflow: 'visible',
    background: '#ffffff',
  });
  clone.querySelectorAll('button,[role="button"],input,textarea,select,.print\\:hidden').forEach(node => node.remove());
  // Only the sales A4 template has this header and section layout.
  const salesBody = source.id === 'sales-document-a4-pdf-template'
    ? clone.querySelector<HTMLElement>(':scope > div')
    : null;
  const identity = salesBody?.querySelector<HTMLElement>(':scope > div:first-child > div:first-child');
  if (identity) {
    // Give contact lines the available width even when the embedded font
    // measures differently from the preview font during SVG capture.
    identity.style.flex = '1 1 0%';
    identity.style.overflowWrap = 'anywhere';
    identity.querySelectorAll('p').forEach(line => {
      Object.assign(line.style, { height: 'auto', lineHeight: '16px', marginTop: '2px' });
    });
  }
  host.appendChild(clone);
  document.body.appendChild(host);

  try {
    await waitForDocumentAssets(clone);
    const captureOptions = {
      pixelRatio: 2,
      backgroundColor: '#ffffff',
      width: 794,
      height: Math.max(1123, clone.scrollHeight),
    };
    let canvas: HTMLCanvasElement;
    try {
      canvas = await htmlToCanvas(clone, captureOptions);
    } catch {
      // A blocked/slow Google Fonts fetch must not fail the whole export —
      // retry rendering with the browser's fallback font instead.
      canvas = await htmlToCanvas(clone, { ...captureOptions, skipFonts: true });
    }
    const pdf = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const standardSliceHeight = Math.floor(canvas.width * (pageHeight / pageWidth));
    // 794 × 1123 is the browser A4 canvas. Its rounded pixel height can be one
    // pixel taller than the PDF ratio, which must not create a blank second page.
    const sliceHeight = canvas.height <= standardSliceHeight + 4 ? canvas.height : standardSliceHeight;
    // Keep each sales section (including all totals) or individual item
    // row intact. Coordinates must be in bitmap pixels, not CSS pixels.
    const scale = canvas.height / captureOptions.height;
    const inset = salesBody && canvas.height > sliceHeight ? Math.round(32 * scale) : 0;
    const origin = clone.getBoundingClientRect().top;
    const blocks = Array.from(salesBody?.children ?? []).flatMap(section => {
      const rows = Array.from(section.querySelectorAll('tr'));
      return rows.length ? rows : [section];
    }).map(node => {
      const rect = node.getBoundingClientRect();
      return { top: Math.floor((rect.top - origin) * scale), bottom: Math.ceil((rect.bottom - origin) * scale) };
    });
    let sourceY = 0;
    let page = 0;

    while (sourceY < canvas.height) {
      if (page > 0 && canvas.height - sourceY < 8) break;
      const topMargin = page > 0 ? inset : 0;
      const capacity = sliceHeight - topMargin;
      const remaining = canvas.height - sourceY;
      let currentHeight = Math.min(capacity, remaining);
      if (inset && remaining > capacity) {
        const limit = sourceY + capacity - inset;
        const crossing = blocks.find(block => block.top < limit && block.bottom > limit);
        // Oversized sections must still make forward progress.
        const end = crossing && crossing.top > sourceY ? crossing.top : limit;
        currentHeight = end - sourceY;
      }
      const pageCanvas = document.createElement('canvas');
      pageCanvas.width = canvas.width;
      pageCanvas.height = currentHeight;
      const context = pageCanvas.getContext('2d');
      if (!context) throw new Error('Could not prepare the A4 page.');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, pageCanvas.width, pageCanvas.height);
      context.drawImage(canvas, 0, sourceY, canvas.width, currentHeight, 0, 0, canvas.width, currentHeight);
      if (page > 0) pdf.addPage();
      const imageHeight = pageWidth * (currentHeight / canvas.width);
      pdf.addImage(pageCanvas.toDataURL('image/jpeg', 0.96), 'JPEG', 0, topMargin / canvas.width * pageWidth, pageWidth, imageHeight, undefined, 'FAST');
      sourceY += currentHeight;
      page += 1;
    }
    return pdf;
  } finally {
    host.remove();
  }
};

// A single continuous 57–58mm thermal strip, captured as a screenshot of the
// exact on-screen receipt markup — the downloaded/shared PDF is guaranteed to
// look identical to the preview, the same guarantee the A4 templates already
// have via createVisualA4Pdf, rather than a separately hand-maintained
// text-redraw that can drift out of sync with the preview's design.
const RECEIPT_CAPTURE_WIDTH_PX = 384;

const createVisualReceiptPdf = async (source: HTMLElement) => {
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  Object.assign(host.style, {
    position: 'fixed',
    left: '-10000px',
    top: '0',
    width: `${RECEIPT_CAPTURE_WIDTH_PX}px`,
    background: '#ffffff',
    zIndex: '-1',
    pointerEvents: 'none',
  });

  const clone = source.cloneNode(true) as HTMLElement;
  clone.removeAttribute('id');
  stripDarkModeClasses(clone);
  Object.assign(clone.style, {
    display: 'block',
    width: `${RECEIPT_CAPTURE_WIDTH_PX}px`,
    height: 'auto',
    maxHeight: 'none',
    margin: '0',
    transform: 'none',
    boxShadow: 'none',
    overflow: 'visible',
    background: '#ffffff',
  });
  clone.querySelectorAll('button,[role="button"],input,textarea,select,.print\\:hidden').forEach(node => node.remove());
  host.appendChild(clone);
  document.body.appendChild(host);

  try {
    await waitForDocumentAssets(clone);
    const captureOptions = {
      pixelRatio: 2,
      backgroundColor: '#ffffff',
      width: RECEIPT_CAPTURE_WIDTH_PX,
      height: Math.max(200, clone.scrollHeight),
    };
    let canvas: HTMLCanvasElement;
    try {
      canvas = await htmlToCanvas(clone, captureOptions);
    } catch {
      canvas = await htmlToCanvas(clone, { ...captureOptions, skipFonts: true });
    }
    const receiptWidthPt = 58 * (72 / 25.4);
    const pageHeightPt = receiptWidthPt * (canvas.height / canvas.width);
    const pdf = new jsPDF({ orientation: 'portrait', unit: 'pt', format: [receiptWidthPt, pageHeightPt] });
    pdf.addImage(canvas.toDataURL('image/jpeg', 0.96), 'JPEG', 0, 0, receiptWidthPt, pageHeightPt, undefined, 'FAST');
    return pdf;
  } finally {
    host.remove();
  }
};

// Walks the source DOM once, drawing every node onto `pdf` starting at
// `pageTop`, and returns the final y position content ended at. Shared by
// both the receipt two-pass sizing below and the legacy multi-page a4
// (Reports) path, so a page's real content height is always measured with
// the exact same layout logic that renders it.
const renderVectorDocumentBody = (
  pdf: jsPDF,
  source: HTMLElement,
  { format, margin, pageTop, pageBottom, includeHidden }: { format: 'a4' | 'receipt'; margin: number; pageTop: number; pageBottom: number; includeHidden: boolean }
): number => {
  const pageWidth = pdf.internal.pageSize.getWidth();
  const contentWidth = pageWidth - margin * 2;
  let y = pageTop;

  // Detect "label ... value" rows (the near-universal
  // `<div class="flex justify-between"><span>Label</span><span>Value</span></div>`
  // pattern used throughout the app for summary/total lines). Without this,
  // each span is picked up independently below and rendered as its own
  // stacked line, silently losing the label/value alignment — the single
  // biggest cause of reports looking "poorly arranged" compared to Preview.
  const rowLayoutElements = new Set<Element>();
  const consumedByRow = new Set<Element>();
  Array.from(source.querySelectorAll<HTMLElement>('div,li')).forEach((el) => {
    if (!(includeHidden || isElementVisible(el))) return;
    if (el.closest('button,[role="button"],input,textarea,select,.print\\:hidden,[data-pdf-vector-ignore]')) return;
    if (el.querySelector('table')) return;
    if (Array.from(rowLayoutElements).some((row) => row !== el && row.contains(el))) return;
    const style = window.getComputedStyle(el);
    if ((style.display === 'flex' || style.display === 'inline-flex') && style.justifyContent === 'space-between') {
      const children = Array.from(el.children).filter((child) => includeHidden || isElementVisible(child));
      if (children.length < 2) return;
      rowLayoutElements.add(el);
      el.querySelectorAll('*').forEach((descendant) => consumedByRow.add(descendant));
    }
  });

  const nodes = Array.from(source.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,p,span,div,section,li,table,img'))
    .filter(el => includeHidden || isElementVisible(el))
    .filter((el) => {
      if (el.closest('button,[role="button"],input,textarea,select,.print\\:hidden,[data-pdf-vector-ignore]')) return false;
      if (rowLayoutElements.has(el)) return true;
      if (consumedByRow.has(el)) return false;
      if (el.tagName === 'TABLE') return true;
      if (el.tagName === 'IMG') return true;
      if (el.querySelector('table')) return false;
      // A badge/label wrapped in its own <span> or <div> inside a <td>/<th>
      // (e.g. a payment-mode or channel pill) is already fully captured by
      // drawTable()'s own cell.textContent extraction -- without this guard
      // it also matches this generic walker and gets redrawn a second time
      // as an orphaned standalone line below the table, with no paired
      // amount next to it since it has no row context here.
      if (el.closest('td,th')) return false;
      return !!cleanText(collectDirectText(el));
    });

  // Suppresses only an immediately-repeated line (e.g. a heading duplicated
  // right next to itself in the DOM) — NOT every later recurrence of the
  // same text. A global "already seen anywhere in the document" Set here
  // would silently drop legitimate data, such as a "Paid revenue" figure
  // that happens to numerically match an earlier "Revenue" figure.
  let lastDrawnKey = '';

  nodes.forEach((el) => {
    if (el.tagName === 'TABLE') {
      y = drawTable(pdf, el as HTMLTableElement, y + 4, margin, pageTop, pageBottom, includeHidden);
      return;
    }

    if (el.tagName === 'IMG') {
      const img = el as HTMLImageElement;
      if (img.complete && img.naturalWidth && /^data:image\/|^https?:|^\//.test(img.src || '')) {
        try {
          const maxLogoWidth = format === 'receipt' ? 58 : 82;
          const width = Math.min(maxLogoWidth, img.naturalWidth);
          const height = Math.min(54, img.naturalHeight * (width / img.naturalWidth));
          y = ensurePageSpace(pdf, y, height + 8, pageTop, pageBottom);
          pdf.addImage(img, 'PNG', margin, y, width, height, undefined, 'FAST');
          y += height + 8;
        } catch {
          // Keep the PDF text-valid even if a remote logo cannot be embedded.
        }
      }
      return;
    }

    if (rowLayoutElements.has(el)) {
      const children = Array.from(el.children).filter((child) => includeHidden || isElementVisible(child));
      const left = children[0] ? cleanText(collectAllText(children[0])) : '';
      const right = children.length > 1 ? cleanText(collectAllText(children[children.length - 1])) : '';
      const rowKey = `row:${left}|${right}`;
      if ((left || right) && `${left}|${right}` !== '' && rowKey !== lastDrawnKey) {
        lastDrawnKey = rowKey;
        const bold = /total|balance|grand|due|paid/i.test(left);
        const fontSize = format === 'receipt' ? 7.2 : 9.2;
        // The signature block ("Prepared By" / "Authorized By") is a plain
        // flex row like any total/balance line, so without this it draws
        // flush against whatever content happened to end right before it
        // (e.g. a long sales table) with no visible separation. CSS margin
        // classes on that DOM block are invisible here — this is a vector
        // redraw, not a screenshot — so the gap has to be added explicitly.
        if (left === 'Prepared By') {
          y = ensurePageSpace(pdf, y, fontSize + 34, pageTop, pageBottom);
          y += 20;
          pdf.setDrawColor('#cbd5e1');
          pdf.line(margin, y, margin + contentWidth, y);
          y += 14;
        }
        y = ensurePageSpace(pdf, y, fontSize + 6, pageTop, pageBottom);
        pdf.setFont('helvetica', bold ? 'bold' : 'normal');
        pdf.setFontSize(fontSize);
        pdf.setTextColor(bold ? '#0f172a' : '#334155');
        if (left) pdf.text(left, margin, y);
        if (right) pdf.text(right, margin + contentWidth, y, { align: 'right' });
        y += fontSize + 6;
      }
      return;
    }

    const textValue = cleanText(collectDirectText(el));
    if (!textValue || textValue === lastDrawnKey) return;
    lastDrawnKey = textValue;

    const tag = el.tagName.toLowerCase();
    const classStr = el.className.toString();
    const isHeading = /^h[1-4]$/.test(tag);
    // Section titles (e.g. "Profit & Loss", "Operations Charge Metrics") use
    // this exact uppercase+bold-weight combination throughout every report
    // tab. Flagging them lets each section start with real separation
    // instead of reading as one continuous, undifferentiated block of text.
    const isSectionTitle = !isHeading && classStr.includes('uppercase') && /font-(black|extrabold|bold)/.test(classStr);
    const isSmall = tag === 'span' || classStr.includes('text-[9');
    const fontSize = format === 'receipt'
      ? (isHeading ? 9 : isSectionTitle ? 8.5 : isSmall ? 6.5 : 7.2)
      : (tag === 'h1' ? 17 : tag === 'h2' ? 14 : isHeading ? 11 : isSectionTitle ? 10 : isSmall ? 8 : 9.2);

    if (isSectionTitle && y > pageTop + 4) {
      y = ensurePageSpace(pdf, y, fontSize + 20, pageTop, pageBottom);
      y += 10;
      pdf.setDrawColor('#d1d5db');
      pdf.line(margin, y, margin + contentWidth, y);
      y += 10;
    }

    const needed = Math.max(16, Math.ceil(textValue.length / 70) * (fontSize + 3));
    y = ensurePageSpace(pdf, y, needed, pageTop, pageBottom);
    y = appendWrappedText(pdf, textValue, margin, y, contentWidth, {
      fontSize,
      bold: isHeading || isSectionTitle || /total|balance|invoice|receipt|delivery note|quotation|proforma/i.test(textValue),
      color: (isHeading || isSectionTitle) ? '#000000' : '#334155',
      lineGap: format === 'receipt' ? 1 : 2,
    }) + (isHeading || isSectionTitle ? 6 : 2);
  });

  return y;
};

export async function createPdfFromElement({
  elementId, fileName, format = 'a4', includeHidden = false, visual = true, branding
}: Omit<PdfShareOptions, 'phone' | 'message'>): Promise<File> {
  const source = document.getElementById(elementId);
  if (!source) throw new Error('Document not found. Make sure the preview is open.');

  if (format === 'a4' && visual) {
    const visualPdf = await createVisualA4Pdf(source);
    const cleanName = sanitizeFileName(fileName.endsWith('.pdf') ? fileName : `${fileName}.pdf`);
    return new File([visualPdf.output('blob')], cleanName, { type: 'application/pdf' });
  }

  const cleanName = sanitizeFileName(fileName.endsWith('.pdf') ? fileName : `${fileName}.pdf`);

  if (format === 'receipt') {
    // Screenshot the actual receipt markup at real 57–58mm thermal roll
    // width — guarantees the downloaded/shared PDF looks identical to the
    // on-screen preview, the same guarantee createVisualA4Pdf gives the
    // other document types, with height sized to exactly where the
    // receipt's content ends (no trailing blank strip).
    const visualPdf = await createVisualReceiptPdf(source);
    return new File([visualPdf.output('blob')], cleanName, { type: 'application/pdf' });
  }

  const widestTable = Math.max(
    0,
    ...Array.from(source.querySelectorAll('tr')).map(row => row.children.length)
  );
  const pdf = new jsPDF({
    orientation: format === 'a4' && !visual && widestTable > 6 ? 'landscape' : 'portrait',
    unit: 'pt',
    format: 'a4',
  });
  const margin = 38;
  const pageTop = branding ? 108 : margin;
  const pageBottom = branding ? 58 : margin;

  const y = renderVectorDocumentBody(pdf, source, { format, margin, pageTop, pageBottom, includeHidden });

  if (y === pageTop) {
    throw new Error('Document has no printable data.');
  }

  if (branding) await applyBrandedReportChrome(pdf, branding);

  return new File([pdf.output('blob')], cleanName, { type: 'application/pdf' });
}

export async function downloadPdfFromElement(options: Omit<PdfShareOptions, 'phone' | 'message'>): Promise<File> {
  const pdfFile = await createPdfFromElement(options);

  // createPdfFromElement is async (fonts, images) and finishes well after the
  // click that triggered it -- by then many mobile browsers no longer treat
  // this as a user-initiated action and silently ignore the <a download>
  // click below, so the app reports success while nothing actually saves.
  // The native share sheet (already proven reliable here for WhatsApp
  // sharing) survives that delay and lets the person save/send the file
  // themselves, so it's tried first wherever the browser supports it.
  const files = [pdfFile];
  // navigator.canShare is assumed shareable when absent or when it itself
  // throws (seen on some non-conformant mobile browsers/WebViews) -- the
  // actual navigator.share() call right below is already guarded by its own
  // try/catch with a download+wa.me fallback, so this only widens which
  // devices get a chance at the native file-attach share sheet instead of
  // skipping straight to download-only.
  const canShareFile = (() => {
    if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') return false;
    if (typeof navigator.canShare !== 'function') return true;
    try {
      return navigator.canShare({ files });
    } catch {
      return true;
    }
  })();
  if (canShareFile) {
    try {
      await navigator.share({ files, title: pdfFile.name });
      return pdfFile;
    } catch (e: any) {
      // The person dismissing the share sheet is not a failure -- the PDF
      // was generated and handed to them, what they did with that sheet is
      // their call.
      if (e?.name === 'AbortError') return pdfFile;
      console.warn('[pdfShare] Native share failed, falling back to direct download:', e);
    }
  }
  downloadBlob(pdfFile, pdfFile.name);
  return pdfFile;
}

export async function printPdfFromElement(options: Omit<PdfShareOptions, 'phone' | 'message'>): Promise<File> {
  const pdfFile = await createPdfFromElement(options);
  printPdfFile(pdfFile);
  return pdfFile;
}

export async function shareElementPdfToWhatsApp(options: PdfShareOptions): Promise<ShareResult> {
  const pdfFile = await createPdfFromElement(options);
  const message = options.message || 'Please find your receipt attached.';
  const phone = options.phone?.replace(/[^\d]/g, '') || '';
  const files = [pdfFile];

  // navigator.canShare is assumed shareable when absent or when it itself
  // throws (seen on some non-conformant mobile browsers/WebViews) -- the
  // actual navigator.share() call right below is already guarded by its own
  // try/catch with a download+wa.me fallback, so this only widens which
  // devices get a chance at the native file-attach share sheet instead of
  // skipping straight to download-only.
  const canShareFile = (() => {
    if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') return false;
    if (typeof navigator.canShare !== 'function') return true;
    try {
      return navigator.canShare({ files });
    } catch {
      return true;
    }
  })();

  if (canShareFile) {
    try {
      await navigator.share({ files, title: pdfFile.name, text: message });
      return { method: 'native-share' };
    } catch (e: any) {
      if (e?.name === 'AbortError') throw new Error('Share cancelled');
      console.warn('[pdfShare] Native share failed, falling back:', e);
    }
  }

  downloadBlob(pdfFile, pdfFile.name);
  if (phone) {
    const waUrl = buildWhatsAppLink(message, phone);
    setTimeout(() => window.open(waUrl, '_blank', 'noopener,noreferrer'), 600);
  }
  return { method: 'downloaded', phone };
}
