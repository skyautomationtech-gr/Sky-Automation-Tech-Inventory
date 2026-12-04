import React, { Suspense } from 'react';
import { lazyWithRetry } from '../utils/lazyWithRetry';

const QRCodeSVGAsync = lazyWithRetry(
  () => import('qrcode.react'),
  'qrcode.react',
  { exportName: 'QRCodeSVG', compact: true, label: 'QR Code' }
);

export interface LazyQRCodeSVGProps {
  value: string;
  size?: number;
  level?: 'L' | 'M' | 'Q' | 'H';
  includeMargin?: boolean;
  bgColor?: string;
  fgColor?: string;
  className?: string;
}

export const LazyQRCodeSVG: React.FC<LazyQRCodeSVGProps> = ({
  size = 128,
  ...rest
}) => (
  <Suspense
    fallback={
      <div
        style={{ width: size, height: size }}
        className="rounded-lg bg-slate-100 dark:bg-slate-800 animate-pulse"
        aria-label="Loading QR code"
      />
    }
  >
    <QRCodeSVGAsync size={size} {...rest} />
  </Suspense>
);

export default LazyQRCodeSVG;
