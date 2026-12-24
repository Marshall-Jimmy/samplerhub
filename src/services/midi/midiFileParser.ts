/**
 * 纯 TypeScript Standard MIDI File (SMF) 解析器
 *
 * 零 DOM / Electron 依赖，可在浏览器渲染进程、Web Worker 与 Node/Vitest 测试中直接运行。
 * 特性：
 * - Format 0 / 1 / 2，多音轨合并 Tempo Map（精确到微秒的 μs/quarter 积分），支持缺失 tempo 默认 120BPM
 * - SMPTE 时间基准回退支持
 * - Running Status、Variable Length Quantity、Note On(velocity 0 = Note Off) 配对、未闭合音符兜底
 * - 显式 Program Change (0xCn) 记录（区分“文件未声明乐器（默认 0）”与“明确指定钢琴 0”）
 * - CC7 音量、CC10 声像、CC64 延音踏板（踏板踩下时延长 note-off 至踏板松开）
 */

export interface RawNoteEvent {
  midi: number;
  time: number;         // seconds
  duration: number;     // seconds
  velocity: number;     // 0..1
  channel: number;      // 0..15
  trackIndex: number;   // 原始音轨下标
  program: number;      // 起始时刻生效的 GM program (0..127)
  programExplicit: boolean;
  pan: number;          // -1..1
  volumeScale: number;  // 由 CC7 推导的音量系数
}

export interface ParsedMidiTrackInfo {
  trackIndex: number;
  name: string;
  channels: number[];
  noteCount: number;
  minPitch: number;
  maxPitch: number;
  meanPitch: number;
  program: number | null;           // 轨道首个显式 program（未显式声明为 null）
  programExplicit: boolean;
  notes: RawNoteEvent[];
}

export interface ParsedMidiSong {
  duration: number;          // 最后一个音符结束时间（秒），至少 0.1
  tempoBpm: number | null;
  timeSignature: [number, number];
  tracks: ParsedMidiTrackInfo[];
  notes: RawNoteEvent[];     // 按 time 升序排列的所有音符
}

interface RawNoteSpan {
  midi: number;
  startTick: number;
  endTick: number;
  velocity: number;
  channel: number;
  trackIndex: number;
  program: number;
  programExplicit: boolean;
}

function readU32(b: Uint8Array, i: number): number {
  return (((b[i] << 24) >>> 0) + ((b[i + 1] << 16) >>> 0) + (b[i + 2] << 8) + b[i + 3]) >>> 0;
}
function readU16(b: Uint8Array, i: number): number {
  return (b[i] << 8) | b[i + 1];
}

function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes).replace(/\0+$/g, '').trim();
  } catch {
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return s.replace(/\0+$/g, '').trim();
  }
}

/** 二分查找：找到最大的 tick 不超过 target 的下标（arr 按 tick 升序且非空） */
function upperBoundTick(arr: Array<{ tick: number }>, target: number): number {
  let lo = 0, hi = arr.length - 1, ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid].tick <= target) { ans = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  return ans;
}

