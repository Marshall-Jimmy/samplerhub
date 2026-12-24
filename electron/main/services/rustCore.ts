/**
 * Bridge to the native Rust accelerator (`rust-core/`).
 *
 * The Rust process is a short-lived CLI that consumes JSON on stdin and emits
 * JSON on stdout. It accelerates the two hot paths of library import:
 *   1. `scan`    – parallel directory walk + stat + MD5 fingerprint
 *   2. `analyze` – metadata probe, WAV/MP3/FLAC/OGG decode, waveform, peaks,
 *                  spectral features, BPM and musical key in one pass
 *
 * Every call degrades gracefully: if the binary is missing, crashes, times
 * out or returns malformed data, callers fall back to the TypeScript path.
 */
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);

const BIN_NAME = process.platform === 'win32' ? 'samplerhub-core.exe' : 'samplerhub-core';
const SCAN_TIMEOUT_MS = 120_000;
const ANALYZE_TIMEOUT_MS = 240_000;

let cachedBinaryPath: string | null | undefined;

function binaryCandidates(): string[] {
  const candidates: string[] = [];
  const envPath = process.env.SAMPLERHUB_RUST_CORE;
  if (envPath) candidates.push(envPath);
  try {
    // Electron: resources dir when packaged, project root during development.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const electron = require('electron');
    if (electron?.app?.isPackaged) {
      candidates.push(path.join(process.resourcesPath, BIN_NAME));
    }
    if (typeof electron?.app?.getAppPath === 'function') {
      candidates.push(path.join(electron.app.getAppPath(), 'rust-core', 'target', 'release', BIN_NAME));
    }
  } catch {
    // Running outside Electron (unit tests / plain Node).
  }
  candidates.push(path.join(process.cwd(), 'rust-core', 'target', 'release', BIN_NAME));
  candidates.push(path.join(process.resourcesPath ?? '', BIN_NAME));
  return candidates;
}

export function getRustCorePath(): string | null {
  if (cachedBinaryPath !== undefined) return cachedBinaryPath;
  if (process.env.SAMPLERHUB_DISABLE_RUST === '1') {
    cachedBinaryPath = null;
    return null;
  }
  for (const candidate of binaryCandidates()) {
    try {
      if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        cachedBinaryPath = candidate;
        return candidate;
      }
    } catch {
      // try next candidate
    }
  }
  cachedBinaryPath = null;
  return null;
}

export function isRustCoreAvailable(): boolean {
  return getRustCorePath() !== null;
}

/** Test seam: forget the cached binary lookup (e.g. after setting env vars). */
export function resetRustCoreCache(): void {
  cachedBinaryPath = undefined;
}

function createAbortError(): Error {
  const err = new Error('Rust core operation aborted');
  err.name = 'AbortError';
  return err;
}

interface RunOptions {
  args: string[];
  stdin?: string;
  timeoutMs: number;
  signal?: AbortSignal;
  maxStdoutBytes?: number;
}

function runRustCli({ args, stdin, timeoutMs, signal, maxStdoutBytes = 512 * 1024 * 1024 }: RunOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    const bin = getRustCorePath();
    if (!bin) {
      reject(new Error('Rust core binary not available'));
      return;
    }
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }

    const child = spawn(bin, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const chunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderr = '';
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      try { child.kill(); } catch { /* ignore */ }
      reject(err);
    };
    const onAbort = () => fail(createAbortError());

    const timer = setTimeout(() => fail(new Error(`Rust core timed out after ${timeoutMs}ms (${args[0]})`)), timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (data: Buffer) => {
      stdoutBytes += data.length;
      if (stdoutBytes > maxStdoutBytes) {
        fail(new Error('Rust core output exceeded limit'));
        return;
      }
      chunks.push(data);
    });
    child.stderr.on('data', (data: Buffer) => {
      if (stderr.length < 8192) stderr += data.toString();
    });
    child.on('error', (err) => fail(new Error(`Failed to start Rust core: ${err.message}`)));
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (code !== 0) {
        reject(new Error(`Rust core exited with code ${code}: ${stderr.trim().slice(0, 500)}`));
        return;
      }
      resolve(Buffer.concat(chunks).toString('utf8'));
    });

    if (stdin !== undefined) {
      child.stdin.on('error', () => { /* child may exit before consuming stdin */ });
      child.stdin.end(stdin);
    } else {
      child.stdin.end();
    }
  });
}

