/**
 * Tiny GSAP motion toolkit shared across the renderer.
 *
 * Rules:
 *  - only transform / opacity / clip-path are animated (GPU friendly)
 *  - every helper is a no-op when the user prefers reduced motion
 *  - callers always scope tweens in a `gsap.context()` or return value is
 *    killed on unmount, so hot-reload / route changes never leak tweens
 *
 * 四套动效体系分工边界（不要新增第五套）：
 *  - framer-motion：React 组件挂载/退场、列表与面板入场（声明式）
 *  - gsap（本模块）：命令式微交互（shake / 指示条 / 拖拽回弹等）
 *  - sonner：toast 反馈（档位约定见 src/utils/feedback.ts）
 *  - CSS 弹簧 + modal-motion.css：全局规范与模态框进出场
 */
import gsap from 'gsap';

export { gsap };

export const MOTION_EASE = {
  out: 'power3.out',
  expo: 'expo.out',
  soft: 'power2.inOut',
  spring: 'back.out(1.7)',
  snap: 'power4.out',
} as const;

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

export function motionEnabled(): boolean {
  return !prefersReducedMotion();
}

interface StaggerOptions {
  y?: number;
  x?: number;
  scale?: number;
  rotate?: number;
  duration?: number;
  stagger?: number;
  delay?: number;
  ease?: string;
  from?: gsap.TweenVars;
  to?: gsap.TweenVars;
}

/**
 * Stagger-in the elements matched by `selector` inside `root`.
 * Returns the tween (or null when skipped).
 */
export function staggerIn(
  root: Element | null | undefined,
  selector: string,
  options: StaggerOptions = {},
): gsap.core.Tween | null {
  if (!root || !motionEnabled()) return null;
  const targets = Array.from(root.querySelectorAll(selector));
  if (targets.length === 0) return null;
  return gsap.fromTo(
    targets,
    {
      y: options.y ?? 14,
      x: options.x ?? 0,
      opacity: 0,
      scale: options.scale ?? 1,
      rotate: options.rotate ?? 0,
      ...(options.from ?? {}),
    },
    {
      y: 0,
      x: 0,
      opacity: 1,
      scale: 1,
      rotate: 0,
      duration: options.duration ?? 0.42,
      stagger: options.stagger ?? 0.028,
      delay: options.delay ?? 0,
      ease: options.ease ?? MOTION_EASE.out,
      clearProps: 'transform,opacity',
      overwrite: 'auto',
      ...(options.to ?? {}),
    },
  );
}

/** Quick pop for buttons / badges / play icons. */
export function pop(el: Element | null | undefined, scale = 0.86, duration = 0.32): gsap.core.Tween | null {
  if (!el || !motionEnabled()) return null;
  return gsap.fromTo(
    el,
    { scale, opacity: 0.4 },
    { scale: 1, opacity: 1, duration, ease: MOTION_EASE.spring, clearProps: 'transform,opacity', overwrite: 'auto' },
  );
}

/** Elastic nudge used for rejected actions (e.g. accepting without checkbox). */
export function shake(el: Element | null | undefined): gsap.core.Timeline | null {
  if (!el || !motionEnabled()) return null;
  const tl = gsap.timeline();
  tl.to(el, { x: -7, duration: 0.06, ease: 'power2.out' })
    .to(el, { x: 6, duration: 0.07, ease: 'power2.inOut' })
    .to(el, { x: -4, duration: 0.06, ease: 'power2.inOut' })
    .to(el, { x: 0, duration: 0.08, ease: 'power2.out', clearProps: 'x' });
  return tl;
}

/** Fade-slide a single element in from a direction. */
export function slideIn(
  el: Element | null | undefined,
  direction: 'up' | 'down' | 'left' | 'right' = 'up',
  options: { distance?: number; duration?: number; delay?: number; ease?: string } = {},
): gsap.core.Tween | null {
  if (!el || !motionEnabled()) return null;
  const distance = options.distance ?? 18;
  const vars: gsap.TweenVars = { y: 0, x: 0 };
  const from: gsap.TweenVars = { opacity: 0 };
  if (direction === 'up') from.y = distance;
  else if (direction === 'down') from.y = -distance;
  else if (direction === 'left') from.x = distance;
  else from.x = -distance;
  return gsap.fromTo(el, from, {
    ...vars,
    opacity: 1,
    duration: options.duration ?? 0.42,
    delay: options.delay ?? 0,
    ease: options.ease ?? MOTION_EASE.out,
    clearProps: 'transform,opacity',
    overwrite: 'auto',
  });
}

/**
 * Fade an HTMLAudioElement's volume smoothly. Resolves when done.
 * Falls back to instant set when motion is disabled or the element is gone.
 */
export function fadeAudioVolume(
  audio: HTMLAudioElement | null | undefined,
  to: number,
  duration = 0.18,
): Promise<void> {
  return new Promise((resolve) => {
    if (!audio) { resolve(); return; }
    if (!motionEnabled()) {
      try { audio.volume = Math.max(0, Math.min(1, to)); } catch { /* ignore */ }
      resolve();
      return;
    }
    const proxy = { v: audio.volume };
    gsap.to(proxy, {
      v: Math.max(0, Math.min(1, to)),
      duration,
      ease: 'power2.out',
      onUpdate: () => {
        try { audio.volume = proxy.v; } catch { /* element may be detached */ }
      },
      onComplete: () => resolve(),
      onInterrupt: () => resolve(),
    });
  });
}

/** Kill all tweens of an element and clear inline transform props. */
export function resetMotion(el: Element | null | undefined): void {
  if (!el) return;
  gsap.killTweensOf(el);
  gsap.set(el, { clearProps: 'transform,opacity' });
}
