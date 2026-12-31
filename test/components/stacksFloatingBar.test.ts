/**
 * StacksFloatingBar 关闭行为测试（无 jsdom：极简 hook runtime + React element 树遍历）
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => {
  const states: any[] = [];
  let stateIdx = 0;
  const effects: Array<{ fn: () => void | (() => void); deps?: unknown[]; cleanup?: () => void }> = [];
  let effIdx = 0;
  return {
    states, effects,
    useState(init: any) {
      const i = stateIdx++;
      if (!(i in states)) states[i] = init;
      return [states[i], (v: any) => { states[i] = typeof v === 'function' ? v(states[i]) : v; }];
    },
    useEffect(fn: () => void | (() => void), deps?: unknown[]) {
      const i = effIdx++;
      const prev = effects[i];
      if (!prev || !deps || deps.some((d, j) => !Object.is(d, prev.deps?.[j]))) {
        effects[i] = { fn, deps, cleanup: prev?.cleanup };
      }
    },
    beginRender() { stateIdx = 0; effIdx = 0; },
    flushEffects() {
      for (const e of effects) {
        if (!e) continue;
        if (e.cleanup) { e.cleanup(); e.cleanup = undefined; }
        e.cleanup = e.fn();
      }
    },
    reset() { states.length = 0; effects.length = 0; stateIdx = 0; effIdx = 0; },
  };
});

vi.mock('react', () => ({ default: {}, useState: h.useState, useEffect: h.useEffect }));
vi.mock('react-i18next', () => {
  const zh: Record<string, string> = {
    'stacksBar.closeAria': '关闭 Stacks 悬浮条',
    'stacksBar.playing': 'Stacks 播放中',
    'stacksBar.ready': 'Stacks 已就绪',
    'stacksBar.layersCount': '{{count}}/8 层',
    'stacksBar.subHint': '{{bpm}} BPM · 点在线采样的 ▶ 随 Stack 同步试听',
  };
  const t = (key: string, opts?: Record<string, unknown>) => {
    let s = zh[key] ?? key;
    if (opts) for (const [k, v] of Object.entries(opts)) s = s.replace(`{{${k}}}`, String(v));
    return s;
  };
  return { useTranslation: () => ({ t }) };
});
vi.mock('../../src/hooks/useStacksEngine', () => ({ useStacksEngineState: () => ({ playing: false, syncedPreview: null }) }));
vi.mock('../../src/services/stacks/stacksStore', () => ({
  useStacksStore: (sel: (s: any) => any) => sel({ activeProject: { layers: [1, 2], bpm: 120 } }),
}));
vi.mock('../../src/services/stacks/stacksEngine', () => ({
  stacksEngine: { toggle: vi.fn(), stop: vi.fn(), stopSyncedPreview: vi.fn() },
}));
vi.mock('../../src/components/common/LineIcon', () => ({ LineIcon: () => null }));
vi.mock('../../src/utils/uiClassTokens', () => ({ uiClassTokens: () => 'ui' }));
vi.mock('../../src/styles/components/stacks-floating-bar.module.css', () => ({
  default: new Proxy({}, { get: (_t, k) => String(k) }),
}));

import StacksFloatingBar from '../../src/components/stacks/StacksFloatingBar';

function render(visible: boolean): any {
  h.beginRender();
  const el: any = (StacksFloatingBar as any)({ visible, onOpen: vi.fn() });
  h.flushEffects();
  return el;
}

function findButton(node: any, ariaLabel: string): any {
  if (!node) return null;
  if (Array.isArray(node)) {
    for (const c of node) { const found = findButton(c, ariaLabel); if (found) return found; }
    return null;
  }
  if (typeof node !== 'object') return null;
  if (node.props?.['aria-label'] === ariaLabel) return node;
  return findButton(node.props?.children ?? null, ariaLabel);
}

describe('StacksFloatingBar 关闭入口', () => {
  beforeEach(() => h.reset());

  it('显示时提供关闭按钮，点击后隐藏；回到 Stacks 页再离开时重新允许显示', () => {
    const first = render(true);
    expect(first).toBeTruthy();
    const closeBtn = findButton(first, '关闭 Stacks 悬浮条');
    expect(closeBtn).toBeTruthy();
    expect(closeBtn.props.onClick).toBeTypeOf('function');

    closeBtn.props.onClick();
    expect(render(true)).toBeNull();

    // 回到 Stacks 页（visible=false）重置 dismissed，再离开时应重新出现
    expect(render(false)).toBeNull();
    expect(render(true)).toBeTruthy();
  });
});
