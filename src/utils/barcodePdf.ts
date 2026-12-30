import { BENGALI_FONT_FAMILY, ensureBengaliFontLoaded, hasBengaliChars } from './bengaliFont';

interface BarcodePrintItem {
  value: string;
  label: string;
  subLabel?: string;
  priceLabel?: string;
}

interface CanvasTextOptions {
  maxWidthMm: number;
  boxHeightMm: number;
  fontSizePt: number;
  fontWeight: '400' | '700';
  colorHex: string;
  align: 'center' | 'left' | 'right';
}

const PT_TO_MM = 0.352778;
const CANVAS_PX_PER_MM = 16; // ~406 DPI for crisp Bengali conjuncts & matras

function truncateBengaliSafe(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidthPx: number
): string {
  const clean = text.trim();
  if (ctx.measureText(clean).width <= maxWidthPx) return clean;

  const chars = Array.from(clean);
  while (chars.length > 1) {
    chars.pop();
    // Avoid leaving a dangling Bengali virama/hasanta before ellipsis
    while (chars.length > 1 && chars[chars.length - 1] === '\u09CD') {
      chars.pop();
    }
    const candidate = `${chars.join('')}...`;
    if (ctx.measureText(candidate).width <= maxWidthPx) {
      return candidate;
    }
  }
  return clean.slice(0, 1);
}

/**
 * Renders Bengali/mixed text onto an offscreen high-DPI canvas with Noto Sans Bengali
 * so jsPDF never falls back to Helvetica for Unicode Bengali glyphs or conjuncts.
 */
function renderTextLineToCanvasDataUrl(
  text: string,
  opts: CanvasTextOptions
): string | null {
  if (typeof document === 'undefined') return null;

  const canvas = document.createElement('canvas');
  const widthPx = Math.max(16, Math.round(opts.maxWidthMm * CANVAS_PX_PER_MM));
  const heightPx = Math.max(16, Math.round(opts.boxHeightMm * CANVAS_PX_PER_MM));
  canvas.width = widthPx;
  canvas.height = heightPx;

  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.clearRect(0, 0, widthPx, heightPx);
  const fontSizePx = opts.fontSizePt * PT_TO_MM * CANVAS_PX_PER_MM;
  ctx.font = `${opts.fontWeight} ${fontSizePx}px ${BENGALI_FONT_FAMILY}`;
  ctx.fillStyle = opts.colorHex;
  ctx.textBaseline = 'middle';

  const fitted = truncateBengaliSafe(ctx, text, widthPx - 4);
  let drawX = 2;
  if (opts.align === 'center') {
    ctx.textAlign = 'center';
    drawX = widthPx / 2;
  } else if (opts.align === 'right') {
    ctx.textAlign = 'right';
    drawX = widthPx - 2;
  } else {
    ctx.textAlign = 'left';
  }

  ctx.fillText(fitted, drawX, heightPx / 2);
  return canvas.toDataURL('image/png');
}

function formatPriceForLabel(priceLabel?: string): { text: string; useBengaliCanvas: boolean } {
  const raw = (priceLabel || '').trim();
  if (!raw) return { text: '', useBengaliCanvas: false };

  const withoutTakaSign = raw.replace(/৳/g, '').trim();
  if (hasBengaliChars(withoutTakaSign)) {
    // Keep genuine Bengali words/digits and Taka symbol intact via Noto Sans Bengali canvas
    return { text: raw, useBengaliCanvas: true };
  }
  return { text: raw.replace(/৳/g, 'Tk ').trim(), useBengaliCanvas: false };
}

/**
 * Generates an A4 PDF containing a grid of barcode labels (4 columns x 9 rows = 36 labels per page).
 * Each individual label is sized exactly to 1.5 inches x 1 inch (38.1mm x 25.4mm).
 * Sized perfectly for standard small sticker label printing at 100% scale.
 */
