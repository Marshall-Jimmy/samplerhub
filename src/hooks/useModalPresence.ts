/**
 * 统一模态框挂载/退场生命周期 Hook
 *
 * 受控 open 弹窗在关闭时保持挂载 180ms 播放统一退出动画，结束后卸载 DOM。
 */
import { useEffect, useRef, useState } from 'react';

export const MODAL_EXIT_MS = 180;

export function useModalPresence(open: boolean, exitMs: number = MODAL_EXIT_MS) {
  const [mounted, setMounted] = useState<boolean>(open);
  const [leaving, setLeaving] = useState<boolean>(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef<boolean>(open);

  useEffect(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (open) {
      mountedRef.current = true;
      setMounted(true);
      setLeaving(false);
      return;
    }
    if (!mountedRef.current) {
      setMounted(false);
      setLeaving(false);
      return;
    }
    setLeaving(true);
    timerRef.current = setTimeout(() => {
      mountedRef.current = false;
      setMounted(false);
      setLeaving(false);
      timerRef.current = null;
    }, exitMs);
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [open, exitMs]);

  return { mounted, leaving };
}
