import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: () => '', relaunch: vi.fn(), exit: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
}));

import {
  estimateAnalysisTime,
  normalizeAnalysisConfig,
  parseStoredAnalysisConfig,
} from '../../electron/main/services/analysisQueue';

describe('analysisQueue config hardening', () => {
  it('coerces partial configs and clamps concurrency into 1..4', () => {
    expect(normalizeAnalysisConfig({ enableCLAP: true, concurrency: 99 })).toEqual({
      enableCLAP: true,
      enablePANNs: false,
      enableEssentia: false,
      concurrency: 4,
    });
    expect(normalizeAnalysisConfig({ concurrency: 0 }).concurrency).toBe(2);
    expect(normalizeAnalysisConfig({ concurrency: -3 }).concurrency).toBe(2);
    expect(normalizeAnalysisConfig({ concurrency: 'x' }).concurrency).toBe(2);
    expect(normalizeAnalysisConfig(null)).toEqual({
      enableCLAP: false,
      enablePANNs: false,
      enableEssentia: false,
      concurrency: 2,
    });
  });

  it('falls back to defaults for corrupt stored JSON instead of throwing', () => {
    expect(parseStoredAnalysisConfig('{not json')).toEqual({
      enableCLAP: true,
      enablePANNs: true,
      enableEssentia: true,
      concurrency: 2,
    });
    expect(parseStoredAnalysisConfig(null)).toEqual({
      enableCLAP: true,
      enablePANNs: true,
      enableEssentia: true,
      concurrency: 2,
    });
    expect(parseStoredAnalysisConfig(JSON.stringify({ enableCLAP: true, concurrency: 1 }))).toEqual({
      enableCLAP: true,
      enablePANNs: false,
      enableEssentia: false,
      concurrency: 1,
    });
  });

  it('never returns Infinity/NaN from estimateAnalysisTime', () => {
    expect(estimateAnalysisTime(10, { enableCLAP: true, enablePANNs: false, enableEssentia: false, concurrency: 0 })).toBe(8000);
    expect(Number.isFinite(estimateAnalysisTime(10, { enableCLAP: true, enablePANNs: true, enableEssentia: true, concurrency: 2 }))).toBe(true);
  });
});