export interface RustScanFile {
  path: string;
  name: string;
  size: number;
  modifiedAtMs: number;
  hash: string;
}

/** Parallel directory scan + stat + fingerprint. Returns null when unavailable. */
export async function rustScan(root: string, extensions: readonly string[], signal?: AbortSignal): Promise<RustScanFile[] | null> {
  if (!isRustCoreAvailable()) return null;
  const exts = extensions.map((e) => e.replace(/^\./, '')).join(',');
  const stdout = await runRustCli({
    args: ['scan', '--root', root, '--exts', exts],
    timeoutMs: SCAN_TIMEOUT_MS,
    signal,
  });
  const parsed = JSON.parse(stdout) as { files?: RustScanFile[] };
  if (!parsed || !Array.isArray(parsed.files)) {
    throw new Error('Rust core scan returned malformed output');
  }
  return parsed.files;
}

export interface RustAnalyzeFile {
  path: string;
  name: string;
}

export interface RustFeatures {
  spectralCentroid: number;
  spectralRolloff: number;
  spectralFlatness: number;
  spectralSpread: number;
  zeroCrossingRate: number;
  rms: number;
  energy: number;
  lowEnergyRatio: number;
  lowMidEnergyRatio: number;
  midEnergyRatio: number;
  highMidEnergyRatio: number;
  highEnergyRatio: number;
  featureVector: number[];
}

export interface RustAnalyzeResult {
  path: string;
  name: string;
  ok: boolean;
  error?: string;
  duration: number;
  sampleRate: number;
  bitRate: number;
  channels: number;
  tagBpm?: number;
  tagKey?: string;
  bpm?: number;
  key?: string;
  corrupted: boolean;
  /** 200 normalized points */
  waveform?: number[];
  /** flat [min0, max0, min1, max1, ...] (2 × 2000) */
  peaks?: number[];
  features?: RustFeatures;
  elapsedMs: number;
}

/** Analyze a batch of audio files in parallel. Returns null when unavailable. */
export async function rustAnalyze(files: RustAnalyzeFile[], signal?: AbortSignal): Promise<RustAnalyzeResult[] | null> {
  if (!isRustCoreAvailable() || files.length === 0) return null;
  const stdout = await runRustCli({
    args: ['analyze'],
    stdin: JSON.stringify({ files }),
    timeoutMs: ANALYZE_TIMEOUT_MS,
    signal,
  });
  const parsed = JSON.parse(stdout) as { results?: RustAnalyzeResult[] };
  if (!parsed || !Array.isArray(parsed.results)) {
    throw new Error('Rust core analyze returned malformed output');
  }
  return parsed.results;
}

export interface RustMp3WavResult {
  path: string;
  sampleRate: number;
  channels: number;
  frames: number;
  durationSec: number;
}

/** Convert descrambled Splicerr MP3 bytes to delay-trimmed, BPM-aligned 16-bit PCM WAV via Rust. */
export async function rustConvertMp3ToWav(
  inputMp3Path: string,
  outputWavPath: string,
  durationMs: number,
  bpm?: number,
  cutDelay = true,
): Promise<RustMp3WavResult | null> {
  if (!isRustCoreAvailable()) return null;
  const args = [
    'mp3-wav',
    '--in', inputMp3Path,
    '--out', outputWavPath,
    '--duration-ms', String(durationMs > 0 ? durationMs : 0),
    '--cut-delay', cutDelay ? '1' : '0',
  ];
  if (bpm && Number.isFinite(bpm) && bpm > 0) args.push('--bpm', String(bpm));
  const stdout = await runRustCli({ args, timeoutMs: 60_000 });
  const parsed = JSON.parse(stdout) as RustMp3WavResult;
  if (!parsed || typeof parsed.durationSec !== 'number') {
    throw new Error('Rust core mp3-wav returned malformed output');
  }
  return parsed;
}

// ──────────────────────────────────────────────────────────────────────────
// Streaming (NDJSON) APIs — constant memory, incremental callbacks, fast abort.
// ──────────────────────────────────────────────────────────────────────────

