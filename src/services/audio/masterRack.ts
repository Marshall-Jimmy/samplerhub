/**
 * 全局共享音频母线与效果机架
 *
 * 所有 Web Audio 声音（内置 MIDI 合成引擎、模组通过 getContext 创建的合成器与音源）共用同一个
 * AudioContext 与同一条串联母线效果机架：
 *   各声源 -> rackInput -> [模组效果器 1 -> ... -> 模组效果器 N] -> 母线限幅压缩 -> destination
 * （注：采样列表的 WAV/MP3 走 Howler html5:true 流式播放以节省内存；若模组调用 audio.insertEffect，
 *   作用于全部 Web Audio 声音；getContext 返回共享 AudioContext 的安全代理。）
 */
import { Howler } from 'howler';

interface RackEntry {
  id: string;
  node: AudioNode;
}

let fallbackCtx: AudioContext | null = null;
let rackInput: GainNode | null = null;
let limiter: DynamicsCompressorNode | null = null;
let masterAnalyser: AnalyserNode | null = null;
let analyserZeroGain: GainNode | null = null;
let howlerRouted = false;
let routedHowlerGain: GainNode | null = null;

/** 获取母线限幅器之后的输出分析器（含全部增益/包络，排除 LFO 控制信号，可供电平表与声学测试） */
export function getMasterBusAnalyser(): AnalyserNode {
  ensureRack();
  return masterAnalyser!;
}
const effects = new Map<string, RackEntry>();
const effectByNode = new WeakMap<AudioNode, string>();

/** 获取全应用共享的 AudioContext（优先使用 Howler 的上下文） */
export function getSharedAudioContext(): AudioContext {
  const hw = (Howler as any)?.ctx as AudioContext | undefined;
  if (hw && hw.state !== 'closed') return hw;
  if (!fallbackCtx || fallbackCtx.state === 'closed') {
    const Ctor = window.AudioContext || (window as any).webkitAudioContext;
    fallbackCtx = new Ctor({ latencyHint: 'interactive' });
  }
  return fallbackCtx;
}

export function resumeSharedAudio(): void {
  try {
    const ctx = getSharedAudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
  } catch {
    // ignore
  }
}

function buildRack(ctx: AudioContext): void {
  rackInput = ctx.createGain();
  rackInput.gain.value = 1;
  limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -5;
  limiter.knee.value = 5;
  limiter.ratio.value = 12;
  limiter.attack.value = 0.0025;
  limiter.release.value = 0.14;
  limiter.connect(ctx.destination);
  masterAnalyser = ctx.createAnalyser();
  masterAnalyser.fftSize = 2048;
  masterAnalyser.smoothingTimeConstant = 0;
  limiter.connect(masterAnalyser);
  // 经 gain=0 节点拉流保证分析器始终被渲染管线驱动，且不向扬声器注入任何额外声音
  analyserZeroGain = ctx.createGain();
  analyserZeroGain.gain.value = 0;
  masterAnalyser.connect(analyserZeroGain);
  analyserZeroGain.connect(ctx.destination);
  rebuildChain();

  // 将 Howler 主输出也汇入机架，使模组效果器同样作用于采样音频
  routeHowlerIntoRack(ctx);
}

function routeHowlerIntoRack(ctx: AudioContext): void {
  const hm = (Howler as any)?.masterGain as GainNode | undefined;
  if (hm && (Howler as any)?.ctx === ctx && hm !== routedHowlerGain) {
    try {
      hm.disconnect();
      hm.connect(rackInput!);
      routedHowlerGain = hm;
      howlerRouted = true;
    } catch {
      // 如果 Howler 尚未初始化或上下文不同，保持直连扬声器即可
    }
  }
}

function ensureRack(): { ctx: AudioContext; input: GainNode; limiter: DynamicsCompressorNode } {
  const ctx = getSharedAudioContext();
  // 上下文被替换（极端情况）时重建机架
  if (!rackInput || rackInput.context !== ctx || !limiter) {
    effects.clear();
    howlerRouted = false;
    routedHowlerGain = null;
    buildRack(ctx);
  } else if (!howlerRouted || routedHowlerGain !== (Howler as any)?.masterGain) {
    // Howler 延迟初始化或重建 masterGain 时自愈式接入机架
    routeHowlerIntoRack(ctx);
  }
  return { ctx, input: rackInput!, limiter: limiter! };
}

