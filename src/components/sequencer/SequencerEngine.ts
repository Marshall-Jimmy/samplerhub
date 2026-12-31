/**
 * SequencerEngine - 步进音序器播放引擎（用于 SequencerPage）
 * 基于 Web Audio API 的精确调度
 */

import { Track, TimeSignature } from '../../stores/sequencerStore';
import { AudioContextManager } from '../../services/audioContextManager';
import { MixerBusRack, type RackChannelState, type RackEffectsState } from '../../services/audioEngine/mixerBus';

interface ActiveSourceEntry {
  source: AudioBufferSourceNode;
  gainNode: GainNode;
}

export class SequencerEngine {
  private context: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private delayNode: DelayNode | null = null;
  private delayGain: GainNode | null = null;
  private rack: MixerBusRack | null = null;
  private lastMaster = 0.8;
  private lastChannels: RackChannelState[] = [];
  private lastEffects: RackEffectsState = { delayTime: 0.3, delayFeedback: 0.3, delayMix: 0.12, reverbMix: 0.12 };
  private isPlaying = false;
  private currentStep = 0;
  private tracks: Track[] = [];
  private bpm = 120;
  private swing = 0;
  private timeSignature: TimeSignature = '4/4';
  private buffers: Map<string, AudioBuffer> = new Map();
  /** Tracks which source filePath produced each track's cached AudioBuffer. */
  private bufferPaths: Map<string, string> = new Map();
  // 允许多个音源同时存在，用数组存储同一轨道的所有活跃音源
  private activeSources: Map<string, ActiveSourceEntry[]> = new Map();
  private loopSources: Map<string, { source: AudioBufferSourceNode; gainNode: GainNode; buffer: AudioBuffer }> = new Map();
  private onStepCallback: ((step: number) => void) | null = null;
  private nextNoteTime = 0;
  private scheduleAheadTime = 0.25; // 增大预调度窗口，避免 32 步模式下调度不及时
  private lookahead = 25;
  private timerId: number | null = null;
  // 用 Set 存储待执行的 timeout ID，已执行的自动清理，避免数组无限增长
  private scheduledTimeouts: Set<number> = new Set();

  async initialize(): Promise<void> {
    this.context = AudioContextManager.getContext();
    this.masterGain = AudioContextManager.getMasterGain();
    AudioContextManager.acquire();
    if (!this.rack) {
      this.rack = new MixerBusRack(this.context);
      this.rack.sync(this.lastChannels, this.lastMaster, this.lastEffects);
    }
  }

  private toRackChannels(tracks: Track[]): RackChannelState[] {
    return tracks.map(t => ({
      id: t.id,
      volume: t.velocity,
      pan: t.pan,
      delaySend: t.delaySend,
      reverbSend: t.reverbSend,
      muted: t.muted,
      solo: t.solo,
    }));
  }

  syncMixer(channels: RackChannelState[], masterVolume: number, effects: RackEffectsState): void {
    this.lastChannels = channels;
    this.lastMaster = masterVolume;
    this.lastEffects = effects;
    this.rack?.sync(channels, masterVolume, effects);
  }

  getLevels(): Record<string, number> {
    return this.rack ? this.rack.getLevels() : {};
  }

  getContext(): AudioContext | null {
    return this.context;
  }

  setOnStep(callback: (step: number) => void): void {
    this.onStepCallback = callback;
  }

  setBpm(bpm: number): void {
    this.bpm = bpm;
  }

  setSwing(swing: number): void {
    this.swing = Number.isFinite(swing) ? Math.min(100, Math.max(0, swing)) : 0;
  }

  setTimeSignature(ts: TimeSignature): void {
    this.timeSignature = ts;
    if (this.currentStep >= this.getTotalSteps()) this.currentStep = 0;
  }

  setMasterVolume(volume: number): void {
    this.lastMaster = volume;
    this.rack?.setMasterVolume(volume);
  }

  hasBuffer(id: string): boolean {
    return this.buffers.has(id);
  }

  /** True only when the buffer currently cached for `id` came from `filePath`. */
  hasBufferForPath(id: string, filePath: string): boolean {
    return this.buffers.has(id) && this.bufferPaths.get(id) === filePath;
  }

  getLoadedPath(id: string): string | undefined {
    return this.bufferPaths.get(id);
  }

  getBuffer(id: string): AudioBuffer | undefined {
    return this.buffers.get(id);
  }

  loadBuffer(id: string, buffer: AudioBuffer, filePath?: string): void {
    this.buffers.set(id, buffer);
    if (filePath) this.bufferPaths.set(id, filePath);
    else this.bufferPaths.delete(id);
  }

  removeTrack(trackId: string): void {
    this.stopLoopTrack(trackId);
    this.buffers.delete(trackId);
    this.bufferPaths.delete(trackId);
  }

