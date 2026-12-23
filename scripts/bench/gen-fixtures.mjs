// Synthetic sample-library generator for import/scan benchmarks.
// Usage: node scripts/bench/gen-fixtures.mjs <outDir> <count> [durationSec=2]
import fs from 'node:fs';
import path from 'node:path';

const outDir = process.argv[2];
const count = Number(process.argv[3] ?? 1000);
const durationSec = Number(process.argv[4] ?? 2);
if (!outDir || !Number.isFinite(count) || count <= 0) {
  console.error('usage: gen-fixtures.mjs <outDir> <count> [durationSec]');
  process.exit(1);
}

const sampleRate = 44100;
const frames = Math.round(sampleRate * durationSec);
const dataBytes = frames * 2;
const buf = Buffer.alloc(44 + dataBytes);
buf.write('RIFF', 0, 'ascii');
buf.writeUInt32LE(36 + dataBytes, 4);
buf.write('WAVE', 8, 'ascii');
buf.write('fmt ', 12, 'ascii');
buf.writeUInt32LE(16, 16);
buf.writeUInt16LE(1, 20); // PCM
buf.writeUInt16LE(1, 22); // mono
buf.writeUInt32LE(sampleRate, 24);
buf.writeUInt32LE(sampleRate * 2, 28);
buf.writeUInt16LE(2, 32);
buf.writeUInt16LE(16, 34);
buf.write('data', 36, 'ascii');
buf.writeUInt32LE(dataBytes, 40);

// Deterministic pseudo-random noise so every file differs.
let seed = 0x12345678;
const rand = () => {
  seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
  return ((seed >>> 0) / 0xffffffff) * 2 - 1;
};

fs.mkdirSync(outDir, { recursive: true });
const t0 = performance.now();
for (let i = 0; i < count; i++) {
  const dir = path.join(outDir, `pack-${String(i % 40).padStart(3, '0')}`);
  fs.mkdirSync(dir, { recursive: true });
  // Vary pitch/contents per file; name intentionally omits BPM/Key so the
  // analyser path (not just filename parsing) is exercised.
  const freq = 110 + (i % 24) * 13;
  const phaseInc = (2 * Math.PI * freq) / sampleRate;
  for (let n = 0; n < frames; n++) {
    const v = Math.sin(phaseInc * n) * 0.55 + rand() * 0.08;
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32767))), 44 + n * 2);
  }
  fs.writeFileSync(path.join(dir, `loop_${String(i).padStart(5, '0')}.wav`), buf);
}
console.log(JSON.stringify({ outDir, count, durationSec, bytesPerFile: buf.length, elapsedMs: Math.round(performance.now() - t0) }));
