// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectSupportedFiles } from '../../electron/main/services/scanFileSystem';
import { isRustCoreAvailable, rustAnalyze, rustScan } from '../../electron/main/services/rustCore';

const hasRust = isRustCoreAvailable();
const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'samplerhub-rust-test-'));
  tempDirs.push(dir);
  return dir;
}

/** Minimal 16-bit PCM WAV: `seconds` of a 220 Hz tone. */
function buildWav(seconds: number, sampleRate = 44100, channels = 1): Buffer {
  const frames = Math.round(seconds * sampleRate);
  const dataBytes = frames * channels * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + dataBytes, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24); buf.writeUInt32LE(sampleRate * channels * 2, 28);
  buf.writeUInt16LE(channels * 2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < frames; i++) {
    const v = Math.round(Math.sin((2 * Math.PI * 220 * i) / sampleRate) * 0.5 * 32767);
    for (let c = 0; c < channels; c++) buf.writeInt16LE(v, 44 + (i * channels + c) * 2);
  }
  return buf;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe.skipIf(!hasRust)('Rust core', () => {
  it('scan output matches the JS scanner for paths, sizes and fingerprints', async () => {
    const root = await makeTempDir();
    await mkdir(path.join(root, 'pack-000'));
    await writeFile(path.join(root, 'pack-000', 'a.wav'), buildWav(0.05));
    await writeFile(path.join(root, 'pack-000', 'b.WAV'), buildWav(0.05, 44100, 2));
    await writeFile(path.join(root, 'pack-000', 'notes.txt'), 'ignored');
    await writeFile(path.join(root, 'pack-000', '.hidden.wav'), buildWav(0.05));

    const rustFiles = await rustScan(root, ['.wav']);
    expect(rustFiles).not.toBeNull();
    const previous = process.env.SAMPLERHUB_DISABLE_RUST;
    process.env.SAMPLERHUB_DISABLE_RUST = '1';
    const jsFiles = await collectSupportedFiles(root, new Set(['.wav']), { directoryConcurrency: 2, statConcurrency: 2 });
    if (previous === undefined) delete process.env.SAMPLERHUB_DISABLE_RUST;
    else process.env.SAMPLERHUB_DISABLE_RUST = previous;

    const normalize = (files: Array<{ path: string; name: string; size: number; hash: string }>) =>
      files.map((f) => ({ path: f.path.toLowerCase(), name: f.name, size: f.size, hash: f.hash }))
        .sort((a, b) => a.path.localeCompare(b.path));
    expect(normalize(rustFiles!)).toEqual(normalize(jsFiles));
    expect(rustFiles).toHaveLength(2);
    expect(rustFiles!.every((f) => f.modifiedAtMs > 1_600_000_000_000)).toBe(true);
  });

  it('analyzes WAV: metadata, waveform, peaks, features and key', async () => {
    const root = await makeTempDir();
    const file = path.join(root, 'tone.wav');
    await writeFile(file, buildWav(2));
    const results = await rustAnalyze([{ path: file, name: 'tone.wav' }]);
    expect(results).toHaveLength(1);
    const r = results![0];
    expect(r.ok).toBe(true);
    expect(r.duration).toBeCloseTo(2, 2);
    expect(r.sampleRate).toBe(44100);
    expect(r.channels).toBe(1);
    expect(r.corrupted).toBe(false);
    expect(r.waveform).toHaveLength(200);
    expect(r.peaks).toHaveLength(4000);
    expect(r.features?.featureVector).toHaveLength(12);
    expect(r.features?.spectralCentroid).toBeGreaterThan(100);
    expect(r.key).toMatch(/^[A-G]#?(maj|min)$/);
  });

  it('flags corrupt files instead of throwing', async () => {
    const root = await makeTempDir();
    const file = path.join(root, 'broken.wav');
    await writeFile(file, 'definitely not a wav');
    const [r] = (await rustAnalyze([{ path: file, name: 'broken.wav' }]))!;
    expect(r.ok).toBe(false);
    expect(r.corrupted).toBe(true);
    expect(r.duration).toBe(0);
  });

  // Real encoded fixtures (2 s, 44.1 kHz mono, 120 BPM A-minor loop) live in
  // test/fixtures/audio and are committed so compressed-format decoding is
  // regression-tested without needing ffmpeg on the test machine.
  const fixturesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'audio');

  it('decodes MP3 / FLAC / OGG / M4A and extracts waveform, features and key', async () => {
    const names = ['beat2s.mp3', 'beat2s_tagged.mp3', 'beat2s.ogg', 'beat2s.m4a', 'beat2s_tagged.flac'];
    const files = names.map((name) => ({ path: path.join(fixturesDir, name), name }));
    const results = (await rustAnalyze(files))!;
    expect(results).toHaveLength(names.length);
    for (let i = 0; i < names.length; i++) {
      const r = results[i];
      expect(r.ok, `${names[i]}: ${r.error ?? ''}`).toBe(true);
      expect(r.duration, names[i]).toBeGreaterThan(1.9);
      expect(r.duration, names[i]).toBeLessThan(2.2);
      expect(r.sampleRate, names[i]).toBe(44100);
      expect(r.channels, names[i]).toBe(1);
      expect(r.corrupted, names[i]).toBe(false);
      expect(r.waveform, names[i]).toHaveLength(200);
      expect(r.peaks, names[i]).toHaveLength(4000);
      expect(r.features?.featureVector, names[i]).toHaveLength(12);
      expect(r.key, names[i]).toBe('Amin');
    }
  });

  it('reads BPM / key tags from ID3 and Vorbis comments', async () => {
    const results = (await rustAnalyze([
      { path: path.join(fixturesDir, 'beat2s_tagged.mp3'), name: 'beat2s_tagged.mp3' },
      { path: path.join(fixturesDir, 'beat2s_tagged.flac'), name: 'beat2s_tagged.flac' },
    ]))!;
    const mp3 = results[0];
    expect(mp3.tagBpm).toBe(120);
    expect(mp3.tagKey).toBe('Am');
    const flac = results[1];
    expect(flac.tagBpm).toBe(118);
    expect(flac.tagKey).toBe('Cmaj');
  });

  it('flags truncated compressed files and fake extensions as corrupt', async () => {
    const root = await makeTempDir();
    const full = await import('node:fs/promises').then((m) => m.readFile(path.join(fixturesDir, 'beat2s.mp3')));
    const truncated = path.join(root, 'truncated.mp3');
    await writeFile(truncated, full.subarray(0, 2048));
    const fake = path.join(root, 'fake.mp3');
    await writeFile(fake, 'not an mp3');
    const [t, f] = (await rustAnalyze([
      { path: truncated, name: 'truncated.mp3' },
      { path: fake, name: 'fake.mp3' },
    ]))!;
    expect(t.corrupted).toBe(true);
    expect(f.ok).toBe(false);
    expect(f.corrupted).toBe(true);
  });
});
