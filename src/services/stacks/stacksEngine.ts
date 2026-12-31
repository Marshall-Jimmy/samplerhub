/**
 * Stacks 实时叠层播放引擎（全应用单例）。
 *
 * - 所有声音接入共享 masterRack（与 MIDI 引擎、模组共用母线限幅与模组效果链）
 * - Loop 层：离线 WSOLA 精确 warp 到当前 BPM 与拍数，按 AudioContext 时钟相位对齐循环
 * - BPM 拖动：立即用 playbackRate 平滑变速（手感零延迟），停顿 260ms 后后台重 warp 精确对齐
 * - One-shot 层：按角色内置鼓点节奏用前瞻调度器（25ms tick / 120ms 前瞻）精确排点触发
 * - 同步试听：逛在线采样或 AI 选样时，点试听可自动对齐当前 Stack 的 BPM / 拍点 / 调性叠进来听
 */
import { logger } from '../../utils/logger';
import { tr } from '../../i18n/uiLang';
import { getSharedAudioContext, resumeSharedAudio, connectToMasterRack } from '../audio/masterRack';
import { fetchOnlineAudioBuffer, audioBufferToChannels } from './onlineStacksSource';
import { getWarpedAudioBuffer } from './warpLoopAsync';
import { computeLayerSemitones, getLayerLoopBeats, getLayerOneShotPattern, inferRoleFromSample, isOneShotLayer, makeStackLayer, parseSampleBpm } from './stackTheory';
import { useStacksStore } from './stacksStore';
import type { OnlineSampleItem, StackLayer, StackProject } from './stackTypes';
import { usePlayerStore } from '../../stores/playerStore';

interface LayerRuntime {
  uid: string;
  gain: GainNode;
  panner: StereoPannerNode;
  analyser: AnalyserNode;
  loopSrc: AudioBufferSourceNode | null;
  loopSrcGain: GainNode | null;
  oneShotSources: Set<AudioBufferSourceNode>;
  buffer: AudioBuffer | null;
  warpedBpm: number;
  isOneShot: boolean;
  structSignature: string;
  loading: boolean;
  jobId: number;
}

export interface StacksEngineSnapshot {
  playing: boolean;
  bpm: number;
  positionBeats: number;
  masterVolume: number;
  levels: Record<string, number>;
  loadingUids: string[];
  loadErrors: Record<string, string>;
  syncingUid: string | null;
  syncedPreview: { id: string; name: string; sample: OnlineSampleItem } | null;
  metronome: boolean;
}

type Listener = () => void;

class StacksEngine {
  private ctx: AudioContext | null = null;
  private mixGain: GainNode | null = null;
  private previewGain: GainNode | null = null;

  private runtimes = new Map<string, LayerRuntime>();
  private currentProject: StackProject | null = null;
  private bpm = 120;
  private masterVolume = 0.9;
  private playing = false;
  private anchorBeat = 0;
  private anchorCtxTime = 0;

  private metronomeEnabled = false;
  private nextStep = 0;
  private lookaheadTimer: ReturnType<typeof setInterval> | null = null;
  private bpmRewarpTimer: ReturnType<typeof setTimeout> | null = null;
  private rafId: number | null = null;
  private lastNotifyAt = 0;
  private lastMetronomeBeat = -1;

  private levels: Record<string, number> = {};
  private loadErrors: Record<string, string> = {};
  private meterBuf = new Float32Array(1024);
  private listeners = new Set<Listener>();
  private started = false;

  private previewSrc: AudioBufferSourceNode | null = null;
  private previewSourceBpm = 120;
  private previewToken = 0;
  private syncedPreview: { id: string; name: string; sample: OnlineSampleItem } | null = null;
  private previewLoading = false;

