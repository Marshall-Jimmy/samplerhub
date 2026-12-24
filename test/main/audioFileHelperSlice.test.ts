import { describe, expect, it } from 'vitest';
import { sliceWavBuffer, AudioFileHelper } from '../../electron/main/services/audioFileHelper';

interface WavSpec {
  sampleRate: number;
  channels: number;
  bitsPerSample: 8 | 16 | 24 | 32;
  frames: number;
  /** 产生第 frame 帧第 channel 声道的整数值样本 */
  sample: (frame: number, channel: number) => number;
}

/** 构造标准 44 字节头的 RIFF/WAVE PCM 缓冲 */
function buildWav(spec: WavSpec): Buffer {
  const { sampleRate, channels, bitsPerSample, frames, sample } = spec;
  const bytesPerSample = bitsPerSample / 8;
  const frameBytes = channels * bytesPerSample;
  const dataSize = frames * frameBytes;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * frameBytes, 28);
  buf.writeUInt16LE(frameBytes, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);

  let off = 44;
  for (let f = 0; f < frames; f++) {
    for (let c = 0; c < channels; c++) {
      const v = sample(f, c);
      if (bitsPerSample === 8) buf.writeUInt8(v & 0xff, off);
      else if (bitsPerSample === 16) buf.writeInt16LE(v, off);
      else if (bitsPerSample === 24) buf.writeIntLE(v, off, 3);
      else buf.writeInt32LE(v, off);
      off += bytesPerSample;
    }
  }
  return buf;
}

/** 读取 WAV header 字段，供断言使用 */
function parseHeader(wav: Buffer) {
  return {
    riff: wav.toString('ascii', 0, 4),
    wave: wav.toString('ascii', 8, 12),
    audioFormat: wav.readUInt16LE(20),
    channels: wav.readUInt16LE(22),
    sampleRate: wav.readUInt32LE(24),
    byteRate: wav.readUInt32LE(28),
    blockAlign: wav.readUInt16LE(32),
    bitsPerSample: wav.readUInt16LE(34),
    dataTag: wav.toString('ascii', 36, 40),
    dataSize: wav.readUInt32LE(40),
    riffSize: wav.readUInt32LE(4),
    totalLength: wav.length,
  };
}

