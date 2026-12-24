/**
 * MixerBusRack — Shared standalone mixing console backend for Drum Pad & Step Sequencer.
 *
 * Signal graph per channel strip:
 *   source -> strip.input -> strip.gain (volume * mute/solo) -> strip.panner
 *                                                           |-> masterBus
 *                                                           |-> delaySendGain -> delayBus
 *                                                           |-> reverbSendGain -> reverbBus
 *                                                           '-> analyser (post-fader metering)
 *
 * Master chain:
 *   masterBus -> compressor -> masterAnalyser -> AudioContextManager masterGain
 *
 * IMPORTANT: Never modifies the shared AudioContextManager masterGain value, so adjusting mixer
 * master volume inside a tool window never alters the main library player volume.
 */

import { AudioContextManager } from '../audioContextManager';

export interface RackChannelState {
  id: string;
  volume: number;
  pan: number;
  delaySend: number;
  reverbSend: number;
  muted?: boolean;
  solo?: boolean;
}

export interface RackEffectsState {
  delayTime: number;     // seconds (0.05 ~ 1.0)
  delayFeedback: number; // 0 ~ 0.95
  delayMix: number;      // 0 ~ 1 (wet return level)
  reverbMix: number;     // 0 ~ 1 (wet return level)
}

interface StripNodes {
  input: GainNode;
  gain: GainNode;
  panner: StereoPannerNode;
  delaySend: GainNode;
  reverbSend: GainNode;
  analyser: AnalyserNode;
}

function createImpulseResponse(ctx: AudioContext, durationSec: number, decay: number): AudioBuffer {
  const length = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
  const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      // Slight pre-delay envelope + exponential decay noise
      const t = i / ctx.sampleRate;
      const pre = t < 0.012 ? t / 0.012 : 1;
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay) * pre;
    }
  }
  return impulse;
}

export class MixerBusRack {
  private ctx: AudioContext;
  private masterBus: GainNode;
  private compressor: DynamicsCompressorNode;
  private masterAnalyser: AnalyserNode;

  private delayInput: GainNode;
  private delayNode: DelayNode;
  private delayFeedback: GainNode;
  private delayReturn: GainNode;

  private reverbInput: GainNode;
  private convolver: ConvolverNode;
  private reverbReturn: GainNode;

  private strips = new Map<string, StripNodes>();
  private meterBuffers = new Map<AnalyserNode, Uint8Array>();
  private masterVolume = 0.8;
  private disposed = false;

  constructor(context: AudioContext) {
    this.ctx = context;
    const out = AudioContextManager.getMasterGain();

    this.masterBus = context.createGain();
    this.masterBus.gain.value = this.masterVolume;

    this.compressor = context.createDynamicsCompressor();
    this.compressor.threshold.value = -6;
    this.compressor.knee.value = 8;
    this.compressor.ratio.value = 4;
    this.compressor.attack.value = 0.004;
    this.compressor.release.value = 0.14;

    this.masterAnalyser = context.createAnalyser();
    this.masterAnalyser.fftSize = 256;
    this.masterAnalyser.smoothingTimeConstant = 0.5;

    // masterBus -> compressor -> masterAnalyser -> global output
    this.masterBus.connect(this.compressor);
    this.compressor.connect(this.masterAnalyser);
    this.masterAnalyser.connect(out);

    // Delay bus: input -> delay -> feedback -> delay; delay -> wet return -> masterBus
    this.delayInput = context.createGain();
    this.delayNode = context.createDelay(3.0);
    this.delayNode.delayTime.value = 0.3;
    this.delayFeedback = context.createGain();
    this.delayFeedback.gain.value = 0.3;
    this.delayReturn = context.createGain();
    this.delayReturn.gain.value = 0.12;

    this.delayInput.connect(this.delayNode);
    this.delayNode.connect(this.delayFeedback);
    this.delayFeedback.connect(this.delayNode);
    this.delayNode.connect(this.delayReturn);
    this.delayReturn.connect(this.masterBus);

    // Reverb bus: real convolution impulse response
    this.reverbInput = context.createGain();
    this.convolver = context.createConvolver();
    try {
      this.convolver.buffer = createImpulseResponse(context, 1.8, 3.2);
    } catch { /* fallback to dry bypass if buffer alloc fails */ }
    this.reverbReturn = context.createGain();
    this.reverbReturn.gain.value = 0.12;

    this.reverbInput.connect(this.convolver);
    this.convolver.connect(this.reverbReturn);
    this.reverbReturn.connect(this.masterBus);
  }

  private ensureStrip(id: string): StripNodes {
    let strip = this.strips.get(id);
    if (strip) return strip;
    strip = {
      input: this.ctx.createGain(),
      gain: this.ctx.createGain(),
      panner: this.ctx.createStereoPanner(),
      delaySend: this.ctx.createGain(),
      reverbSend: this.ctx.createGain(),
      analyser: this.ctx.createAnalyser(),
    };
    strip.gain.gain.value = 0.8;
    strip.analyser.fftSize = 256;
    strip.analyser.smoothingTimeConstant = 0.45;

    strip.input.connect(strip.gain);
    strip.gain.connect(strip.panner);
    strip.panner.connect(this.masterBus);
    strip.panner.connect(strip.delaySend);
    strip.delaySend.connect(this.delayInput);
    strip.panner.connect(strip.reverbSend);
    strip.reverbSend.connect(this.reverbInput);
    strip.panner.connect(strip.analyser);

    this.strips.set(id, strip);
    return strip;
  }

