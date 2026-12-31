import { describe, it, expect } from 'vitest';
import {
  matchBuiltinGenre,
  parseAiPlanJson,
  extractJsonObject,
  keyCompatibility,
  scoreSampleForGroup,
  isAiConfigured,
  BUILTIN_GENRES,
  resolvePlan,
} from '../../src/services/aiMusicAdvisor';
import { localizeBuiltinGenrePlan, getOverlayGroupTitleCount } from '../../src/services/aiGenreI18n';
import { setUiLang } from '../../src/i18n/uiLang';
import { generateStackFromSeed } from '../../src/services/stacks/stackGenerator';
import type { Sample } from '../../shared/types/sample.types';
import type { AiConfig } from '../../src/stores/settingsStore';

function makeSample(overrides: Partial<Sample>): Sample {
  return {
    id: 1, filePath: '/lib/sample.wav', fileName: 'loop.wav', fileSize: 1000, fileHash: '',
    fileType: 'audio', createdAt: new Date(), modifiedAt: new Date(),
    duration: 4, sampleRate: 44100, bitRate: 1411000, channels: 2,
    bpm: 105, key: 'Fmin', categoryId: null, waveformData: null, isCorrupted: false,
    isFavorite: false, playCount: 0, lastPlayedAt: null, indexedAt: new Date(), tags: [], category: null,
    ...overrides,
  } as Sample;
}

describe('AI music advisor — builtin genre matching', () => {
  it('matches afrobeat from Chinese and English prompts', () => {
    expect(matchBuiltinGenre('我想做个 afrobeat')?.id).toBe('afrobeat');
    expect(matchBuiltinGenre('想要一点非洲节拍的感觉')?.id).toBe('afrobeat');
    expect(matchBuiltinGenre('Afrobeats type beat 100bpm')?.id).toBe('afrobeat');
  });

  it('matches other popular genres (lofi, drill, amapiano, techno)', () => {
    expect(matchBuiltinGenre('深夜放松 lofi 学习音乐')?.id).toBe('lofi');
    expect(matchBuiltinGenre('来一段暗黑 UK Drill')?.id).toBe('drill');
    expect(matchBuiltinGenre('想做个 amapiano')?.id).toBe('amapiano');
    expect(matchBuiltinGenre('techno 工业风')?.id).toBe('techno');
  });

  it('returns null for unknown prompts so fallback logic can take over', () => {
    expect(matchBuiltinGenre('xyz unknown gibberish 123')).toBeNull();
  });
});

describe('AI response JSON extraction & plan normalization', () => {
  it('parses JSON wrapped in markdown code fences', () => {
    const raw = extractJsonObject('```json\n{"genre": "Afrobeat"}\n```');
    expect(raw.genre).toBe('Afrobeat');
  });

  it('normalizes a valid AI plan into our schema with defaults', () => {
    const plan = parseAiPlanJson(JSON.stringify({
      genre: 'Afrobeat', genreZh: '非洲节拍', summary: '西非切分律动',
      bpm: 106, bpmRange: [100, 112], keys: ['Fmin', 'Cmin', 'invalid-key'],
      grooveTips: ['留白给打击乐'],
      groups: [
        { title: '底鼓', role: 'kick', type: 'oneshot', keywords: ['afro kick', 'kick'] },
        { title: '低音', role: 'bass', type: 'loop', keywords: ['log drum'], pitchMatched: true },
        { title: '旋律', role: 'melody', type: 'loop', keywords: ['guitar loop'], pitchMatched: true },
      ],
    }));
    expect(plan.genre).toBe('Afrobeat');
    expect(plan.bpm).toBe(106);
    expect(plan.bpmMin).toBe(100);
    expect(plan.bpmMax).toBe(112);
    expect(plan.keys).toEqual(['Fmin', 'Cmin']); // invalid key filtered out
    expect(plan.groups[0].pitchMatched).toBe(false); // kick defaults to false
    expect(plan.groups[1].pitchMatched).toBe(true);
  });

  it('rejects AI responses with fewer than 3 groups', () => {
    expect(() => parseAiPlanJson('{"genre":"X","groups":[{"title":"a"},{"title":"b"}]}')).toThrow();
  });
});