  pruneUnusedBuffers(keepIds: Set<string>): void {
    for (const id of Array.from(this.buffers.keys())) {
      if (!keepIds.has(id)) this.removeTrack(id);
    }
  }

  updateTracks(tracks: Track[]): void {
    this.tracks = tracks;
    this.rack?.sync(this.toRackChannels(tracks), this.lastMaster, this.lastEffects);
  }

  /**
   * 返回一个 16th note 的时长（秒）。
   * 所有轨道以此为基础，按各自的 stepCount 进行缩放。
   */
  private getStepDuration(): number {
    const beatsPerSecond = this.bpm / 60;
    const stepsPerBeat = 4; // 16th notes
    return 1 / (beatsPerSecond * stepsPerBeat);
  }

  /**
   * 改进的 Swing 算法，支持不同拍号。
   * Swing 作用于每拍的第 2 个 8 分音符（即第 2、4 个 16 分音符）。
   * 在 3/4 和 6/8 下也能正确工作。
   */
  private getSwingOffset(stepIndex: number): number {
    if (this.swing <= 0) return 0;
    // Base grid is 32nd notes (2 per 16th). Within a quarter-note beat (8 steps),
    // the 2nd and 4th 16th notes sit at indices 2 and 6 -> stepIndex % 4 === 2.
    if (stepIndex % 4 !== 2) return 0;
    const swingRatio = Math.min(1, Math.max(0, this.swing / 100));
    // 16th-note duration is getStepDuration(); triplet swing shifts offbeat 16th by t16/3.
    return (this.getStepDuration() / 3) * swingRatio;
  }

  /** Audition a single track immediately (used when painting steps or previewing a track). */
  previewTrack(track: Track): void {
    if (!this.context) return;
    this.tracks = this.tracks.length > 0 ? this.tracks.map((t) => (t.id === track.id ? track : t)) : [track];
    if (track.type === 'loop') return;
    this.playDrumTrack(track, this.context.currentTime);
  }

  private playDrumTrack(track: Track, time: number): void {
    if (!this.context || (!this.masterGain && !this.rack)) return;
    const buffer = this.buffers.get(track.id);
    if (!buffer) return;

    const stripInput: AudioNode = this.rack ? this.rack.getChannelInput(track.id) : this.masterGain!;
    const source = this.context.createBufferSource();
    const gainNode = this.context.createGain();

    source.buffer = buffer;
    source.playbackRate.value = Math.pow(2, track.pitch / 12);
    gainNode.gain.value = 1; // track velocity/volume handled on the persistent strip

    source.connect(gainNode);
    gainNode.connect(stripInput);
    source.start(time);

    const entries = this.activeSources.get(track.id) || [];
    const entry: ActiveSourceEntry = { source, gainNode };
    entries.push(entry);
    this.activeSources.set(track.id, entries);

    source.onended = () => {
      const currentEntries = this.activeSources.get(track.id);
      if (currentEntries) {
        const idx = currentEntries.indexOf(entry);
        if (idx !== -1) currentEntries.splice(idx, 1);
        if (currentEntries.length === 0) this.activeSources.delete(track.id);
      }
      try { source.disconnect(); } catch {}
      try { gainNode.disconnect(); } catch {}
    };
  }

  private startLoopTrack(track: Track): void {
    if (!this.context || (!this.masterGain && !this.rack)) return;
    this.stopLoopTrack(track.id);

    const buffer = this.buffers.get(track.id);
    if (!buffer) return;

    const stripInput: AudioNode = this.rack ? this.rack.getChannelInput(track.id) : this.masterGain!;
    const source = this.context.createBufferSource();
    const gainNode = this.context.createGain();

    source.buffer = buffer;
    source.playbackRate.value = Math.pow(2, track.pitch / 12);
    source.loop = true;
    gainNode.gain.value = 1;

    source.connect(gainNode);
    gainNode.connect(stripInput);

    source.start();
    this.loopSources.set(track.id, { source, gainNode, buffer });
  }

  private stopLoopTrack(trackId: string): void {
    const entry = this.loopSources.get(trackId);
    if (entry) {
      try { entry.source.onended = null; entry.source.stop(); } catch {}
      try { entry.source.disconnect(); } catch {}
      try { entry.gainNode.disconnect(); } catch {}
      this.loopSources.delete(trackId);
    }
  }

