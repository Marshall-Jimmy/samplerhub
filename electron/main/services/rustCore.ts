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
import { spawn } from 'node:child_process';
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
