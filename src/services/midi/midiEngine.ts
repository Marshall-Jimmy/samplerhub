/**
 * 高精度 Web Audio MIDI 合成与播放引擎
 *
 * 核心设计：
 * 1. 硬件时钟前瞻调度（Chris Wilson "Two Clocks" 模式）：
 *    主线程定时器每 25ms 触发一次，仅把未来 120ms 内的事件通过
 *    osc.start(when) / AudioParam 定时曲线排程到 AudioContext 硬件时钟。
 *    即使主线程因列表渲染/GC 卡顿上百毫秒，声音节奏依然精确稳定。
 * 2. 纯音频线程释放与幂等回收：音符包络在排程时写好 note-off 与 release 曲线，
 *    osc.stop(endTime) 由音频线程自动执行；所有活动声部（含鼓组尾音）注册在
 *    activeVoices 中，暂停/跳转/停止时统一 10ms 淡出，绝无爆音。
 * 3. 无缝循环与 A-B 循环：循环点切换在调度器内按周期锚点推进，跨循环边界的音符
 *    也在同一帧排程到精确的下一循环时刻，无间隙、无重叠。
 * 4. 分类型音色：按分类、鼓件线索、显式 GM 乐器号匹配 12 种分层合成音色与完整鼓组。
 */
import { logger } from '../../utils/logger';
import { tr } from '../../i18n/uiLang';

import { parseMidiFileData, type ParsedMidiSong } from './midiFileParser';
import {
  buildPlaybackPlan,
  type PlayNoteEvent,
  type PlaybackPlan,
  type TimbreChoice,
  type TimbreId,
  type DrumVoice,
} from './midiTimbres';
import { getSharedAudioContext, connectToMasterRack, resumeSharedAudio } from '../audio/masterRack';
import { ipcClient } from '../ipcClient';

const TICK_INTERVAL_MS = 25;
const LOOKAHEAD_SEC = 0.12;
const MAX_POLYPHONY = 64;

interface ActiveVoice {
  stopAt: (time: number, fadeSec?: number) => void;
  endTime: number;
}

export interface MidiClockSnapshot {
  position: number;
  duration: number;
  playing: boolean;
  loading?: boolean;
  filePath: string | null;
}

export interface MidiLoadOptions {
  categoryName?: string;
  sampleId?: number;
  startSec?: number;
  autoplay?: boolean;
}

function makePeriodic(ctx: AudioContext, harmonics: Record<number, number>): PeriodicWave {
  const maxN = Math.max(...Object.keys(harmonics).map(Number)) + 1;
  const real = new Float32Array(maxN);
  const imag = new Float32Array(maxN);
  for (const [k, v] of Object.entries(harmonics)) {
    const idx = Number(k);
    if (idx > 0 && idx < maxN) imag[idx] = v;
  }
  return ctx.createPeriodicWave(real, imag, { disableNormalization: false });
}

interface VoiceSourceSpec {
  src: AudioScheduledSourceNode;
  gain?: number;
  panOffset?: number;
}

interface VoiceSpec {
  sources: VoiceSourceSpec[];
  filters?: BiquadFilterNode[];
  bus: AudioNode;
  pan?: number;
  when: number;
  noteDur: number;
  env: { attack: number; peak: number; tau: number; sustain: number; release: number };
  lfos?: Array<{ osc: OscillatorNode; gain: GainNode }>;
  onClean?: () => void;
}

export class MidiPlaybackEngine {
  private ctx: AudioContext | null = null;
  private mixBus: GainNode | null = null;
  private masterGain: GainNode | null = null;
  private timbreBuses = new Map<TimbreId, GainNode>();
  private drumDryBus: GainNode | null = null;
  private drumRoomBus: GainNode | null = null;
  private reverbSend: GainNode | null = null;
  private delaySend: GainNode | null = null;
  private padFilterLfo: OscillatorNode | null = null;
  private organLfo: OscillatorNode | null = null;

  private waves: Record<string, PeriodicWave> = {};
  private whiteNoise: AudioBuffer | null = null;
  private pinkNoise: AudioBuffer | null = null;
  private hatSampleClosed: AudioBuffer | null = null;
  private hatSampleOpen: AudioBuffer | null = null;
  private impulse: AudioBuffer | null = null;

  private activeVoices = new Set<ActiveVoice>();
  private openHatVoice: ActiveVoice | null = null;

  private volume = 0.75;
  private playbackRate = 1;
  private override: TimbreChoice = 'auto';
  private loopEnabled = false;
  private abLoop: { start: number; end: number } | null = null;

  private song: ParsedMidiSong | null = null;
  private plan: PlaybackPlan | null = null;
  private filePath: string | null = null;
  private fileName = '';
  private categoryName = '';
  private sampleId: number | null = null;

  private playing = false;
  private loading = false;
  private anchorPos = 0;
  private anchorCtxTime = 0;
  private startOffsetSec = 0; // 首个音符起始位置：自动跳过 MIDI 前导空白，避免“前几秒/几十秒没声音”
  private evIndex = 0;
  private loopAnchorCtx = 0;
  private loopFirstIndex = 0;

  private timer: ReturnType<typeof setInterval> | null = null;
  private loadSeq = 0;
  private playIntentToken = 0;
  private pendingSeekSec: number | null = null;

  private songCache = new Map<string, ParsedMidiSong>();
  private categoryCache = new Map<string, string>();
  private static readonly MAX_CATEGORY_CACHE = 512;
  private endListeners = new Set<() => void>();
  private stateListeners = new Set<() => void>();

  // ── 事件订阅 ──
  onEnded(cb: () => void): () => void {
    this.endListeners.add(cb);
    return () => this.endListeners.delete(cb);
  }

  onStateChange(cb: () => void): () => void {
    this.stateListeners.add(cb);
    return () => this.stateListeners.delete(cb);
  }

  private emitState(): void {
    for (const cb of this.stateListeners) {
      try { cb(); } catch { /* noop */ }
    }
  }

  // ── 初始化上下文与母线 ──
  private ensureContext(): AudioContext {
    const ctx = getSharedAudioContext();
    if (this.ctx !== ctx || !this.masterGain) this.initGraph(ctx);
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
  }