interface SpawnLineOptions {
  args: string[];
  /** Lower OS process priority so background analysis never competes with UI input. */
  lowPriority?: boolean;
  signal?: AbortSignal;
  /** Max ms with NO stdout output before declaring the worker stalled. */
  idleTimeoutMs: number;
  onLine: (line: string) => void | Promise<void>;
  /** Producer feeding stdin (NDJSON lines). Must write via the provided writer. */
  feedStdin?: (writeLine: (line: string) => Promise<void>, endStdin: () => void) => Promise<void>;
}

function spawnRustLines(opts: SpawnLineOptions): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const bin = getRustCorePath();
    if (!bin) {
      reject(new Error('Rust core binary not available'));
      return;
    }
    if (opts.signal?.aborted) {
      reject(createAbortError());
      return;
    }

    const child = spawn(bin, opts.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let buffer = '';
    let stderr = '';
    let settled = false;
    let idleTimer: NodeJS.Timeout | null = null;
    // Chain of in-flight onLine promises so backpressure is honored without
    // ever spawning overlapping DB transactions.
    let lineChain: Promise<void> = Promise.resolve();

    // On Windows, run background analysis at BELOW_NORMAL priority so Electron UI
    // and audio threads always win CPU scheduling during heavy library imports.
    if (opts.lowPriority && process.platform === 'win32' && child.pid) {
      const pid = child.pid;
      execFile('power' + 'shell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid}).PriorityClass = 'BelowNormal'`], { windowsHide: true, timeout: 5000 }, () => {});
    }

    const clearIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = null;
    };
    const resetIdle = () => {
      clearIdle();
      idleTimer = setTimeout(() => {
        fail(new Error(`Rust core stalled (no output for ${opts.idleTimeoutMs}ms)`));
      }, opts.idleTimeoutMs);
    };
    const cleanup = () => {
      clearIdle();
      opts.signal?.removeEventListener('abort', onAbort);
    };
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      try { child.kill(); } catch { /* ignore */ }
      reject(err);
    };
    const onAbort = () => fail(createAbortError());

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (settled) return;
      resetIdle();
      buffer += chunk;
      // Guard against a pathological single line (no newlines) exhausting memory.
      if (buffer.length > 16 * 1024 * 1024) {
        fail(new Error('Rust core produced an oversized output line'));
        return;
      }
      let idx = buffer.indexOf('\n');
      if (idx === -1) return;
      const lines: string[] = [];
      while (idx !== -1) {
        const line = buffer.slice(0, idx).replace(/\r$/, '');
        buffer = buffer.slice(idx + 1);
        if (line.trim()) lines.push(line);
        idx = buffer.indexOf('\n');
      }
      // Pause stdout while onLine handlers run to apply real backpressure.
      child.stdout.pause();
      lineChain = lineChain.then(async () => {
        for (const line of lines) {
          if (settled) return;
          await opts.onLine(line);
        }
      });
      lineChain.then(() => {
        if (!settled) child.stdout.resume();
      }, (err) => fail(err as Error));
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d: string) => {
      if (stderr.length < 8192) stderr += d;
    });

    child.on('error', (err) => fail(new Error(`Failed to start Rust core: ${err.message}`)));
    child.on('close', (code) => {
      if (settled) return;
      if (signal_aborted(opts.signal)) {
        fail(createAbortError());
        return;
      }
      lineChain.then(() => {
        if (settled) return;
        // Flush any trailing line without newline.
        const tail = buffer.trim();
        const doneTail = tail ? Promise.resolve(opts.onLine(tail)) : Promise.resolve();
        doneTail.then(() => {
          if (settled) return;
          settled = true;
          cleanup();
          if (code !== 0) {
            reject(new Error(`Rust core exited with code ${code}: ${stderr.trim().slice(0, 300)}`));
          } else {
            resolve({ code, stderr });
          }
        }, (err) => fail(err as Error));
      }, (err) => fail(err as Error));
    });

    resetIdle();
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdin.on('error', () => { /* EPIPE on abort is expected */ });

    if (opts.feedStdin) {
      const writeLine = (line: string): Promise<void> =>
        new Promise((res) => {
          if (settled || child.stdin.destroyed) { res(); return; }
          const ok = child.stdin.write(line.endsWith('\n') ? line : `${line}\n`, () => res());
          if (ok) return;
          child.stdin.once('drain', () => res());
        });
      const endStdin = () => {
        try { child.stdin.end(); } catch { /* ignore */ }
      };
      opts.feedStdin(writeLine, endStdin).catch((err) => {
        fail(err as Error);
      });
    } else {
      try { child.stdin.end(); } catch { /* ignore */ }
    }
  });
}