  /** 确保引擎初始化并订阅 Store 变化 */
  start(): void {
    this.ensureAudio();
    if (this.started) return;
    this.started = true;
    this.currentProject = useStacksStore.getState().activeProject;
    this.bpm = this.currentProject.bpm;
    useStacksStore.subscribe((state, prev) => {
      const proj = state.activeProject;
      const prevProj = prev.activeProject;
      if (proj === prevProj) return;
      this.onProjectChange(proj, prevProj, state.revision !== prev.revision);
    });
    this.syncProject(this.currentProject);
    if (typeof window !== 'undefined') {
      window.addEventListener('samplerhub:pause-stacks', this.handleExternalPlay);
    }
  }

  private handleExternalPlay = (): void => {
    if (this.playing) this.pause();
  };

  private ensureAudio(): AudioContext {
    if (!this.ctx || !this.mixGain) {
      const ctx = getSharedAudioContext();
      const mix = ctx.createGain();
      mix.gain.value = this.masterVolume;
      connectToMasterRack(mix);

      const pg = ctx.createGain();
      pg.gain.value = 0.95;
      pg.connect(mix);

      this.ctx = ctx;
      this.mixGain = mix;
      this.previewGain = pg;
    }
    return this.ctx;
  }

  // ── Store 同步 ──────────────────────────────────────────────────────────────

  private onProjectChange(proj: StackProject, prev: StackProject, forceRevision: boolean): void {
    const bpmChanged = proj.bpm !== prev.bpm;
    const keyChanged = proj.targetKey !== prev.targetKey || forceRevision;
    const prevBpm = this.bpm;

    this.currentProject = proj;
    if (bpmChanged && this.playing && this.ctx) {
      // 更新节拍时钟锚点，保证位置连续不跳
      const pos = this.getPositionBeats();
      this.anchorBeat = pos;
      this.anchorCtxTime = this.ctx.currentTime;
    }
    this.bpm = proj.bpm;

    // 纯 BPM 变化：立即平滑调整所有循环源速率，并延迟精确重 warp
    if (bpmChanged && !keyChanged && !forceRevision) {
      this.applyLivePlaybackRates();
      this.applyMixGains();
      if (this.bpmRewarpTimer) clearTimeout(this.bpmRewarpTimer);
      this.bpmRewarpTimer = setTimeout(() => {
        this.bpmRewarpTimer = null;
        if (this.currentProject) this.rewarpLoopsForCurrentBpm();
      }, 260);
      void prevBpm;
      this.notify(true);
      return;
    }

    this.syncProject(proj);
  }

  private computeLayerLoopSpec(layer: StackLayer, bpm: number, targetKey: string) {
    const oneShot = isOneShotLayer(layer);
    const semis = computeLayerSemitones(layer, targetKey);
    const loopBeats = getLayerLoopBeats(layer);
    return { oneShot, semis, loopBeats, bpm };
  }

  private syncProject(proj: StackProject): void {
    const ctx = this.ensureAudio();
    const activeUids = new Set(proj.layers.map(l => l.uid));

    // 移除已删除的层
    for (const [uid, rt] of this.runtimes.entries()) {
      if (!activeUids.has(uid)) {
        this.disposeRuntime(rt, ctx.currentTime);
        this.runtimes.delete(uid);
        delete this.levels[uid];
        delete this.loadErrors[uid];
      }
    }

    for (const layer of proj.layers) {
      let rt = this.runtimes.get(layer.uid);
      if (!rt) rt = this.createRuntime(layer.uid, ctx);
      this.applyLayerPanAndGain(rt, layer, proj.layers);

      const spec = this.computeLayerLoopSpec(layer, proj.bpm, proj.targetKey);
      const sampleKey = layer.sample.source === 'recording'
        ? `rec:${layer.sample.extras?.filePath || layer.sample.id}`
        : `${layer.sample.source}:${layer.sample.id}:${layer.sample.previewUrl}`;
      const sig = spec.oneShot
        ? `oneshot|${sampleKey}`
        : `loop|${sampleKey}|semis=${spec.semis.toFixed(2)}|beats=${spec.loopBeats}`;

      if (rt.structSignature === sig && rt.buffer) continue;
      rt.structSignature = sig;
      const jobId = ++rt.jobId;
      rt.loading = true;

      void this.loadAndPrepareLayer(layer, spec.oneShot, spec.semis, spec.loopBeats, proj.bpm, proj.targetKey, sampleKey)
        .then((buf) => {
          if (rt!.jobId !== jobId) return;
          const curProj = this.currentProject;
          if (!curProj || !curProj.layers.some(l => l.uid === layer.uid)) return;
          rt!.buffer = buf;
          rt!.isOneShot = spec.oneShot;
          rt!.warpedBpm = curProj.bpm;
          rt!.loading = false;
          delete this.loadErrors[layer.uid];
          if (this.playing && !spec.oneShot) {
            this.startLoopSourceForRuntime(rt!, layer);
          }
          this.notify(true);
        })
        .catch((err) => {
          if (rt!.jobId !== jobId) return;
          rt!.loading = false;
          this.loadErrors[layer.uid] = (err as Error)?.message || tr('音源拉取失败', 'Failed to load audio source');
          logger.warn('[Stacks] layer prepare failed:', layer.sample.name, err);
          this.notify(true);
          // 后台自动重试一次（3 秒后，避开网络瞬时抖动；期间 jobId 未变才生效）
          setTimeout(() => {
            if (rt!.jobId === jobId && this.loadErrors[layer.uid] && this.currentProject?.layers.some(l => l.uid === layer.uid)) {
              this.retryLayer(layer.uid);
            }
          }, 3000);
        });
    }

    this.applyMixGains();
    this.notify(true);
    this.ensureRafLoop();
  }

