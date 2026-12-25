import { describe, expect, it } from 'vitest';
import { DEFAULT_SHORTCUTS, mergePersistedShortcuts } from '../../src/stores/shortcutStore';
import { mergePersistedPitchState, type PitchState } from '../../src/stores/pitchStore';

describe('persisted state merge hardening', () => {
  it('fills missing shortcut keys with defaults', () => {
    const merged = mergePersistedShortcuts({ shortcuts: { playPause: 'Enter', focusSearch: 'Ctrl+P' } });
    expect(merged.playPause).toBe('Enter');
    expect(merged.focusSearch).toBe('Ctrl+P');
    expect(merged.navigateUp).toBe(DEFAULT_SHORTCUTS.navigateUp);
    expect(merged.escape).toBe(DEFAULT_SHORTCUTS.escape);
    expect(Object.keys(merged).sort()).toEqual(Object.keys(DEFAULT_SHORTCUTS).sort());
  });

  it('ignores invalid persisted shortcut values and malformed state', () => {
    const merged = mergePersistedShortcuts({
      shortcuts: { playPause: '', toggleFavorite: 123, navigateUp: null, escape: '  Esc  ' },
    });
    expect(merged.playPause).toBe(DEFAULT_SHORTCUTS.playPause);
    expect(merged.toggleFavorite).toBe(DEFAULT_SHORTCUTS.toggleFavorite);
    expect(merged.navigateUp).toBe(DEFAULT_SHORTCUTS.navigateUp);
    expect(merged.escape).toBe('  Esc  ');
    expect(mergePersistedShortcuts(null)).toEqual(DEFAULT_SHORTCUTS);
    expect(mergePersistedShortcuts('oops')).toEqual(DEFAULT_SHORTCUTS);
    expect(mergePersistedShortcuts({ shortcuts: [] })).toEqual(DEFAULT_SHORTCUTS);
  });

  it('sanitizes persisted pitch maps and keeps store actions intact', () => {
    const current = {
      pitches: { keep: 2 },
      customSourceKeys: { keep: 'Cmin' },
      setPitch: () => {},
      resetPitch: () => {},
      setCustomSourceKey: () => {},
    } as PitchState;

    const merged = mergePersistedPitchState(
      {
        pitches: { a: 3, b: 3.6, zero: 0, tooHigh: 13, tooLow: -13, bad: 'x', nil: null },
        customSourceKeys: { k: ' Dmin ', empty: '   ', bad: 42 },
      },
      current,
    );

    expect(merged.pitches).toEqual({ a: 3, b: 4 });
    expect(merged.customSourceKeys).toEqual({ k: 'Dmin' });
    expect(merged.setPitch).toBe(current.setPitch);
    expect(merged.resetPitch).toBe(current.resetPitch);
  });

  it('falls back to empty maps when persisted pitch state is malformed', () => {
    const current = {
      pitches: {},
      customSourceKeys: {},
      setPitch: () => {},
      resetPitch: () => {},
      setCustomSourceKey: () => {},
    } as PitchState;

    expect(mergePersistedPitchState(null, current)).toMatchObject({ pitches: {}, customSourceKeys: {} });
    expect(mergePersistedPitchState({ pitches: 'nope', customSourceKeys: [1, 2] }, current)).toMatchObject({
      pitches: {},
      customSourceKeys: {},
    });
  });
});