export async function generateBarcodePDF(
  items: BarcodePrintItem[],
  title: string = "Barcode_Labels"
) {
  const needsBengaliFont = items.some((item) => {
    const priceMeta = formatPriceForLabel(item.priceLabel);
    return (
      hasBengaliChars(item.label) ||
      hasBengaliChars(item.subLabel) ||
      hasBengaliChars(item.value) ||
      priceMeta.useBengaliCanvas
    );
  });

  const [{ jsPDF }, { default: JsBarcode }] = await Promise.all([
    import('jspdf'),
    import('jsbarcode'),
    needsBengaliFont ? ensureBengaliFontLoaded() : Promise.resolve(),
  ]);

  const doc = new jsPDF({
    orientation: 'p',
    unit: 'mm',
    format: 'a4',
  });

  // A4 dimensions: 210 x 297 mm
  // 1.5 inches = 38.1 mm
  // 1.0 inch = 25.4 mm
  const labelWidth = 38.1;
  const labelHeight = 25.4;

  // Grid configuration: 4 columns x 9 rows = 36 labels per page
  const cols = 4;
  const rows = 9;

  // Margin and Gaps calculated to perfectly center the 4x9 grid on A4 (210 x 297 mm)
  // Total width: 4 * 38.1 + 3 * 9.2 = 152.4 + 27.6 = 180 mm -> marginX = 15 mm (Total 210 mm)
  // Total height: 9 * 25.4 + 8 * 3.55 = 228.6 + 28.4 = 257 mm -> marginY = 20 mm (Total 297 mm)
  const marginX = 15;
  const marginY = 20;
  const gapX = 9.2;
  const gapY = 3.55;

  const textBoxWidthMm = labelWidth - 3.0; // 1.5mm safe horizontal inset per side
  let currentIndex = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    
    // Calculate page and positions
    const positionInPage = currentIndex % (cols * rows);
    const colIndex = positionInPage % cols;
    const rowIndex = Math.floor(positionInPage / cols);

    if (currentIndex > 0 && positionInPage === 0) {
      doc.addPage();
    }

    // Coordinates for this label
    const x = marginX + colIndex * (labelWidth + gapX);
    const y = marginY + rowIndex * (labelHeight + gapY);

    // Draw a very subtle border around the label as an alignment/cut guide for the sticker sheet
    doc.setDrawColor(230, 235, 240);
    doc.setLineWidth(0.08);
    doc.rect(x, y, labelWidth, labelHeight);

    // Render barcode to an in-memory canvas to get base64 PNG image (lossless)
    const canvas = document.createElement('canvas');
    try {
      JsBarcode(canvas, item.value, {
        format: 'CODE128',
        width: 6, // Increased width for much higher resolution (300+ DPI equivalent)
        height: 200, // Increased height for higher resolution
        displayValue: false, // Rendered manually for perfect sizing/control
        margin: 0,
        background: '#ffffff',
      });
      const imgData = canvas.toDataURL('image/png');
      
      // 1. Draw product display name on the sticker (centered, bold, small)
      const labelText = item.label || '';
      if (hasBengaliChars(labelText)) {
        const titleImg = renderTextLineToCanvasDataUrl(labelText, {
          maxWidthMm: textBoxWidthMm,
          boxHeightMm: 3.6,
          fontSizePt: 6.5,
          fontWeight: '700',
          colorHex: '#0f172a',
          align: 'center',
        });
        if (titleImg) {
          doc.addImage(titleImg, 'PNG', x + 1.5, y + 1.15, textBoxWidthMm, 3.6);
        }
      } else {
        doc.setFont('Helvetica', 'bold');
        doc.setFontSize(6.5);
        doc.setTextColor(15, 23, 42); // Slate 900

        // Truncate name if it's too long to fit one line
        let displayName = labelText;
        if (displayName.length > 25) {
          displayName = displayName.substring(0, 23) + '...';
        }
        const titleWidth = doc.getTextWidth(displayName);
        doc.text(displayName, x + (labelWidth - titleWidth) / 2, y + 3.8);
      }

      // 2. Draw sub-label (Variant properties like Color / Model / Note)
      if (item.subLabel) {
        if (hasBengaliChars(item.subLabel)) {
          const subImg = renderTextLineToCanvasDataUrl(item.subLabel, {
            maxWidthMm: textBoxWidthMm,
            boxHeightMm: 2.8,
            fontSizePt: 5.0,
            fontWeight: '400',
            colorHex: '#64748b',
            align: 'center',
          });
          if (subImg) {
            doc.addImage(subImg, 'PNG', x + 1.5, y + 4.15, textBoxWidthMm, 2.8);
          }
        } else {
          doc.setFont('Helvetica', 'normal');
          doc.setFontSize(5.0);
          doc.setTextColor(100, 116, 139); // Slate 500
          let displaySub = item.subLabel;
          if (displaySub.length > 32) {
            displaySub = displaySub.substring(0, 29) + '...';
          }
          const subWidth = doc.getTextWidth(displaySub);
          doc.text(displaySub, x + (labelWidth - subWidth) / 2, y + 6.2);
        }
      }

      // 3. Draw Barcode Image (take majority of the middle area, wide, tall enough)
      const barcodeY = y + (item.subLabel ? 7.5 : 5.2);
      const barcodeHeight = 14.0;
      doc.addImage(imgData, 'PNG', x + 2.0, barcodeY, labelWidth - 4.0, barcodeHeight);

      // 4. Draw Human-readable SKU/Barcode text + optional Selling Price below the bars
      const priceMeta = formatPriceForLabel(item.priceLabel);
      const normalizedPrice = priceMeta.text;
      const bottomBoxTopY = y + labelHeight - 3.95;

      if (normalizedPrice) {
        if (hasBengaliChars(item.value)) {
          const valueImg = renderTextLineToCanvasDataUrl(item.value, {
            maxWidthMm: (labelWidth - 4.0) * 0.55,
            boxHeightMm: 3.2,
            fontSizePt: 5.4,
            fontWeight: '700',
            colorHex: '#1e293b',
            align: 'left',
          });
          if (valueImg) {
            doc.addImage(valueImg, 'PNG', x + 2.0, bottomBoxTopY, (labelWidth - 4.0) * 0.55, 3.2);
          }
        } else {
          doc.setFont('Courier', 'bold');
          doc.setFontSize(5.4);
          doc.setTextColor(30, 41, 59); // Slate 800
          doc.text(item.value, x + 2.0, y + labelHeight - 1.6);
        }

        if (priceMeta.useBengaliCanvas) {
          const priceWidthMm = (labelWidth - 4.0) * 0.45;
          const priceImg = renderTextLineToCanvasDataUrl(normalizedPrice, {
            maxWidthMm: priceWidthMm,
            boxHeightMm: 3.2,
            fontSizePt: 5.8,
            fontWeight: '700',
            colorHex: '#0f172a',
            align: 'right',
          });
          if (priceImg) {
            doc.addImage(priceImg, 'PNG', x + labelWidth - 2.0 - priceWidthMm, bottomBoxTopY, priceWidthMm, 3.2);
          }
        } else {
          doc.setFont('Helvetica', 'bold');
          doc.setFontSize(5.8);
          doc.setTextColor(15, 23, 42);
          const priceWidth = doc.getTextWidth(normalizedPrice);
          doc.text(normalizedPrice, x + labelWidth - 2.0 - priceWidth, y + labelHeight - 1.6);
        }
      } else {
        if (hasBengaliChars(item.value)) {
          const valueImg = renderTextLineToCanvasDataUrl(item.value, {
            maxWidthMm: labelWidth - 4.0,
            boxHeightMm: 3.2,
            fontSizePt: 6.0,
            fontWeight: '700',
            colorHex: '#1e293b',
            align: 'center',
          });
          if (valueImg) {
            doc.addImage(valueImg, 'PNG', x + 2.0, bottomBoxTopY, labelWidth - 4.0, 3.2);
          }
        } else {
          doc.setFont('Courier', 'bold');
          doc.setFontSize(6.0);
          doc.setTextColor(30, 41, 59); // Slate 800
          const codeWidth = doc.getTextWidth(item.value);
          doc.text(item.value, x + (labelWidth - codeWidth) / 2, y + labelHeight - 1.6);
        }
      }
      
    } catch (err) {
      console.error('Error generating barcode for PDF:', err);
    }

    currentIndex++;
  }

  const sanitizedTitle = title.toLowerCase().replace(/[^a-z0-9]/g, '_');
  doc.save(`${sanitizedTitle}_barcodes_1_5x1_in.pdf`);
}
