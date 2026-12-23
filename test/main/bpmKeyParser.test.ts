// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { normalizeKeyName } from '../../electron/main/services/bpmKeyParser';

describe('normalizeKeyName', () => {
  it('normalizes common tag spellings to the app convention', () => {
    expect(normalizeKeyName('Am')).toBe('Amin');
    expect(normalizeKeyName('A minor')).toBe('Amin');
    expect(normalizeKeyName('a min')).toBe('Amin');
    expect(normalizeKeyName('C')).toBe('Cmaj');
    expect(normalizeKeyName('Cmaj')).toBe('Cmaj');
    expect(normalizeKeyName('F#m')).toBe('F#min');
    expect(normalizeKeyName('Bb')).toBe('Bbmaj');
    expect(normalizeKeyName('  D# min ')).toBe('D#min');
  });

  it('keeps unknown notations and handles empty input', () => {
    expect(normalizeKeyName('')).toBeNull();
    expect(normalizeKeyName(null)).toBeNull();
    expect(normalizeKeyName('Amin7')).toBe('Amin7');
  });
});