  private initGraph(ctx: AudioContext): void {
    this.ctx = ctx;
    this.timbreBuses.clear();
    this.waves = {};

    this.mixBus = ctx.createGain();
    this.mixBus.gain.value = 1.0;
    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = Math.pow(this.volume, 1.5) * 1.4;
    this.mixBus.connect(this.masterGain);
    connectToMasterRack(this.masterGain);

    // 大厅混响
    const convolver = ctx.createConvolver();
    convolver.buffer = this.getImpulse(ctx);
    convolver.normalize = true;
    this.reverbSend = ctx.createGain();
    this.reverbSend.gain.value = 1;
    const revReturn = ctx.createGain();
    revReturn.gain.value = 0.34;
    this.reverbSend.connect(convolver);
    convolver.connect(revReturn);
    revReturn.connect(this.mixBus);

    // 滤波延迟回声
    this.delaySend = ctx.createGain(); this.delaySend.gain.value = 1;
    const delayNode = ctx.createDelay(2.0); delayNode.delayTime.value = 0.375;
    const delayFb = ctx.createGain(); delayFb.gain.value = 0.28;
    const delayFilter = ctx.createBiquadFilter(); delayFilter.type = 'lowpass'; delayFilter.frequency.value = 2600;
    const delayReturn = ctx.createGain(); delayReturn.gain.value = 0.24;
    this.delaySend.connect(delayNode);
    delayNode.connect(delayFilter);
    delayFilter.connect(delayFb);
    delayFb.connect(delayNode);
    delayFilter.connect(delayReturn);
    delayReturn.connect(this.mixBus);

    const setupBus = (id: TimbreId, rev: number, del: number) => {
      const bus = ctx.createGain();
      bus.connect(this.mixBus!);
      if (rev > 0) {
        const rs = ctx.createGain(); rs.gain.value = rev;
        bus.connect(rs); rs.connect(this.reverbSend!);
      }
      if (del > 0) {
        const ds = ctx.createGain(); ds.gain.value = del;
        bus.connect(ds); ds.connect(this.delaySend!);
      }
      this.timbreBuses.set(id, bus);
    };

    setupBus('piano', 0.26, 0);
    setupBus('epiano', 0.3, 0.08);
    setupBus('bass', 0.03, 0);
    setupBus('strings', 0.42, 0);
    setupBus('lead', 0.22, 0.24);
    setupBus('pad', 0.52, 0.12);
    setupBus('pluck', 0.26, 0.06);
    setupBus('mallet', 0.34, 0.1);
    setupBus('brass', 0.3, 0);
    setupBus('flute', 0.38, 0.08);
    setupBus('tonalhat', 0.06, 0.04);

    const organBus = ctx.createGain();
    if (ctx.createStereoPanner) {
      const panner = ctx.createStereoPanner();
      organBus.connect(panner); panner.connect(this.mixBus);
      this.organLfo = ctx.createOscillator(); this.organLfo.frequency.value = 5.6;
      const lg = ctx.createGain(); lg.gain.value = 0.32;
      this.organLfo.connect(lg); lg.connect(panner.pan);
      this.organLfo.start();
    } else organBus.connect(this.mixBus);
    this.timbreBuses.set('organ', organBus);

    this.drumDryBus = ctx.createGain(); this.drumDryBus.connect(this.mixBus);
    this.drumRoomBus = ctx.createGain(); this.drumRoomBus.connect(this.mixBus);
    const drumRev = ctx.createGain(); drumRev.gain.value = 0.18;
    this.drumRoomBus.connect(drumRev); drumRev.connect(this.reverbSend);

    this.padFilterLfo = ctx.createOscillator(); this.padFilterLfo.frequency.value = 0.13;
    this.padFilterLfo.start();

    this.waves.piano = makePeriodic(ctx, {
      1: 1, 2: 0.46, 3: 0.24, 4: 0.14, 5: 0.09, 6: 0.055, 7: 0.035, 8: 0.022, 9: 0.015, 10: 0.01,
    });
    this.waves.saw = makePeriodic(ctx, Object.fromEntries(Array.from({ length: 28 }, (_, i) => [i + 1, 1 / (i + 1)])));
    this.waves.square = makePeriodic(ctx, Object.fromEntries(Array.from({ length: 16 }, (_, i) => [i * 2 + 1, 1 / (i * 2 + 1)])));
    this.waves.organ = makePeriodic(ctx, {
      1: 0.42, 2: 1, 3: 0.36, 4: 0.62, 6: 0.28, 8: 0.32, 12: 0.13, 16: 0.16,
    });
    this.waves.metal = makePeriodic(ctx, {
      7: 1, 9: 0.6, 10: 0.85, 12: 0.72, 15: 0.5, 18: 0.66, 19: 0.6, 23: 0.42, 26: 0.55, 29: 0.35,
    });

    const sr = ctx.sampleRate;
    this.whiteNoise = ctx.createBuffer(1, sr * 2, sr);
    this.pinkNoise = ctx.createBuffer(1, sr * 2, sr);
    const w = this.whiteNoise.getChannelData(0);
    const p = this.pinkNoise.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < w.length; i++) {
      const n = Math.random() * 2 - 1;
      w[i] = n;
      b0 = 0.99886 * b0 + n * 0.0555179;
      b1 = 0.99332 * b1 + n * 0.0750759;
      b2 = 0.96900 * b2 + n * 0.1538520;
      b3 = 0.86650 * b3 + n * 0.3104856;
      b4 = 0.55000 * b4 + n * 0.5329522;
      b5 = -0.7616 * b5 - n * 0.0168980;
      p[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + n * 0.5362) * 0.11;
      b6 = n * 0.115926;
    }
  }

  private getImpulse(ctx: AudioContext): AudioBuffer {
    if (this.impulse && this.impulse.sampleRate === ctx.sampleRate) return this.impulse;
    const sr = ctx.sampleRate;
    const len = Math.floor(sr * 2.1);
    const buf = ctx.createBuffer(2, len, sr);
    const preDelays = [0.011, 0.019, 0.031, 0.043, 0.061, 0.083];
    const preGains = [0.42, 0.34, 0.27, 0.2, 0.15, 0.11];
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      let lp = 0;
      let seed = ch === 0 ? 12345 : 67890;
      const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return (seed / 4294967296) * 2 - 1; };
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        const damp = 0.65 * Math.exp(-t * 1.9) + 0.12;
        lp += damp * (rand() - lp);
        const env = Math.exp(-t * 3.1) * Math.min(1, t / 0.014);
        d[i] = lp * env * 0.55;
      }
      for (let k = 0; k < preDelays.length; k++) {
        const idx = Math.floor((preDelays[k] + (ch === 1 ? 0.003 * (k % 2) : 0)) * sr);
        if (idx < len) d[idx] += preGains[k] * (k % 2 === ch ? 1 : -0.8) * 0.5;
      }
    }
    this.impulse = buf;
    return buf;
  }

  // ── 声部生命周期原语（统一幂等清理 + 可提前淡出） ──
  private trackVoice(
    sources: AudioScheduledSourceNode[],
    envGain: GainNode,
    allNodes: AudioNode[],
    endTime: number,
    onClean?: () => void,
  ): ActiveVoice {
    const ctx = this.ctx!;
    let stopped = false;
    let cleaned = false;

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      this.activeVoices.delete(voice);
      try { onClean?.(); } catch { /* noop */ }
      for (const n of allNodes) { try { n.disconnect(); } catch { /* noop */ } }
    };

    const voice: ActiveVoice = {
      endTime,
      stopAt: (time, fadeSec = 0.012) => {
        if (stopped || cleaned) return;
        stopped = true;
        const t = Math.max(ctx.currentTime, time);
        try {
          envGain.gain.cancelScheduledValues(t);
          envGain.gain.setTargetAtTime(0.0001, t, Math.max(0.003, fadeSec / 3.5));
        } catch { /* noop */ }
        const stopTime = t + fadeSec * 4 + 0.025;
        for (const s of sources) { try { s.stop(stopTime); } catch { /* noop */ } }
        const tid = setTimeout(() => { clearTimeout(tid); cleanup(); }, Math.max(40, (fadeSec * 6 + 0.12) * 1000));
      },
    };

    const lastSource = sources[sources.length - 1];
    if (lastSource) lastSource.onended = cleanup;

    this.activeVoices.add(voice);
    if (this.activeVoices.size > MAX_POLYPHONY) {
      const oldest = this.activeVoices.values().next().value as ActiveVoice | undefined;
      if (oldest && oldest !== voice) oldest.stopAt(ctx.currentTime, 0.012);
    }
    // 安全兜底超时（在自然结束时间后 2s，防 onended 异常悬挂；不截断超长延音音符）
    const maxMs = Math.max(300, (endTime - ctx.currentTime + 2) * 1000);
    const guardTid = setTimeout(() => { clearTimeout(guardTid); cleanup(); }, maxMs);
    return voice;
  }

  /** 通用多声源 -> 滤波链 -> 包络 -> 立体声声像 -> 总线 */
  private buildVoice(spec: VoiceSpec): ActiveVoice {
    const ctx = this.ctx!;
    const { sources, bus, env } = spec;
    const t0 = Math.max(ctx.currentTime, spec.when);
    const peak = Math.max(0.0002, env.peak);
    const release = Math.max(0.03, env.release);

    const mixNode = ctx.createGain();
    mixNode.gain.value = 1;
    const allNodes: AudioNode[] = [mixNode];
    const sourceNodes: AudioScheduledSourceNode[] = [];

    for (const s of sources) {
      const g = ctx.createGain();
      g.gain.value = s.gain ?? 1;
      s.src.connect(g);
      sourceNodes.push(s.src);
      allNodes.push(s.src, g);
      if (typeof s.panOffset === 'number' && ctx.createStereoPanner && Math.abs(s.panOffset) > 0.01) {
        const p = ctx.createStereoPanner();
        p.pan.value = s.panOffset;
        g.connect(p); p.connect(mixNode);
        allNodes.push(p);
      } else {
        g.connect(mixNode);
      }
    }

    const filters = spec.filters || [];
    allNodes.push(...filters);
    let prev: AudioNode = mixNode;
    for (const f of filters) { prev.connect(f); prev = f; }

    const out = ctx.createGain();
    out.gain.setValueAtTime(0.0001, t0);
    out.gain.linearRampToValueAtTime(peak, t0 + env.attack);
    out.gain.setTargetAtTime(peak * env.sustain, t0 + env.attack, Math.max(0.01, env.tau));
    const offTime = Math.max(t0 + env.attack + 0.012, t0 + spec.noteDur);
    out.gain.setTargetAtTime(0.0001, offTime, release / 4);
    const endTime = offTime + release * 1.6 + 0.06;
    prev.connect(out);
    allNodes.push(out);

    if (ctx.createStereoPanner && typeof spec.pan === 'number' && Math.abs(spec.pan) > 0.005) {
      const p = ctx.createStereoPanner();
      p.pan.setValueAtTime(Math.max(-0.95, Math.min(0.95, spec.pan)), t0);
      out.connect(p); p.connect(bus);
      allNodes.push(p);
    } else {
      out.connect(bus);
    }

    const lfoNodes: AudioNode[] = [];
    for (const l of spec.lfos || []) {
      try { l.osc.start(t0); l.osc.stop(endTime); } catch { /* noop */ }
      sourceNodes.push(l.osc);
      lfoNodes.push(l.osc, l.gain);
    }
    allNodes.push(...lfoNodes);

    for (const s of sources) {
      try { s.src.start(t0); s.src.stop(endTime); } catch { /* noop */ }
    }

    return this.trackVoice(sourceNodes, out, allNodes, endTime, spec.onClean);
  }

  private midiToFreq(m: number): number {
    return 440 * Math.pow(2, (m - 69) / 12);
  }

  private getBus(timbre: TimbreId): AudioNode {
    return this.timbreBuses.get(timbre) || this.mixBus!;
  }

  // ── 乐器声部实现 ──
  private triggerNote(ev: PlayNoteEvent, when: number, durOverride?: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.mixBus) return;
    const t = Math.max(ctx.currentTime, when);
    const dur = Math.max(0.025, durOverride ?? ev.dur);
    const vel = Math.max(0.03, Math.min(1, ev.vel));

    if (ev.timbre === 'tonalhat') return this.playTonalHat(ev, vel, t, dur);
    if (ev.timbre === 'drums') return this.triggerDrum(ev.drumVoice, ev.midi, vel, t, ev.pan, ev.hatRefMidi);

    switch (ev.timbre) {
      case 'piano': {
        const f = this.midiToFreq(ev.midi);
        const o1 = ctx.createOscillator(); o1.setPeriodicWave(this.waves.piano); o1.frequency.value = f;
        const o2 = ctx.createOscillator(); o2.type = 'triangle'; o2.frequency.value = f; o2.detune.value = 3.8;
        const flt = ctx.createBiquadFilter(); flt.type = 'lowpass'; flt.Q.value = 0.6;
        flt.frequency.setValueAtTime(Math.min(9500, 1100 + vel * 3900 + (ev.midi - 60) * 38), t);
        flt.frequency.setTargetAtTime(750 + ev.midi * 14, t + 0.01, 0.38);
        const pitchComp = Math.pow(2, (60 - ev.midi) * 0.018);
        const peak = Math.min(0.52, (0.05 + vel * 0.23) * pitchComp);
        const tau = 1.9 * Math.pow(0.982, ev.midi - 60) + 0.25;
        this.buildVoice({
          sources: [{ src: o1, gain: 1 }, { src: o2, gain: 0.4 }],
          filters: [flt], bus: this.getBus('piano'), pan: ev.pan,
          env: { attack: 0.003, peak, tau, sustain: 0.22, release: 0.19 },
          when: t, noteDur: dur,
        });
        this.noiseBurst(t, 0.016, 2400, 'bandpass', vel * 0.038, this.getBus('piano'));
        return;
      }
      case 'epiano': {
        const f = this.midiToFreq(ev.midi);
        const carrier = ctx.createOscillator(); carrier.type = 'sine'; carrier.frequency.value = f;
        const mod = ctx.createOscillator(); mod.type = 'sine'; mod.frequency.value = f * 2;
        const modGain = ctx.createGain();
        const idx0 = f * (0.35 + vel * 1.2);
        modGain.gain.setValueAtTime(idx0, t);
        modGain.gain.setTargetAtTime(idx0 * 0.06, t, 0.32);
        mod.connect(modGain);
        modGain.connect(carrier.frequency);
        const peak = 0.12 + vel * 0.22;
        this.buildVoice({
          sources: [{ src: carrier, gain: 1 }],
          bus: this.getBus('epiano'), pan: ev.pan,
          env: { attack: 0.004, peak, tau: 1.2, sustain: 0.5, release: 0.26 },
          when: t, noteDur: dur,
          lfos: [{ osc: mod, gain: modGain }],
        });
        return;
      }
      case 'bass': {
        const f = this.midiToFreq(ev.midi);
        const sub = ctx.createOscillator(); sub.type = 'sine'; sub.frequency.value = f;
        const saw = ctx.createOscillator(); saw.setPeriodicWave(this.waves.saw); saw.frequency.value = f;
        const flt = ctx.createBiquadFilter(); flt.type = 'lowpass'; flt.Q.value = 4.0;
        const sustainCut = 115 + vel * 110;
        flt.frequency.setValueAtTime(sustainCut + vel * 600, t);
        flt.frequency.linearRampToValueAtTime(600 + vel * 1650, t + 0.008);
        flt.frequency.setTargetAtTime(sustainCut, t + 0.01, 0.13);
        const peak = 0.34 + vel * 0.32;
        this.buildVoice({
          sources: [{ src: sub, gain: 0.65 }, { src: saw, gain: 0.42 }],
          filters: [flt], bus: this.getBus('bass'), pan: 0,
          env: { attack: 0.004, peak, tau: 0.16, sustain: 0.55, release: 0.085 },
          when: t, noteDur: dur,
        });
        return;
      }
      case 'strings': {
        const f = this.midiToFreq(ev.midi);
        const detunes = [-9, 0, 9];
        const spread = [-0.34, 0, 0.34];
        const srcs: VoiceSourceSpec[] = [];
        for (let i = 0; i < 3; i++) {
          const o = ctx.createOscillator(); o.setPeriodicWave(this.waves.saw);
          o.frequency.value = f; o.detune.value = detunes[i];
          srcs.push({ src: o, gain: 0.34, panOffset: spread[i] + ev.pan * 0.5 });
        }
        const flt = ctx.createBiquadFilter(); flt.type = 'lowpass'; flt.Q.value = 0.7;
        flt.frequency.value = 1450 + vel * 1700;
        const attack = Math.min(0.24, Math.max(0.035, dur * 0.3));
        const peak = 0.09 + vel * 0.12;
        this.buildVoice({
          sources: srcs, filters: [flt], bus: this.getBus('strings'), pan: ev.pan,
          env: { attack, peak, tau: 0.4, sustain: 0.86, release: 0.36 },
          when: t, noteDur: dur,
        });
        return;
      }
      case 'lead': {
        const f = this.midiToFreq(ev.midi);
        const o1 = ctx.createOscillator(); o1.setPeriodicWave(this.waves.saw); o1.frequency.value = f; o1.detune.value = -5;
        const o2 = ctx.createOscillator(); o2.setPeriodicWave(this.waves.square); o2.frequency.value = f; o2.detune.value = 6;
        const flt = ctx.createBiquadFilter(); flt.type = 'lowpass'; flt.Q.value = 2.5;
        flt.frequency.setValueAtTime(700 + vel * 1600, t);
        flt.frequency.linearRampToValueAtTime(2200 + vel * 2600, t + 0.01);
        flt.frequency.setTargetAtTime(900 + vel * 700, t + 0.015, 0.14);

        const lfo = ctx.createOscillator(); lfo.frequency.value = 5.4;
        const lfoGain = ctx.createGain();
        lfoGain.gain.setValueAtTime(0, t);
        lfoGain.gain.linearRampToValueAtTime(6.5, t + Math.max(0.2, dur * 0.5));
        lfo.connect(lfoGain); lfoGain.connect(o1.detune); lfoGain.connect(o2.detune);

        const peak = 0.09 + vel * 0.15;
        this.buildVoice({
          sources: [{ src: o1, gain: 0.5 }, { src: o2, gain: 0.45 }],
          filters: [flt], bus: this.getBus('lead'), pan: ev.pan,
          env: { attack: 0.005, peak, tau: 0.2, sustain: 0.62, release: 0.17 },
          when: t, noteDur: dur, lfos: [{ osc: lfo, gain: lfoGain }],
        });
        return;
      }
      case 'pad': {
        const f = this.midiToFreq(ev.midi);
        const detunes = [-15, 0, 15];
        const srcs: VoiceSourceSpec[] = [];
        for (let i = 0; i < 3; i++) {
          const o = ctx.createOscillator(); o.setPeriodicWave(this.waves.saw);
          o.frequency.value = f; o.detune.value = detunes[i];
          srcs.push({ src: o, gain: 0.33, panOffset: (i - 1) * 0.28 });
        }
        const flt = ctx.createBiquadFilter(); flt.type = 'lowpass'; flt.Q.value = 1.05;
        flt.frequency.setValueAtTime(1250 + vel * 600, t);
        let lg: GainNode | undefined;
        let cleanFn: (() => void) | undefined;
        if (this.padFilterLfo) {
          lg = ctx.createGain(); lg.gain.value = 520;
          this.padFilterLfo.connect(lg); lg.connect(flt.frequency);
          cleanFn = () => { try { this.padFilterLfo?.disconnect(lg!); } catch { /* noop */ } };
        }
        const attack = Math.min(0.68, Math.max(0.12, dur * 0.42));
        const peak = 0.08 + vel * 0.11;
        this.buildVoice({
          sources: srcs, filters: [flt], bus: this.getBus('pad'), pan: ev.pan,
          env: { attack, peak, tau: 0.8, sustain: 0.82, release: 0.78 },
          when: t, noteDur: dur, onClean: cleanFn,
        });
        void lg;
        return;
      }
      case 'pluck': {
        const f = this.midiToFreq(ev.midi);
        const o1 = ctx.createOscillator(); o1.setPeriodicWave(this.waves.saw); o1.frequency.value = f;
        const o2 = ctx.createOscillator(); o2.type = 'triangle'; o2.frequency.value = f * 2; o2.detune.value = 4;
        const flt = ctx.createBiquadFilter(); flt.type = 'lowpass'; flt.Q.value = 2.4;
        flt.frequency.setValueAtTime(Math.min(9000, f * (5 + vel * 6)), t);
        flt.frequency.setTargetAtTime(Math.min(3200, f * 1.9), t + 0.005, 0.09);
        const body = ctx.createBiquadFilter(); body.type = 'peaking'; body.frequency.value = 220; body.Q.value = 1.6; body.gain.value = 4;
        const peak = 0.13 + vel * 0.22;
        this.buildVoice({
          sources: [{ src: o1, gain: 1 }, { src: o2, gain: 0.26 }],
          filters: [flt, body], bus: this.getBus('pluck'), pan: ev.pan,
          env: { attack: 0.0025, peak, tau: 0.24, sustain: 0.34, release: 0.14 },
          when: t, noteDur: Math.min(dur, 2.5),
        });
        return;
      }
      case 'mallet': {
        const f = this.midiToFreq(ev.midi);
        const o1 = ctx.createOscillator(); o1.type = 'sine'; o1.frequency.value = f;
        const o2 = ctx.createOscillator(); o2.type = 'sine'; o2.frequency.value = f * 3.98;
        const bell = ev.midi >= 78;
        const peak = 0.11 + vel * 0.22;
        // 叠加泛音作为第二个滤波前支路，各自衰减通过包络近似：基音长衰减 + 泛音快衰减
        this.buildVoice({
          sources: [{ src: o1, gain: 1 }], bus: this.getBus('mallet'), pan: ev.pan,
          env: { attack: 0.002, peak, tau: bell ? 0.55 : 0.22, sustain: 0.001, release: 0.15 },
          when: t, noteDur: dur,
        });
        this.buildVoice({
          sources: [{ src: o2, gain: 0.42 }], bus: this.getBus('mallet'), pan: ev.pan,
          env: { attack: 0.0015, peak, tau: 0.04, sustain: 0.001, release: 0.04 },
          when: t, noteDur: Math.min(0.14, dur),
        });
        return;
      }
      case 'organ': {
        const f = this.midiToFreq(ev.midi) / 2;
        const o = ctx.createOscillator(); o.setPeriodicWave(this.waves.organ); o.frequency.value = f;
        const flt = ctx.createBiquadFilter(); flt.type = 'lowpass'; flt.frequency.value = 2600 + vel * 2000; flt.Q.value = 0.5;
        const peak = 0.075 + vel * 0.13;
        this.buildVoice({
          sources: [{ src: o, gain: 1 }], filters: [flt], bus: this.getBus('organ'), pan: ev.pan * 0.5,
          env: { attack: 0.012, peak, tau: 0.3, sustain: 1, release: 0.08 },
          when: t, noteDur: dur,
        });
        return;
      }
      case 'brass': {
        const f = this.midiToFreq(ev.midi);
        const o1 = ctx.createOscillator(); o1.setPeriodicWave(this.waves.saw); o1.frequency.value = f; o1.detune.value = -6;
        const o2 = ctx.createOscillator(); o2.setPeriodicWave(this.waves.saw); o2.frequency.value = f; o2.detune.value = 7;
        const flt = ctx.createBiquadFilter(); flt.type = 'lowpass'; flt.Q.value = 1.4;
        const swell = Math.min(0.09, Math.max(0.03, dur * 0.25));
        flt.frequency.setValueAtTime(320 + vel * 260, t);
        flt.frequency.exponentialRampToValueAtTime(1600 + vel * 1800, t + swell);
        flt.frequency.setTargetAtTime(1100 + vel * 900, t + swell, 0.2);
        const peak = 0.09 + vel * 0.16;
        this.buildVoice({
          sources: [{ src: o1, gain: 0.5 }, { src: o2, gain: 0.5 }], filters: [flt], bus: this.getBus('brass'), pan: ev.pan,
          env: { attack: swell * 0.85, peak, tau: 0.25, sustain: 0.78, release: 0.2 },
          when: t, noteDur: dur,
        });
        return;
      }
      case 'flute':
      default: {
        const f = this.midiToFreq(ev.midi);
        const o1 = ctx.createOscillator(); o1.type = 'sine'; o1.frequency.value = f;
        const o2 = ctx.createOscillator(); o2.type = 'triangle'; o2.frequency.value = f;
        const lfo = ctx.createOscillator(); lfo.frequency.value = 5.2;
        const lfoGain = ctx.createGain();
        lfoGain.gain.setValueAtTime(0, t);
        lfoGain.gain.linearRampToValueAtTime(7, t + 0.3);
        lfo.connect(lfoGain); lfoGain.connect(o1.detune); lfoGain.connect(o2.detune);
        const flt = ctx.createBiquadFilter(); flt.type = 'lowpass'; flt.frequency.value = f * 4 + 1200; flt.Q.value = 0.6;
        const peak = 0.09 + vel * 0.17;
        this.buildVoice({
          sources: [{ src: o1, gain: 1 }, { src: o2, gain: 0.26 }],
          filters: [flt], bus: this.getBus('flute'), pan: ev.pan,
          env: { attack: Math.min(0.08, dur * 0.3), peak, tau: 0.5, sustain: 0.92, release: 0.19 },
          when: t, noteDur: dur, lfos: [{ osc: lfo, gain: lfoGain }],
        });
        // 吹气瞬态
        this.noiseBurst(t, 0.08, f * 2.2, 'bandpass', vel * 0.028, this.getBus('flute'));
        return;
      }
    }
  }

  // ── 打击乐合成 ──
  /**
   * 音调 / 变调踩镲（Tonal / Pitched Hi-Hat）
   *
   * 还原钢琴窗里带音高踩镲（Melodic Hat / Pitch Roll）的听感：
   * 1. 音调共鸣体：基音取 MIDI 音高 +2 个八度（严格保留音程与旋律关系，落在镲片清亮音区 280~4200Hz），
   *    正弦基音 + 柔和三角波 + 八度泛音，短促衰减，让音高曲线清晰可辨；
   * 2. 采样式金属噪声裙边：模拟采样变速播放（越高越亮越短促、越低越暗越松弛），保留“嚓”的踩镲空气感；
   * 3. 开闭镲 choke：短音紧收（闭镲）、长音放开镲尾音，任何闭镲/新镲自动闷掉前一个开镲。
   */
  /**
   * 离线合成真实镲片样本（6 方波金属簇 + 高通噪声，经 RBJ 双二阶高通/带通滤波与自然衰减）。
   * 播放时通过 AudioBufferSourceNode.playbackRate 变速变调——与采样器中给 HiHat 改 Pitch 完全一致，
   * 声音始终是镲片的“嚓”声（无正弦/三角波音调主体，不会产生“叮叮”铃声感）。
   */
  private getHatSampleBuffer(isOpen: boolean): AudioBuffer {
    const cached = isOpen ? this.hatSampleOpen : this.hatSampleClosed;
    if (cached) return cached;

    const ctx = this.ctx!;
    const sr = ctx.sampleRate;
    const seconds = isOpen ? 2.0 : 0.8;
    const len = Math.floor(sr * seconds);

    // RBJ biquad 离线滤波辅助
    const biquad = (input: Float32Array, type: 'highpass' | 'bandpass', freq: number, Q: number): Float32Array => {
      const w0 = (2 * Math.PI * freq) / sr;
      const cosw = Math.cos(w0);
      const sinw = Math.sin(w0);
      const alpha = sinw / (2 * Q);
      let b0: number, b1: number, b2: number;
      if (type === 'highpass') {
        b0 = (1 + cosw) / 2; b1 = -(1 + cosw); b2 = (1 + cosw) / 2;
      } else {
        b0 = alpha; b1 = 0; b2 = -alpha;
      }
      const a0 = 1 + alpha, a1 = -2 * cosw, a2 = 1 - alpha;
      const nb0 = b0 / a0, nb1 = b1 / a0, nb2 = b2 / a0, na1 = a1 / a0, na2 = a2 / a0;
      const out = new Float32Array(input.length);
      let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
      for (let i = 0; i < input.length; i++) {
        const x = input[i];
        const y = nb0 * x + nb1 * x1 + nb2 * x2 - na1 * y1 - na2 * y2;
        x2 = x1; x1 = x; y2 = y1; y1 = y;
        out[i] = y;
      }
      return out;
    };

    // 1) 经典 6 方波非谐波金属簇（窄脉冲占空比增强镲片金属齿感）
    const freqs = [211, 305, 368, 522, 543, 804];
    const rawMetal = new Float32Array(len);
    for (let fIdx = 0; fIdx < freqs.length; fIdx++) {
      const f = freqs[fIdx] * (isOpen ? 1.0 : 1.0);
      const period = sr / f;
      const duty = 0.14 + (fIdx % 3) * 0.04;
      const phaseOffset = fIdx * 17.3;
      for (let i = 0; i < len; i++) {
        const phase = ((i + phaseOffset) % period) / period;
        rawMetal[i] += phase < duty ? 0.55 : -0.14;
      }
    }
    const metalHp = biquad(rawMetal, 'highpass', 5200, 0.72);

    // 2) 白噪空气层
    const noiseRaw = new Float32Array(len);
    for (let i = 0; i < len; i++) noiseRaw[i] = Math.random() * 2 - 1;
    const noiseHp = biquad(noiseRaw, 'highpass', isOpen ? 5400 : 6000, 0.7);

    // 3) 中高频镲腔共鸣补充
    const bodyBp = biquad(rawMetal, 'bandpass', 9200, 1.5);

    // 4) 混合并烘焙自然指数衰减（随 playbackRate 变速时衰减速度同步反比变化，物理上等同于采样变速）
    const decayK = isOpen ? 5.2 : 26;
    const mix = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const tSec = i / sr;
      const env = Math.exp(-tSec * decayK);
      // 头部 0.8ms 防爆音淡入
      const fadeIn = Math.min(1, tSec / 0.0008);
      mix[i] = (metalHp[i] * 0.95 + noiseHp[i] * 1.15 + bodyBp[i] * 0.28) * env * fadeIn;
    }

    // 末尾 25ms 淡出 + 峰值归一化
    const fadeOutLen = Math.min(len, Math.floor(sr * 0.025));
    let peak = 1e-6;
    for (let i = 0; i < len; i++) {
      const a = Math.abs(mix[i]);
      if (a > peak) peak = a;
    }
    const norm = 0.85 / peak;
    const buf = ctx.createBuffer(1, len, sr);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const fo = i > len - fadeOutLen ? (len - i) / fadeOutLen : 1;
      data[i] = mix[i] * norm * fo;
    }

    if (isOpen) this.hatSampleOpen = buf;
    else this.hatSampleClosed = buf;
    return buf;
  }

  private playTonalHat(ev: PlayNoteEvent, vel: number, t: number, dur: number): void {
    const ctx = this.ctx!;
    const bus = this.getBus('tonalhat');
    const isOpen = ev.drumVoice === 'ohh';
    const pkV = 0.45 + vel * 0.55;

    // 闭镲/新音自动闷掉未结束的开镲（真实鼓机 choke）
    if (this.openHatVoice) {
      try { this.openHatVoice.stopAt(t, 0.014); } catch { /* noop */ }
      this.openHatVoice = null;
    }

    const ref = ev.hatRefMidi ?? 60;
    // 采样变速比严格对应半音八度关系（升高八度 rate×2），夹在 0.45~2.3 防极端音符刺耳或听不见
    const rate = Math.min(2.3, Math.max(0.45, Math.pow(2, (ev.midi - ref) / 12)));

    const out = ctx.createGain();
    out.gain.value = 1;

    // 主层：镲片样本按 playbackRate 变速播放（音高变化完全体现在镲片音色本身）
    const src = ctx.createBufferSource();
    src.buffer = this.getHatSampleBuffer(isOpen);
    src.playbackRate.setValueAtTime(rate, t);

    // 随音高联动的音色亮度微调（高音更亮更紧，低音稍厚）
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = Math.min(12800, Math.max(2100, 5800 * Math.pow(rate, 0.5)));
    hp.Q.value = 0.68;

    const gateDur = isOpen
      ? Math.max(0.09, Math.min(0.65, dur * 1.15)) / Math.pow(rate, 0.3)
      : Math.max(0.045, Math.min(0.32, dur * 1.2)) / Math.pow(rate, 0.45);
    const pk = (isOpen ? 0.62 : 0.78) * pkV;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(pk, t + 0.0012);
    g.gain.setTargetAtTime(0.0001, t + 0.0015 + gateDur, isOpen ? 0.045 : 0.013);

    src.connect(hp); hp.connect(g); g.connect(out);

    // 极轻瞬态“嚓”头（高通频率同步随音高缩放，帮助密集滚奏颗粒分明，不含任何固定频率音调）
    const burstGain = ctx.createGain();
    const burstHp = ctx.createBiquadFilter();
    burstHp.type = 'highpass';
    burstHp.frequency.value = Math.min(15500, Math.max(3600, 8400 * rate));
    burstHp.Q.value = 0.6;
    burstGain.gain.setValueAtTime(0.0001, t);
    burstGain.gain.linearRampToValueAtTime(pk * 0.22, t + 0.001);
    burstGain.gain.setTargetAtTime(0.0001, t + 0.002, 0.0045 / Math.pow(rate, 0.4));
    const burst = ctx.createBufferSource();
    burst.buffer = this.whiteNoise!;
    burst.connect(burstHp); burstHp.connect(burstGain); burstGain.connect(out);

    const allNodes: AudioNode[] = [out, hp, g, burstGain, burstHp];
    if (ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = Math.max(-0.85, Math.min(0.85, ev.pan));
      out.connect(p); p.connect(bus);
      allNodes.push(p);
    } else {
      out.connect(bus);
    }

    const end = t + Math.max(gateDur * 4 + 0.12, isOpen ? 0.5 : 0.18);
    try { src.start(t); src.stop(end); } catch { /* noop */ }
    try { burst.start(t); burst.stop(t + 0.08); } catch { /* noop */ }
    const v = this.trackVoice([src, burst], out, allNodes, end);
    if (isOpen) this.openHatVoice = v;
  }

  private noiseBurst(when: number, durSec: number, freq: number, type: BiquadFilterType, gainPeak: number, dest: AudioNode, pink = false): void {
    const ctx = this.ctx!;
    const t = Math.max(ctx.currentTime, when);
    const src = ctx.createBufferSource();
    src.buffer = (pink ? this.pinkNoise : this.whiteNoise)!;
    const flt = ctx.createBiquadFilter();
    flt.type = type; flt.frequency.value = freq; flt.Q.value = type === 'bandpass' ? 1.4 : 0.7;
    // 带通/高通滤波器会滤掉噪声能量，给予补偿增益让打击乐有真实形体感
    const comp = type === 'bandpass' ? 2.6 : 1.25;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(Math.min(1.8, gainPeak * comp), t + 0.0015);
    g.gain.setTargetAtTime(0.0001, t + 0.002, Math.max(0.004, durSec / 3.2));
    src.connect(flt); flt.connect(g); g.connect(dest);
    const end = t + durSec * 2 + 0.1;
    try { src.start(t); src.stop(end); } catch { /* noop */ }
    this.trackVoice([src], g, [src, flt, g], end);
  }

  private triggerDrum(voiceName: DrumVoice, midi: number, vel: number, t: number, pan: number, hatRefMidi?: number): void {
    const ctx = this.ctx!;
    const dry = this.drumDryBus || this.mixBus!;
    const room = this.drumRoomBus || this.mixBus!;
    const pkV = 0.45 + vel * 0.55;

    switch (voiceName) {
      case 'kick': {
        const o = ctx.createOscillator(); o.type = 'sine';
        o.frequency.setValueAtTime(165, t);
        o.frequency.exponentialRampToValueAtTime(48, t + 0.055);
        o.frequency.exponentialRampToValueAtTime(36, t + 0.32);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.85 * pkV, t + 0.002);
        g.gain.setTargetAtTime(0.0001, t + 0.005, 0.115);
        o.connect(g); g.connect(dry);
        try { o.start(t); o.stop(t + 0.6); } catch { /* noop */ }
        this.trackVoice([o], g, [o, g], t + 0.6);
        this.noiseBurst(t, 0.012, 1600, 'highpass', 0.14 * pkV, dry);
        return;
      }
      case 'snare': {
        const o = ctx.createOscillator(); o.type = 'triangle';
        o.frequency.setValueAtTime(215, t); o.frequency.exponentialRampToValueAtTime(125, t + 0.05);
        const og = ctx.createGain();
        og.gain.setValueAtTime(0.0001, t); og.gain.linearRampToValueAtTime(0.34 * pkV, t + 0.002);
        og.gain.setTargetAtTime(0.0001, t + 0.004, 0.045);
        o.connect(og); og.connect(room);
        try { o.start(t); o.stop(t + 0.28); } catch { /* noop */ }
        this.trackVoice([o], og, [o, og], t + 0.28);
        this.noiseBurst(t, 0.17, 1350, 'highpass', 0.4 * pkV, room, true);
        this.noiseBurst(t, 0.06, 3200, 'bandpass', 0.18 * pkV, room);
        return;
      }
      case 'clap': {
        const src = ctx.createBufferSource(); src.buffer = this.pinkNoise!;
        const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1180; bp.Q.value = 1.45;
        const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 650;
        const g = ctx.createGain();
        bp.Q.value = 1.05;
        const pk = 2.05 * pkV;
        g.gain.setValueAtTime(0.0001, t);
        for (const off of [0, 0.01, 0.02]) {
          g.gain.setValueAtTime(pk, t + off);
          g.gain.exponentialRampToValueAtTime(pk * 0.32, t + off + 0.008);
        }
        g.gain.setValueAtTime(pk * 0.55, t + 0.028);
        g.gain.setTargetAtTime(0.0001, t + 0.03, 0.075);
        src.connect(bp); bp.connect(hp); hp.connect(g); g.connect(room);
        try { src.start(t); src.stop(t + 0.65); } catch { /* noop */ }
        this.trackVoice([src], g, [src, bp, hp, g], t + 0.65);
        return;
      }
      case 'rim': {
        const o = ctx.createOscillator(); o.type = 'triangle';
        o.frequency.setValueAtTime(540, t); o.frequency.exponentialRampToValueAtTime(410, t + 0.025);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.3 * pkV, t + 0.001);
        g.gain.setTargetAtTime(0.0001, t + 0.002, 0.012);
        o.connect(g); g.connect(dry);
        try { o.start(t); o.stop(t + 0.1); } catch { /* noop */ }
        this.trackVoice([o], g, [o, g], t + 0.1);
        this.noiseBurst(t, 0.03, 2000, 'bandpass', 0.2 * pkV, dry);
        return;
      }
      case 'chh':
      case 'ohh': {
        if (this.openHatVoice) {
          try { this.openHatVoice.stopAt(t, 0.018); } catch { /* noop */ }
          this.openHatVoice = null;
        }
        const isOpen = voiceName === 'ohh';
        const out = ctx.createGain();
        // 按轨道主音高为基准做采样式变速变调：ratio=1（单音高标准镲）时参数与经典踩镲完全一致
        const ref = hatRefMidi ?? (isOpen ? 46 : 42);
        const ratio = Math.min(2.2, Math.max(0.45, Math.pow(2, (midi - ref) / 12)));
        const pk = (isOpen ? 0.42 : 0.36) * pkV;
        const tau = (isOpen ? 0.12 : 0.022) / Math.pow(ratio, 0.35);
        out.gain.setValueAtTime(0.0001, t);
        out.gain.linearRampToValueAtTime(pk, t + 0.0015);
        out.gain.setTargetAtTime(0.0001, t + 0.003, tau);

        const metal = ctx.createOscillator(); metal.setPeriodicWave(this.waves.metal); metal.frequency.value = 305 * ratio;
        const mf = ctx.createBiquadFilter(); mf.type = 'highpass'; mf.frequency.value = Math.min(13500, 6800 * Math.pow(ratio, 0.55));
        metal.connect(mf); mf.connect(out);

        const nz = ctx.createBufferSource(); nz.buffer = this.whiteNoise!;
        const nf = ctx.createBiquadFilter(); nf.type = 'highpass'; nf.frequency.value = Math.min(14000, 8000 * Math.pow(ratio, 0.5));
        nz.connect(nf); nf.connect(out);

        out.connect(isOpen ? room : dry);
        const end = t + (isOpen ? Math.min(1.3, 0.95 / Math.pow(ratio, 0.3)) : 0.2);
        for (const s of [metal, nz]) { try { s.start(t); s.stop(end); } catch { /* noop */ } }
        const v = this.trackVoice([metal, nz], out, [metal, nz, mf, nf, out], end);
        if (isOpen) this.openHatVoice = v;
        return;
      }
      case 'tomL':
      case 'tomM':
      case 'tomH': {
        const base = voiceName === 'tomL' ? 105 : voiceName === 'tomM' ? 145 : 195;
        const refMidi = voiceName === 'tomL' ? 43 : voiceName === 'tomM' ? 45 : 48;
        const f0 = Math.min(320, Math.max(65, base * Math.pow(2, (midi - refMidi) / 36)));
        const o = ctx.createOscillator(); o.type = 'sine';
        o.frequency.setValueAtTime(f0 * 1.45, t); o.frequency.exponentialRampToValueAtTime(f0, t + 0.055);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.52 * pkV, t + 0.003);
        g.gain.setTargetAtTime(0.0001, t + 0.006, 0.1);
        o.connect(g); g.connect(room);
        try { o.start(t); o.stop(t + 0.58); } catch { /* noop */ }
        this.trackVoice([o], g, [o, g], t + 0.58);
        this.noiseBurst(t, 0.03, 900, 'bandpass', 0.1 * pkV, room, true);
        return;
      }
      case 'crash': {
        const metal = ctx.createOscillator(); metal.setPeriodicWave(this.waves.metal); metal.frequency.value = 270;
        const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 4200;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.19 * pkV, t + 0.004);
        g.gain.setTargetAtTime(0.0001, t + 0.01, 0.42);
        metal.connect(hp); hp.connect(g); g.connect(room);

        const nz = ctx.createBufferSource(); nz.buffer = this.whiteNoise!;
        const nhp = ctx.createBiquadFilter(); nhp.type = 'highpass'; nhp.frequency.value = 5000;
        nz.connect(nhp); nhp.connect(g);

        const end = t + 2.2;
        for (const s of [metal, nz]) { try { s.start(t); s.stop(end); } catch { /* noop */ } }
        this.trackVoice([metal, nz], g, [metal, nz, hp, nhp, g], end);
        return;
      }
      case 'ride': {
        const metal = ctx.createOscillator(); metal.setPeriodicWave(this.waves.metal); metal.frequency.value = 420;
        const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 8600; bp.Q.value = 1.2;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.13 * pkV, t + 0.002);
        g.gain.setTargetAtTime(0.0001, t + 0.005, 0.26);
        metal.connect(bp); bp.connect(g); g.connect(dry);
        try { metal.start(t); metal.stop(t + 1.25); } catch { /* noop */ }
        this.trackVoice([metal], g, [metal, bp, g], t + 1.25);
        return;
      }
      case 'perc':
      default: {
        const f = Math.max(220, Math.min(1400, 420 + (midi - 60) * 22));
        const o = ctx.createOscillator(); o.type = 'sine';
        o.frequency.setValueAtTime(f * 1.35, t); o.frequency.exponentialRampToValueAtTime(f, t + 0.03);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.3 * pkV, t + 0.002);
        g.gain.setTargetAtTime(0.0001, t + 0.004, 0.035);
        o.connect(g); g.connect(room);
        try { o.start(t); o.stop(t + 0.24); } catch { /* noop */ }
        this.trackVoice([o], g, [o, g], t + 0.24);
        return;
      }
    }
  }

  // ── 文件装载 ──
  private cacheCategory(filePath: string, name: string): void {
    if (this.categoryCache.has(filePath)) {
      this.categoryCache.delete(filePath);
    } else if (this.categoryCache.size >= MidiPlaybackEngine.MAX_CATEGORY_CACHE) {
      const oldest = this.categoryCache.keys().next().value;
      if (oldest !== undefined) this.categoryCache.delete(oldest);
    }
    this.categoryCache.set(filePath, name);
  }

  private async resolveCategory(filePath: string, explicit?: string, sampleId?: number): Promise<string> {
    if (explicit) {
      this.cacheCategory(filePath, explicit);
      return explicit;
    }
    if (this.categoryCache.has(filePath)) return this.categoryCache.get(filePath)!;
    try {
      if (sampleId) {
        const s: any = await ipcClient.getSampleById(sampleId);
        const name: string = s?.category?.name || '';
        this.cacheCategory(filePath, name);
        return name;
      }
    } catch { /* ignore */ }
    return '';
  }

  private async loadSong(filePath: string, opts?: MidiLoadOptions): Promise<{ song: ParsedMidiSong; plan: PlaybackPlan; categoryName: string }> {
    let song = this.songCache.get(filePath);
    if (!song) {
      const ab = await ipcClient.getAudioBuffer(filePath);
      if (!ab || (ab.byteLength || 0) < 14) throw new Error(tr('MIDI 文件读取为空', 'MIDI file is empty'));
      song = parseMidiFileData(ab);
      if (this.songCache.size >= 32) {
        const oldest = this.songCache.keys().next().value;
        if (oldest) this.songCache.delete(oldest);
      }
      this.songCache.set(filePath, song);
    }
    const categoryName = await this.resolveCategory(filePath, opts?.categoryName, opts?.sampleId ?? this.sampleId ?? undefined);
    const plan = buildPlaybackPlan(song, {
      fileName: filePath.split(/[\\/]/).pop() || filePath,
      categoryName,
      override: this.override,
    });
    return { song, plan, categoryName };
  }

  async preload(filePath: string, opts?: MidiLoadOptions): Promise<void> {
    await this.loadSong(filePath, opts);
  }

  async play(filePath: string, opts?: MidiLoadOptions): Promise<void> {
    resumeSharedAudio();
    this.ensureContext();

    // 同一文件已在播放 -> 切换为暂停（与 Howl 行为一致）
    if (this.filePath === filePath && this.playing && this.song) {
      this.pause();
      return;
    }

    const token = ++this.loadSeq;
    this.playIntentToken = token;

    this.stopInternal(false);

    this.filePath = filePath;
    this.fileName = filePath.split(/[\\/]/).pop() || filePath;
    this.sampleId = opts?.sampleId ?? null;
    this.anchorPos = opts?.startSec ?? 0;
    // 清空上一首的 song/plan 并标记 loading，防止 UI 轮询把加载期误判成“自然结束”
    this.song = null;
    this.plan = null;
    this.loading = true;
    this.emitState();

    try {
      const { song, plan, categoryName } = await this.loadSong(filePath, opts);
      if (token !== this.playIntentToken) return; // 加载期间被用户暂停/切换，不自动发声

      this.song = song;
      this.plan = plan;
      this.categoryName = categoryName;
      this.loading = false;
      const firstNoteTime = plan.events.length > 0 ? plan.events[0].time : 0;
      this.startOffsetSec = firstNoteTime > 0.15 ? Math.max(0, firstNoteTime - 0.015) : 0;
      const requested = this.pendingSeekSec !== null ? this.pendingSeekSec : (opts?.startSec ?? 0);
      this.pendingSeekSec = null;
      let startSec = requested < 0.05 && this.startOffsetSec > 0 ? this.startOffsetSec : requested;
      startSec = Math.max(0, Math.min(plan.duration, startSec));

      if (opts?.autoplay === false) {
        this.playing = false;
        this.anchorPos = startSec;
        this.emitState();
        return;
      }
      this.startTransportFrom(startSec);
    } catch (err) {
      logger.error('[MidiEngine] Failed to play MIDI:', err);
      if (token === this.playIntentToken) {
        this.loading = false;
        this.playing = false;
        this.song = null;
        this.plan = null;
        this.emitState();
      }
      throw err;
    }
  }

  private startTransportFrom(songSec: number): void {
    const ctx = this.ensureContext();
    this.stopVoices(0.012);

    const dur = this.plan?.duration || this.song?.duration || 0;
    const bounds = this.getLoopBounds();
    if (bounds) {
      let startSec = songSec;
      if (startSec < bounds.a || startSec >= bounds.b) startSec = bounds.a;
      // 周期锚点放在 loopA，ctx 时间回推以支持从循环中间起播
      const offsetFromA = startSec - bounds.a;
      this.anchorPos = startSec;
      this.anchorCtxTime = ctx.currentTime + 0.02;
      this.loopAnchorCtx = ctx.currentTime + 0.02 - offsetFromA / this.playbackRate;
      this.loopFirstIndex = this.findFirstIndexAtOrAfter(bounds.a);
      this.evIndex = this.findFirstIndexAtOrAfter(startSec);
      this.playing = true;
      this.ensureTimer();
      this.runSchedulePass();
      this.emitState();
      return;
    }

    let startSec = Math.max(0, songSec);
    if (dur > 0 && startSec >= dur - 0.01) startSec = 0;
    this.anchorPos = startSec;
    this.anchorCtxTime = ctx.currentTime + 0.02;
    this.evIndex = this.findFirstIndexAtOrAfter(startSec);
    this.playing = true;
    this.ensureTimer();
    this.runSchedulePass();
    this.emitState();
  }

  pause(): void {
    if (!this.song && !this.filePath) return;
    ++this.playIntentToken;
    ++this.loadSeq;
    const pos = this.getPosition();
    this.stopInternal(false);
    this.anchorPos = pos;
    this.emitState();
  }

  resume(): void {
    if (!this.filePath) return;
    resumeSharedAudio();
    ++this.playIntentToken;
    const dur = this.plan?.duration || this.song?.duration || 0;
    const pos = dur > 0 && this.anchorPos >= dur - 0.02 ? 0 : this.anchorPos;
    this.startTransportFrom(pos);
  }

  stop(): void {
    ++this.loadSeq;
    ++this.playIntentToken;
    this.pendingSeekSec = null;
    this.stopInternal(true);
    this.anchorPos = 0;
    this.emitState();
  }

  private stopInternal(resetPosition: boolean): void {
    this.stopTimer();
    this.stopVoices(0.012);
    this.playing = false;
    this.loading = false;
    if (resetPosition) this.anchorPos = 0;
  }

  private stopVoices(fadeSec: number): void {
    const ctx = this.ctx;
    const now = ctx ? ctx.currentTime : 0;
    for (const v of this.activeVoices) {
      try { v.stopAt(now, fadeSec); } catch { /* noop */ }
    }
    this.activeVoices.clear();
    this.openHatVoice = null;
  }

  seek(sec: number): number {
    if (!this.filePath) return 0;
    if (!this.song || !this.plan) {
      this.pendingSeekSec = Math.max(0, sec);
      this.anchorPos = this.pendingSeekSec;
      this.emitState();
      return this.anchorPos;
    }
    const dur = this.plan.duration || 1;
    let target = Math.max(0, Math.min(dur, sec));
    if (target < 0.05 && this.startOffsetSec > 0) target = this.startOffsetSec;
    this.anchorPos = target;
    if (this.playing) {
      this.startTransportFrom(target);
      this.triggerSustainedAt(target);
    }
    this.emitState();
    return this.getPosition();
  }

  private triggerSustainedAt(target: number): void {
    if (!this.plan || !this.ctx) return;
    const events = this.plan.events;
    const sustained: PlayNoteEvent[] = [];
    // 从游标位置向前回看有限区间
    const startIdx = Math.max(0, this.evIndex - 800);
    for (let i = startIdx; i < this.evIndex && i < events.length; i++) {
      const e = events[i];
      if (e.time < target && e.time + e.dur > target + 0.03) sustained.push(e);
    }
    const chosen = sustained.slice(-20);
    for (const e of chosen) {
      const rem = Math.min(2.5, e.dur - (target - e.time));
      if (rem > 0.05) this.triggerNote(e, this.ctx.currentTime + 0.025, rem);
    }
  }

  setVolume(volume: number): void {
    const v = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 0.75;
    this.volume = v;
    if (this.masterGain && this.ctx) {
      try {
        this.masterGain.gain.cancelScheduledValues(this.ctx.currentTime);
        this.masterGain.gain.setTargetAtTime(Math.pow(v, 1.5) * 1.4, this.ctx.currentTime, 0.015);
      } catch { /* noop */ }
    }
  }

  setPlaybackRate(rate: number): void {
    const r = Number.isFinite(rate) ? Math.max(0.25, Math.min(4, rate)) : 1;
    if (Math.abs(r - this.playbackRate) < 0.001) return;
    if (this.playing) {
      const pos = this.getPosition();
      this.playbackRate = r;
      this.startTransportFrom(pos);
    } else {
      this.playbackRate = r;
    }
  }

  setLoop(loop: boolean): void {
    if (this.loopEnabled === loop) return;
    this.loopEnabled = loop;
    if (this.playing) this.startTransportFrom(this.getPosition());
  }

  setABLoop(start: number | null, end: number | null, active: boolean): void {
    const next = active && start !== null && end !== null && end > start + 0.05 ? { start, end } : null;
    const prevKey = this.abLoop ? `${this.abLoop.start}:${this.abLoop.end}` : '';
    const nextKey = next ? `${next.start}:${next.end}` : '';
    this.abLoop = next;
    if (this.playing && prevKey !== nextKey) this.startTransportFrom(this.getPosition());
  }

  setInstrumentOverride(choice: TimbreChoice): void {
    if (this.override === choice) return;
    this.override = choice;
    if (this.song && this.filePath) {
      const pos = this.getPosition();
      this.plan = buildPlaybackPlan(this.song, {
        fileName: this.fileName,
        categoryName: this.categoryName || this.categoryCache.get(this.filePath) || '',
        override: this.override,
      });
      if (this.playing) this.startTransportFrom(pos);
      this.emitState();
    }
  }

  getInstrumentOverride(): TimbreChoice {
    return this.override;
  }

  getCurrentTimbres(): TimbreId[] {
    return this.plan ? this.plan.timbresUsed : [];
  }

  getSongInfo(): { duration: number; bpm: number | null; timbres: TimbreId[] } | null {
    if (!this.plan || !this.song) return null;
    return { duration: this.plan.duration, bpm: this.plan.tempoBpm || this.song.tempoBpm, timbres: this.plan.timbresUsed };
  }

  isLoaded(filePath: string): boolean {
    return this.filePath === filePath && !!this.song && !!this.plan;
  }

  isPlaying(filePath?: string): boolean {
    return filePath ? (this.filePath === filePath && this.playing) : this.playing;
  }

  getClock(): MidiClockSnapshot {
    return {
      position: this.getPosition(),
      duration: this.plan?.duration || this.song?.duration || 0,
      playing: this.playing,
      loading: this.loading,
      filePath: this.filePath,
    };
  }

  getPosition(): number {
    if (!this.song && !this.plan) return Math.max(0, this.anchorPos);
    const dur = this.plan?.duration || this.song?.duration || 0;
    if (!this.playing || !this.ctx) return Math.max(0, Math.min(dur, this.anchorPos));

    const bounds = this.getLoopBounds();
    if (bounds) {
      const span = bounds.b - bounds.a;
      // 以本次起播点为锚，避免循环锚点 +20ms 前瞻偏移导致首帧负余数绕回循环末尾
      const raw = this.anchorPos + Math.max(0, this.ctx.currentTime - this.anchorCtxTime) * this.playbackRate;
      const rel = ((raw - bounds.a) % span + span) % span;
      return bounds.a + rel;
    }
    const pos = this.anchorPos + (this.ctx.currentTime - this.anchorCtxTime) * this.playbackRate;
    return Math.max(0, Math.min(dur, pos));
  }

  private getLoopBounds(): { a: number; b: number } | null {
    const dur = this.plan?.duration || this.song?.duration || 0;
    if (dur <= 0) return null;
    if (this.abLoop && this.abLoop.end > this.abLoop.start + 0.05) {
      return { a: Math.max(0, this.abLoop.start), b: Math.min(dur, this.abLoop.end) };
    }
    if (this.loopEnabled) return { a: Math.min(this.startOffsetSec, dur * 0.5), b: dur };
    return null;
  }

  private findFirstIndexAtOrAfter(songSec: number): number {
    const arr = this.plan?.events;
    if (!arr || arr.length === 0) return 0;
    let lo = 0, hi = arr.length - 1, ans = arr.length;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid].time >= songSec - 1e-4) { ans = mid; hi = mid - 1; }
      else lo = mid + 1;
    }
    return ans;
  }

  private ensureTimer(): void {
    if (this.timer != null) return;
    this.timer = setInterval(() => {
      try { this.runSchedulePass(); } catch (e) { logger.warn('[MidiEngine] schedule error', e); }
    }, TICK_INTERVAL_MS);
  }

  private stopTimer(): void {
    if (this.timer != null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private scheduleEventsUpTo(limitSongSec: number, cycleAnchorCtx: number, cycleAnchorSong: number): void {
    if (!this.plan || !this.ctx) return;
    const events = this.plan.events;
    const rate = this.playbackRate;
    const nowCtx = this.ctx.currentTime;
    let count = 0;
    while (this.evIndex < events.length && events[this.evIndex].time <= limitSongSec + 1e-5 && count < 2048) {
      const ev = events[this.evIndex++];
      const when = cycleAnchorCtx + (ev.time - cycleAnchorSong) / rate;
      this.triggerNote(ev, Math.max(nowCtx, when));
      count++;
    }
  }

  private runSchedulePass(): void {
    if (!this.playing || !this.ctx || !this.plan) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const dur = this.plan.duration;
    if (dur <= 0) { this.finishNaturally(); return; }

    const bounds = this.getLoopBounds();
    if (bounds) {
      const spanSong = bounds.b - bounds.a;
      if (spanSong <= 0.05) { this.finishNaturally(); return; }
      const spanCtx = spanSong / this.playbackRate;

      let safety = 0;
      while (this.loopAnchorCtx + spanCtx <= now && safety++ < 64) {
        this.loopAnchorCtx += spanCtx;
        this.evIndex = this.loopFirstIndex;
      }

      safety = 0;
      while (safety++ < 64) {
        const horizonCtx = now + LOOKAHEAD_SEC;
        const horizonSong = bounds.a + (horizonCtx - this.loopAnchorCtx) * this.playbackRate;
        if (horizonSong >= bounds.b - 1e-5) {
          this.scheduleEventsUpTo(bounds.b, this.loopAnchorCtx, bounds.a);
          this.loopAnchorCtx += spanCtx;
          this.evIndex = this.loopFirstIndex;
          if (now + LOOKAHEAD_SEC < this.loopAnchorCtx) break;
          continue;
        }
        this.scheduleEventsUpTo(horizonSong, this.loopAnchorCtx, bounds.a);
        break;
      }
      return;
    }

    const pos = this.anchorPos + (now - this.anchorCtxTime) * this.playbackRate;
    if (pos >= dur) {
      this.finishNaturally();
      return;
    }
    const horizonSong = this.anchorPos + (now + LOOKAHEAD_SEC - this.anchorCtxTime) * this.playbackRate;
    this.scheduleEventsUpTo(Math.min(dur, horizonSong), this.anchorCtxTime, this.anchorPos);
  }

  private finishNaturally(): void {
    this.stopTimer();
    this.stopVoices(0.18);
    this.playing = false;
    this.anchorPos = 0;
    this.emitState();
    for (const cb of this.endListeners) {
      try { cb(); } catch { /* noop */ }
    }
  }
}

export const midiEngine = new MidiPlaybackEngine();


