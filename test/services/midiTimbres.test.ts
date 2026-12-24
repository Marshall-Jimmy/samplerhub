import { describe, it, expect } from 'vitest';
import { parseMidiFileData } from '../../src/services/midi/midiFileParser';
import {
  buildPlaybackPlan,
  gmProgramToTimbre,
  gmDrumVoice,
} from '../../src/services/midi/midiTimbres';

/** 构造测试用 MIDI 字节流 */
function buildSmf(opts: {
  division?: number;
  tempos?: Array<{ tick: number; us: number }>;
  events: number[]; // 完整字节序列（不含 delta 的可自行拼装）
  rawBody?: number[];
}): Uint8Array {
  let body: number[];
  if (opts.rawBody) {
    body = opts.rawBody;
  } else {
    body = [];
    const varLen = (v: number) => {
      const arr = [v & 0x7f];
      v >>= 7;
      while (v > 0) { arr.unshift((v & 0x7f) | 0x80); v >>= 7; }
      return arr;
    };
    const tempos = [...(opts.tempos || [{ tick: 0, us: 500000 }])].sort((a, b) => a.tick - b.tick);
    // 简单测试文件：所有 tempo 放在开头指定 delta 处，其余事件 body 里自带 delta
    for (const t of tempos) {
      body.push(...varLen(t.tick), 0xff, 0x51, 0x03, (t.us >> 16) & 0xff, (t.us >> 8) & 0xff, t.us & 0xff);
    }
    body.push(...opts.events);
    body.push(0x00, 0xff, 0x2f, 0x00);
  }
  const header = [
    0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6,
    0, 0, 0, 1,
    ((opts.division ?? 480) >> 8) & 0xff, (opts.division ?? 480) & 0xff,
  ];
  const trackLen = body.length;
  const trackHeader = [
    0x4d, 0x54, 0x72, 0x6b,
    (trackLen >>> 24) & 0xff, (trackLen >>> 16) & 0xff, (trackLen >>> 8) & 0xff, trackLen & 0xff,
  ];
  return new Uint8Array([...header, ...trackHeader, ...body]);
}

describe('midiFileParser (SMF)', () => {
  it('解析 120BPM 四音符 running status 与 velocity=0 停止，时间精确', () => {
    const events = [
      // delta 0: Program Change (不声明时则为非显式)
      0x00, 0x90, 60, 100,
      // delta 240: running status note on 62
      0x81, 0x70, 62, 80, // 0x81,0x70 = 240
      // delta 240: note off 60
      0x81, 0x70, 0x80, 60, 0,
      // delta 240: velocity 0 = note off 62
      0x81, 0x70, 0x90, 62, 0,
    ];
    const song = parseMidiFileData(buildSmf({ events }));
    expect(song.notes).toHaveLength(2);
    expect(song.notes[0].midi).toBe(60);
    expect(song.notes[0].time).toBeCloseTo(0, 5);
    expect(song.notes[0].duration).toBeCloseTo(0.5, 5);
    expect(song.notes[1].midi).toBe(62);
    expect(song.notes[1].time).toBeCloseTo(0.25, 5);
    expect(song.notes[1].duration).toBeCloseTo(0.5, 5);
    expect(song.notes[0].programExplicit).toBe(false);
    expect(song.tempoBpm).toBe(120);
  });

  it('CC64 延音踏板把音符延长到踏板松开', () => {
    const events = [
      0x00, 0xb0, 64, 127, // sustain on at 0
      0x00, 0x90, 60, 90,  // note 60 on at 0
      0x83, 0x60, 0x80, 60, 0, // delta 480: note 60 off (held by sustain)
      0x83, 0x60, 0xb0, 64, 0, // delta 480: sustain off at tick 960 (= 1.0s @120BPM)
    ];
    const song = parseMidiFileData(buildSmf({ events }));
    expect(song.notes[0].duration).toBeCloseTo(1.0, 5);
  });

  it('显式 Program Change 被标记为 programExplicit=true 并跟随音符', () => {
    const events = [
      0x00, 0xc0, 33,       // program 33 (finger bass) on ch 0
      0x00, 0x90, 36, 110,  // note on 36
      0x60, 0x80, 36, 0,    // delta 96 off
      0x00, 0xc0, 48,       // program 48 (strings)
      0x00, 0x90, 60, 90,   // note on 60
      0x60, 0x80, 60, 0,
    ];
    const song = parseMidiFileData(buildSmf({ events }));
    expect(song.notes).toHaveLength(2);
    expect(song.notes[0].program).toBe(33);
    expect(song.notes[0].programExplicit).toBe(true);
    expect(song.notes[1].program).toBe(48);
    expect(song.tracks[0].programExplicit).toBe(true);
  });
});

