import { getFileIOService } from './fileIOService';
import { parseAudioFile } from './audioParser';
import { parseMidiFile, isMidiFile } from './midiParser';
import { generateWaveform } from './waveformGenerator';
import { extractAudioFeatures, type AudioFeatures } from './audioFeatureExtractor';
import { analyzeAudioFile, type AudioAnalysisResult } from './audioAnalyzer';

export interface AudioMetadata {
  duration: number;
  sampleRate: number;
  bitRate: number;
  channels: number;
  bpm: number | null;
  key: string | null;
  isMidi: boolean;
  midiMeta?: {
    trackCount: number;
    noteCount: number;
    instruments: string[];
    timeSignature: string | null;
  };
}

export interface AudioWaveform {
  waveform: number[];
  peaks: Array<{ min: number; max: number }>;
}

export interface AudioAnalysis {
  bpm: number | null;
  key: string | null;
}

/**
 * 从 RIFF/WAVE PCM Buffer 中按秒精确裁剪一段，返回一个新的、可独立播放的标准 WAV Buffer。
 *
 * 支持：PCM 整数格式（audioFormat = 1），8/16/24/32-bit，单声道或多声道。
 * 不支持（返回 null）：非 WAV / 非 PCM（如 IEEE float、WAVE_FORMAT_EXTENSIBLE）、
 * 无效范围（endSec <= startSec）、NaN 参数或无法解析的文件结构。
 */
export function sliceWavBuffer(buffer: Buffer, startSec: number, endSec: number): Buffer | null {
  if (!buffer || buffer.length < 44) return null;
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec)) return null;
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') return null;

  let fmt: { audioFormat: number; channels: number; sampleRate: number; blockAlign: number; bitsPerSample: number } | null = null;
  let dataOffset = -1;
  let dataSize = 0;

  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString('ascii', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const body = offset + 8;

    if (chunkId === 'fmt ') {
      if (chunkSize < 16 || body + 16 > buffer.length) return null;
      fmt = {
        audioFormat: buffer.readUInt16LE(body),
        channels: buffer.readUInt16LE(body + 2),
        sampleRate: buffer.readUInt32LE(body + 4),
        blockAlign: buffer.readUInt16LE(body + 12),
        bitsPerSample: buffer.readUInt16LE(body + 14),
      };
    } else if (chunkId === 'data') {
      // 部分流式 WAV 会写 0 / 0xFFFFFFFF 作为 data 长度，以实际文件长度兜底
      dataOffset = body;
      dataSize = Math.min(chunkSize, buffer.length - body);
      break;
    }

    const next = body + chunkSize + (chunkSize & 1); // RIFF 块按 2 字节对齐
    if (next <= offset) return null; // 防止恶意/损坏 chunk size 造成死循环
    offset = next;
  }

  if (!fmt || dataOffset < 0 || dataSize <= 0) return null;
  if (fmt.audioFormat !== 1) return null; // 仅支持未压缩 PCM
  const { channels, sampleRate, bitsPerSample } = fmt;
  if (channels < 1 || sampleRate < 1) return null;
  if (![8, 16, 24, 32].includes(bitsPerSample)) return null;

  const bytesPerSample = bitsPerSample / 8;
  const frameBytes = channels * bytesPerSample;
  const totalFrames = Math.floor(dataSize / frameBytes);
  if (totalFrames < 1) return null;

  const duration = totalFrames / sampleRate;
  const start = Math.max(0, Math.min(duration, startSec));
  const end = Math.max(0, Math.min(duration, endSec));
  if (end <= start) return null;

  const startFrame = Math.max(0, Math.min(totalFrames - 1, Math.floor(start * sampleRate)));
  const endFrame = Math.max(startFrame + 1, Math.min(totalFrames, Math.ceil(end * sampleRate)));
  if (endFrame <= startFrame) return null;

  const pcmLength = (endFrame - startFrame) * frameBytes;
  const pcmStart = dataOffset + startFrame * frameBytes;

  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(pcmLength + 36, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // fmt 块长度
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * frameBytes, 28); // byteRate
  header.writeUInt16LE(frameBytes, 32); // blockAlign
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcmLength, 40);

  return Buffer.concat([header, buffer.subarray(pcmStart, pcmStart + pcmLength)]);
}

export class AudioFileHelper {
  private filePath: string;
  private buffer: Buffer | null = null;
  private _metadata: AudioMetadata | null = null;
  private _waveform: AudioWaveform | null = null;
  private _features: AudioFeatures | null = null;
  private _analysis: AudioAnalysisResult | null = null;
  private disposed = false;

  private constructor(filePath: string) {
    this.filePath = filePath;
  }

  /**
   * 工厂方法：加载文件到内存（通过 FileIOService 缓存）
   */
  static async load(filePath: string): Promise<AudioFileHelper> {
    const helper = new AudioFileHelper(filePath);
    // 预读到缓存（通过 FileIOService）
    helper.buffer = await getFileIOService().readFile(filePath);
    return helper;
  }

