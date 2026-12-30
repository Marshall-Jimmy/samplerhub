/**
 * PadEngine - 打击垫音频引擎
 * 支持音高偏移、声像、效果器发送（Delay/Reverb）
 */
import { logger } from '../../utils/logger';

import { AudioContextManager } from '../../services/audioContextManager';
import { MixerBusRack, type RackChannelState, type RackEffectsState } from '../../services/audioEngine/mixerBus';

export interface PadSample {
  id: string;
  key: string;
  name: string;
  filePath?: string;
  buffer?: AudioBuffer;
}

export interface PlayOptions {
  volume?: number;
  pan?: number;
  pitch?: number; // semitones, -12 ~ +12
  mode?: 'oneshot' | 'loop';
  delaySend?: number;
  reverbSend?: number;
  velocity?: number; // 0~1, for sequencer
}

interface ActiveSource {
  source: AudioBufferSourceNode;
  nodes: AudioNode[];
}

export class PadEngine {
  private context: AudioContext | null = null;
  private masterGain: GainNode | null = null; // global reference only, never mutated
  private rack: MixerBusRack | null = null;
  private buffers: Map<string, AudioBuffer> = new Map();
  private bufferPaths: Map<string, string> = new Map();
  private activeSources: Map<string, ActiveSource> = new Map();

  private lastChannels: RackChannelState[] = [];
  private lastEffects: RackEffectsState = { delayTime: 0.3, delayFeedback: 0.3, delayMix: 0.12, reverbMix: 0.12 };
  private lastMaster = 0.8;

  async initialize(): Promise<void> {
    if (!this.context) {
      this.context = AudioContextManager.getContext();
      this.masterGain = AudioContextManager.getMasterGain();
      this.rack = new MixerBusRack(this.context);
      this.rack.sync(this.lastChannels, this.lastMaster, this.lastEffects);
      AudioContextManager.acquire();
    }
  }

  getContext(): AudioContext | null {
    return this.context;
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

  async loadSampleFromFile(file: File, id: string): Promise<boolean> {
    try {
      await this.initialize();
      const arrayBuffer = await file.arrayBuffer();
      if (!this.context) return false;
      const audioBuffer = await this.context.decodeAudioData(arrayBuffer);
      this.buffers.set(id, audioBuffer);
      this.bufferPaths.delete(id);
      return true;
    } catch (error) {
      logger.error('[PadEngine] Error loading file:', error);
      return false;
    }
  }

  async loadSampleFromPath(filePath: string, id: string): Promise<boolean> {
    try {
      await this.initialize();
      // 走共享解码缓存（in-flight 去重 + LRU），不再重复读盘解码
      const { loadSampleAudioBuffer } = await import('../../services/audio/sampleAudioCache');
      const audioBuffer = await loadSampleAudioBuffer(filePath);
      this.buffers.set(id, audioBuffer);
      this.bufferPaths.set(id, filePath);
      return true;
    } catch (error) {
      logger.error('[PadEngine] Error loading sample:', error);
      return false;
    }
  }

  async loadSampleFromArrayBuffer(arrayBuffer: ArrayBuffer, id: string, filePath?: string): Promise<boolean> {
    try {
      await this.initialize();
      if (!this.context) return false;
      const audioBuffer = await this.context.decodeAudioData(arrayBuffer.slice(0));
      this.buffers.set(id, audioBuffer);
      if (filePath) this.bufferPaths.set(id, filePath);
      else this.bufferPaths.delete(id);
      return true;
    } catch (error) {
      logger.error('[PadEngine] Error decoding sample:', error);
      return false;
    }
  }

  setBuffer(id: string, buffer: AudioBuffer, filePath?: string): void {
    this.buffers.set(id, buffer);
    if (filePath) this.bufferPaths.set(id, filePath);
    else this.bufferPaths.delete(id);
  }

  hasBuffer(id: string): boolean {
    return this.buffers.has(id);
  }

  hasBufferForPath(id: string, filePath: string): boolean {
    return this.buffers.has(id) && this.bufferPaths.get(id) === filePath;
  }

  play(id: string, options: PlayOptions = {}): void {
    if (!this.context || (!this.masterGain && !this.rack)) return;
    const buffer = this.buffers.get(id);
    if (!buffer) return;

    const {
      pitch = 0,
      mode = 'oneshot',
      velocity = 1,
    } = options;

    const targetBus: AudioNode = this.rack ? this.rack.getChannelInput(id) : this.masterGain!;

    // Stop existing voice for this pad (monophonic retrigger per pad, matching previous behavior)
    const existing = this.activeSources.get(id);
    if (existing) {
      try {
        existing.source.onended = null;
        existing.source.stop();
      } catch { /* noop */ }
      existing.nodes.forEach(n => { try { n.disconnect(); } catch {} });
      this.activeSources.delete(id);
    }

    const source = this.context.createBufferSource();
    const gainNode = this.context.createGain();
    const nodes: AudioNode[] = [gainNode];

    source.buffer = buffer;
    source.loop = mode === 'loop';
    source.playbackRate.value = Math.pow(2, pitch / 12);
    gainNode.gain.value = velocity;

    source.connect(gainNode);
    gainNode.connect(targetBus);

    source.start();
    this.activeSources.set(id, { source, nodes });

    source.onended = () => {
      if (this.activeSources.get(id)?.source === source) {
        this.activeSources.delete(id);
      }
      nodes.forEach(n => { try { n.disconnect(); } catch {} });
      try { source.disconnect(); } catch {}
    };
  }

  stop(id: string): void {
    const entry = this.activeSources.get(id);
    if (entry) {
      try {
        entry.source.stop();
        entry.nodes.forEach(n => { try { n.disconnect(); } catch {} });
      } catch (e) {
        logger.debug('[PadEngine] AudioNode disconnect failed:', e);
      }
      this.activeSources.delete(id);
    }

  }

  clearBuffers(): void {
    this.stopAll();
    this.buffers.clear();
    this.bufferPaths.clear();
  }

  stopAll(): void {
    for (const [, entry] of this.activeSources) {
      try {
        entry.source.stop();
        entry.nodes.forEach(n => { try { n.disconnect(); } catch {} });
      } catch (e) {
        logger.debug('[PadEngine] GainNode cleanup failed:', e);
      }
    }
    this.activeSources.clear();
  }

  setMasterVolume(volume: number): void {
    this.lastMaster = volume;
    this.rack?.setMasterVolume(volume);
  }

  setDelayTime(time: number): void {
    this.lastEffects.delayTime = time;
    this.rack?.sync(this.lastChannels, this.lastMaster, this.lastEffects);
  }

  setDelayFeedback(feedback: number): void {
    this.lastEffects.delayFeedback = feedback;
    this.rack?.sync(this.lastChannels, this.lastMaster, this.lastEffects);
  }

  setDelayMix(mix: number): void {
    this.lastEffects.delayMix = mix;
    this.rack?.sync(this.lastChannels, this.lastMaster, this.lastEffects);
  }

  setReverbMix(mix: number): void {
    this.lastEffects.reverbMix = mix;
    this.rack?.sync(this.lastChannels, this.lastMaster, this.lastEffects);
  }

  dispose(): void {
    this.stopAll();
    this.rack?.dispose();
    this.rack = null;
    AudioContextManager.release();
    this.context = null;
    this.masterGain = null;
    this.buffers.clear();
    this.bufferPaths.clear();
  }
}