  private async loadAndPrepareLayer(
    layer: StackLayer,
    oneShot: boolean,
    semis: number,
    loopBeats: number,
    bpm: number,
    targetKey: string,
    sampleKey: string,
  ): Promise<AudioBuffer> {
    void targetKey;
    const original = await fetchOnlineAudioBuffer(layer.sample);
    if (oneShot) return original;
    return getWarpedAudioBuffer(sampleKey, original, { semitones: semis, targetBeats: loopBeats, targetBpm: bpm, sourceBpm: parseSampleBpm(layer.sample) });
  }

  private createRuntime(uid: string, ctx: AudioContext): LayerRuntime {
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const panner = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.4;
    if (panner) {
      gain.connect(panner);
      panner.connect(analyser);
    } else {
      gain.connect(analyser);
    }
    analyser.connect(this.mixGain!);
    const rt: LayerRuntime = {
      uid,
      gain,
      panner: (panner || ({} as StereoPannerNode)),
      analyser,
      loopSrc: null,
      loopSrcGain: null,
      oneShotSources: new Set(),
      buffer: null,
      warpedBpm: this.bpm,
      isOneShot: false,
      structSignature: '',
      loading: false,
      jobId: 0,
    };
    if (!panner) (rt as unknown as { noPanner: boolean }).noPanner = true;
    this.runtimes.set(uid, rt);
    return rt;
  }

