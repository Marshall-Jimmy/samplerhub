// Verifies whether the essentia.js calls used by audioAnalyzer.ts actually work.
import { readFileSync } from 'node:fs';
import path from 'node:path';
const wasmDir = path.resolve('node_modules/essentia.js/dist');
const coreMod = await import('essentia.js/dist/essentia.js-core.es.js');
const wasmMod = await import('essentia.js/dist/essentia-wasm.es.js');
const EssentiaCore = coreMod.default;
const wasm = wasmMod.EssentiaWASM;
wasm.locateFile = (p) => (p.endsWith('.wasm') ? path.join(wasmDir, 'essentia-wasm.web.wasm') : path.join(wasmDir, p));
const essentia = new EssentiaCore(wasm);

const file = process.argv[2];
const buf = readFileSync(file);
let off = 12, fmt = null, dataOff = 0, dataSize = 0;
while (off < buf.length - 8) {
  const id = buf.toString('ascii', off, off + 4);
  const size = buf.readUInt32LE(off + 4);
  if (id === 'fmt ') fmt = { ch: buf.readUInt16LE(off + 10), sr: buf.readUInt32LE(off + 12), bits: buf.readUInt16LE(off + 22) };
  if (id === 'data') { dataOff = off + 8; dataSize = size; break; }
  off += 8 + size;
}
const n = Math.floor(dataSize / 2 / fmt.ch);
const signal = new Float32Array(n);
for (let i = 0; i < n; i++) signal[i] = buf.readInt16LE(dataOff + i * 2 * fmt.ch) / 32768;
console.log('signal', n, fmt);

try {
  const beats = essentia.BeatTrackerDegara(signal, 208, 40);
  console.log('BeatTrackerDegara OK len=', beats?.length, 'first=', Array.from(beats ?? []).slice(0, 5));
} catch (e) { console.log('BeatTrackerDegara FAILED:', e.message); }

try {
  const key = essentia.KeyExtractor(signal, false, 4096, 2048, 12, 5000, 60, 40, 0.0001, 'tonic', fmt.sr, 0.01, 440, 'hann');
  console.log('KeyExtractor(14 args) OK', key);
} catch (e) { console.log('KeyExtractor(14 args) FAILED:', e.message); }

try {
  const key2 = essentia.KeyExtractor(signal, true, 4096, 2048, 12, 5000, 60, 40, 0.0001, 'tonic', fmt.sr, 440, 'hann');
  console.log('KeyExtractor(13 args) OK', key2);
} catch (e) { console.log('KeyExtractor(13 args) FAILED:', e.message); }

console.log('KeyExtractor arity =', essentia.KeyExtractor?.length, 'BeatTrackerDegara arity =', essentia.BeatTrackerDegara?.length);
essentia.shutdown?.();
