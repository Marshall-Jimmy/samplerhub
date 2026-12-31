/**
 * Stacks（灵感叠层）状态存储：当前 Stack、历史撤销/重做、本地多 Stack 库持久化、分享配方导入导出。
 * 仅保存可序列化的采样描述与混音参数；解码后的 AudioBuffer 由 onlineStacksSource / 引擎内存缓存管理。
 */
import { create } from 'zustand';
import { tr } from '../../i18n/uiLang';
import { createJSONStorage, persist } from 'zustand/middleware';
import { toCompactKey, transposeMusicalKey } from '@shared/audio/keyTheory';
import {
  DEFAULT_STACK_BARS,
  MAX_STACK_LAYERS,
  type OnlineSampleItem,
  type StackLayer,
  type StackProject,
} from './stackTypes';
import { inferRoleFromSample, isStackLayerLocked, makeStackLayer } from './stackTheory';
import type { GroupRole } from '../aiMusicAdvisor';

export interface StackSnapshot {
  bpm: number;
  targetKey: string;
  keyTranspose?: number;
  kind?: 'user' | 'automated';
  layers: StackLayer[];
}

export interface AddLayerResult {
  ok: boolean;
  reason?: 'full' | 'duplicate' | 'invalid' | 'incompatible';
}

interface StacksStoreState {
  activeProject: StackProject;
  savedProjects: StackProject[];
  dirty: boolean;
  past: StackSnapshot[];
  future: StackSnapshot[];
  /** 每次结构性替换工程递增，用于引擎强制重置循环相位/缓存 */
  revision: number;

  snapshotForUndo: (kind?: 'user' | 'automated') => void;
  beginBpmAdjust: () => void;
  endBpmAdjust: () => void;
  setSeedLocked: (locked: boolean) => void;
  undo: () => void;
  redo: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;

  applyProject: (project: StackProject) => void;
  replaceGeneratedLayers: (opts: { name: string; prompt: string; bpm: number; targetKey: string; layers: StackLayer[]; seedId?: string }) => void;
  /** 导入步进音序器/鼓垫自编节奏层（带 stepBeats 的 One-shot 层）。mode='new' 新建项目并同步 BPM，'merge' 追加进当前 Stack 剩余空位 */
  importRhythmLayers: (opts: { name: string; bpm: number; layers: StackLayer[]; mode: 'new' | 'merge' }) => { added: number; dropped: number };
  addSampleLayer: (sample: OnlineSampleItem, role?: GroupRole, keepPausedLayers?: boolean) => AddLayerResult;
  removeLayer: (uid: string) => void;
  swapLayerSample: (uid: string, sample: OnlineSampleItem) => void;
  toggleLayerLock: (uid: string) => void;
  setLayerBars: (uid: string, numBars: number) => void;
  replaceUnlockedLayers: (replacements: Array<{ uid: string; sample: OnlineSampleItem }>) => void;
  setLayerVolume: (uid: string, volume: number) => void;
  setLayerPan: (uid: string, pan: number) => void;
  setLayerMuted: (uid: string, muted: boolean) => void;
  toggleMute: (uid: string) => void;
  toggleSolo: (uid: string) => void;
  toggleAutoPitch: (uid: string) => void;
  adjustPitchOffset: (uid: string, delta: number) => void;
  setBpm: (bpm: number) => void;
  resetBpm: () => void;
  setTargetKey: (key: string) => void;
  transposeKey: (delta: number) => void;
  resetKey: () => void;
  setProjectName: (name: string) => void;