function rebuildChain(): void {
  if (!rackInput || !limiter) return;
  // 只断开机架内部节点之间的连接，不影响已经连接到 rackInput 的上游声源
  try { rackInput.disconnect(); } catch { /* noop */ }
  const nodes = Array.from(effects.values()).map(e => e.node);
  for (const n of nodes) {
    try { n.disconnect(); } catch { /* noop */ }
  }
  let prev: AudioNode = rackInput;
  for (const n of nodes) {
    prev.connect(n);
    prev = n;
  }
  prev.connect(limiter);
}

/** 供内部声源（MIDI 总线等）接入机架输入端 */
export function connectToMasterRack(node: AudioNode): void {
  const { input } = ensureRack();
  try { node.connect(input); } catch { /* already connected */ }
}

export function disconnectFromMasterRack(node: AudioNode): void {
  try { node.disconnect(); } catch { /* noop */ }
}

function isAudioNodeLike(v: any): v is AudioNode {
  return v && typeof v === 'object' && typeof v.connect === 'function' && typeof v.disconnect === 'function';
}

/**
 * 插入效果器到真实主输出链（串联）。
 * 兼容 insertEffect(id, node) 与 insertEffect(node, id?)；
 * 若第二个参数不是 AudioNode（例如配置对象 { gain: 0.5 }），自动用 GainNode 承载参数，保证模组不报错。
 * 返回实际插入的 AudioNode。
 */
export function insertMasterEffect(idOrNode: string | AudioNode, nodeOrId?: AudioNode | Record<string, any> | string): AudioNode {
  const { ctx } = ensureRack();
  let id: string;
  let rawNode: any;

  if (typeof idOrNode === 'string') {
    id = idOrNode;
    rawNode = nodeOrId;
  } else {
    rawNode = idOrNode;
    id = typeof nodeOrId === 'string' ? nodeOrId : `fx-${Math.random().toString(36).slice(2, 9)}`;
  }

  let node: AudioNode;
  if (isAudioNodeLike(rawNode)) {
    node = rawNode;
  } else {
    // 配置对象 -> 真实 GainNode（或 BiquadFilterNode）
    if (rawNode && (rawNode.type === 'lowpass' || rawNode.type === 'highpass' || rawNode.type === 'bandpass')) {
      const f = ctx.createBiquadFilter();
      f.type = rawNode.type;
      if (typeof rawNode.frequency === 'number') f.frequency.value = rawNode.frequency;
      node = f;
    } else {
      const g = ctx.createGain();
      if (rawNode && typeof rawNode.gain === 'number') {
        g.gain.value = Math.max(0, Math.min(2, rawNode.gain));
      }
      node = g;
    }
  }

  // 同 id 旧效果先移除
  const prev = effects.get(id);
  if (prev) {
    try { prev.node.disconnect(); } catch { /* noop */ }
    effects.delete(id);
    effectByNode.delete(prev.node);
  }

  effects.set(id, { id, node });
  effectByNode.set(node, id);
  rebuildChain();
  return node;
}

/** 按 id 或节点句柄移除效果器，返回是否成功移除 */
export function removeMasterEffect(idOrNode: string | AudioNode): boolean {
  let id: string | undefined = typeof idOrNode === 'string' ? idOrNode : effectByNode.get(idOrNode);
  if (!id && isAudioNodeLike(idOrNode)) {
    for (const [key, entry] of effects) {
      if (entry.node === idOrNode) { id = key; break; }
    }
  }
  if (!id || !effects.has(id)) return false;
  const entry = effects.get(id)!;
  effects.delete(id);
  effectByNode.delete(entry.node);
  try { entry.node.disconnect(); } catch { /* noop */ }
  rebuildChain();
  return true;
}

export function clearMasterEffects(): void {
  for (const entry of effects.values()) {
    try { entry.node.disconnect(); } catch { /* noop */ }
  }
  effects.clear();
  if (rackInput) rebuildChain();
}

export function getMasterEffectIds(): string[] {
  return Array.from(effects.keys());
}
