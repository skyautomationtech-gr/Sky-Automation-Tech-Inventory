import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ImageOff, Package } from 'lucide-react';
import type { Product } from '../types';
import {
  type ProductImagePreset,
  buildOptimizedProductImageUrl,
  getProductImageSet,
  getProductInitials,
  normalizeDisplayImageUrl,
} from '../utils/productImageHelpers';

export interface ProductImageProps {
  /** Direct image URL (used when `product` is omitted or for variant/item thumbnails). */
  src?: string | null;
  /** Fallback full-resolution URL if `src` is a stale/broken thumbnail. */
  fallbackSrc?: string | null;
  /** Optional product object — auto-extracts normalized cover & count when passed. */
  product?: Partial<Product> | null;
  alt?: string;
  preset?: ProductImagePreset;
  /** Wrapper CSS classes (controls sizing, radius, aspect ratio). */
  wrapperClassName?: string;
  /** `<img>` CSS classes (e.g. `object-cover` or `object-contain`). */
  imgClassName?: string;
  /** Placeholder CSS classes when empty or broken. */
  fallbackClassName?: string;
  /** Shows "+N" chip when `imageCount > 1` (either auto-detected from `product` or passed). */
  showCountBadge?: boolean;
  /** Explicit image count override (used with `showCountBadge`). */
  imageCount?: number;
  /** Shows initials when available instead of a generic icon. */
  showInitialsFallback?: boolean;
  /** Enables a viewport-aware desktop hover preview popover (safe inside `overflow-x-auto` tables). */
  enableHoverPreview?: boolean;
  /** Loading mode (`eager` for primary lightbox/overview image). */
  loading?: 'lazy' | 'eager';
  onClick?: (e: React.MouseEvent<HTMLDivElement>) => void;
  title?: string;
}