  /**
   * 从已有 Buffer 创建（不重复读取文件）
   */
  static fromBuffer(filePath: string, buffer: Buffer): AudioFileHelper {
    const helper = new AudioFileHelper(filePath);
    helper.buffer = buffer;
    return helper;
  }

  /**
   * 确保 Buffer 已加载
   */
  private async ensureBuffer(): Promise<Buffer> {
    if (this.disposed) {
      throw new Error('AudioFileHelper already disposed');
    }
    if (!this.buffer) {
      this.buffer = await getFileIOService().readFile(this.filePath);
    }
    return this.buffer;
  }

  /**
   * 获取元数据（懒加载 + 缓存）
   * 第一次调用时解析，后续直接返回缓存
   */
  async ensureMetadata(): Promise<AudioMetadata> {
    if (this._metadata) return this._metadata;
    if (this.disposed) throw new Error('AudioFileHelper already disposed');

    const buffer = await this.ensureBuffer();

    if (isMidiFile(this.filePath)) {
      const midi = await parseMidiFile(buffer);
      this._metadata = {
        duration: midi.duration,
        sampleRate: 0,
        bitRate: 0,
        channels: 0,
        bpm: midi.bpm,
        key: midi.key,
        isMidi: true,
        midiMeta: {
          trackCount: midi.trackCount,
          noteCount: midi.noteCount,
          instruments: midi.instruments,
          timeSignature: midi.timeSignature,
        },
      };
    } else {
      const meta = await parseAudioFile(buffer);
      this._metadata = {
        ...meta,
        isMidi: false,
      };
    }

    return this._metadata;
  }

  /**
   * 获取波形数据（懒加载 + 缓存）
   */
  async ensureWaveform(): Promise<AudioWaveform | null> {
    if (this._waveform) return this._waveform;
    if (this.disposed) throw new Error('AudioFileHelper already disposed');
    const metadata = await this.ensureMetadata();
    if (metadata.isMidi) return null;

    const buffer = await this.ensureBuffer();
    const result = await generateWaveform(buffer);
    if (result) {
      this._waveform = {
        waveform: result.waveform,
        peaks: result.peaks,
      };
    }
    return this._waveform;
  }

  /**
   * 获取频谱特征（懒加载 + 缓存）
   */
  async ensureFeatures(): Promise<AudioFeatures | null> {
    if (this._features) return this._features;
    if (this.disposed) throw new Error('AudioFileHelper already disposed');
    const metadata = await this.ensureMetadata();
    if (metadata.isMidi) return null;

    const buffer = await this.ensureBuffer();
    const result = extractAudioFeatures(buffer);
    if (result) {
      this._features = result;
    }
    return this._features;
  }

  /**
   * 获取 BPM/Key 分析结果（懒加载 + 缓存）
   */
  async ensureAnalysis(): Promise<AudioAnalysisResult | null> {
    if (this._analysis) return this._analysis;
    if (this.disposed) throw new Error('AudioFileHelper already disposed');
    const metadata = await this.ensureMetadata();
    if (metadata.isMidi) return null;

    const buffer = await this.ensureBuffer();
    const sampleRate = this._metadata?.sampleRate;
    const result = await analyzeAudioFile(buffer, sampleRate || undefined);
    if (result) {
      this._analysis = result;
    }
    return this._analysis;
  }

  /**
   * 获取完整元数据（同步 getter，如果还没解析返回 null）
   * 配合 ensureMetadata 使用：先检查是否已解析，没解析再调用 ensure
   */
  get metadata(): AudioMetadata | null {
    return this._metadata;
  }

  /**
   * 获取波形（同步 getter）
   */
  get waveform(): AudioWaveform | null {
    return this._waveform;
  }

  /**
   * 获取特征（同步 getter）
   */
  get features(): AudioFeatures | null {
    return this._features;
  }

  /**
   * 获取分析结果（同步 getter）
   */
  get analysis(): AudioAnalysisResult | null {
    return this._analysis;
  }

  /**
   * 获取原始 Buffer（谨慎使用）
   */
  get rawBuffer(): Buffer | null {
    return this.buffer;
  }

  /**
   * 获取文件路径
   */
  get path(): string {
    return this.filePath;
  }

  /**
   * 是否已经被 dispose
   */
  get isDisposed(): boolean {
    return this.disposed;
  }

  /**
   * 切片（用于预览/精确区间提取）：返回 [startSec, endSec] 范围内的标准 WAV Buffer。
   * 仅 WAV PCM 可直接切片；MIDI 或 MP3/FLAC 等需解码格式返回 null（不再返回未裁剪整段数据）。
   */
  async slice(startSec: number, endSec: number): Promise<Buffer | null> {
    if (this.disposed) throw new Error('AudioFileHelper already disposed');
    const metadata = await this.ensureMetadata();
    if (metadata.isMidi) return null;

    const buffer = await this.ensureBuffer();
    return sliceWavBuffer(buffer, startSec, endSec);
  }

  /**
   * 释放内存
   */
  dispose(): void {
    this.buffer = null;
    this._metadata = null;
    this._waveform = null;
    this._features = null;
    this._analysis = null;
    this.disposed = true;
  }
}