export function parseMidiFileData(input: ArrayBuffer | Uint8Array): ParsedMidiSong {
  const b = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (b.length < 14 || readU32(b, 0) !== 0x4d546864) {
    throw new Error('Invalid MIDI file: missing MThd header');
  }
  const headerLen = readU32(b, 4);
  const format = readU16(b, 8);
  const numTracks = readU16(b, 10);
  const division = readU16(b, 12);
  const isSmpte = (division & 0x8000) !== 0;
  const ppq = isSmpte ? 480 : Math.max(1, division);
  let fps = 30, subFrame = 100;
  if (isSmpte) {
    const high = (division >> 8) & 0xff;
    fps = high === 245 ? 29.97 : high >= 224 ? (256 - high) : 30;
    subFrame = division & 0xff;
  }

  let pos = 8 + headerLen;
  const rawNotes: RawNoteSpan[] = [];
  const tempos: Array<{ tick: number; tempoUs: number; order: number }> = [];
  const sustainByCh: Map<number, Array<{ tick: number; down: boolean }>> = new Map();
  const volByCh: Map<number, Array<{ tick: number; value: number }>> = new Map();
  const panByCh: Map<number, Array<{ tick: number; value: number }>> = new Map();
  const trackMeta = new Map<number, { name: string }>();

  let firstTimeSig: [number, number] | null = null;
  let tempoOrder = 0;

  const pushChMap = (map: Map<number, Array<{ tick: number; value: number }>>, ch: number, tick: number, value: number) => {
    if (!map.has(ch)) map.set(ch, []);
    map.get(ch)!.push({ tick, value });
  };

  for (let t = 0; t < numTracks && pos + 8 <= b.length; t++) {
    const chunkType = readU32(b, pos);
    const chunkLen = readU32(b, pos + 4);
    pos += 8;
    const chunkEnd = Math.min(b.length, pos + chunkLen);
    if (chunkType !== 0x4d54726b) { // 'MTrk'
      pos = chunkEnd;
      continue;
    }

    let tick = 0;
    let runningStatus = 0;
    const activeNotes = new Map<number, RawNoteSpan[]>(); // key = ch*128 + noteNum
    let lastProgram = 0;
    let lastProgramExplicit = false;

    const closeNote = (ch: number, noteNum: number, offTick: number) => {
      const key = ch * 128 + noteNum;
      const list = activeNotes.get(key);
      if (list && list.length > 0) {
        const n = list.shift()!;
        n.endTick = Math.max(n.startTick, offTick);
        rawNotes.push(n);
      }
    };

    while (pos < chunkEnd) {
      // Variable length delta time
      let delta = 0;
      let guard = 0;
      while (pos < chunkEnd && guard++ < 6) {
        const byte = b[pos++];
        delta = (delta << 7) | (byte & 0x7f);
        if ((byte & 0x80) === 0) break;
      }
      tick += delta;
      if (pos >= chunkEnd) break;

      let status = b[pos];
      let hasStatus = true;
      if ((status & 0x80) === 0) {
        // Running status
        status = runningStatus;
        hasStatus = false;
      } else {
        pos++;
      }

      if (status === 0xff) {
        runningStatus = 0;
        if (pos >= chunkEnd) break;
        const metaType = b[pos++];
        let len = 0, g2 = 0;
        while (pos < chunkEnd && g2++ < 6) {
          const byte = b[pos++];
          len = (len << 7) | (byte & 0x7f);
          if ((byte & 0x80) === 0) break;
        }
        const end = Math.min(chunkEnd, pos + len);
        if (metaType === 0x51 && len >= 3) {
          const tempoUs = (b[pos] << 16) | (b[pos + 1] << 8) | b[pos + 2];
          if (tempoUs > 0) tempos.push({ tick, tempoUs, order: tempoOrder++ });
        } else if (metaType === 0x03) {
          const nm = decodeText(b.subarray(pos, end));
          if (nm && !trackMeta.has(t)) trackMeta.set(t, { name: nm });
        } else if (metaType === 0x58 && len >= 2 && !firstTimeSig) {
          const num = b[pos] || 4;
          const denPow = Math.min(6, Math.max(0, b[pos + 1]));
          firstTimeSig = [num, Math.pow(2, denPow)];
        }
        pos = end;
        if (metaType === 0x2f) break;
        continue;
      }

      if (status === 0xf0 || status === 0xf7) {
        runningStatus = 0;
        let len = 0, g3 = 0;
        while (pos < chunkEnd && g3++ < 6) {
          const byte = b[pos++];
          len = (len << 7) | (byte & 0x7f);
          if ((byte & 0x80) === 0) break;
        }
        pos = Math.min(chunkEnd, pos + len);
        continue;
      }

      if (status < 0x80) { pos++; continue; }
      if (hasStatus) runningStatus = status;

      const cmd = status & 0xf0;
      const ch = status & 0x0f;

      // 注意：无论是否 running status，此时 pos 都已指向第一个数据字节。
      const d = pos;
      if (cmd === 0x80 || cmd === 0x90) {
        if (d + 2 > chunkEnd) { pos = chunkEnd; break; }
        const noteNum = b[d] & 0x7f;
        const vel = b[d + 1] & 0x7f;
        pos = d + 2;
        if (cmd === 0x90 && vel > 0) {
          const key = ch * 128 + noteNum;
          if (!activeNotes.has(key)) activeNotes.set(key, []);
          activeNotes.get(key)!.push({
            midi: noteNum,
            startTick: tick,
            endTick: tick + ppq / 4,
            velocity: vel / 127,
            channel: ch,
            trackIndex: t,
            program: lastProgram,
            programExplicit: lastProgramExplicit,
          });
        } else {
          closeNote(ch, noteNum, tick);
        }
      } else if (cmd === 0xa0 || cmd === 0xe0) {
        pos = Math.min(chunkEnd, d + 2);
      } else if (cmd === 0xb0) {
        if (d + 2 > chunkEnd) { pos = chunkEnd; break; }
        const ctrl = b[d] & 0x7f;
        const val = b[d + 1] & 0x7f;
        pos = d + 2;
        if (ctrl === 7) pushChMap(volByCh, ch, tick, val / 127);
        else if (ctrl === 10) pushChMap(panByCh, ch, tick, (val - 64) / 63);
        else if (ctrl === 64) {
          if (!sustainByCh.has(ch)) sustainByCh.set(ch, []);
          sustainByCh.get(ch)!.push({ tick, down: val >= 64 });
        }
      } else if (cmd === 0xc0 || cmd === 0xd0) {
        if (d + 1 > chunkEnd) { pos = chunkEnd; break; }
        if (cmd === 0xc0) {
          lastProgram = b[d] & 0x7f;
          lastProgramExplicit = true;
        }
        pos = d + 1;
      } else {
        pos = Math.min(chunkEnd, d + 1);
      }
    }

    // 闭合本轨未正常结束的音符
    const trackEndTick = tick;
    for (const list of activeNotes.values()) {
      for (const n of list) {
        n.endTick = Math.max(n.startTick, trackEndTick);
        rawNotes.push(n);
      }
    }

    pos = chunkEnd;
  }

  // 构建全局 Tempo Map（合并所有音轨的 tempo 事件）
  tempos.sort((a, b) => (a.tick - b.tick) || (a.order - b.order));
  const tempoPoints: Array<{ tick: number; us: number }> = [];
  for (const t of tempos) {
    const last = tempoPoints[tempoPoints.length - 1];
    if (last && last.tick === t.tick) last.us = t.tempoUs;
    else tempoPoints.push({ tick: t.tick, us: t.tempoUs });
  }

  const segments: Array<{ tick: number; sec: number; us: number }> = [{ tick: 0, sec: 0, us: 500000 }];
  for (const tp of tempoPoints) {
    if (tp.tick <= 0) {
      segments[0].us = tp.us;
      continue;
    }
    const prev = segments[segments.length - 1];
    if (tp.tick <= prev.tick) continue;
    const prevSec = prev.sec + ((tp.tick - prev.tick) * prev.us) / (1e6 * ppq);
    segments.push({ tick: tp.tick, sec: prevSec, us: tp.us });
  }

  const tickToSec = (tick: number): number => {
    if (isSmpte) return tick / (fps * subFrame);
    const seg = segments[upperBoundTick(segments, tick)];
    return seg.sec + ((tick - seg.tick) * seg.us) / (1e6 * ppq);
  };

  const firstTempoUs = tempoPoints.length > 0 ? tempoPoints[0].us : null;
  const tempoBpm = firstTempoUs ? Math.round((60000000 / firstTempoUs) * 100) / 100 : null;

  // CC 查询辅助
  const valueAt = (map: Map<number, Array<{ tick: number; value: number }>>, ch: number, tick: number, def: number): number => {
    const arr = map.get(ch);
    if (!arr || arr.length === 0) return def;
    if (arr.length === 1 || tick < arr[0].tick) return arr[0].tick <= tick ? arr[0].value : def;
    return arr[upperBoundTick(arr, tick)].value;
  };

  // 延音踏板延长
  const applySustain = (n: RawNoteSpan): number => {
    const evs = sustainByCh.get(n.channel);
    if (!evs || evs.length === 0) return n.endTick;
    // 判断 note-off 时踏板是否踩下
    let down = false;
    for (let i = 0; i < evs.length; i++) {
      if (evs[i].tick <= n.endTick) down = evs[i].down;
      else break;
    }
    if (!down) return n.endTick;
    for (let i = 0; i < evs.length; i++) {
      if (evs[i].tick > n.endTick && !evs[i].down) return evs[i].tick;
    }
    return n.endTick;
  };

  const converted: RawNoteEvent[] = rawNotes.map(n => {
    const startSec = tickToSec(n.startTick);
    const endSec = Math.max(startSec + 0.012, tickToSec(applySustain(n)));
    const vol = valueAt(volByCh, n.channel, n.startTick, 100 / 127);
    const pan = valueAt(panByCh, n.channel, n.startTick, 0);
    return {
      midi: n.midi,
      time: startSec,
      duration: Math.min(60, endSec - startSec),
      velocity: Math.max(0.05, Math.min(1, n.velocity)),
      channel: n.channel,
      trackIndex: n.trackIndex,
      program: n.program,
      programExplicit: n.programExplicit,
      pan: Math.max(-0.85, Math.min(0.85, pan)),
      volumeScale: Math.max(0.1, Math.min(1.4, Math.pow(vol / (100 / 127), 1.15))),
    };
  }).sort((a, b) => a.time - b.time);

  const duration = Math.max(0.1, ...converted.map(n => n.time + n.duration));

  // 按原始音轨分组汇总元数据
  const grouped = new Map<number, RawNoteEvent[]>();
  for (const n of converted) {
    if (!grouped.has(n.trackIndex)) grouped.set(n.trackIndex, []);
    grouped.get(n.trackIndex)!.push(n);
  }
  const tracks: ParsedMidiTrackInfo[] = [];
  for (const [trackIndex, notes] of Array.from(grouped.entries()).sort((a, b) => a[0] - b[0])) {
    const explicitPc = notes.find(n => n.programExplicit);
    let minPitch = 127, maxPitch = 0, sum = 0;
    for (const n of notes) {
      if (n.midi < minPitch) minPitch = n.midi;
      if (n.midi > maxPitch) maxPitch = n.midi;
      sum += n.midi;
    }
    tracks.push({
      trackIndex,
      name: trackMeta.get(trackIndex)?.name || '',
      channels: Array.from(new Set(notes.map(n => n.channel))).sort((a, b) => a - b),
      noteCount: notes.length,
      minPitch: notes.length ? minPitch : 60,
      maxPitch: notes.length ? maxPitch : 60,
      meanPitch: notes.length ? sum / notes.length : 60,
      program: explicitPc ? explicitPc.program : null,
      programExplicit: !!explicitPc,
      notes,
    });
  }

  return {
    duration: Number.isFinite(duration) ? duration : 1,
    tempoBpm,
    timeSignature: firstTimeSig || [4, 4],
    tracks,
    notes: converted,
  };
}