describe('AudioFileHelper.slice / sliceWavBuffer', () => {
  it('16-bit 单声道 8kHz：精确截取 0.25s–0.75s 的 PCM 并重封装合法 WAV', () => {
    const sampleRate = 8000;
    const frames = sampleRate; // 1 秒
    const wav = buildWav({
      sampleRate,
      channels: 1,
      bitsPerSample: 16,
      frames,
      sample: (f) => ((f * 37) % 20001) - 10000,
    });

    const slice = sliceWavBuffer(wav, 0.25, 0.75);
    expect(slice).not.toBeNull();
    const out = slice!;
    const h = parseHeader(out);

    expect(h.riff).toBe('RIFF');
    expect(h.wave).toBe('WAVE');
    expect(h.audioFormat).toBe(1);
    expect(h.channels).toBe(1);
    expect(h.sampleRate).toBe(8000);
    expect(h.bitsPerSample).toBe(16);
    expect(h.blockAlign).toBe(2);
    expect(h.byteRate).toBe(16000);
    expect(h.dataTag).toBe('data');
    expect(h.dataSize).toBe(8000); // 0.5s * 8000 * 2 bytes
    expect(h.totalLength).toBe(44 + 8000);
    expect(h.riffSize).toBe(36 + 8000);

    // 首帧与末帧采样值必须对应原始第 2000 帧与第 5999 帧
    expect(out.readInt16LE(44)).toBe(((2000 * 37) % 20001) - 10000);
    expect(out.readInt16LE(44 + 8000 - 2)).toBe(((5999 * 37) % 20001) - 10000);
  });

  it('立体声 44.1kHz 16-bit：帧边界按声道对齐（blockAlign = 4）', () => {
    const sampleRate = 44100;
    const frames = Math.floor(sampleRate * 0.5);
    const wav = buildWav({
      sampleRate,
      channels: 2,
      bitsPerSample: 16,
      frames,
      sample: (f, c) => (c === 0 ? f : -f) & 0x7fff,
    });

    const out = sliceWavBuffer(wav, 0.1, 0.3)!;
    const h = parseHeader(out);
    const startFrame = Math.floor(0.1 * sampleRate);
    const endFrame = Math.ceil(0.3 * sampleRate);
    expect(h.channels).toBe(2);
    expect(h.blockAlign).toBe(4);
    expect(h.byteRate).toBe(sampleRate * 4);
    expect(h.dataSize).toBe((endFrame - startFrame) * 4);
    expect(h.dataSize % 4).toBe(0);
    expect(out.readInt16LE(44)).toBe(startFrame & 0x7fff);
    expect(out.readInt16LE(46)).toBe((-startFrame) & 0x7fff);
  });

  it('保留 24-bit 位深与多字节样本布局', () => {
    const sampleRate = 48000;
    const frames = 4800; // 0.1 秒
    const wav = buildWav({
      sampleRate,
      channels: 1,
      bitsPerSample: 24,
      frames,
      sample: (f) => (f === 1200 ? 4696256 : f), // 可选范围内 24-bit 值
    });

    const out = sliceWavBuffer(wav, 0.025, 0.05)!;
    const h = parseHeader(out);
    expect(h.bitsPerSample).toBe(24);
    expect(h.blockAlign).toBe(3);
    expect(h.dataSize).toBe((Math.ceil(0.05 * 48000) - Math.floor(0.025 * 48000)) * 3);
    // 第 1200 帧恰好是截取首帧
    expect(out.readIntLE(44, 3)).toBe(4696256);
  });

  it('边界裁剪：负数起点从 0 开始、超长终点截到文件尾；空区间/NaN/反向返回 null', () => {
    const wav = buildWav({
      sampleRate: 1000,
      channels: 1,
      bitsPerSample: 16,
      frames: 1000,
      sample: (f) => f,
    });

    const whole = sliceWavBuffer(wav, -5, 99)!;
    expect(parseHeader(whole).dataSize).toBe(2000);
    expect(whole.readInt16LE(44)).toBe(0);
    expect(whole.readInt16LE(44 + 1998)).toBe(999);

    expect(sliceWavBuffer(wav, 0.5, 0.5)).toBeNull();
    expect(sliceWavBuffer(wav, 0.8, 0.2)).toBeNull();
    expect(sliceWavBuffer(wav, Number.NaN, 1)).toBeNull();
    expect(sliceWavBuffer(wav, 0, Number.POSITIVE_INFINITY)).toBeNull();
    expect(sliceWavBuffer(wav, -1, -0.5)).toBeNull();
    expect(sliceWavBuffer(wav, 2, 3)).toBeNull(); // 完全超出时长
  });

  it('非 WAV、截断文件与非 PCM 格式安全返回 null', () => {
    expect(sliceWavBuffer(Buffer.from('not a wave file at all'), 0, 1)).toBeNull();
    expect(sliceWavBuffer(Buffer.alloc(10), 0, 1)).toBeNull();

    const wav = buildWav({ sampleRate: 1000, channels: 1, bitsPerSample: 16, frames: 100, sample: f => f });
    // audioFormat 改为 IEEE float（3）→ 不支持
    const floatWav = Buffer.from(wav);
    floatWav.writeUInt16LE(3, 20);
    expect(sliceWavBuffer(floatWav, 0, 0.05)).toBeNull();

    // 截断 data chunk
    expect(sliceWavBuffer(wav.subarray(0, 60), 0, 0.05)).not.toBeNull();
    expect(sliceWavBuffer(wav.subarray(0, 40), 0, 0.05)).toBeNull();
  });

  it('AudioFileHelper.fromBuffer 端到端：slice() 输出与纯函数一致', async () => {
    const wav = buildWav({
      sampleRate: 4000,
      channels: 1,
      bitsPerSample: 16,
      frames: 2000,
      sample: f => (f * 3) % 30000,
    });

    const helper = AudioFileHelper.fromBuffer('test.wav', wav);
    const viaHelper = await helper.slice(0.2, 0.4);
    const viaPure = sliceWavBuffer(wav, 0.2, 0.4);
    expect(viaHelper).not.toBeNull();
    expect(viaHelper!.equals(viaPure!)).toBe(true);
    expect(parseHeader(viaHelper!).dataSize).toBe(1600); // 0.2s * 4000 * 2

    helper.dispose();
    await expect(helper.slice(0, 0.1)).rejects.toThrow('AudioFileHelper already disposed');
  });
});