export const ProductImage: React.FC<ProductImageProps> = ({
  src: rawSrc,
  fallbackSrc: rawFallbackSrc,
  product,
  alt,
  preset,
  wrapperClassName = 'relative w-14 h-14 rounded-xl overflow-hidden shrink-0 border border-[var(--color-border-primary)] bg-[var(--color-surface-muted)]',
  imgClassName = 'w-full h-full object-cover',
  fallbackClassName = 'w-full h-full flex flex-col items-center justify-center bg-[var(--color-surface-muted)] text-[var(--color-text-muted)]',
  showCountBadge = false,
  imageCount,
  showInitialsFallback = true,
  enableHoverPreview = false,
  loading = 'lazy',
  onClick,
  title,
}) => {
  const effectivePreset: ProductImagePreset = preset || 'thumb';
  const imageSet = useMemo(() => (product ? getProductImageSet(product) : null), [product]);

  const effectiveCount =
    imageCount !== undefined ? imageCount : imageSet ? imageSet.images.length : 0;

  const primaryCandidate = useMemo(() => {
    if (rawSrc) return normalizeDisplayImageUrl(rawSrc);
    if (!imageSet) return '';
    // Use stored thumb only for tiny thumb preset; for card/preview/full always start from crisp main image
    return effectivePreset === 'thumb' ? imageSet.coverThumb || imageSet.cover : imageSet.cover;
  }, [rawSrc, imageSet, effectivePreset]);

  const fallbackCandidate = useMemo(() => {
    if (rawFallbackSrc) return normalizeDisplayImageUrl(rawFallbackSrc);
    if (imageSet?.cover && imageSet.cover !== primaryCandidate) return imageSet.cover;
    return '';
  }, [rawFallbackSrc, imageSet, primaryCandidate]);

  const transformedPrimary = useMemo(
    () => buildOptimizedProductImageUrl(primaryCandidate, effectivePreset),
    [primaryCandidate, effectivePreset]
  );

  const [useFallback, setUseFallback] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  const activeSrc = useFallback ? fallbackCandidate : transformedPrimary;
  const imgRef = useRef<HTMLImageElement | null>(null);
  const wrapperRef = useRef<HTMLDivElement | null>(null);

  // Desktop hover preview popover (portaled to body so table scroll never clips it)
  const [hoverRect, setHoverRect] = useState<DOMRect | null>(null);
  const [hoverFailed, setHoverFailed] = useState(false);
  const hoverTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setUseFallback(false);
    setFailed(false);
    setHoverFailed(false);
    setLoaded(false);
  }, [transformedPrimary, fallbackCandidate]);

  // Immediately mark loaded if already cached in browser memory
  useEffect(() => {
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      setLoaded(true);
    }
  }, [activeSrc]);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current);
      }
    };
  }, []);

  const displayName = alt || product?.name || 'Product';
  const initials = getProductInitials(product?.name || alt);

  const handleMouseEnter = () => {
    if (!enableHoverPreview || !activeSrc || failed) return;
    if (typeof window !== 'undefined' && window.matchMedia('(hover: none)').matches) {
      return;
    }
    if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = window.setTimeout(() => {
      const rect = wrapperRef.current?.getBoundingClientRect();
      if (rect) {
        setHoverRect(rect);
        setHoverFailed(false);
      }
    }, 180);
  };

  const handleMouseLeave = () => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHoverRect(null);
  };

  const popoverSrc = useMemo(() => {
    const base = imageSet?.cover || primaryCandidate || activeSrc;
    return buildOptimizedProductImageUrl(base, 'preview');
  }, [imageSet, primaryCandidate, activeSrc]);

  const renderHoverPopover = () => {
    if (!enableHoverPreview || !hoverRect || !popoverSrc || typeof document === 'undefined') {
      return null;
    }
    const popSize = 240;
    const gap = 12;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = hoverRect.right + gap;
    if (left + popSize > vw - 16) {
      left = Math.max(16, hoverRect.left - popSize - gap);
    }
    let top = hoverRect.top + hoverRect.height / 2 - popSize / 2;
    top = Math.max(16, Math.min(vh - popSize - 56, top));

    return createPortal(
      <div
        role="tooltip"
        style={{ left: `${left}px`, top: `${top}px`, width: `${popSize}px` }}
        className="fixed z-[120] pointer-events-none rounded-2xl border border-[var(--color-border-primary)] bg-[var(--color-surface-card)]/95 backdrop-blur-xl shadow-2xl overflow-hidden animate-fadeIn motion-reduce:animate-none"
      >
        <div className="aspect-[4/3] w-full bg-[var(--color-surface-muted)] flex items-center justify-center overflow-hidden">
          {hoverFailed ? (
            <div className="flex flex-col items-center gap-1 text-[var(--color-text-muted)]">
              <ImageOff size={22} />
              <span className="text-[11px] font-medium">ছবি লোড হয়নি</span>
            </div>
          ) : (
            <img
              src={popoverSrc}
              alt={displayName}
              referrerPolicy="no-referrer"
              onError={() => setHoverFailed(true)}
              className="w-full h-full object-contain bg-[var(--color-surface-muted)]"
            />
          )}
        </div>
        <div className="px-3 py-2 border-t border-[var(--color-border-subtle)] flex items-center justify-between gap-2">
          <span className="text-[11.5px] font-semibold text-[var(--color-text-primary)] truncate">
            {displayName}
          </span>
          {effectiveCount > 1 && (
            <span className="text-[10px] font-mono font-bold text-[var(--color-text-muted)] shrink-0 tabular-nums">
              {effectiveCount}টি ছবি
            </span>
          )}
        </div>
      </div>,
      document.body
    );
  };

  return (
    <div
      ref={wrapperRef}
      onClick={onClick}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      title={title ?? (failed && primaryCandidate ? 'ছবি লোড হয়নি' : displayName)}
      className={wrapperClassName}
    >
      {!activeSrc || failed ? (
        <div className={fallbackClassName}>
          {failed && primaryCandidate ? (
            <ImageOff size={16} className="opacity-70" />
          ) : showInitialsFallback && (product?.name || alt) ? (
            <span className="text-[11px] font-extrabold tracking-tight select-none text-[var(--color-text-secondary)]">
              {initials}
            </span>
          ) : (
            <Package size={16} className="opacity-65" />
          )}
        </div>
      ) : (
        <>
          {!loaded && (
            <div
              aria-hidden="true"
              className="absolute inset-0 bg-[var(--color-surface-muted)] animate-pulse motion-reduce:animate-none"
            />
          )}
          <img
            ref={imgRef}
            src={activeSrc}
            alt={displayName}
            loading={loading}
            decoding="async"
            referrerPolicy="no-referrer"
            onLoad={() => setLoaded(true)}
            onError={() => {
              if (!useFallback && fallbackCandidate && activeSrc !== fallbackCandidate) {
                setUseFallback(true);
                setLoaded(false);
              } else {
                setFailed(true);
              }
            }}
            className={`${imgClassName} transition-opacity duration-200 motion-reduce:transition-none ${
              loaded ? 'opacity-100' : 'opacity-0'
            }`}
          />
        </>
      )}

      {showCountBadge && effectiveCount > 1 && (
        <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded-md bg-[#0f172b]/88 text-[#f8fafc] text-[10px] font-mono font-bold tabular-nums border border-white/15 leading-none shadow-xs">
          +{effectiveCount - 1}
        </span>
      )}

      {renderHoverPopover()}
    </div>
  );
};

export default ProductImage;
