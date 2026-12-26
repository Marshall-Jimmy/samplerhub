import { beforeEach, describe, expect, it } from 'vitest';

const mem = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
  setItem: (k: string, v: string) => { mem.set(k, String(v)); },
  removeItem: (k: string) => { mem.delete(k); },
  clear: () => { mem.clear(); },
  key: (i: number) => Array.from(mem.keys())[i] ?? null,
  get length() { return mem.size; },
} as Storage;

import { useStacksStore, createEmptyProject } from '../../src/services/stacks/stacksStore';

describe('stacksStore BPM 调整会话边界（P2 关键状态守护）', () => {
  beforeEach(() => {
    mem.clear();
    useStacksStore.getState().endBpmAdjust(); // 重置模块级会话标志
    useStacksStore.setState({
      activeProject: createEmptyProject('test'),
      savedProjects: [],
      past: [],
      future: [],
      dirty: false,
      revision: 0,
    });
  });

  it('一次拖动会话只产生一个用户 undo 快照，endBpmAdjust 后新会话才再次入栈', () => {
    const st = useStacksStore.getState();
    st.beginBpmAdjust();
    st.beginBpmAdjust(); // 同会话内重复调用不重复入栈
    st.beginBpmAdjust();
    expect(useStacksStore.getState().past).toHaveLength(1);

    useStacksStore.setState(s => ({ activeProject: { ...s.activeProject, bpm: 128 } }));
    st.endBpmAdjust();
    st.beginBpmAdjust(); // 新会话
    expect(useStacksStore.getState().past).toHaveLength(2);

    useStacksStore.getState().undo();
    expect(useStacksStore.getState().activeProject.bpm).toBe(128);
    useStacksStore.getState().undo();
    expect(useStacksStore.getState().activeProject.bpm).toBe(120);
  });

  it('applyProject 清空历史并递增 revision 以触发引擎相位重置', () => {
    const st = useStacksStore.getState();
    st.beginBpmAdjust();
    expect(useStacksStore.getState().past.length).toBe(1);
    const next = createEmptyProject('loaded');
    st.applyProject(next);
    const state = useStacksStore.getState();
    expect(state.activeProject.name).toBe('loaded');
    expect(state.past).toHaveLength(0);
    expect(state.future).toHaveLength(0);
    expect(state.dirty).toBe(false);
    expect(state.revision).toBe(1);
  });
});
