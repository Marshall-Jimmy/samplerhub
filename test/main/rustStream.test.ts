// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isRustCoreAvailable, rustAnalyzeStream, rustScanStream } from '../../electron/main/services/rustCore';

const hasRust = isRustCoreAvailable();
const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const d = await mkdtemp(path.join(os.tmpdir(), 'samplerhub-stream-test-'));
  tempDirs.push(d);
  return d;
}

function buildWav(seconds = 0.5, sampleRate = 44100): Buffer {
  const frames = Math.round(seconds * sampleRate);
  const dataBytes = frames * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + dataBytes, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24); buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < frames; i++) {
    buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 16000), 44 + i * 2);
  }
  return buf;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe.skipIf(!hasRust)('Rust NDJSON streaming APIs', () => {
  it('rustScanStream streams all matching files in batches and skips non-audio', async () => {
    const dir = await makeTempDir();
    for (let i = 0; i < 25; i++) {
      await writeFile(path.join(dir, `s${i}.wav`), buildWav(0.1));
    }
    await writeFile(path.join(dir, 'notes.txt'), 'ignore');
    const batches: number[] = [];
    const seen = new Set<string>();
    const summary = await rustScanStream(dir, ['.wav'], {
      batchSize: 10,
      onBatch: (files) => { batches.push(files.length); for (const f of files) seen.add(f.path); },
    });
    expect(summary).not.toBeNull();
    expect(summary!.count).toBe(25);
    expect(seen.size).toBe(25);
    expect(batches.length).toBeGreaterThan(1); // streamed incrementally, not one blob
    expect(batches.reduce((a, b) => a + b, 0)).toBe(25);
  });

  it('rustAnalyzeStream isolates bad files without failing valid ones (withPeaks=false)', async () => {
    const dir = await makeTempDir();
    const good1 = path.join(dir, 'good1.wav');
    const good2 = path.join(dir, 'good2.wav');
    const bad = path.join(dir, 'bad.wav');
    await writeFile(good1, buildWav(0.6));
    await writeFile(good2, buildWav(0.6));
    await writeFile(bad, 'not an audio file');

    const results: any[] = [];
    const res = await rustAnalyzeStream([
      { path: good1, name: 'good1.wav' },
      { path: bad, name: 'bad.wav' },
      { path: path.join(dir, 'missing.wav'), name: 'missing.wav' },
      { path: good2, name: 'good2.wav' },
    ], { withPeaks: false, onResult: (r) => { results.push(r); } });

    expect(results).toHaveLength(4);
    expect(res).not.toBeNull();
    const goodResults = results.filter((r) => r.ok);
    expect(goodResults).toHaveLength(2);
    for (const g of goodResults) {
      expect(g.duration).toBeGreaterThan(0.4);
      expect(g.waveform).toHaveLength(200);
      expect(g.peaks).toBeUndefined(); // peaks omitted in bulk mode
    }
    const badResult = results.find((r) => r.path === bad)!;
    expect(badResult.ok).toBe(false);
    expect(badResult.corrupted).toBe(true);
  });

  it('rustAnalyzeStream respects AbortSignal cancellation', async () => {
    const dir = await makeTempDir();
    const files: Array<{ path: string; name: string }> = [];
    for (let i = 0; i < 80; i++) {
      const p = path.join(dir, `t${i}.wav`);
      await writeFile(p, buildWav(0.5));
      files.push({ path: p, name: `t${i}.wav` });
    }
    const ac = new AbortController();
    let got = 0;
    await expect(rustAnalyzeStream(files, {
      signal: ac.signal,
      threads: 4,
      onResult: () => {
        got++;
        if (got === 3) ac.abort();
      },
    })).rejects.toMatchObject({ name: 'AbortError' });
    expect(got).toBeLessThan(files.length);
  });
});