  saveCurrent: (name?: string) => string;
  loadSaved: (id: string) => boolean;
  duplicateSaved: (id: string) => string | null;
  renameSaved: (id: string, name: string) => void;
  deleteSaved: (id: string) => void;
  importRecipeJson: (text: string) => { ok: boolean; error?: string; skippedRecordings?: number };
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const nowMs = () => Date.now();

function cloneLayers(layers: StackLayer[]): StackLayer[] {
  return layers.map(l => ({
    ...l,
    stepBeats: Array.isArray(l.stepBeats) ? [...l.stepBeats] : undefined,
    sample: { ...l.sample, extras: l.sample.extras ? { ...l.sample.extras } : undefined },
  }));
}

function snapshotOf(s: { bpm: number; targetKey: string; keyTranspose?: number; layers: StackLayer[] }, kind: 'user' | 'automated' = 'user'): StackSnapshot {
  return { bpm: s.bpm, targetKey: s.targetKey, keyTranspose: (s as StackProject).keyTranspose || 0, kind, layers: cloneLayers(s.layers) };
}

let bpmSessionActive = false;
function withUserPast(past: StackSnapshot[], proj: StackProject, kind: 'user' | 'automated' = 'user'): StackSnapshot[] {
  if (kind === 'automated') return past;
  return [...past.slice(-29), snapshotOf(proj, 'user')];
}

export function createEmptyProject(name = tr('我的第一个 Stack', 'My First Stack')): StackProject {
  const t = nowMs();
  return {
    id: `stack-${t.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    name,
    prompt: '',
    bpm: 120,
    baseBpm: 120,
    targetKey: 'Cmin',
    bars: DEFAULT_STACK_BARS,
    seedLocked: false,
    layers: [],
    createdAt: t,
    updatedAt: t,
  };
}

/** 清洗在线采样描述对象，防止分享 JSON 注入异常结构 */
export function sanitizeSampleDescriptor(raw: unknown): OnlineSampleItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || typeof r.name !== 'string') return null;
  if (!r.id || r.id.length > 200) return null;
  const cleanStr = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : undefined);
  const tags = Array.isArray(r.tags) ? r.tags.filter(t => typeof t === 'string').slice(0, 16).map(t => (t as string).slice(0, 60)) : [];
  const extras: Record<string, string> = {};
  if (r.extras && typeof r.extras === 'object') {
    for (const [k, v] of Object.entries(r.extras as Record<string, unknown>).slice(0, 20)) {
      if (typeof k === 'string' && k.length <= 40 && (typeof v === 'string' || typeof v === 'number')) {
        extras[k.slice(0, 40)] = String(v).slice(0, 500);
      }
    }
  }
  return {
    id: r.id.slice(0, 200),
    name: r.name.slice(0, 240),
    tags,
    duration: Number.isFinite(Number(r.duration)) ? clamp(Number(r.duration), 0, 3600) : 0,
    previewUrl: cleanStr(r.previewUrl, 1000) || '',
    downloadUrl: cleanStr(r.downloadUrl, 1000),
    source: cleanStr(r.source, 40) || 'lotsofsounds',
    license: cleanStr(r.license, 200),
    description: cleanStr(r.description, 400),
    extras,
  };
}

const VALID_ROLES: GroupRole[] = ['kick', 'snare', 'perc', 'hat', 'bass', 'melody', 'vocal', 'fx', 'pad'];

export function parseStackRecipeJson(text: string): { project: StackProject; skippedRecordings: number } | null {
  try {
    const raw = JSON.parse(text);
    if (!raw || typeof raw !== 'object') return null;
    if (raw.format !== 'samplerhub-stack') return null;
    const p = raw.project;
    if (!p || typeof p !== 'object') return null;
    const bpm = clamp(Number(p.bpm) || 120, 40, 240);
    const targetKey = toCompactKey(String(p.targetKey || 'Cmin')) || 'Cmin';
    const layers: StackLayer[] = [];
    let skippedRecordings = 0;
    const rawLayers = Array.isArray(p.layers) ? p.layers.slice(0, MAX_STACK_LAYERS) : [];
    for (const rl of rawLayers) {
      const sample = sanitizeSampleDescriptor(rl?.sample);
      if (!sample) continue;
      if (sample.source === 'recording') {
        // 录音文件仅存于创建者本机，跨设备分享时不伪造本地录音
        skippedRecordings++;
        continue;
      }
      const role: GroupRole = VALID_ROLES.includes(rl.role) ? rl.role : inferRoleFromSample(sample);
      const base = makeStackLayer(sample, role);
      layers.push({
        ...base,
        slotLabel: typeof rl.slotLabel === 'string' ? rl.slotLabel.slice(0, 40) : base.slotLabel,
        volume: clamp(Number(rl.volume ?? 0.85), 0, 1.5),
        pan: clamp(Number(rl.pan ?? 0), -1, 1),
        muted: Boolean(rl.muted),
        solo: Boolean(rl.solo),
        autoPitch: typeof rl.autoPitch === 'boolean' ? rl.autoPitch : base.autoPitch,
        pitchOffset: clamp(Math.round(Number(rl.pitchOffset) || 0), -12, 12),
        stepBeats: Array.isArray(rl.stepBeats)
          ? rl.stepBeats.map((n: unknown) => Number(n)).filter((n: number) => Number.isFinite(n) && n >= 0 && n < 4).slice(0, 64)
          : undefined,
      });
    }
    const t = nowMs();
    return {
      skippedRecordings,
      project: {
        id: createEmptyProject().id,
        name: String(p.name || tr('分享的 Stack', 'Shared Stack')).slice(0, 60),
        prompt: String(p.prompt || '').slice(0, 300),
        bpm,
        baseBpm: clamp(Number(p.baseBpm) || bpm, 40, 240),
        targetKey,
        baseTargetKey: targetKey,
        keyTranspose: 0,
        bars: clamp(Math.round(Number(p.bars) || DEFAULT_STACK_BARS), 1, 16),
        layers,
        createdAt: t,
        updatedAt: t,
      },
    };
  } catch {
    return null;
  }
}

export function serializeStackRecipeJson(project: StackProject): string {
  const cleanLayers = project.layers.map(l => ({
    role: l.role,
    slotLabel: l.slotLabel,
    volume: l.volume,
    pan: l.pan,
    muted: l.muted,
    solo: l.solo,
    autoPitch: l.autoPitch,
    pitchOffset: l.pitchOffset,
    stepBeats: Array.isArray(l.stepBeats) ? l.stepBeats : undefined,
    sample: sanitizeSampleDescriptor(l.sample),
  }));
  return JSON.stringify({
    format: 'samplerhub-stack',
    version: 1,
    exportedAt: new Date().toISOString(),
    project: {
      name: project.name,
      prompt: project.prompt,
      bpm: project.bpm,
      baseBpm: project.baseBpm,
      targetKey: project.targetKey,
      bars: project.bars,
      baseTargetKey: project.baseTargetKey || project.targetKey,
      layers: cleanLayers,
    },
  }, null, 2);
}

export const useStacksStore = create<StacksStoreState>()(
  persist(
    (set, get) => ({
      activeProject: createEmptyProject(),
      savedProjects: [],
      dirty: false,
      past: [],
      future: [],
      revision: 0,

      snapshotForUndo: (kind: 'user' | 'automated' = 'user') => {
        const st = get();
        set({ past: withUserPast(st.past, st.activeProject, kind), future: kind === 'user' ? [] : st.future });
      },

      beginBpmAdjust: () => {
        if (bpmSessionActive) return;
        bpmSessionActive = true;
        const st = get();
        set({ past: withUserPast(st.past, st.activeProject, 'user'), future: [] });
      },

      endBpmAdjust: () => {
        bpmSessionActive = false;
      },

      setSeedLocked: (locked: boolean) => {
        set(s => ({ activeProject: { ...s.activeProject, seedLocked: locked }, dirty: true }));
      },

      undo: () => {
        const st = get();
        if (!st.past.length) return;
        // 官方 rewind：Undo 只回退到最近一个用户主动操作的快照（跳过其间的自动状态）
        let idx = st.past.length - 1;
        while (idx > 0 && st.past[idx].kind === 'automated') idx--;
        const prev = st.past[idx];
        const current = snapshotOf(st.activeProject);
        set({
          past: st.past.slice(0, idx),
          future: [current, ...st.future].slice(0, 30),
          activeProject: {
            ...st.activeProject,
            bpm: prev.bpm,
            targetKey: prev.targetKey,
            keyTranspose: prev.keyTranspose || 0,
            layers: cloneLayers(prev.layers),
            updatedAt: nowMs(),
          },
          dirty: true,
        });
      },

      redo: () => {
        const st = get();
        if (!st.future.length) return;
        const next = st.future[0];
        const current = snapshotOf(st.activeProject);
        set({
          past: [...st.past.slice(-29), current],
          future: st.future.slice(1),
          activeProject: {
            ...st.activeProject,
            bpm: next.bpm,
            targetKey: next.targetKey,
            keyTranspose: next.keyTranspose || 0,
            layers: cloneLayers(next.layers),
            updatedAt: nowMs(),
          },
          dirty: true,
        });
      },

      canUndo: () => get().past.length > 0,
      canRedo: () => get().future.length > 0,

      applyProject: (project) => {
        set(st => ({
          activeProject: { ...project, baseTargetKey: project.baseTargetKey || project.targetKey, keyTranspose: project.keyTranspose || 0, layers: cloneLayers(project.layers), updatedAt: nowMs() },
          past: [],
          future: [],
          dirty: false,
          revision: st.revision + 1,
        }));
      },

      replaceGeneratedLayers: ({ name, prompt, bpm, targetKey, layers, seedId }) => {
        set(st => {
          const cleanBpm = Math.round(clamp(bpm, 40, 300));
          return {
            past: withUserPast(st.past, st.activeProject),
            future: [],
            dirty: true,
            activeProject: {
              ...st.activeProject,
              name: name.slice(0, 60) || st.activeProject.name,
              prompt: prompt.slice(0, 300),
              bpm: cleanBpm,
              baseBpm: cleanBpm,
              targetKey: toCompactKey(targetKey) || targetKey || 'Cmin',
              baseTargetKey: toCompactKey(targetKey) || targetKey || 'Cmin',
              keyTranspose: 0,
              seedId: seedId || undefined,
              seedLocked: Boolean(seedId),
              layers: cloneLayers(layers).slice(0, MAX_STACK_LAYERS),
              updatedAt: nowMs(),
            },
          };
        });
      },

      importRhythmLayers: ({ name, bpm, layers, mode }) => {
        const cleanLayers: StackLayer[] = [];
        for (const rawLayer of layers || []) {
          if (!rawLayer || !rawLayer.sample || !Array.isArray(rawLayer.stepBeats)) continue;
          const beats = Array.from(new Set(
            rawLayer.stepBeats
              .map((n) => Number(n))
              .filter((n) => Number.isFinite(n) && n >= 0 && n < 4)
              .map((n) => Number(n.toFixed(5))),
          )).sort((a, b) => a - b).slice(0, 64);
          if (!beats.length) continue;
          cleanLayers.push({
            ...rawLayer,
            stepBeats: beats,
            autoPitch: false,
            pitchOffset: rawLayer.pitchOffset || 0,
          });
          if (cleanLayers.length >= MAX_STACK_LAYERS) break;
        }
        if (!cleanLayers.length) return { added: 0, dropped: (layers || []).length };
        const cleanBpm = Math.round(clamp(bpm || 120, 40, 300));

        if (mode === 'new') {
          set(st => {
            const targetKey = st.activeProject.targetKey || 'Cmin';
            const proj: StackProject = {
              ...createEmptyProject(name.slice(0, 60) || tr('自编节奏 Stack', 'Custom Rhythm Stack')),
              bpm: cleanBpm,
              baseBpm: cleanBpm,
              targetKey,
              baseTargetKey: targetKey,
              layers: cloneLayers(cleanLayers),
            };
            return {
              activeProject: proj,
              past: withUserPast(st.past, st.activeProject),
              future: [],
              dirty: true,
              revision: st.revision + 1,
            };
          });
          return { added: cleanLayers.length, dropped: Math.max(0, (layers || []).length - cleanLayers.length) };
        }

        const st = get();
        const remaining = Math.max(0, MAX_STACK_LAYERS - st.activeProject.layers.length);
        const toAdd = cleanLayers.slice(0, remaining);
        if (toAdd.length === 0) return { added: 0, dropped: (layers || []).length };
        set(s => ({
          past: withUserPast(s.past, s.activeProject),
          future: [],
          dirty: true,
          revision: s.revision + 1,
          activeProject: {
            ...s.activeProject,
            layers: [...cloneLayers(s.activeProject.layers), ...cloneLayers(toAdd)],
            updatedAt: nowMs(),
          },
        }));
        return { added: toAdd.length, dropped: Math.max(0, (layers || []).length - toAdd.length) };
      },

      addSampleLayer: (sample, role, keepPausedLayers = true) => {
        const st = get();
        void keepPausedLayers;
        if (!sample || !sample.id) return { ok: false, reason: 'invalid' };
        if (st.activeProject.layers.some(l => l.sample.source === sample.source && l.sample.id === sample.id)) {
          return { ok: false, reason: 'duplicate' };
        }
        if (st.activeProject.layers.length >= MAX_STACK_LAYERS) return { ok: false, reason: 'full' };
        const layer = makeStackLayer(sample, role);
        set(s => ({
          past: [...s.past.slice(-29), snapshotOf(s.activeProject)],
          future: [],
          dirty: true,
          activeProject: {
            ...s.activeProject,
            layers: [...s.activeProject.layers, layer],
            updatedAt: nowMs(),
          },
        }));
        return { ok: true };
      },

      removeLayer: (uid) => {
        set(s => {
          const target = s.activeProject.layers.find(l => l.uid === uid);
          if (!target || isStackLayerLocked(s.activeProject, target)) return s;
          const clearsSeed = Boolean(s.activeProject.seedId && target.sample.id === s.activeProject.seedId);
          return {
            past: withUserPast(s.past, s.activeProject),
            future: [],
            dirty: true,
            activeProject: {
              ...s.activeProject,
              seedId: clearsSeed ? undefined : s.activeProject.seedId,
              layers: s.activeProject.layers.filter(l => l.uid !== uid),
              updatedAt: nowMs(),
            },
          };
        });
      },

      swapLayerSample: (uid, sample) => {
        set(s => {
          const target = s.activeProject.layers.find(l => l.uid === uid);
          if (!target || isStackLayerLocked(s.activeProject, target)) return s;
          const clearsSeed = Boolean(s.activeProject.seedId && target.sample.id === s.activeProject.seedId);
          const layers = s.activeProject.layers.map(l => l.uid === uid
            ? { ...l, sample, pitchOffset: 0, numBars: makeStackLayer(sample, l.role).numBars }
            : l);
          return {
            past: withUserPast(s.past, s.activeProject),
            future: [],
            dirty: true,
            activeProject: { ...s.activeProject, seedId: clearsSeed ? undefined : s.activeProject.seedId, layers, updatedAt: nowMs() },
          };
        });
      },

      toggleLayerLock: (uid) => {
        set(s => {
          const target = s.activeProject.layers.find(l => l.uid === uid);
          if (!target) return s;
          const isSeed = Boolean(s.activeProject.seedId && target.sample.id === s.activeProject.seedId);
          const currentlyLocked = isStackLayerLocked(s.activeProject, target);
          const nextLocked = !currentlyLocked;
          return {
            past: withUserPast(s.past, s.activeProject),
            future: [],
            dirty: true,
            activeProject: {
              ...s.activeProject,
              seedLocked: isSeed && !nextLocked ? false : s.activeProject.seedLocked,
              layers: s.activeProject.layers.map(l => (l.uid === uid ? { ...l, locked: nextLocked } : l)),
              updatedAt: nowMs(),
            },
          };
        });
      },

      setLayerBars: (uid, numBars) => {
        const validBars = [1, 2, 4, 8];
        const snapped = validBars.reduce((best, cur) => (Math.abs(cur - numBars) < Math.abs(best - numBars) ? cur : best), 4);
        set(s => {
          if (!s.activeProject.layers.some(l => l.uid === uid)) return s;
          return {
            past: withUserPast(s.past, s.activeProject),
            future: [],
            dirty: true,
            activeProject: {
              ...s.activeProject,
              layers: s.activeProject.layers.map(l => (l.uid === uid ? { ...l, numBars: snapped } : l)),
              updatedAt: nowMs(),
            },
          };
        });
      },

      replaceUnlockedLayers: (replacements) => {
        if (!replacements.length) return;
        const map = new Map(replacements.map(r => [r.uid, r.sample]));
        set(s => {
          let changed = false;
          let clearsSeed = false;
          const layers = s.activeProject.layers.map(l => {
            const nextSample = map.get(l.uid);
            if (!nextSample || isStackLayerLocked(s.activeProject, l)) return l;
            if (s.activeProject.seedId && l.sample.id === s.activeProject.seedId) clearsSeed = true;
            changed = true;
            return { ...l, sample: nextSample, pitchOffset: 0, numBars: makeStackLayer(nextSample, l.role).numBars };
          });
          if (!changed) return s;
          return {
            past: withUserPast(s.past, s.activeProject),
            future: [],
            dirty: true,
            activeProject: {
              ...s.activeProject,
              seedId: clearsSeed ? undefined : s.activeProject.seedId,
              layers,
              updatedAt: nowMs(),
            },
          };
        });
      },

      setLayerVolume: (uid, volume) => {
        const v = clamp(volume, 0, 1.5);
        set(s => ({
          dirty: true,
          activeProject: {
            ...s.activeProject,
            layers: s.activeProject.layers.map(l => (l.uid === uid ? { ...l, volume: v, ...(v === 0 ? { muted: true } : {}) } : l)),
            updatedAt: nowMs(),
          },
        }));
      },

      setLayerPan: (uid, pan) => {
        const p = clamp(pan, -1, 1);
        set(s => ({
          dirty: true,
          activeProject: {
            ...s.activeProject,
            layers: s.activeProject.layers.map(l => (l.uid === uid ? { ...l, pan: p } : l)),
            updatedAt: nowMs(),
          },
        }));
      },

      setLayerMuted: (uid, muted) => {
        set(s => {
          if (muted && s.activeProject.layers.some(l => l.solo)) return s; // 官方：Solo 激活时禁止 Mute
          if (!s.activeProject.layers.some(l => l.uid === uid)) return s;
          return {
            past: withUserPast(s.past, s.activeProject),
            future: [],
            dirty: true,
            activeProject: {
              ...s.activeProject,
              layers: s.activeProject.layers.map(l => (l.uid === uid
                ? { ...l, muted, ...( !muted && l.volume === 0 ? { volume: 0.5 } : {} ) }
                : l)),
              updatedAt: nowMs(),
            },
          };
        });
      },

      toggleMute: (uid) => get().setLayerMuted(uid, !get().activeProject.layers.find(l => l.uid === uid)?.muted),

      toggleSolo: (uid) => {
        set(s => {
          const target = s.activeProject.layers.find(l => l.uid === uid);
          if (!target) return s;
          const nextSolo = !target.solo;
          return {
            past: withUserPast(s.past, s.activeProject),
            future: [],
            dirty: true,
            // 官方排他 Solo：同时只 Solo 一层（r === e && t）
            activeProject: {
              ...s.activeProject,
              layers: s.activeProject.layers.map(l => ({ ...l, solo: l.uid === uid ? nextSolo : false })),
              updatedAt: nowMs(),
            },
          };
        });
      },

      toggleAutoPitch: (uid) => {
        set(s => {
          if (!s.activeProject.layers.some(l => l.uid === uid)) return s;
          return {
            past: [...s.past.slice(-29), snapshotOf(s.activeProject)],
            future: [],
            dirty: true,
            activeProject: {
              ...s.activeProject,
              layers: s.activeProject.layers.map(l => (l.uid === uid ? { ...l, autoPitch: !l.autoPitch } : l)),
              updatedAt: nowMs(),
            },
          };
        });
      },

      adjustPitchOffset: (uid, delta) => {
        set(s => {
          if (!s.activeProject.layers.some(l => l.uid === uid)) return s;
          return {
            past: [...s.past.slice(-29), snapshotOf(s.activeProject)],
            future: [],
            dirty: true,
            activeProject: {
              ...s.activeProject,
              layers: s.activeProject.layers.map(l => (l.uid === uid
                ? { ...l, pitchOffset: clamp(Math.round(l.pitchOffset + delta), -12, 12) }
                : l)),
              updatedAt: nowMs(),
            },
          };
        });
      },

      setBpm: (bpm) => {
        const clean = Math.round(clamp(bpm, 40, 300) * 10) / 10;
        set(s => ({
          past: bpmSessionActive ? s.past : withUserPast(s.past, s.activeProject),
          future: bpmSessionActive ? s.future : [],
          dirty: true,
          activeProject: { ...s.activeProject, bpm: clean, updatedAt: nowMs() },
        }));
      },

      resetBpm: () => {
        get().setBpm(get().activeProject.baseBpm);
      },

      setTargetKey: (key) => {
        const k = toCompactKey(key) || key;
        if (!k) return;
        set(s => ({
          past: [...s.past.slice(-29), snapshotOf(s.activeProject)],
          future: [],
          dirty: true,
          activeProject: { ...s.activeProject, targetKey: k, updatedAt: nowMs() },
        }));
      },

      transposeKey: (delta) => {
        set(s => {
          const p = s.activeProject;
          const baseKey = p.baseTargetKey || p.targetKey;
          const nextT = clamp(Math.round((p.keyTranspose || 0) + delta), -24, 24);
          const nextKey = transposeMusicalKey(baseKey, nextT) || p.targetKey;
          return {
            past: [...s.past.slice(-29), snapshotOf(s.activeProject)],
            future: [],
            dirty: true,
            activeProject: { ...p, baseTargetKey: baseKey, targetKey: nextKey, keyTranspose: nextT, updatedAt: nowMs() },
          };
        });
      },

      resetKey: () => {
        set(s => {
          const p = s.activeProject;
          const baseKey = p.baseTargetKey || p.targetKey;
          return {
            past: [...s.past.slice(-29), snapshotOf(s.activeProject)],
            future: [],
            dirty: true,
            activeProject: { ...p, targetKey: baseKey, keyTranspose: 0, updatedAt: nowMs() },
          };
        });
      },

      setProjectName: (name) => {
        set(s => ({
          dirty: true,
          activeProject: { ...s.activeProject, name: name.trim().slice(0, 60) || s.activeProject.name },
        }));
      },

      saveCurrent: (name) => {
        const st = get();
        const proj: StackProject = {
          ...st.activeProject,
          name: (name || st.activeProject.name).trim().slice(0, 60) || st.activeProject.name,
          layers: cloneLayers(st.activeProject.layers),
          updatedAt: nowMs(),
        };
        const existing = st.savedProjects.filter(p => p.id !== proj.id);
        set(() => ({
          activeProject: { ...proj, name: proj.name },
          savedProjects: [proj, ...existing].slice(0, 60),
          dirty: false,
        }));
        return proj.id;
      },

      loadSaved: (id) => {
        const found = get().savedProjects.find(p => p.id === id);
        if (!found) return false;
        get().applyProject(found);
        return true;
      },

      duplicateSaved: (id) => {
        const src = get().savedProjects.find(p => p.id === id);
        if (!src) return null;
        const copy: StackProject = {
          ...src,
          id: createEmptyProject().id,
          name: `${src.name} ${tr('副本', 'copy')}`.slice(0, 60),
          layers: cloneLayers(src.layers),
          createdAt: nowMs(),
          updatedAt: nowMs(),
        };
        set(s => ({ savedProjects: [copy, ...s.savedProjects].slice(0, 60) }));
        get().applyProject(copy);
        return copy.id;
      },

      renameSaved: (id, name) => {
        const clean = name.trim().slice(0, 60);
        if (!clean) return;
        set(s => ({
          savedProjects: s.savedProjects.map(p => (p.id === id ? { ...p, name: clean, updatedAt: nowMs() } : p)),
          activeProject: s.activeProject.id === id ? { ...s.activeProject, name: clean } : s.activeProject,
        }));
      },

      deleteSaved: (id) => {
        set(s => {
          const remaining = s.savedProjects.filter(p => p.id !== id);
          const active = s.activeProject.id === id
            ? { ...s.activeProject, id: createEmptyProject().id, updatedAt: nowMs() }
            : s.activeProject;
          return {
            savedProjects: remaining,
            activeProject: active,
            dirty: s.activeProject.id === id ? true : s.dirty,
          };
        });
      },

      importRecipeJson: (text) => {
        const parsed = parseStackRecipeJson(text);
        if (!parsed) return { ok: false, error: tr('不是有效的 Stacks 分享文件（缺少 samplerhub-stack 标识）', 'Not a valid Stacks share file (missing samplerhub-stack marker)') };
        get().applyProject(parsed.project);
        set({ dirty: true });
        return { ok: true, skippedRecordings: parsed.skippedRecordings };
      },
    }),
    {
      name: 'samplerhub-stacks-v1',
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: state => ({
        activeProject: state.activeProject,
        savedProjects: state.savedProjects,
      }) as unknown as StacksStoreState,
    },
  ),
);
