import { useCallback, useEffect, useRef, useState } from 'react';

const STORAGE_KEY = 'issuepilot_drawer_width_px';
export const DEFAULT_DRAWER_WIDTH = 420;
export const MIN_DRAWER_WIDTH = 320;
export const MAX_DRAWER_WIDTH = 860;

function clampDrawerWidth(raw: number): number {
  const viewportCap =
    typeof window !== 'undefined' && window.innerWidth > 0
      ? Math.max(MIN_DRAWER_WIDTH, Math.floor(window.innerWidth * 0.85))
      : MAX_DRAWER_WIDTH;
  const maxAllowed = Math.min(MAX_DRAWER_WIDTH, viewportCap);
  return Math.min(maxAllowed, Math.max(MIN_DRAWER_WIDTH, Math.round(raw)));
}

function loadSavedWidth(): number {
  try {
    const raw = window.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_DRAWER_WIDTH;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? clampDrawerWidth(parsed) : DEFAULT_DRAWER_WIDTH;
  } catch {
    return DEFAULT_DRAWER_WIDTH;
  }
}

function persistWidth(width: number): void {
  try {
    window.localStorage?.setItem(STORAGE_KEY, String(width));
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

export function useDrawerResize() {
  const [width, setWidth] = useState<number>(() => loadSavedWidth());
  const [isResizing, setIsResizing] = useState(false);
  const widthRef = useRef(width);
  const cleanupDragRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    widthRef.current = width;
  }, [width]);

  useEffect(() => {
    return () => {
      cleanupDragRef.current?.();
      cleanupDragRef.current = null;
    };
  }, []);

  const handleResizeMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    cleanupDragRef.current?.();

    setIsResizing(true);
    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = 'ew-resize';
    document.body.style.userSelect = 'none';

    const onMouseMove = (moveEvent: MouseEvent) => {
      const next = clampDrawerWidth(window.innerWidth - moveEvent.clientX);
      widthRef.current = next;
      setWidth(next);
    };

    const stopDragging = (save: boolean) => {
      setIsResizing(false);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      if (save) {
        persistWidth(widthRef.current);
      }
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      cleanupDragRef.current = null;
    };

    const onMouseUp = () => stopDragging(true);
    cleanupDragRef.current = () => stopDragging(false);

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  }, []);

  const handleResizeDoubleClick = useCallback(() => {
    const reset = clampDrawerWidth(DEFAULT_DRAWER_WIDTH);
    widthRef.current = reset;
    setWidth(reset);
    persistWidth(reset);
  }, []);

  return {
    width,
    isResizing,
    handleResizeMouseDown,
    handleResizeDoubleClick,
  };
}
