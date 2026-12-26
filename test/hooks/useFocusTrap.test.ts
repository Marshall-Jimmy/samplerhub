/**
 * useFocusTrap 单测：不引入 jsdom / @testing-library，
 * 用极简 React hook runtime + DOM shim 直接驱动 hook 的 useEffect / useRef。
 * 真实 Electron 里的 Tab 循环与 Esc 回焦另由 test/e2e/e2e.spec.ts 覆盖。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const runtime = vi.hoisted(() => {
  type Effect = { fn: () => void | (() => void); deps?: unknown[]; cleanup?: () => void };
  const refs: Array<{ current: any }> = [];
  const effects: Effect[] = [];
  let refIdx = 0;
  let effIdx = 0;
  const rafQueue: Array<() => void> = [];

  const useRef = (init: any) => {
    const i = refIdx++;
    if (!refs[i]) refs[i] = { current: init };
    return refs[i];
  };
  const useEffect = (fn: () => void | (() => void), deps?: unknown[]) => {
    const i = effIdx++;
    const prev = effects[i];
    const changed = !prev || !deps || deps.some((d, j) => !Object.is(d, prev.deps?.[j]));
    if (changed) effects[i] = { fn, deps, cleanup: prev?.cleanup };
  };

  return {
    refs,
    effects,
    rafQueue,
    useRef,
    useEffect,
    reset() {
      refs.length = 0;
      effects.length = 0;
      refIdx = 0;
      effIdx = 0;
      rafQueue.length = 0;
    },
    beginRender() {
      refIdx = 0;
      effIdx = 0;
    },
    flushRaf() {
      while (rafQueue.length) rafQueue.shift()?.();
    },
    runEffects() {
      for (const e of effects) {
        if (!e) continue;
        if (e.cleanup) { e.cleanup(); e.cleanup = undefined; }
        e.cleanup = e.fn();
      }
    },
    unmount() {
      for (const e of effects) e?.cleanup?.();
      effects.length = 0;
    },
  };
});

vi.mock('react', () => ({ useRef: runtime.useRef, useEffect: runtime.useEffect }));
vi.stubGlobal('requestAnimationFrame', (cb: () => void) => {
  runtime.rafQueue.push(cb);
  return runtime.rafQueue.length;
});
vi.stubGlobal('cancelAnimationFrame', () => {});

import { useFocusTrap, type UseFocusTrapOptions } from '../../src/hooks/useFocusTrap';

type FakeEl = {
  tag: string;
  attrs: Record<string, string>;
  parent: FakeEl | null;
  children: FakeEl[];
  isConnected: boolean;
  focused: boolean;
  focus(): void;
  matches(sel: string): boolean;
  hasAttribute(name: string): boolean;
  getAttribute(name: string): string | null;
  closest(sel: string): FakeEl | null;
  contains(node: unknown): boolean;
  querySelectorAll(sel: string): FakeEl[];
};

const BUTTON_SELECTOR = 'button:not([disabled])';
const INPUT_SELECTOR = 'input:not([disabled]):not([type="hidden"])';

function makeEl(tag: string, attrs: Record<string, string> = {}, parent: FakeEl | null = null): FakeEl {
  const el: FakeEl = {
    tag, attrs, parent, children: [], isConnected: true, focused: false,
    focus() {
      (globalThis as any).document.activeElement = el;
      for (const e of allCreated) e.focused = e === el;
    },
    matches(sel: string) {
      return sel.split(',').some(part => {
        const s = part.trim();
        if (s === BUTTON_SELECTOR) return tag === 'button' && attrs.disabled === undefined;
        if (s === INPUT_SELECTOR) return tag === 'input' && attrs.disabled === undefined && attrs.type !== 'hidden';
        const ti = s.match(/^\[tabindex\]:not\(\[tabindex="-1"\]\)$/);
        if (ti) return attrs.tabindex !== undefined && attrs.tabindex !== '-1';
        const ae = s.match(/^\[contenteditable="true"\]$/);
        if (ae) return attrs.contenteditable === 'true';
        const ah = s.match(/^a\[href\]$/);
        if (ah) return tag === 'a' && attrs.href !== undefined;
        return false;
      });
    },
    hasAttribute(name: string) { return Object.prototype.hasOwnProperty.call(attrs, name); },
    getAttribute(name: string) { return attrs[name] ?? null; },
    closest(sel: string) {
      let cur: FakeEl | null = this;
      while (cur) {
        if (sel.split(',').some(part => {
          const m = part.trim().match(/^\[([a-z-]+)(?:="([^"]*)")?\]$/);
          return !!m && cur!.attrs[m[1]] !== undefined && (m[2] === undefined || cur!.attrs[m[1]] === m[2]);
        })) return cur;
        cur = cur.parent;
      }
      return null;
    },
    contains(node: unknown) {
      let cur: FakeEl | null = node as FakeEl;
      while (cur) { if (cur === this) return true; cur = cur.parent; }
      return false;
    },
    querySelectorAll(sel: string) {
      const out: FakeEl[] = [];
      const walk = (n: FakeEl) => {
        for (const c of n.children) {
          if (sel.split(',').some(s => c.matches(s.trim()))) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
  };
  if (parent) parent.children.push(el);
  allCreated.push(el);
  return el;
}

let allCreated: FakeEl[] = [];
const listeners = new Map<string, Set<(e: any) => void>>();

function dispatchKey(key: string, shiftKey = false) {
  const e = { key, shiftKey, defaultPrevented: false, preventDefault() { e.defaultPrevented = true; } };
  for (const fn of Array.from(listeners.get('keydown') || [])) fn(e);
  return e;
}

function renderTrap(opts: UseFocusTrapOptions) {
  runtime.beginRender();
  useFocusTrap(opts);
  runtime.runEffects();
  runtime.flushRaf();
}

beforeEach(() => {
  runtime.reset();
  allCreated = [];
  listeners.clear();
  const body = makeEl('body');
  (globalThis as any).document = {
    activeElement: body,
    body,
    addEventListener(type: string, fn: (e: any) => void) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: (e: any) => void) { listeners.get(type)?.delete(fn); },
    getComputedStyle() { return { display: 'block', visibility: 'visible' }; },
  };
  (globalThis as any).window = { getComputedStyle: (globalThis as any).document.getComputedStyle };
});

function buildModal() {
  const trigger = makeEl('button', {}, (globalThis as any).document.body);
  const card = makeEl('div', { tabindex: '-1', role: 'dialog' }, (globalThis as any).document.body);
  const first = makeEl('button', {}, card);
  const middle = makeEl('input', {}, card);
  const last = makeEl('button', {}, card);
  const disabled = makeEl('button', { disabled: '' }, card);
  const hidden = makeEl('button', { 'aria-hidden': 'true' }, card);
  return { trigger, card, first, middle, last, disabled, hidden };
}

describe('useFocusTrap', () => {
  it('打开时把焦点移到 initialFocusRef 或容器内首个可聚焦元素', () => {
    const m = buildModal();
    m.trigger.focus();
    renderTrap({ active: true, containerRef: { current: m.card } });
    expect((globalThis as any).document.activeElement).toBe(m.first);

    runtime.reset();
    listeners.clear();
    const m2 = buildModal();
    m2.trigger.focus();
    renderTrap({ active: true, containerRef: { current: m2.card }, initialFocusRef: { current: m2.middle } });
    expect((globalThis as any).document.activeElement).toBe(m2.middle);
    runtime.unmount();
  });

  it('Tab / Shift+Tab 在可见可聚焦元素间首尾循环，跳过 disabled 与 aria-hidden', () => {
    const m = buildModal();
    renderTrap({ active: true, containerRef: { current: m.card } });
    m.last.focus();
    const tab = dispatchKey('Tab');
    expect(tab.defaultPrevented).toBe(true);
    expect((globalThis as any).document.activeElement).toBe(m.first);

    const shiftTab = dispatchKey('Tab', true);
    expect(shiftTab.defaultPrevented).toBe(true);
    expect((globalThis as any).document.activeElement).toBe(m.last);
    expect(listeners.get('keydown')?.size).toBe(1);
    runtime.unmount();
  });

  it('active 变为 false（与 180ms 退场结束对齐）时回焦到触发元素并移除监听', () => {
    const m = buildModal();
    m.trigger.focus();
    renderTrap({ active: true, containerRef: { current: m.card } });
    expect((globalThis as any).document.activeElement).toBe(m.first);

    renderTrap({ active: false, containerRef: { current: m.card } });
    expect((globalThis as any).document.activeElement).toBe(m.trigger);
    expect(listeners.get('keydown')?.size).toBe(0);
  });

  it('组件直接卸载（无 useModalPresence）时仍回焦到触发元素', () => {
    const m = buildModal();
    m.trigger.focus();
    renderTrap({ active: true, containerRef: { current: m.card } });
    runtime.unmount();
    expect((globalThis as any).document.activeElement).toBe(m.trigger);
  });

  it('嵌套弹窗：焦点在其他容器内时不抢焦点', () => {
    const outer = buildModal();
    const inner = buildModal();
    renderTrap({ active: true, containerRef: { current: outer.card }, initialFocusRef: { current: outer.first } });
    renderTrap({ active: true, containerRef: { current: inner.card }, initialFocusRef: { current: inner.first } });
    inner.last.focus();

    const e = dispatchKey('Tab');
    // 外层 trap 不应介入，仅内层处理 Tab 循环
    expect((globalThis as any).document.activeElement).toBe(inner.first);
    expect(e.defaultPrevented).toBe(true);
    runtime.unmount();
  });
});