  /**
   * Declaratively sync loop tracks with transport state:
   *  - starts loops that should be running (e.g. sample assigned while playing)
   *  - stops loops that were removed or switched to drum type
   *  - updates playbackRate immediately when pitch changes
   * Call whenever tracks, isPlaying or loaded buffers change.
   */
  syncLoops(tracks: Track[]): void {
    if (!this.context || !this.isPlaying) {
      for (const id of Array.from(this.loopSources.keys())) this.stopLoopTrack(id);
      return;
    }
    const desired = new Set<string>();
    for (const track of tracks) {
      const currentBuffer = this.buffers.get(track.id);
      if (track.type !== 'loop' || !currentBuffer) continue;
      desired.add(track.id);
      const running = this.loopSources.get(track.id);
      if (running && running.buffer === currentBuffer) {
        running.source.playbackRate.value = Math.pow(2, track.pitch / 12);
      } else {
        // buffer 缺失或已换新音色：重启 loop 使新音色立即生效
        this.startLoopTrack(track);
      }
    }
    for (const id of Array.from(this.loopSources.keys())) {
      if (!desired.has(id)) this.stopLoopTrack(id);
    }
  }

  private playTrack(track: Track, time: number): void {
    if (track.type === 'loop') {
      // Loop 轨道不参与步进触发，由 play()/stop() 统一管理
      return;
    } else {
      this.playDrumTrack(track, time);
    }
  }

  private scheduleNote(stepIndex: number, time: number): void {
    const swingOffset = this.getSwingOffset(stepIndex);
    const actualTime = time + swingOffset;

    if (this.onStepCallback) {
      const delayMs = (actualTime - this.context!.currentTime) * 1000;
      if (delayMs > 0) {
        const tid = window.setTimeout(() => {
          this.scheduledTimeouts.delete(tid); // 执行后自动清理
          this.onStepCallback?.(stepIndex);
        }, delayMs);
        this.scheduledTimeouts.add(tid);
      }
    }

    const anySolo = this.tracks.some(t => t.solo);
    const totalSteps = this.getTotalSteps();
    for (const track of this.tracks) {
      if (track.muted || (anySolo && !track.solo)) continue;
      // Proportional bucket mapping: for 4/4 (32 grid steps) this fires on exact
      // boundaries identical to stepIndex % (32/stepCount) === 0; for 3/4 (24 steps)
      // it guarantees every track step triggers instead of dropping tail steps.
      const trackStep = Math.floor(stepIndex * track.stepCount / totalSteps);
      if (stepIndex > 0 && trackStep === Math.floor((stepIndex - 1) * track.stepCount / totalSteps)) continue;
      if (trackStep >= 0 && trackStep < track.steps.length && track.steps[trackStep]) {
        this.playTrack(track, actualTime);
      }
    }
  }

  private getTotalSteps(): number {
    // Total steps per bar in our base 32nd-note grid
    switch (this.timeSignature) {
      case '3/4':
        return 24; // 3 beats * 8 (32nd notes per beat in 4/4), but let's use 32nd base: 3 * 8 = 24
      case '6/8':
        return 24; // 6 eighth notes = 3 quarter notes, in 32nd grid: 6 * 4 = 24
      case '4/4':
      default:
        return 32; // 4 beats * 8 = 32
    }
  }

  private scheduler = (): void => {
    if (!this.context || !this.isPlaying) return;

    const stepDuration = this.getStepDuration() / 2; // 32nd note duration (base grid)
    const totalSteps = this.getTotalSteps();

    while (this.nextNoteTime < this.context.currentTime + this.scheduleAheadTime) {
      this.scheduleNote(this.currentStep, this.nextNoteTime);

      this.nextNoteTime += stepDuration;
      this.currentStep = (this.currentStep + 1) % totalSteps;
    }

    this.timerId = window.setTimeout(this.scheduler, this.lookahead);
  };

  play(tracks: Track[]): void {
    if (this.isPlaying || !this.context) return;

    this.tracks = tracks;
    this.isPlaying = true;
    this.currentStep = 0;
    this.nextNoteTime = this.context.currentTime;

    // 启动所有已加载音频的 loop 轨道
    this.syncLoops(tracks);

    this.scheduler();
  }

  stop(): void {
    this.isPlaying = false;
    if (this.timerId !== null) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
    this.scheduledTimeouts.forEach(tid => clearTimeout(tid));
    this.scheduledTimeouts.clear();
    // 停止并断开所有活跃音源
    for (const [, entries] of this.activeSources) {
      for (const entry of entries) {
        try {
          entry.source.onended = null; // 移除回调避免递归
          entry.source.stop();
        } catch {}
        try {
          entry.gainNode.disconnect();
        } catch {}
      }
    }
    this.activeSources.clear();
    for (const id of Array.from(this.loopSources.keys())) this.stopLoopTrack(id);
    this.loopSources.clear();
  }

  dispose(): void {
    this.stop();
    this.rack?.dispose();
    this.rack = null;
    this.delayNode = null;
    this.delayGain = null;
    AudioContextManager.release();
    this.context = null;
    this.masterGain = null;
    this.buffers.clear();
    this.bufferPaths.clear();
  }
}