  private applyLayerPanAndGain(rt: LayerRuntime, layer: StackLayer, allLayers: StackLayer[]): void {
    if (this.ctx) {
      if (!(rt as unknown as { noPanner?: boolean }).noPanner) {
        rt.panner.pan.setTargetAtTime(layer.pan, this.ctx.currentTime, 0.02);
      }
    }
    const anySolo = allLayers.some(l => l.solo);
    const audible = !layer.muted && (anySolo ? layer.solo : true);
    const target = audible ? layer.volume : 0;
    if (this.ctx) rt.gain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.02);
  }

  private applyMixGains(): void {
    if (!this.ctx || !this.currentProject) return;
    const activeUids = new Set(this.currentProject.layers.map(l => l.uid));
    for (const layer of this.currentProject.layers) {
      const rt = this.runtimes.get(layer.uid);
      if (rt) this.applyLayerPanAndGain(rt, layer, this.currentProject.layers);
    }
    for (const [uid, rt] of this.runtimes.entries()) {
      if (!activeUids.has(uid)) rt.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.02);
    }
  }

  private applyLivePlaybackRates(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    for (const rt of this.runtimes.values()) {
      if (rt.loopSrc && !rt.isOneShot && rt.warpedBpm > 0) {
        rt.loopSrc.playbackRate.setTargetAtTime(this.bpm / rt.warpedBpm, now, 0.02);
      }
    }
    if (this.previewSrc && this.previewSourceBpm > 0) {
      this.previewSrc.playbackRate.setTargetAtTime(this.bpm / this.previewSourceBpm, now, 0.02);
    }
  }

  /** BPM 稳定后精确重 warp 所有 Loop，并在音频时钟上无缝切换播放缓冲 */
  private async rewarpLoopsForCurrentBpm(): Promise<void> {
    const proj = this.currentProject;
    if (!proj || !this.ctx) return;
    const targetBpm = proj.bpm;
    // 先把所有层的新 buffer 全部 warp 出来，再在同一音频时钟时刻统一切换（避免各层不同时刻切换造成短暂错位）
    const prepared = await Promise.all(proj.layers.map(async (layer) => {
      const rt = this.runtimes.get(layer.uid);
      if (!rt || rt.isOneShot) return null;
      const spec = this.computeLayerLoopSpec(layer, targetBpm, proj.targetKey);
      const sampleKey = layer.sample.source === 'recording'
        ? `rec:${layer.sample.extras?.filePath || layer.sample.id}`
        : `${layer.sample.source}:${layer.sample.id}:${layer.sample.previewUrl}`;
      const jobId = rt.jobId;
      try {
        const buf = await this.loadAndPrepareLayer(layer, false, spec.semis, spec.loopBeats, targetBpm, proj.targetKey, sampleKey);
        if (rt.jobId !== jobId || this.currentProject?.bpm !== targetBpm) return null;
        return { rt, buf, layer };
      } catch {
        return null;
      }
    }));
    if (!this.playing || this.currentProject?.bpm !== targetBpm) return;
    const tSwitch = this.ctx.currentTime + 0.04;
    for (const item of prepared) {
      if (!item) continue;
      item.rt.buffer = item.buf;
      item.rt.warpedBpm = targetBpm;
      item.rt.loading = false;
      this.startLoopSourceForRuntime(item.rt, item.layer, targetBpm, tSwitch);
    }
    this.notify(true);
  }

  // ── Loop 相位对齐播放 ───────────────────────────────────────────────────────

  private posBeatsAtTime(ctxTime: number): number {
    return this.playing ? this.anchorBeat + ((ctxTime - this.anchorCtxTime) * this.bpm) / 60 : this.anchorBeat;
  }

  private loopOffsetSec(buf: AudioBuffer, warpedBpm: number, beatsAtSwitch: number): number {
    const loopBeats = Math.max(0.25, (buf.duration * warpedBpm) / 60);
    const inLoop = ((beatsAtSwitch % loopBeats) + loopBeats) % loopBeats;
    const offset = (inLoop / loopBeats) * buf.duration;
    return Math.min(Math.max(0, offset), Math.max(0, buf.duration - 0.001));
  }

  private startLoopSourceForRuntime(rt: LayerRuntime, layer: StackLayer, explicitBpm?: number, tSwitchAt?: number): void {
    if (!this.ctx || !rt.buffer) return;
    void layer;
    const ctx = this.ctx;
    const bpm = explicitBpm ?? this.bpm;
    const now = ctx.currentTime;
    const xf = 0.012; // 12ms 交叉淡化，消除换源/重 warp 硬切爆音且相位零偏移
    const tSwitch = Math.max(now + 0.006, tSwitchAt ?? (now + 0.025));
    const tStart = Math.max(now, tSwitch - xf);

    // 新源在 [tStart, tSwitch] 淡入，在 tSwitch 精确走到目标相位
    const src = ctx.createBufferSource();
    src.buffer = rt.buffer;
    src.loop = true;
    src.loopStart = 0;
    src.loopEnd = rt.buffer.duration;
    src.playbackRate.value = bpm / Math.max(1, rt.warpedBpm);
    const srcGain = ctx.createGain();
    srcGain.gain.setValueAtTime(0, tStart);
    srcGain.gain.linearRampToValueAtTime(1, tStart < tSwitch ? tSwitch : tStart + 0.008);
    src.connect(srcGain);
    srcGain.connect(rt.gain);
    src.onended = () => {
      try { src.disconnect(); } catch { /* noop */ }
      try { srcGain.disconnect(); } catch { /* noop */ }
    };

    const posAtStart = this.posBeatsAtTime(tStart);
    const offset = this.loopOffsetSec(rt.buffer, rt.warpedBpm, posAtStart);
    const old = rt.loopSrc;
    const oldGain = rt.loopSrcGain;
    if (old) {
      try {
        if (oldGain) {
          oldGain.gain.cancelScheduledValues(now);
          oldGain.gain.setValueAtTime(oldGain.gain.value || 1, tStart);
          oldGain.gain.linearRampToValueAtTime(0, tSwitch);
        }
        old.stop(tSwitch + 0.005);
      } catch { /* noop */ }
      setTimeout(() => {
        try { old.disconnect(); } catch { /* noop */ }
        try { oldGain?.disconnect(); } catch { /* noop */ }
      }, 150);
    }

    rt.loopSrc = src;
    rt.loopSrcGain = srcGain;
    rt.warpedBpm = bpm;
    src.start(tStart, offset);
  }

  private disposeRuntime(rt: LayerRuntime, now: number): void {
    rt.jobId++;
    try { rt.gain.gain.cancelScheduledValues(now); } catch { /* noop */ }
    if (rt.loopSrc) {
      try { rt.loopSrc.stop(now + 0.05); } catch { /* noop */ }
      const old = rt.loopSrc;
      setTimeout(() => { try { old.disconnect(); } catch { /* noop */ } }, 120);
      rt.loopSrc = null;
    }
    if (rt.loopSrcGain) {
      try { rt.loopSrcGain.disconnect(); } catch { /* noop */ }
      rt.loopSrcGain = null;
    }
    for (const s of rt.oneShotSources) {
      try { s.stop(now); } catch { /* noop */ }
    }
    rt.oneShotSources.clear();
    setTimeout(() => {
      try { rt.gain.disconnect(); } catch { /* noop */ }
      try { rt.panner?.disconnect(); } catch { /* noop */ }
      try { rt.analyser.disconnect(); } catch { /* noop */ }
    }, 100);
  }

  // ── 前瞻调度器（One-shot 鼓点 + Metronome）────────────────────────────────────

  private startScheduler(): void {
    if (this.lookaheadTimer) return;
    this.nextStep = Math.ceil((this.getPositionBeats() - 0.001) / 0.25);
    this.lookaheadTimer = setInterval(() => this.schedulerTick(), 25);
  }

  private stopScheduler(): void {
    if (this.lookaheadTimer) {
      clearInterval(this.lookaheadTimer);
      this.lookaheadTimer = null;
    }
  }

  private schedulerTick(): void {
    if (!this.playing || !this.ctx) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const bpm = this.bpm;
    const posBeats = this.getPositionBeats();
    const horizonBeats = (0.12 * bpm) / 60;
    const proj = this.currentProject;
    if (!proj) return;

    let guard = 0;
    while ((this.nextStep * 0.25) < posBeats + horizonBeats && guard++ < 64) {
      const stepBeats = this.nextStep * 0.25;
      const tEvent = this.anchorCtxTime + ((stepBeats - this.anchorBeat) * 60) / bpm;
      const tSafe = Math.max(now + 0.004, tEvent);
      const beatInBar = ((stepBeats % 4) + 4) % 4;

      // 落后超过 0.2s 的旧步直接丢弃，避免 seek 后爆发连击
      if (now - tEvent < 0.2) {
        if (this.metronomeEnabled && Math.abs(stepBeats - Math.round(stepBeats)) < 0.001) {
          const isAccent = Math.abs(beatInBar) < 0.001;
          this.playClick(tSafe, isAccent);
          const beatInt = Math.round(stepBeats);
          if (beatInt !== this.lastMetronomeBeat) this.lastMetronomeBeat = beatInt;
        }

        for (const layer of proj.layers) {
          if (!isOneShotLayer(layer)) continue;
          const rt = this.runtimes.get(layer.uid);
          if (!rt || !rt.buffer || rt.loading) continue;
          const pattern = getLayerOneShotPattern(layer);
          if (!pattern.some(p => Math.abs(p - beatInBar) < 0.01)) continue;

          const semis = computeLayerSemitones(layer, proj.targetKey);
          const src = ctx.createBufferSource();
          src.buffer = rt.buffer;
          src.playbackRate.value = Math.pow(2, semis / 12);
          src.connect(rt.gain);
          src.onended = () => {
            rt.oneShotSources.delete(src);
            try { src.disconnect(); } catch { /* noop */ }
          };
          rt.oneShotSources.add(src);
          try { src.start(tSafe); } catch { /* noop */ }
        }
      }
      this.nextStep++;
    }
  }

  private playClick(time: number, accent: boolean): void {
    if (!this.ctx || !this.mixGain) return;
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(accent ? 1600 : 1100, time);
    g.gain.setValueAtTime(0.0001, time);
    g.gain.exponentialRampToValueAtTime(accent ? 0.24 : 0.14, time + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, time + 0.045);
    osc.connect(g);
    g.connect(this.mixGain);
    osc.start(time);
    osc.stop(time + 0.06);
    osc.onended = () => { try { osc.disconnect(); g.disconnect(); } catch { /* noop */ } };
  }

  /** 手动/自动重试某一层原采样加载（不换采样）：清除错误与签名强制重新拉取并后台无缝接入 */
  retryLayer(uid: string): void {
    const proj = this.currentProject || useStacksStore.getState().activeProject;
    const layer = proj.layers.find(l => l.uid === uid);
    if (!layer) return;
    const rt = this.runtimes.get(uid) || this.createRuntime(uid, this.ensureAudio());
    delete this.loadErrors[uid];
    rt.structSignature = '';
    this.notify(true);
    this.syncProject(proj);
  }

  retryAllFailed(): void {
    for (const uid of Object.keys(this.loadErrors)) this.retryLayer(uid);
  }

  // ── 播放控制 ────────────────────────────────────────────────────────────────

  play(): void {
    const ctx = this.ensureAudio();
    resumeSharedAudio();
    if (this.playing) return;
    try {
      const ps = usePlayerStore.getState();
      if (ps.isPlaying) ps.pause();
    } catch { /* noop */ }
    this.currentProject = useStacksStore.getState().activeProject;
    this.bpm = this.currentProject.bpm;
    this.playing = true;
    this.anchorCtxTime = ctx.currentTime + 0.02;
    this.lastMetronomeBeat = -1;
    this.applyMixGains();

    for (const layer of this.currentProject.layers) {
      const rt = this.runtimes.get(layer.uid);
      if (!rt || rt.isOneShot || !rt.buffer) continue;
      if (!rt.loopSrc) this.startLoopSourceForRuntime(rt, layer);
    }
    this.startScheduler();
    this.notify(true);
    this.ensureRafLoop();
  }

  pause(): void {
    if (!this.playing || !this.ctx) return;
    const pos = this.getPositionBeats();
    this.anchorBeat = pos;
    this.anchorCtxTime = this.ctx.currentTime;
    this.playing = false;
    this.stopAllSources();
    this.stopScheduler();
    this.stopSyncedPreview();
    this.notify(true);
  }

  stop(): void {
    if (this.ctx) {
      this.stopAllSources();
      this.anchorBeat = 0;
      this.anchorCtxTime = this.ctx.currentTime;
    } else {
      this.anchorBeat = 0;
    }
    this.playing = false;
    this.stopScheduler();
    this.stopSyncedPreview();
    this.notify(true);
  }

  toggle(): void {
    if (this.playing) this.pause(); else this.play();
  }

  private stopAllSources(): void {
    const now = this.ctx?.currentTime || 0;
    for (const rt of this.runtimes.values()) {
      if (rt.loopSrc) {
        try { rt.loopSrc.stop(now); } catch { /* noop */ }
        try { rt.loopSrc.disconnect(); } catch { /* noop */ }
        rt.loopSrc = null;
        rt.loopSrcGain = null;
      }
      for (const s of rt.oneShotSources) {
        try { s.stop(now); } catch { /* noop */ }
      }
      rt.oneShotSources.clear();
    }
    for (const rt of this.runtimes.values()) {
      for (const k of Object.keys(this.levels)) {
        if (k === rt.uid) this.levels[k] = 0;
      }
    }
  }

  setMetronome(enabled: boolean): void {
    this.metronomeEnabled = enabled;
    if (enabled) this.ensureRafLoop();
    this.notify(true);
  }

  setMasterVolume(vol: number): void {
    const clamped = Math.max(0, Math.min(1.5, vol));
    this.masterVolume = clamped;
    this.ensureAudio();
    if (this.mixGain && this.ctx) {
      this.mixGain.gain.setTargetAtTime(clamped, this.ctx.currentTime, 0.02);
    }
    this.notify(true);
  }

  getMasterVolume(): number {
    return this.masterVolume;
  }

  seekToBeat(beat: number): void {
    const safeBeat = Math.max(0, Number.isFinite(beat) ? beat : 0);
    this.anchorBeat = safeBeat;
    if (this.ctx) {
      this.anchorCtxTime = this.ctx.currentTime;
    }
    if (this.playing && this.currentProject && this.ctx) {
      this.nextStep = Math.ceil((safeBeat - 0.001) / 0.25);
      for (const layer of this.currentProject.layers) {
        const rt = this.runtimes.get(layer.uid);
        if (!rt || rt.isOneShot || !rt.buffer) continue;
        this.startLoopSourceForRuntime(rt, layer);
      }
    }
    this.notify(true);
  }

  isPlaying(): boolean {
    return this.playing;
  }

  getPositionBeats(): number {
    if (!this.ctx) return this.anchorBeat;
    return this.playing ? this.anchorBeat + ((this.ctx.currentTime - this.anchorCtxTime) * this.bpm) / 60 : this.anchorBeat;
  }

  // ── 同步试听（随当前 Stack 的 BPM/拍点/调性播放外部在线采样）────────────────────

  async playSyncedPreview(sample: OnlineSampleItem): Promise<boolean> {
    this.start();
    if (!this.playing || !this.ctx || !this.previewGain) return false;

    if (this.syncedPreview?.id === sample.id && (this.previewSrc || this.previewLoading)) {
      this.stopSyncedPreview();
      return true;
    }

    // 避免与主播放器 Howler 叠加打架
    const ps = usePlayerStore.getState();
    if (ps.isPlaying) ps.pause();

    this.stopSyncedPreview();
    const token = ++this.previewToken;
    this.previewLoading = true;
    this.notify(true);
    try {
      const role = inferRoleFromSample(sample);
      const probe = makeStackLayer(sample, role);
      const proj = this.currentProject || useStacksStore.getState().activeProject;
      const semis = computeLayerSemitones(probe, proj.targetKey);
      const loopBeats = getLayerLoopBeats(probe);
      const bpmAtStart = this.bpm;
      const original = await fetchOnlineAudioBuffer(sample);
      const warped = await getWarpedAudioBuffer(
        `preview:${sample.source}:${sample.id}:${sample.previewUrl}`,
        original,
        { semitones: semis, targetBeats: loopBeats, targetBpm: bpmAtStart, sourceBpm: parseSampleBpm(sample) },
      );
      if (token !== this.previewToken || !this.playing || !this.ctx || !this.previewGain) {
        if (token === this.previewToken) this.previewLoading = false;
        return false;
      }

      const ctx = this.ctx;
      const now = ctx.currentTime;
      const posBeats = this.getPositionBeats();
      const nextBeat = Math.ceil(posBeats + 0.015);
      const tStart = Math.max(now + 0.01, this.anchorCtxTime + ((nextBeat - this.anchorBeat) * 60) / this.bpm);

      const src = ctx.createBufferSource();
      src.buffer = warped;
      src.loop = true;
      src.loopStart = 0;
      src.loopEnd = warped.duration;
      src.playbackRate.value = this.bpm / bpmAtStart;
      src.connect(this.previewGain);
      src.onended = () => {
        try { src.disconnect(); } catch { /* noop */ }
      };
      this.previewSourceBpm = bpmAtStart;
      const offset = this.loopOffsetSec(warped, bpmAtStart, nextBeat);
      src.start(tStart, offset);

      this.previewSrc = src;
      this.previewLoading = false;
      this.syncedPreview = { id: sample.id, name: sample.name, sample };
      this.notify(true);
      this.ensureRafLoop();
      return true;
    } catch (err) {
      if (token === this.previewToken) {
        this.previewLoading = false;
        this.previewSrc = null;
        this.syncedPreview = null;
        this.notify(true);
      }
      throw err;
    }
  }

  stopSyncedPreview(): void {
    this.previewToken++;
    this.previewLoading = false;
    if (this.previewSrc) {
      try { this.previewSrc.stop(); } catch { /* noop */ }
      try { this.previewSrc.disconnect(); } catch { /* noop */ }
      this.previewSrc = null;
    }
    if (this.syncedPreview) {
      this.syncedPreview = null;
      this.notify(true);
    }
  }

  getSnapshot(): StacksEngineSnapshot {
    const loadingUids: string[] = [];
    for (const [uid, rt] of this.runtimes.entries()) {
      if (rt.loading) loadingUids.push(uid);
    }
    return {
      playing: this.playing,
      bpm: this.bpm,
      positionBeats: this.getPositionBeats(),
      masterVolume: this.masterVolume,
      levels: this.levels,
      loadingUids,
      loadErrors: { ...this.loadErrors },
      syncingUid: null,
      syncedPreview: this.syncedPreview,
      metronome: this.metronomeEnabled,
    };
  }

  subscribe(fn: Listener): () => void {
    this.start();
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  private notify(force = false): void {
    const now = performance.now();
    if (!force && now - this.lastNotifyAt < 35) return;
    this.lastNotifyAt = now;
    for (const fn of this.listeners) {
      try { fn(); } catch { /* noop */ }
    }
  }

  private ensureRafLoop(): void {
    if (this.rafId !== null) return;
    const tick = () => {
      this.rafId = null;
      if (!this.playing) return; // 停止时无需空转
      for (const rt of this.runtimes.values()) {
        rt.analyser.getFloatTimeDomainData(this.meterBuf);
        let peak = 0;
        for (let i = 0; i < this.meterBuf.length; i++) {
          const a = Math.abs(this.meterBuf[i]);
          if (a > peak) peak = a;
        }
        const prev = this.levels[rt.uid] || 0;
        this.levels[rt.uid] = peak > prev ? peak : prev * 0.86;
      }
      this.notify(false);
      this.rafId = requestAnimationFrame(tick);
    };
    if (typeof requestAnimationFrame === 'function') {
      this.rafId = requestAnimationFrame(tick);
    }
  }
}

export const stacksEngine = new StacksEngine();

/** 供 Stacks 页面或导出入口预热并读取 layer 音频峰值（波形图） */
export function extractPeaksFromChannels(channels: Float32Array[], buckets = 96): number[] {
  if (!channels.length) return Array.from({ length: buckets }, () => 0.2);
  const n = channels[0].length;
  if (!n) return Array.from({ length: buckets }, () => 0.1);
  const out: number[] = [];
  const step = Math.max(1, Math.floor(n / buckets));
  for (let b = 0; b < buckets; b++) {
    let max = 0;
    const start = b * step;
    const end = Math.min(n, start + step);
    for (let i = start; i < end; i++) {
      for (const ch of channels) {
        const v = Math.abs(ch[i] || 0);
        if (v > max) max = v;
      }
    }
    out.push(Math.min(1, max));
  }
  return out;
}

export function channelsOfAudioBuffer(buf: AudioBuffer): Float32Array[] {
  return audioBufferToChannels(buf);
}