describe('music-theory key compatibility & sample scoring', () => {
  it('scores exact key highest, relative major/minor high, semitone clash low', () => {
    expect(keyCompatibility('Cmin', ['Cmin']).kind).toBe('exact');
    expect(keyCompatibility('Ebmaj', ['Cmin']).kind).toBe('relative'); // C minor's relative major is Eb major
    expect(keyCompatibility('Cmin', ['Ebmaj']).kind).toBe('relative');
    expect(keyCompatibility('C#min', ['Cmin']).kind).toBe('other'); // semitone clash
    expect(keyCompatibility('C#min', ['Cmin']).score).toBeLessThan(0);
  });

  it('ranks matching-key melodic loops above clashing-key loops and picks nearest BPM', () => {
    const plan = {
      genre: 'Afrobeat', genreZh: '非洲节拍', summary: '', bpm: 105, bpmMin: 100, bpmMax: 110,
      keys: ['Fmin', 'Cmin'], grooveTips: [],
      groups: [
        { title: '旋律', role: 'melody' as const, type: 'loop' as const, keywords: ['guitar loop'], pitchMatched: true },
        { title: '底鼓', role: 'kick' as const, type: 'oneshot' as const, keywords: ['kick'], pitchMatched: false },
      ],
    };
    const good = makeSample({ fileName: 'Afro_Guitar_Loop_105bpm_Fmin.wav', key: 'Fmin', bpm: 105 });
    const clash = makeSample({ fileName: 'Afro_Guitar_Loop_105bpm_Gbmin.wav', key: 'F#min', bpm: 105 });
    const wrongBpm = makeSample({ fileName: 'Afro_Guitar_Loop_160bpm_Fmin.wav', key: 'Fmin', bpm: 160 });

    const sGood = scoreSampleForGroup(good, plan.groups[0], plan).total;
    const sClash = scoreSampleForGroup(clash, plan.groups[0], plan).total;
    const sBpm = scoreSampleForGroup(wrongBpm, plan.groups[0], plan).total;
    expect(sGood).toBeGreaterThan(sClash);
    expect(sGood).toBeGreaterThan(sBpm);
  });

  it('penalizes long loops inside one-shot kick groups', () => {
    const plan = {
      genre: 'Trap', genreZh: '陷阱', summary: '', bpm: 140, bpmMin: 135, bpmMax: 145,
      keys: ['Cmin'], grooveTips: [], groups: [
        { title: 'Kick', role: 'kick' as const, type: 'oneshot' as const, keywords: ['kick'], pitchMatched: false },
      ],
    };
    const shortKick = makeSample({ fileName: 'Punchy_Kick_01.wav', duration: 0.4, key: null, bpm: null });
    const longLoopNamedKick = makeSample({ fileName: 'Kick_Loop_Full_140.wav', duration: 16, key: null, bpm: 140 });
    expect(scoreSampleForGroup(shortKick, plan.groups[0], plan).total)
      .toBeGreaterThan(scoreSampleForGroup(longLoopNamedKick, plan.groups[0], plan).total);
  });
});

describe('AI configuration detection', () => {
  it('requires apiKey unless baseUrl is a local server (Ollama)', () => {
    const base: AiConfig = { provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: '', model: 'gpt-4o-mini' };
    expect(isAiConfigured(base)).toBe(false);
    expect(isAiConfigured({ ...base, apiKey: 'sk-test' })).toBe(true);
    expect(isAiConfigured({ ...base, baseUrl: 'http://localhost:11434/v1', apiKey: '' })).toBe(true);
    expect(isAiConfigured({ ...base, baseUrl: 'http://127.0.0.1:1234/v1', apiKey: '' })).toBe(true);
  });
});

describe('builtin genre plan localization', () => {
  const cjk = /[\u4e00-\u9fff]/;

  it('covers every builtin genre with matching group count and clean English copy', () => {
    for (const g of BUILTIN_GENRES) {
      expect(getOverlayGroupTitleCount(g.id), g.id).toBe(g.groups.length);
      const en = localizeBuiltinGenrePlan({ ...g }, g.id, 'en');
      expect(en.summary, g.id).not.toBe(g.summary);
      expect(en.grooveTips.length, g.id).toBe(g.grooveTips.length);
      expect(cjk.test(en.summary), g.id).toBe(false);
      expect(en.grooveTips.some(tip => cjk.test(tip)), g.id).toBe(false);
      expect(en.groups.some(x => cjk.test(x.title)), g.id).toBe(false);
    }
  });

  it('keeps zh-CN original copy and falls back for unknown genre ids', () => {
    const g = BUILTIN_GENRES[0];
    expect(localizeBuiltinGenrePlan({ ...g }, g.id, 'zh-CN')).toEqual({ ...g });
    expect(localizeBuiltinGenrePlan({ ...g }, 'unknown-genre', 'en').summary).toBe(g.summary);
  });

  it('resolvePlan picks localized plans by UI language (builtin + generic fallback)', async () => {
    const cfg: AiConfig = { provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: '', model: 'gpt-4o-mini' };
    try {
      setUiLang('en');
      const en = await resolvePlan('I want to make house', cfg);
      expect(en.source).toBe('builtin');
      expect(cjk.test(en.plan.summary)).toBe(false);
      expect(en.plan.grooveTips.some(tip => cjk.test(tip))).toBe(false);
      expect(en.plan.groups.some(x => cjk.test(x.title))).toBe(false);

      const generic = await resolvePlan('xyzzy unknown style 123', cfg);
      expect(generic.source).toBe('keyword');
      expect(cjk.test(generic.plan.summary)).toBe(false);
      expect(generic.plan.grooveTips.some(tip => cjk.test(tip))).toBe(false);
      expect(generic.plan.groups.some(x => cjk.test(x.title))).toBe(false);

      setUiLang('zh-CN');
      const zh = await resolvePlan('我想做个 house', cfg);
      expect(zh.source).toBe('builtin');
      expect(zh.plan.genreZh).toBe('浩室舞曲');
    } finally {
      setUiLang('zh-CN');
    }
  });

  it('localizes stack generator user-facing messages by UI language', async () => {
    const oneShot = { id: 's1', name: 'Hit.wav', tags: [], duration: 0.4, previewUrl: '', source: 'lotsofsounds' };
    try {
      setUiLang('en');
      await expect(generateStackFromSeed(oneShot)).rejects.toThrow(/ONE_SHOT_SEED: Stacks can only use a loopable Loop/);
      setUiLang('zh-CN');
      await expect(generateStackFromSeed(oneShot)).rejects.toThrow(/Stacks 只能以可循环的 Loop 作为种子/);
    } finally {
      setUiLang('zh-CN');
    }
  });
});
