/**
 * 自绘模态弹窗的焦点契约 Hook（内部使用）
 *
 * 职责：
 * 1. 弹窗进入交互态时，把焦点移到 initialFocusRef 或容器内首个可聚焦元素
 * 2. Tab / Shift+Tab 在容器首尾循环，不允许焦点跑到背景内容
 * 3. 弹窗真正卸载（与 useModalPresence 的 180ms 退场对齐，而非 open 变 false 瞬间）后，
 *    把焦点归还给触发元素，避免下一次键盘操作从页面开头重新开始
 *
 * 嵌套弹窗约定：只响应「当前焦点位于自身容器内」的 Tab；否则不抢焦点，由最上层弹窗处理。
 */
import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
].join(', ');

function isVisibleFocusable(el: HTMLElement): boolean {
  if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return false;
  if (el.closest('[hidden], [aria-hidden="true"]')) return false;
  const style = typeof window !== 'undefined' && window.getComputedStyle ? window.getComputedStyle(el) : null;
  if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
  return true;
}

function getFocusable(container: HTMLElement): HTMLElement[] {
  const nodes = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return nodes.filter(isVisibleFocusable);
}

function isFocusableElement(el: HTMLElement | null): el is HTMLElement {
  return !!el && el.matches(FOCUSABLE_SELECTOR) && isVisibleFocusable(el);
}

export interface UseFocusTrapOptions {
  /** 弹窗是否处于可见/交互态；配合 useModalPresence 时应传 mounted（退场动画期间仍为 true） */
  active: boolean;
  /** 模态容器 ref（通常是 .sh-modal-card） */
  containerRef: RefObject<HTMLElement | null>;
  /** 打开前记录焦点的触发元素；不传则自动记录打开瞬间的 document.activeElement */
  triggerRef?: RefObject<HTMLElement | null>;
  /** 打开后优先聚焦的元素（如搜索框） */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** 是否在关闭后回焦，默认 true */
  restoreFocus?: boolean;
}

export function useFocusTrap({
  active,
  containerRef,
  triggerRef,
  initialFocusRef,
  restoreFocus = true,
}: UseFocusTrapOptions): void {
  const triggerCapturedRef = useRef<HTMLElement | null>(null);
  const wasActiveRef = useRef(false);
  const restoreFocusRef = useRef(restoreFocus);
  restoreFocusRef.current = restoreFocus;

  // 组件直接卸载（无 useModalPresence 的弹窗）时的兜底回焦
  useEffect(() => () => {
    if (wasActiveRef.current && restoreFocusRef.current) {
      const el = triggerCapturedRef.current;
      triggerCapturedRef.current = null;
      wasActiveRef.current = false;
      if (el && typeof el.focus === 'function' && el.isConnected) el.focus();
    }
  }, []);

  useEffect(() => {
    if (active) {
      // 在焦点被移入弹窗之前记录触发者
      if (!triggerCapturedRef.current) {
        triggerCapturedRef.current = triggerRef?.current
          || (typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null);
      }
      wasActiveRef.current = true;

      const focusInitial = () => {
        const container = containerRef.current;
        if (!container) return;
        const preferred = initialFocusRef?.current ?? null;
        if (isFocusableElement(preferred)) {
          preferred.focus();
          return;
        }
        const focusables = getFocusable(container);
        (focusables[0] || container).focus();
      };
      // 等本帧提交完成后再移焦，确保 portal 与内部按钮已挂载
      const rafId = typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(focusInitial)
        : setTimeout(focusInitial, 0);
      return () => {
        if (typeof cancelAnimationFrame === 'function' && typeof rafId === 'number') cancelAnimationFrame(rafId);
        else clearTimeout(rafId as ReturnType<typeof setTimeout>);
      };
    }

    // active 由 true 变 false（真实卸载时刻）时归还焦点
    if (wasActiveRef.current) {
      wasActiveRef.current = false;
      if (restoreFocusRef.current) {
        const el = triggerCapturedRef.current;
        triggerCapturedRef.current = null;
        if (el && typeof el.focus === 'function' && el.isConnected) el.focus();
      }
    }
  }, [active, containerRef, initialFocusRef, triggerRef]);

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const container = containerRef.current;
      if (!container) return;
      // 嵌套弹窗：当前焦点不在自己容器内时不介入
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
      if (activeEl && !container.contains(activeEl)) return;

      const focusables = getFocusable(container);
      if (focusables.length === 0) {
        e.preventDefault();
        container.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey) {
        if (activeEl === first || !container.contains(activeEl)) {
          e.preventDefault();
          last.focus();
        }
      } else if (activeEl === last || !container.contains(activeEl)) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [active, containerRef]);
}

export default useFocusTrap;
