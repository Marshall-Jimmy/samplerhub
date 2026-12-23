// Generates verification fixtures: 120 BPM / A-minor loop, stereo 24-bit WAV, corrupt file.
import fs from 'node:fs';
import path from 'node:path';

const outDir = process.argv[2];
fs.mkdirSync(outDir, { recursive: true });
const sr = 44100;

// 1) 8s 120 BPM loop in A minor
{
  const dur = 8, n = sr * dur;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  let seed = 7;
  const rnd = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return ((seed >>> 0) / 0xffffffff) * 2 - 1; };
  const notes = [220, 261.63, 329.63]; // A3 C4 E4
  for (let i = 0; i < n; i++) {
    const t = i / sr; let v = 0;
    const beatPos = t % 0.5;
    if (beatPos < 0.12) { const env = Math.exp(-beatPos * 35); v += Math.sin(2 * Math.PI * (55 + 80 * env) * beatPos) * env * 0.9; }
    const hatPos = (t + 0.25) % 0.5;
    if (hatPos < 0.03) v += rnd() * Math.exp(-hatPos * 180) * 0.35;
    for (const f of notes) v += Math.sin(2 * Math.PI * f * t) * 0.12;
    v = Math.max(-1, Math.min(1, v));
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  fs.writeFileSync(path.join(outDir, 'beat120_Amin.wav'), buf);
}

// 2) 1s stereo 24-bit 440Hz sine
{
  const n = sr, ch = 2, bps = 3, data = n * ch * bps;
  const b = Buffer.alloc(44 + data);
  b.write('RIFF', 0); b.writeUInt32LE(36 + data, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(ch, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * ch * bps, 28); b.writeUInt16LE(ch * bps, 32); b.writeUInt16LE(24, 34);
  b.write('data', 36); b.writeUInt32LE(data, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.round(Math.sin(2 * Math.PI * 440 * i / sr) * 0.5 * 8388607);
    for (let c = 0; c < ch; c++) b.writeIntLE(v, 44 + (i * ch + c) * 3, 3);
  }
  fs.writeFileSync(path.join(outDir, 'stereo24_440.wav'), b);
}

// 3) corrupt file
fs.writeFileSync(path.join(outDir, 'corrupt.wav'), Buffer.from('not a wav file at all'));
console.log('fixtures written to', outDir);
