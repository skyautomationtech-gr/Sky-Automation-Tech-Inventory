import { useCallback, useEffect, useRef, useState, type RefObject, type UIEventHandler } from 'react';

export interface UseVirtualRowsOptions {
  itemCount: number;
  rowHeight?: number;
  overscan?: number;
  threshold?: number;
}

export interface UseVirtualRowsResult {
  containerRef: RefObject<HTMLDivElement | null>;
  onScroll: UIEventHandler<HTMLDivElement>;
  isVirtualized: boolean;
  startIndex: number;
  endIndex: number;
  topSpacerPx: number;
  bottomSpacerPx: number;
  totalHeightPx: number;
}

/**
 * Lightweight fixed-height list/table row virtualizer.
 * Only activates scrolling window once `itemCount >= threshold` (default 100),
 * keeping small lists completely unclipped while keeping 200–5,000+ row ledgers smooth.
 */
export function useVirtualRows({
  itemCount,
  rowHeight = 56,
  overscan = 8,
  threshold = 100,
}: UseVirtualRowsOptions): UseVirtualRowsResult {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(640);
  const rafRef = useRef<number | null>(null);

  const isVirtualized = itemCount >= threshold;

  useEffect(() => {
    if (!isVirtualized) {
      setScrollTop(0);
      return;
    }
    const el = containerRef.current;
    if (!el) return;

    const measure = () => {
      if (el.clientHeight > 0) {
        setViewportHeight(el.clientHeight);
      }
    };
    measure();

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    return undefined;
  }, [isVirtualized, itemCount]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  const onScroll: UIEventHandler<HTMLDivElement> = useCallback(
    (e) => {
      if (!isVirtualized) return;
      const nextTop = e.currentTarget.scrollTop;
      if (typeof requestAnimationFrame !== 'function') {
        setScrollTop(nextTop);
        return;
      }
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(() => {
        setScrollTop(nextTop);
        rafRef.current = null;
      });
    },
    [isVirtualized]
  );

  if (!isVirtualized) {
    return {
      containerRef,
      onScroll,
      isVirtualized: false,
      startIndex: 0,
      endIndex: itemCount,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      totalHeightPx: itemCount * rowHeight,
    };
  }

  const totalHeightPx = itemCount * rowHeight;
  const visibleCount = Math.max(1, Math.ceil(viewportHeight / rowHeight));
  const rawStart = Math.floor(scrollTop / rowHeight);
  const startIndex = Math.max(0, rawStart - overscan);
  const endIndex = Math.min(itemCount, rawStart + visibleCount + overscan * 2);

  return {
    containerRef,
    onScroll,
    isVirtualized: true,
    startIndex,
    endIndex,
    topSpacerPx: startIndex * rowHeight,
    bottomSpacerPx: Math.max(0, (itemCount - endIndex) * rowHeight),
    totalHeightPx,
  };
}
