/**
 * 浮层定位统一逻辑（内部使用）
 *
 * 把原先散落在 NiceSelect / ContextMenu / ModPanelsRenderer 的
 * 「测量 → flip → 钳制 → scroll/resize 跟随」收成一处，避免修窗口边缘问题要改三遍。
 * 纯计算函数与 React Hook 分离，便于单测与拖拽场景复用。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

export type OverlayPlacement = 'top' | 'bottom';

export interface ViewportSize { width: number; height: number }
export interface OverlaySize { width: number; height: number }
export interface AnchorRect { left: number; right: number; top: number; bottom: number }

export interface OverlayPosition {
  left: number;
  top: number;
  width: number;
  height: number;
  placement: OverlayPlacement;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(Math.max(min, max), value));
}

/** 锚点模式（下拉框）：优先下方，空间不足时向上 flip，再双向钳制到视口内 */
export function computeAnchoredPosition(
  anchor: AnchorRect,
  overlay: OverlaySize,
  viewport: ViewportSize,
  opts: { align?: 'left' | 'right'; menuWidth?: number; offset?: number; padding?: number } = {},
): OverlayPosition {
  const padding = opts.padding ?? 8;
  const offset = opts.offset ?? 6;
  const width = clamp(Math.max(opts.menuWidth || 0, overlay.width, 96), 96, Math.max(96, viewport.width - padding * 2));
  const height = overlay.height;

  const spaceBelow = viewport.height - anchor.bottom;
  const spaceAbove = anchor.top;
  let top: number;
  let placement: OverlayPlacement;
  if (spaceBelow >= height + offset + padding || spaceBelow >= spaceAbove) {
    top = anchor.bottom + offset;
    placement = 'bottom';
  } else {
    top = anchor.top - height - offset;
    placement = 'top';
  }
  top = clamp(top, padding, viewport.height - height - padding);
  const left = clamp(opts.align === 'right' ? anchor.right - width : anchor.left, padding, viewport.width - width - padding);
  return { left, top, width, height, placement };
}

/** 鼠标点模式（右键菜单）：四向钳制，保留与原实现一致的 8px 内边距 */
export function computePointPosition(
  point: { x: number; y: number },
  overlay: OverlaySize,
  viewport: ViewportSize,
  padding = 8,
): OverlayPosition {
  const left = clamp(point.x, padding, viewport.width - overlay.width - padding);
  const top = clamp(point.y, padding, viewport.height - overlay.height - padding);
  return { left, top, width: overlay.width, height: overlay.height, placement: 'bottom' };
}

/** 拖拽/浮动面板钳制：窗口完全留在视口内（至少露出 140×60 的可操作区域） */
export function clampOverlayToViewport(
  pos: { x: number; y: number },
  overlay: OverlaySize,
  viewport: ViewportSize,
  padding = 8,
): { x: number; y: number } {
  return {
    x: clamp(pos.x, padding, Math.max(padding, viewport.width - Math.min(overlay.width, 140) - padding)),
    y: clamp(pos.y, padding, Math.max(padding, viewport.height - Math.min(overlay.height, 60) - padding)),
  };
}

export interface UseOverlayPositionOptions {
  /** 是否启用定位；传 false 时不测量也不挂监听 */
  open?: boolean;
  anchorRef?: RefObject<HTMLElement | null>;
  overlayRef: RefObject<HTMLElement | null>;
  /** 传入时按鼠标点定位（右键菜单），否则按 anchorRef 矩形定位（下拉框） */
  anchorPoint?: { x: number; y: number } | null;
  align?: 'left' | 'right';
  menuWidth?: number;
  offset?: number;
  padding?: number;
  /** 是否在 scroll(capture) / resize 时重新定位，默认 true */
  followViewport?: boolean;
  onPosition: (pos: OverlayPosition) => void;
  /** 测量前钩子（例如先落定浮层宽度再读取 offsetHeight） */
  beforeMeasure?: () => void;
}

export function useOverlayPosition({
  open = true,
  anchorRef,
  overlayRef,
  anchorPoint,
  align,
  menuWidth,
  offset,
  padding,
  followViewport = true,
  onPosition,
  beforeMeasure,
}: UseOverlayPositionOptions): () => void {
  const onPositionRef = useRef(onPosition);
  onPositionRef.current = onPosition;

  const update = useCallback(() => {
    const overlay = overlayRef.current;
    if (!overlay) return;
    beforeMeasure?.();
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const size = { width: overlay.offsetWidth, height: overlay.offsetHeight };
    let pos: OverlayPosition;
    if (anchorPoint) {
      pos = computePointPosition(anchorPoint, size, viewport, padding);
    } else {
      const anchorEl = anchorRef?.current;
      if (!anchorEl) return;
      const r = anchorEl.getBoundingClientRect();
      pos = computeAnchoredPosition(
        { left: r.left, right: r.right, top: r.top, bottom: r.bottom },
        size,
        viewport,
        { align, menuWidth, offset, padding },
      );
    }
    // 保留既有约定：样式层依赖 data-placement 判定方向
    overlay.dataset.placement = pos.placement;
    onPositionRef.current(pos);
  }, [anchorRef, overlayRef, anchorPoint?.x, anchorPoint?.y, align, menuWidth, offset, padding, beforeMeasure]);

  // useLayoutEffect 在 paint 前完成测量，避免浮层先闪现在 -9999 / 原位
  useLayoutEffect(() => {
    if (open) update();
  }, [open, update]);

  useEffect(() => {
    if (!open || !followViewport) return;
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open, followViewport, update]);

  return update;
}

export default useOverlayPosition;