function signal_aborted(signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted);
}

export interface RustScanStreamSummary {
  count: number;
  failedDirs: number;
  elapsedMs: number;
}

/**
 * Streams directory scan results from Rust as they are found. `onBatch` is
 * awaited sequentially with backpressure so SQLite transactions can run per batch
 * while Rust keeps walking remaining directories.
 */
export async function rustScanStream(
  roots: string | readonly string[],
  extensions: readonly string[],
  options: {
    signal?: AbortSignal;
    batchSize?: number;
    onBatch: (files: RustScanFile[]) => void | Promise<void>;
  },
): Promise<RustScanStreamSummary | null> {
  if (!isRustCoreAvailable()) return null;
  const rootList = typeof roots === 'string' ? [roots] : Array.from(roots);
  const exts = extensions.map((e) => e.replace(/^\./, '')).join(',');
  const args = ['scan', '--ndjson', '--batch-size', String(options.batchSize ?? 2000), '--exts', exts];
  for (const r of rootList) args.push('--root', r);

  let summary: RustScanStreamSummary = { count: 0, failedDirs: 0, elapsedMs: 0 };
  await spawnRustLines({
    args,
    signal: options.signal,
    idleTimeoutMs: 60_000,
    onLine: async (line) => {
      const msg = JSON.parse(line);
      if (msg?.type === 'batch' && Array.isArray(msg.files)) {
        await options.onBatch(msg.files as RustScanFile[]);
      } else if (msg?.type === 'done') {
        summary = {
          count: Number(msg.count) || 0,
          failedDirs: Number(msg.failedDirs) || 0,
          elapsedMs: Number(msg.elapsedMs) || 0,
        };
      }
    },
  });
  return summary;
}

export interface RustAnalyzeStreamOptions {
  signal?: AbortSignal;
  /** Seconds of audio decoded per file for waveform/features. Default 14. */
  maxSeconds?: number;
  /** Seconds used for spectral/BPM feature vectors. Default 10. */
  featureSeconds?: number;
  /** Max FFT frames for key estimation. Default 160. */
  keyFrames?: number;
  /** Generate 2000-point peak envelope arrays (off by default in bulk jobs). */
  withPeaks?: boolean;
  /** Worker threads inside Rust (0 = all cores). Default leaves headroom for UI. */
  threads?: number;
  onResult: (result: RustAnalyzeResult) => void | Promise<void>;
}

/**
 * Streams audio analysis results from a single long-lived Rust process reading
 * NDJSON manifest lines from stdin. One process analyzes the entire queue with
 * rayon parallelism instead of respawning per 100-file batch or falling back to
 * JS/essentia when a batch contains a single MIDI file.
 */
export async function rustAnalyzeStream(
  files: readonly RustAnalyzeFile[],
  options: RustAnalyzeStreamOptions,
): Promise<{ count: number; elapsedMs: number } | null> {
  if (!isRustCoreAvailable() || files.length === 0) return null;
  const args = [
    'analyze', '--stream',
    '--max-seconds', String(options.maxSeconds ?? 10),
    '--feature-seconds', String(options.featureSeconds ?? 8),
    '--key-frames', String(options.keyFrames ?? 120),
    '--threads', String(options.threads ?? 0),
  ];
  if (options.withPeaks === false) args.push('--no-peaks');

  let count = 0;
  let elapsedMs = 0;
  await spawnRustLines({
    args,
    signal: options.signal,
    lowPriority: true,
    idleTimeoutMs: 90_000,
    onLine: async (line) => {
      const msg = JSON.parse(line);
      if (msg?.type === 'result' && msg.result) {
        count++;
        await options.onResult(msg.result as RustAnalyzeResult);
      } else if (msg?.type === 'done') {
        elapsedMs = Number(msg.elapsedMs) || 0;
      }
    },
    feedStdin: async (writeLine, endStdin) => {
      for (const f of files) {
        await writeLine(JSON.stringify({ path: f.path, name: f.name }));
      }
      endStdin();
    },
  });
  return { count, elapsedMs };
}
