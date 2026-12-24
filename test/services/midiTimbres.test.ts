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

  it('音调踩镲识别：多音高变调 HH 自动映射 tonalhat，单音高 HH 保持普通闭镲', () => {
    // 构造多音高 HH：20 个短音符在 45..65 之间跳跃（典型 FL Studio 变调滚镲）
    const events: number[] = [];
    for (let i = 0; i < 20; i++) {
      const pitch = 45 + ((i * 7) % 21);
      events.push(0x00, 0x90, pitch, 90, 0x18, 0x80, pitch, 0); // 间隔 24 ticks，短促音
    }
    const song = parseMidiFileData(buildSmf({ events }));
    song.tracks[0].name = 'ill hi hat 17';
    const plan = buildPlaybackPlan(song, { fileName: 'hh mid 1.mid', categoryName: 'MIDI Drum' });
    expect(plan.timbresUsed).toContain('tonalhat');
    expect(plan.events[0].timbre).toBe('tonalhat');
    expect(plan.events[0].hatRefMidi).toBeTypeOf('number');
    expect(plan.events.every(e => e.timbre === 'tonalhat')).toBe(true);
    // 短音符应是紧收闭镲
    expect(plan.events[0].drumVoice).toBe('chh');

    // 单音高 HH（全部 pitch 60）保持普通 chh
    const singleEvents: number[] = [];
    for (let i = 0; i < 10; i++) singleEvents.push(0x00, 0x90, 60, 95, 0x30, 0x80, 60, 0);
    const singleSong = parseMidiFileData(buildSmf({ events: singleEvents }));
    singleSong.tracks[0].name = 'Fiji (Hi-Hat) 1';
    const singlePlan = buildPlaybackPlan(singleSong, { fileName: 'Wolley HH MIDI 129.mid', categoryName: 'MIDI Drum' });
    expect(singlePlan.events.every(e => e.timbre === 'drums' && e.drumVoice === 'chh')).toBe(true);

    // 同一轨道内长音符自动给开镲尾音，短音符给闭镲
    const mixed: number[] = [];
    mixed.push(0x00, 0x90, 60, 90, 0x12, 0x80, 60, 0);   // 18 ticks 短音 -> chh
    for (let i = 0; i < 8; i++) {
      const p = 52 + i * 2;
      mixed.push(0x00, 0x90, p, 90, 0x0c, 0x80, p, 0);   // 12 ticks 短音
    }
    mixed.push(0x00, 0x90, 60, 90, 0x83, 0x60, 0x80, 60, 0); // 480 ticks 长音 -> ohh
    const mixSong = parseMidiFileData(buildSmf({ events: mixed }));
    mixSong.tracks[0].name = 'HH roll';
    const mixPlan = buildPlaybackPlan(mixSong, { fileName: 'hh.mid', categoryName: 'MIDI Drum' });
    const longEv = mixPlan.events.find(e => e.dur >= 0.49);
    expect(longEv?.timbre).toBe('tonalhat');
    expect(longEv?.drumVoice).toBe('ohh');
  });

  it('OH / Open Hat 关键词与变调开镲识别正确，PERC 泛称让位于轨道具体乐器名', () => {
    // 单音高 OH (10).mid -> ohh（而不是 perc）
    const ohSong = parseMidiFileData(buildSmf({ events: [0x00, 0x90, 60, 100, 0x60, 0x80, 60, 0] }));
    ohSong.tracks[0].name = 'OH - Wave 1';
    const ohPlan = buildPlaybackPlan(ohSong, { fileName: 'OH (10).mid', categoryName: 'MIDI Drum' });
    expect(ohPlan.events[0].timbre).toBe('drums');
    expect(ohPlan.events[0].drumVoice).toBe('ohh');

    // 多音高 oh mid 3.mid -> tonalhat，且长音符保持开镲 ohh
    const evs: number[] = [];
    for (const p of [40, 48, 55, 60, 64, 67, 52, 58]) {
      evs.push(0x00, 0x90, p, 95, 0x60, 0x80, p, 0);
    }
    const ohMidSong = parseMidiFileData(buildSmf({ events: evs }));
    ohMidSong.tracks[0].name = 'raygan open hat 1';
    const ohMidPlan = buildPlaybackPlan(ohMidSong, { fileName: 'oh mid 3.mid', categoryName: 'MIDI Drum' });
    expect(ohMidPlan.events[0].timbre).toBe('tonalhat');
    expect(ohMidPlan.events.every(e => e.drumVoice === 'ohh')).toBe(true);

    // PERC (41).mid 轨道名其实写着 Closed Hihat -> 按踩镲处理，不当泛称 perc
    const percFileSong = parseMidiFileData(buildSmf({ events: [0x00, 0x90, 61, 100, 0x60, 0x80, 61, 0] }));
    percFileSong.tracks[0].name = 'Cymatics - VYPR Modern Closed Hihat 12 1';
    const percPlan = buildPlaybackPlan(percFileSong, { fileName: 'PERC (41).mid', categoryName: 'MIDI Drum' });
    expect(percPlan.events[0].drumVoice).toBe('chh');
  });

  it('用户手动指定音调踩镲时任意 MIDI 都走 tonalhat；10 通道 GM 鼓轨不被误判为音调镲', () => {
    const melodic = mkSongWith(64, 0, 'Piano Line');
    const forced = buildPlaybackPlan(melodic, { fileName: 'x.mid', override: 'tonalhat' });
    expect(forced.events[0].timbre).toBe('tonalhat');
    expect(forced.timbresUsed).toEqual(['tonalhat']);

    // 10 通道 GM 鼓：多个音高（36 kick / 38 snare / 42 chh）仍按 GM 鼓映射
    const gmEv = [
      0x00, 0x99, 36, 100, 0x18, 0x89, 36, 0,
      0x00, 0x99, 38, 100, 0x18, 0x89, 38, 0,
      0x00, 0x99, 42, 100, 0x18, 0x89, 42, 0,
      0x00, 0x99, 46, 100, 0x18, 0x89, 46, 0,
    ];
    const gmSong = parseMidiFileData(buildSmf({ events: gmEv }));
    gmSong.tracks[0].name = 'Kit HH';
    const gmPlan = buildPlaybackPlan(gmSong, { fileName: 'hh.mid', categoryName: 'MIDI Drum' });
    expect(gmPlan.events.every(e => e.timbre === 'drums')).toBe(true);
    expect(gmPlan.events.map(e => e.drumVoice)).toEqual(['kick', 'snare', 'chh', 'ohh']);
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
