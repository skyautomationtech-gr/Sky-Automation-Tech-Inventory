import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ImageOff,
  ImagePlus,
  X,
  ZoomIn,
  ZoomOut,
  RotateCcw,
} from 'lucide-react';
import type { Product } from '../types';
import SafeModalPortal from './SafeModalPortal';
import ProductImage from './ProductImage';
import {
  buildOptimizedProductImageUrl,
  getProductImageSet,
  stepGalleryIndex,
} from '../utils/productImageHelpers';

export interface ProductImageLightboxProps {
  isOpen: boolean;
  images: string[];
  thumbs?: string[];
  productName: string;
  activeIndex: number;
  onChangeIndex: (index: number) => void;
  onClose: () => void;
}

export const ProductImageLightbox: React.FC<ProductImageLightboxProps> = ({
  isOpen,
  images,
  thumbs = [],
  productName,
  activeIndex,
  onChangeIndex,
  onClose,
}) => {
  const [zoom, setZoom] = useState(1);
  const [brokenMap, setBrokenMap] = useState<Record<number, boolean>>({});
  const touchStartXRef = useRef<number | null>(null);

  const safeIndex = images.length > 0 ? Math.min(Math.max(0, activeIndex), images.length - 1) : 0;
  const activeUrl = images[safeIndex] || '';
  const activeFull = buildOptimizedProductImageUrl(activeUrl, 'full');

  useEffect(() => {
    setZoom(1);
  }, [safeIndex, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (images.length > 1) {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          onChangeIndex(stepGalleryIndex(safeIndex, -1, images.length));
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          onChangeIndex(stepGalleryIndex(safeIndex, 1, images.length));
        }
      }
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        setZoom((z) => Math.min(3, Number((z + 0.5).toFixed(1))));
      } else if (e.key === '-') {
        e.preventDefault();
        setZoom((z) => Math.max(1, Number((z - 0.5).toFixed(1))));
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, images.length, safeIndex, onChangeIndex]);

  const handleTouchStart = (e: React.TouchEvent) => {
    if (zoom > 1) return;
    touchStartXRef.current = e.touches[0]?.clientX ?? null;
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (zoom > 1 || touchStartXRef.current === null || images.length <= 1) return;
    const endX = e.changedTouches[0]?.clientX ?? touchStartXRef.current;
    const delta = endX - touchStartXRef.current;
    touchStartXRef.current = null;
    if (Math.abs(delta) > 48) {
      onChangeIndex(stepGalleryIndex(safeIndex, delta < 0 ? 1 : -1, images.length));
    }
  };

  return (
    <SafeModalPortal
      isOpen={isOpen && images.length > 0}
      onClose={onClose}
      fallbackTitle="ছবি লাইটবক্স দেখানো যায়নি"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${productName} পূর্ণ-আকারের ছবি`}
        className="fixed inset-0 z-[130] flex flex-col bg-[#070b16]/92 backdrop-blur-md animate-fadeIn motion-reduce:animate-none"
        onClick={onClose}
      >
        {/* Top bar */}
        <div
          className="flex items-center justify-between gap-3 px-4 sm:px-6 py-3 border-b border-white/10 bg-[#0f172b]/85 shrink-0"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="min-w-0 flex items-center gap-2.5">
            <span className="text-xs font-mono font-bold tabular-nums text-[#d4af37] shrink-0">
              {safeIndex + 1}/{images.length}
            </span>
            {safeIndex === 0 && (
              <span className="text-[11px] font-semibold text-amber-200/90 shrink-0">
                কভার ছবি
              </span>
            )}
            <span className="text-xs sm:text-sm font-semibold text-white truncate">
              {productName}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(1, Number((z - 0.5).toFixed(1))))}
              disabled={zoom <= 1}
              aria-label="ছোট করুন"
              className="w-9 h-9 rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-40 text-white flex items-center justify-center cursor-pointer transition-colors"
            >
              <ZoomOut size={16} />
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => (z > 1 ? 1 : 2))}
              aria-label="জুম টগল করুন"
              className="px-2.5 h-9 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-mono font-bold tabular-nums cursor-pointer transition-colors"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(3, Number((z + 0.5).toFixed(1))))}
              disabled={zoom >= 3}
              aria-label="বড় করুন"
              className="w-9 h-9 rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-40 text-white flex items-center justify-center cursor-pointer transition-colors"
            >
              <ZoomIn size={16} />
            </button>
            {zoom > 1 && (
              <button
                type="button"
                onClick={() => setZoom(1)}
                aria-label="জুম রিসেট করুন"
                className="w-9 h-9 rounded-lg bg-white/10 hover:bg-white/20 text-white flex items-center justify-center cursor-pointer transition-colors"
              >
                <RotateCcw size={15} />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="বন্ধ করুন"
              className="w-9 h-9 ml-1 rounded-lg bg-white/15 hover:bg-white/25 text-white flex items-center justify-center cursor-pointer transition-colors"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Image Viewport */}
        <div
          className="relative flex-1 min-h-0 flex items-center justify-center overflow-auto p-4 sm:p-8"
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
        >
          <div
            className="flex items-center justify-center max-w-full max-h-full"
            onClick={(e) => e.stopPropagation()}
          >
            {brokenMap[safeIndex] || !activeFull ? (
              <div className="flex flex-col items-center gap-2 text-slate-300">
                <ImageOff size={40} />
                <p className="text-sm font-medium">এই ছবিটি দেখানো যাচ্ছে না</p>
              </div>
            ) : (
              <img
                src={activeFull}
                alt={`${productName} - ছবি ${safeIndex + 1}`}
                referrerPolicy="no-referrer"
                onClick={() => setZoom((z) => (z > 1 ? 1 : 2))}
                onError={() =>
                  setBrokenMap((prev) => ({ ...prev, [safeIndex]: true }))
                }
                style={{
                  transform: `scale(${zoom})`,
                  transformOrigin: 'center center',
                }}
                className={`max-h-[74vh] max-w-[92vw] object-contain rounded-xl transition-transform duration-150 motion-reduce:transition-none select-none ${
                  zoom > 1 ? 'cursor-zoom-out' : 'cursor-zoom-in'
                }`}
              />
            )}
          </div>

          {images.length > 1 && (
            <>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onChangeIndex(stepGalleryIndex(safeIndex, -1, images.length));
                }}
                aria-label="আগের ছবি"
                className="absolute left-3 sm:left-5 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-[#0f172b]/85 border border-white/20 text-white hover:border-[#d4af37] flex items-center justify-center shadow-xl cursor-pointer transition-colors"
              >
                <ChevronLeft size={22} />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onChangeIndex(stepGalleryIndex(safeIndex, 1, images.length));
                }}
                aria-label="পরের ছবি"
                className="absolute right-3 sm:right-5 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-[#0f172b]/85 border border-white/20 text-white hover:border-[#d4af37] flex items-center justify-center shadow-xl cursor-pointer transition-colors"
              >
                <ChevronRight size={22} />
              </button>
            </>
          )}
        </div>

        {/* Bottom Thumbnails */}
        {images.length > 1 && (
          <div
            className="px-4 py-3 border-t border-white/10 bg-[#0f172b]/80 flex items-center justify-center gap-2 overflow-x-auto shrink-0"
            onClick={(e) => e.stopPropagation()}
          >
            {images.map((img, idx) => (
              <button
                key={`lb-thumb-${idx}`}
                type="button"
                onClick={() => onChangeIndex(idx)}
                aria-label={`ছবি ${idx + 1} দেখুন`}
                className={`relative w-12 h-12 rounded-lg overflow-hidden border-2 shrink-0 cursor-pointer transition-all motion-reduce:transition-none ${
                  idx === safeIndex
                    ? 'border-[#d4af37] ring-2 ring-[#d4af37]/40 opacity-100'
                    : 'border-white/15 opacity-60 hover:opacity-100'
                }`}
              >
                <ProductImage
                  src={thumbs[idx] || img}
                  fallbackSrc={img}
                  preset="thumb"
                  alt={`${productName} থাম্বনেইল ${idx + 1}`}
                  wrapperClassName="relative w-full h-full"
                  imgClassName="w-full h-full object-cover"
                  showInitialsFallback={false}
                />
              </button>
            ))}
          </div>
        )}
      </div>
    </SafeModalPortal>
  );
};

export interface ProductOverviewGalleryProps {
  product: Partial<Product>;
  onAddPhoto?: () => void;
}

export const ProductOverviewGallery: React.FC<ProductOverviewGalleryProps> = ({
  product,
  onAddPhoto,
}) => {
  const { images, thumbs } = getProductImageSet(product);
  const [activeIndex, setActiveIndex] = useState(0);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const touchStartXRef = useRef<number | null>(null);

  useEffect(() => {
    setActiveIndex(0);
    setLightboxOpen(false);
  }, [product.id]);

  const safeIndex = images.length > 0 ? Math.min(activeIndex, images.length - 1) : 0;
  const activeUrl = images[safeIndex] || '';
  const productName = product.name || 'Product';

  const handleTouchStart = (e: React.TouchEvent) => {
    touchStartXRef.current = e.touches[0]?.clientX ?? null;
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (touchStartXRef.current === null || images.length <= 1) return;
    const endX = e.changedTouches[0]?.clientX ?? touchStartXRef.current;
    const delta = endX - touchStartXRef.current;
    touchStartXRef.current = null;
    if (Math.abs(delta) > 42) {
      setActiveIndex(stepGalleryIndex(safeIndex, delta < 0 ? 1 : -1, images.length));
    }
  };

  if (images.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-[var(--color-border-primary)] bg-[var(--color-surface-muted)] p-6 text-center space-y-3">
        <div className="w-12 h-12 rounded-2xl mx-auto bg-[var(--color-surface-card)] border border-[var(--color-border-subtle)] flex items-center justify-center text-[var(--color-text-muted)]">
          <ImagePlus size={22} />
        </div>
        <div className="space-y-1">
          <p className="text-sm font-bold text-[var(--color-text-primary)]">ছবি নেই</p>
          <p className="text-xs text-[var(--color-text-muted)]">
            এই পণ্যে এখনো কোনো ছবি যোগ করা হয়নি।
          </p>
        </div>
        {onAddPhoto && (
          <button
            type="button"
            onClick={onAddPhoto}
            className="inline-flex items-center justify-center gap-1.5 h-[36px] px-4 rounded-xl bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg text-xs font-bold whitespace-nowrap cursor-pointer transition-colors shadow-xs"
          >
            <ImagePlus size={14} />
            <span>ছবি যোগ করুন</span>
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-2.5">
      {/* Main Preview Stage */}
      <div
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        className="group relative aspect-[4/3] w-full rounded-2xl overflow-hidden border border-[var(--color-border-primary)] bg-[var(--color-surface-muted)]"
      >
        <button
          type="button"
          onClick={() => setLightboxOpen(true)}
          aria-label="পূর্ণ-আকারে ছবি দেখুন"
          className="w-full h-full block cursor-zoom-in focus:outline-hidden focus-visible:ring-2 focus-visible:ring-[#d4af37]"
        >
          <ProductImage
            src={activeUrl}
            alt={`${productName} - ছবি ${safeIndex + 1}`}
            preset="preview"
            loading="eager"
            wrapperClassName="relative w-full h-full"
            imgClassName="w-full h-full object-contain transition-transform duration-200 group-hover:scale-[1.02] motion-reduce:transition-none motion-reduce:transform-none"
          />
        </button>

        {/* Top-left counter + cover label */}
        <div className="absolute top-2.5 left-2.5 flex items-center gap-1.5 pointer-events-none">
          <span className="px-2 py-0.5 rounded-lg bg-[#0f172b]/82 text-white text-[11px] font-mono font-bold tabular-nums backdrop-blur-xs border border-white/15">
            {safeIndex + 1}/{images.length}
          </span>
          {safeIndex === 0 && (
            <span className="px-2 py-0.5 rounded-lg bg-[#d4af37] text-[#0f172b] text-[10.5px] font-bold shadow-xs">
              কভার
            </span>
          )}
        </div>

        {/* Zoom affordance */}
        <button
          type="button"
          onClick={() => setLightboxOpen(true)}
          aria-label="জুম করুন"
          className="absolute bottom-2.5 right-2.5 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#0f172b]/82 text-white text-[11px] font-semibold backdrop-blur-xs border border-white/15 opacity-95 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity cursor-pointer"
        >
          <ZoomIn size={13} className="text-[#d4af37]" />
          <span>বড় করুন</span>
        </button>

        {images.length > 1 && (
          <>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setActiveIndex(stepGalleryIndex(safeIndex, -1, images.length));
              }}
              aria-label="আগের ছবি"
              className="absolute left-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-[var(--color-surface-card)]/90 backdrop-blur-md border border-[var(--color-border-primary)] text-[var(--color-text-primary)] hover:border-[#d4af37] flex items-center justify-center shadow-md cursor-pointer transition-colors"
            >
              <ChevronLeft size={16} />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setActiveIndex(stepGalleryIndex(safeIndex, 1, images.length));
              }}
              aria-label="পরের ছবি"
              className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-[var(--color-surface-card)]/90 backdrop-blur-md border border-[var(--color-border-primary)] text-[var(--color-text-primary)] hover:border-[#d4af37] flex items-center justify-center shadow-md cursor-pointer transition-colors"
            >
              <ChevronRight size={16} />
            </button>
          </>
        )}
      </div>

      {/* Thumbnail Strip */}
      {images.length > 1 && (
        <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
          {images.map((img, idx) => {
            const isSelected = idx === safeIndex;
            return (
              <button
                key={`ov-thumb-${idx}`}
                type="button"
                onClick={() => setActiveIndex(idx)}
                aria-label={`ছবি ${idx + 1} নির্বাচন করুন`}
                className={`relative w-14 h-14 rounded-xl overflow-hidden border-2 shrink-0 cursor-pointer transition-all motion-reduce:transition-none ${
                  isSelected
                    ? 'border-[#d4af37] ring-2 ring-[#d4af37]/30'
                    : 'border-[var(--color-border-subtle)] opacity-75 hover:opacity-100 hover:border-[#d4af37]/60'
                }`}
              >
                <ProductImage
                  src={thumbs[idx] || img}
                  fallbackSrc={img}
                  preset="thumb"
                  alt={`${productName} থাম্বনেইল ${idx + 1}`}
                  wrapperClassName="relative w-full h-full"
                  imgClassName="w-full h-full object-cover"
                  showInitialsFallback={false}
                />
                {idx === 0 && (
                  <span className="absolute bottom-0.5 left-0.5 px-1 py-0.2 rounded bg-[#0f172b]/88 text-[#d4af37] text-[8.5px] font-bold leading-tight">
                    কভার
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      <ProductImageLightbox
        isOpen={lightboxOpen}
        images={images}
        thumbs={thumbs}
        productName={productName}
        activeIndex={safeIndex}
        onChangeIndex={setActiveIndex}
        onClose={() => setLightboxOpen(false)}
      />
    </div>
  );
};

export default ProductOverviewGallery;