describe('分类型音色决策 (MIDI Timbre Resolver)', () => {
  const mkSongWith = (midiNote: number, channel = 0, trackName = '', program = 0, explicit = false) => {
    // 单个音符 on/off at 120 BPM
    const events = [
      ...(explicit ? [0x00, 0xc0, program] : []),
      0x00, 0x90 | channel, midiNote, 100,
      0x60, 0x80 | channel, midiNote, 0,
    ];
    void trackName;
    const song = parseMidiFileData(buildSmf({ events }));
    if (trackName) song.tracks[0].name = trackName;
    return song;
  };

  it('鼓分类下的拍手 MIDI（音高 60、ch0）映射到真实拍手鼓声而非钢琴', () => {
    const song = mkSongWith(60, 0, 'Clap P1 1');
    const plan = buildPlaybackPlan(song, { fileName: '!Clap MIDI 8 Bar.mid', categoryName: 'MIDI Drum' });
    expect(plan.events[0].timbre).toBe('drums');
    expect(plan.events[0].drumVoice).toBe('clap');
  });

  it('踩镲 loop（音高 58-60、名称含 HH）映射到闭镲音色', () => {
    const song = mkSongWith(60, 0, 'Fiji (Hi-Hat) 1');
    const plan = buildPlaybackPlan(song, { fileName: 'Wolley HH MIDI 102.mid', categoryName: 'MIDI Drum' });
    expect(plan.events[0].timbre).toBe('drums');
    expect(plan.events[0].drumVoice).toBe('chh');
  });

  it('10 通道（channel=9）永远使用 GM 鼓映射', () => {
    const song = mkSongWith(36, 9, 'Piano');
    const plan = buildPlaybackPlan(song, { fileName: 'anything.mid', categoryName: 'MIDI Melodic' });
    expect(plan.events[0].timbre).toBe('drums');
    expect(plan.events[0].drumVoice).toBe('kick');
  });

  it('不同 MIDI 分类分配不同乐器：贝斯/和弦电钢/主音 Lead/音域推断', () => {
    const bassSong = mkSongWith(36, 0, 'Deep Sub');
    expect(buildPlaybackPlan(bassSong, { fileName: 'sub.mid', categoryName: 'MIDI Bass' }).events[0].timbre).toBe('bass');

    const chordSong = mkSongWith(60, 0, 'Chords');
    expect(buildPlaybackPlan(chordSong, { fileName: 'chords.mid', categoryName: 'MIDI Chord' }).events[0].timbre).toBe('epiano');

    const leadSong = mkSongWith(72, 0, 'Track');
    expect(buildPlaybackPlan(leadSong, { fileName: 'melodic.mid', categoryName: 'MIDI Melodic' }).events[0].timbre).toBe('piano');

    const leadCat = mkSongWith(72, 0, 'Lead');
    expect(buildPlaybackPlan(leadCat, { fileName: 'lead.mid', categoryName: 'MIDI Lead' }).events[0].timbre).toBe('lead');
  });

  it('显式 GM Program Change 优先于分类提示（除非用户手动 override）', () => {
    const progStrings = mkSongWith(60, 0, 'Strings', 48, true);
    expect(buildPlaybackPlan(progStrings, { fileName: 'x.mid', categoryName: 'MIDI Chord' }).events[0].timbre).toBe('strings');

    const userOverride = buildPlaybackPlan(progStrings, { fileName: 'x.mid', categoryName: 'MIDI Chord', override: 'mallet' });
    expect(userOverride.events[0].timbre).toBe('mallet');
  });

  it('GM 乐器族与鼓号映射正确', () => {
    expect(gmProgramToTimbre(0)).toBe('piano');
    expect(gmProgramToTimbre(33)).toBe('bass');
    expect(gmProgramToTimbre(80)).toBe('lead');
    expect(gmProgramToTimbre(89)).toBe('pad');
    expect(gmDrumVoice(38)).toBe('snare');
    expect(gmDrumVoice(46)).toBe('ohh');
  });
});
