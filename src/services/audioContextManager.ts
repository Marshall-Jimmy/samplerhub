/**
 * AudioContextManager - 全局 AudioContext 访问统一入口
 *
 * 重要修复：统一复用 masterRack / Howler 的全局共享 AudioContext，并接入共享母线限幅器，
 * 不再自建第二个 AudioContext，也绝不在引用计数归零时 close 全局 Context。
 * 旧实现在工具窗口卸载（PadEngine / SequencerEngine.dispose）时把 refCount 减到 0 后 close()
 * 全局 AudioContext，导致同时打开的 Stacks、试听、其他引擎全部断声，下次操作还要重建硬件音频流，
 * 造成 Windows 声卡切换卡顿与爆音。
 */
import { getSharedAudioContext, connectToMasterRack } from './audio/masterRack';

let globalMasterGain: GainNode | null = null;
let masterGainContext: AudioContext | null = null;
let refCount = 0;

export const AudioContextManager = {
  /** 获取全应用共享的 AudioContext（与 Stacks / 播放器 / MIDI 引擎共用同一硬件音频流） */
  getContext(): AudioContext {
    const ctx = getSharedAudioContext();
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }
    return ctx;
  },

  /** 获取或创建连接到共享母线的 Master Gain（所有接入它的引擎共享同一条限幅输出链） */
  getMasterGain(): GainNode {
    const ctx = this.getContext();
    if (globalMasterGain && masterGainContext === ctx) {
      return globalMasterGain;
    }
    if (globalMasterGain) {
      try { globalMasterGain.disconnect(); } catch { /* ignore */ }
    }
    const gain = ctx.createGain();
    gain.gain.value = 1;
    connectToMasterRack(gain);
    globalMasterGain = gain;
    masterGainContext = ctx;
    return gain;
  },

  /** 增加引用计数（仅作生命周期观测，不再触发关闭共享 Context） */
  acquire(): void {
    refCount++;
  },

  /** 减少引用计数；共享 AudioContext 常驻，不随单个工具窗口关闭而销毁 */
  release(): void {
    refCount = Math.max(0, refCount - 1);
  },

  getRefCount(): number {
    return refCount;
  },

  /** 仅断开内部 Master Gain，绝不 close 共享 AudioContext */
  dispose(): void {
    if (globalMasterGain) {
      try { globalMasterGain.disconnect(); } catch { /* ignore */ }
      globalMasterGain = null;
    }
    masterGainContext = null;
    refCount = 0;
  },
};
