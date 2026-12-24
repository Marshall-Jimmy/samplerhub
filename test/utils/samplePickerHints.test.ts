import { describe, expect, it } from 'vitest';
import { getSampleSearchHints, PAD_TYPE_TO_CATEGORY } from '../../src/utils/sampleFilter';

describe('getSampleSearchHints', () => {
  it('covers all default sequencer track names (previously missing from mapping)', () => {
    for (const name of ['Kick', 'Snare', 'Hi-Hat', 'Clap', 'Tom', 'Crash']) {
      const h = getSampleSearchHints(name);
      expect(h.categoryNames.length).toBeGreaterThan(0);
      expect(h.keywords.length).toBeGreaterThan(0);
    }
    expect(getSampleSearchHints('Hi-Hat').categoryNames).toContain('Hi-Hat');
    expect(getSampleSearchHints('Clap').categoryNames).toContain('Clap');
    expect(getSampleSearchHints('Tom').categoryNames).toContain('Tom');
  });

  it('loop tracks prefer loop categories', () => {
    const h = getSampleSearchHints('Anything', 'loop');
    expect(h.categoryNames.some((c) => c.toLowerCase().includes('loop'))).toBe(true);
  });

  it('keeps PAD_TYPE_TO_CATEGORY backward-compatible and adds missing sequencer keys', () => {
    expect(PAD_TYPE_TO_CATEGORY['Hi-Hat']).toBe('Hi-Hat');
    expect(PAD_TYPE_TO_CATEGORY['Clap']).toBe('Clap');
    expect(PAD_TYPE_TO_CATEGORY['Tom']).toBe('Tom');
    expect(PAD_TYPE_TO_CATEGORY['Unknown']).toBeUndefined();
  });
});