  /** Input node for a channel strip (audio sources connect here). */
  getChannelInput(id: string): AudioNode {
    return this.ensureStrip(id).input;
  }

  private ramp(param: AudioParam, value: number): void {
    if (this.disposed) return;
    try {
      param.setTargetAtTime(value, this.ctx.currentTime, 0.015);
    } catch {
      param.value = value;
    }
  }

  setMasterVolume(volume: number): void {
    this.masterVolume = Math.max(0, Math.min(1.5, volume));
    this.ramp(this.masterBus.gain, this.masterVolume);
  }

  sync(channels: RackChannelState[], masterVolume: number, effects: RackEffectsState): void {
    if (this.disposed) return;
    this.masterVolume = masterVolume;
    this.ramp(this.masterBus.gain, masterVolume);

    this.ramp(this.delayNode.delayTime, Math.max(0.02, Math.min(2.5, effects.delayTime)));
    this.ramp(this.delayFeedback.gain, Math.max(0, Math.min(0.92, effects.delayFeedback)));
    this.ramp(this.delayReturn.gain, Math.max(0, Math.min(1, effects.delayMix)) * 0.7);
    this.ramp(this.reverbReturn.gain, Math.max(0, Math.min(1, effects.reverbMix)) * 0.8);

    const anySolo = channels.some(c => !!c.solo);
    const activeIds = new Set(channels.map(c => c.id));

    // Remove stale strips
    for (const [id, strip] of this.strips) {
      if (!activeIds.has(id)) {
        try { strip.input.disconnect(); } catch { /* noop */ }
        try { strip.gain.disconnect(); } catch { /* noop */ }
        try { strip.panner.disconnect(); } catch { /* noop */ }
        try { strip.delaySend.disconnect(); } catch { /* noop */ }
        try { strip.reverbSend.disconnect(); } catch { /* noop */ }
        try { strip.analyser.disconnect(); } catch { /* noop */ }
        this.strips.delete(id);
        this.meterBuffers.delete(strip.analyser);
      }
    }

    for (const ch of channels) {
      const strip = this.ensureStrip(ch.id);
      const audible = !ch.muted && (!anySolo || !!ch.solo);
      const gain = audible ? Math.max(0, Math.min(1.5, ch.volume)) : 0;
      this.ramp(strip.gain.gain, gain);
      this.ramp(strip.panner.pan, Math.max(-1, Math.min(1, ch.pan)));
      this.ramp(strip.delaySend.gain, Math.max(0, Math.min(1, ch.delaySend)));
      this.ramp(strip.reverbSend.gain, Math.max(0, Math.min(1, ch.reverbSend)));
    }
  }

  private readLevel(analyser: AnalyserNode): number {
    let buf = this.meterBuffers.get(analyser);
    if (!buf) {
      buf = new Uint8Array(analyser.fftSize);
      this.meterBuffers.set(analyser, buf);
    }
    analyser.getByteTimeDomainData(buf);
    let peak = 0;
    let sumSq = 0;
    for (let i = 0; i < buf.length; i += 2) {
      const v = (buf[i] - 128) / 128;
      const a = Math.abs(v);
      if (a > peak) peak = a;
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / (buf.length / 2));
    const level = peak * 0.45 + rms * 1.4;
    return Math.max(0, Math.min(1, level));
  }

  /** Returns current post-fader peak-ish levels 0..1 keyed by channel id plus 'master'. */
  getLevels(): Record<string, number> {
    const out: Record<string, number> = {};
    if (this.disposed) return out;
    for (const [id, strip] of this.strips) {
      out[id] = this.readLevel(strip.analyser);
    }
    out.master = this.readLevel(this.masterAnalyser);
    return out;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const [, strip] of this.strips) {
      try { strip.input.disconnect(); } catch { /* noop */ }
      try { strip.gain.disconnect(); } catch { /* noop */ }
      try { strip.panner.disconnect(); } catch { /* noop */ }
      try { strip.delaySend.disconnect(); } catch { /* noop */ }
      try { strip.reverbSend.disconnect(); } catch { /* noop */ }
      try { strip.analyser.disconnect(); } catch { /* noop */ }
    }
    this.strips.clear();
    this.meterBuffers.clear();
    try { this.masterBus.disconnect(); } catch { /* noop */ }
    try { this.compressor.disconnect(); } catch { /* noop */ }
    try { this.masterAnalyser.disconnect(); } catch { /* noop */ }
    try { this.delayInput.disconnect(); } catch { /* noop */ }
    try { this.delayNode.disconnect(); } catch { /* noop */ }
    try { this.delayFeedback.disconnect(); } catch { /* noop */ }
    try { this.delayReturn.disconnect(); } catch { /* noop */ }
    try { this.reverbInput.disconnect(); } catch { /* noop */ }
    try { this.convolver.disconnect(); } catch { /* noop */ }
    try { this.reverbReturn.disconnect(); } catch { /* noop */ }
  }
}
