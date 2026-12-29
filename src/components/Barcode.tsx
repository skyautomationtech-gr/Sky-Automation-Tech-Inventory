import React, { useEffect, useRef, useState } from 'react';

interface BarcodeProps {
  value: string;
  format?: 'CODE128' | 'CODE39' | 'EAN13' | 'UPC';
  width?: number;
  height?: number;
  displayValue?: boolean;
  fontSize?: number;
  margin?: number;
  background?: string;
  lineColor?: string;
}

export default function Barcode({
  value,
  format = 'CODE128',
  width = 2.5,
  height = 70,
  displayValue = true,
  fontSize = 11,
  margin = 8,
  background = 'transparent',
  lineColor = '#0f172a', // Slate 900
}: BarcodeProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [failed, setFailed] = useState(false);
  const safeValue = typeof value === 'string' ? value.trim() : String(value ?? '').trim();

  useEffect(() => {
    let active = true;
    setFailed(false);
    if (!svgRef.current || !safeValue) return;
    import('jsbarcode')
      .then(({ default: JsBarcode }) => {
        if (!active || !svgRef.current) return;
        try {
          JsBarcode(svgRef.current, safeValue, {
            format,
            width,
            height,
            displayValue,
            fontSize,
            margin,
            background,
            lineColor,
          });
        } catch (err) {
          console.error('Invalid barcode value:', err);
          if (active) setFailed(true);
        }
      })
      .catch((err) => {
        console.error('Failed to render barcode:', err);
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [safeValue, format, width, height, displayValue, fontSize, margin, background, lineColor]);

  if (!safeValue || failed) {
    return (
      <span className="text-[11px] font-mono text-[var(--color-text-muted)] py-3">
        — অজানা —
      </span>
    );
  }

  return <svg ref={svgRef} className="max-w-full h-auto" />;
}
