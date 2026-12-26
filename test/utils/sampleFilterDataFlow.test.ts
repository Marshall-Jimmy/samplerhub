import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/services/ipcClient', () => ({
  ipcClient: {
    getCategories: vi.fn(),
    searchSamples: vi.fn(),
  },
}));

import { ipcClient } from '../../src/services/ipcClient';
import {
  PAD_TYPE_TO_CATEGORY,
  clearCategoryCache,
  getAllAudioSamples,
  getSampleSearchHints,
  getSamplesForPad,
} from '../../src/utils/sampleFilter';

const mocked = ipcClient as unknown as {
  getCategories: ReturnType<typeof vi.fn>;
  searchSamples: ReturnType<typeof vi.fn>;
};

const sampleRow = (id: number, fileName: string) => ({
  id,
  fileName,
  filePath: `D:/Samples/${fileName}`,
});

describe('sampleFilter data flow (pad / sequencer sample pickers)', () => {
  beforeEach(() => {
    clearCategoryCache();
    mocked.getCategories.mockReset();
    mocked.searchSamples.mockReset();
  });

  it('resolves a mapped pad type to its category id and queries that category', async () => {
    mocked.getCategories.mockResolvedValue([
      { id: 7, name: 'Kick' },
      { id: 8, name: 'Snare' },
    ]);
    mocked.searchSamples.mockResolvedValue({ items: [sampleRow(1, 'kick_909.wav')], total: 1 });

    const rows = await getSamplesForPad('Kick');

    expect(mocked.searchSamples).toHaveBeenCalledWith({ categoryId: 7, fileType: 'audio', limit: 200 });
    expect(rows).toEqual([{ id: 1, fileName: 'kick_909.wav', filePath: 'D:/Samples/kick_909.wav' }]);

    // 第二次命中分类缓存，不再请求分类表
    await getSamplesForPad('Snare');
    expect(mocked.getCategories).toHaveBeenCalledTimes(1);
    expect(PAD_TYPE_TO_CATEGORY['Snare']).toBe('Snare');
  });

  it('refreshes the category cache after clearCategoryCache()', async () => {
    mocked.getCategories.mockResolvedValue([{ id: 7, name: 'Kick' }]);
    mocked.searchSamples.mockResolvedValue({ items: [], total: 0 });

    await getSamplesForPad('Kick');
    clearCategoryCache();
    await getSamplesForPad('Kick');

    expect(mocked.getCategories).toHaveBeenCalledTimes(2);
  });

  it('falls back to the flat audio list when pad name has no category mapping', async () => {
    mocked.getCategories.mockResolvedValue([{ id: 7, name: 'Kick' }]);
    mocked.searchSamples.mockResolvedValue({ items: [sampleRow(2, 'mystery.wav')], total: 1 });

    const rows = await getSamplesForPad('Some Unknown Pad');

    expect(mocked.searchSamples).toHaveBeenCalledWith({ fileType: 'audio', limit: 500 });
    expect(rows).toEqual([{ id: 2, fileName: 'mystery.wav', filePath: 'D:/Samples/mystery.wav' }]);
  });

  it('falls back to the flat audio list when mapped category id is missing from the library', async () => {
    mocked.getCategories.mockResolvedValue([{ id: 99, name: 'Synth' }]);
    mocked.searchSamples.mockResolvedValue({ items: [sampleRow(3, 'fallback.wav')], total: 1 });

    const rows = await getSamplesForPad('Kick');

    expect(mocked.searchSamples).toHaveBeenCalledWith({ fileType: 'audio', limit: 500 });
    expect(rows.map((r) => r.id)).toEqual([3]);
  });

  it('returns an empty list instead of throwing when IPC fails', async () => {
    mocked.getCategories.mockRejectedValue(new Error('ipc down'));
    await expect(getSamplesForPad('Kick')).resolves.toEqual([]);

    mocked.searchSamples.mockRejectedValue(new Error('ipc down'));
    await expect(getAllAudioSamples()).resolves.toEqual([]);
  });

  it('caps hint categories for loop tracks and custom names', () => {
    expect(getSampleSearchHints('Loop 1', 'loop').categoryNames).toEqual(['Drum Loop', 'Loop', 'Instrument Loop']);
    expect(getSampleSearchHints('Pad 909', 'drum').categoryNames).toEqual(['Pad 909']);
  });
});
