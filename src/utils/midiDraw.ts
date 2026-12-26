/**
 * MIDI 可视化绘制引擎
 * 统一驱动列表缩略音符形状、网格卡片、底部播放栏实时卷帘与详情页完整钢琴卷帘。
 */
import type { MidiShapeModel, ShapeNote } from '../services/midiShapeCache';

export interface MidiDrawOptions {
  progress?: number | null;      // 0..1 播放位置
  isPlaying?: boolean;
  compact?: boolean;             // 缩略模式（列表 / 卡片 / 底部播放栏）
  showKeyboard?: boolean;        // 左侧钢琴键盘条
  accentColor?: string;          // 品牌主色
  visibleTracks?: Set<number> | null;
  hoverNoteIndex?: number | null;
  hoverX?: number | null;
  forceDrumPalette?: boolean;
}

export const BLACK_KEYS = new Set([1, 3, 6, 8, 10]);
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function noteName(midi: number): string {
  const n = ((midi % 12) + 12) % 12;
  const oct = Math.floor(midi / 12) - 1;
  return `${NOTE_NAMES[n]}${oct}`;
}

export function isLightThemeNow(): boolean {
  if (typeof document === 'undefined') return true;
  const attr = document.documentElement.getAttribute('data-theme') || '';
  if (attr.startsWith('glass-')) return attr !== 'glass-dark';
  const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg-base').trim();
  const m = bg.match(/#([0-9a-f]{6})/i);
  if (m) {
    const hex = m[1];
    const r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16);
    return (0.299 * r + 0.587 * g + 0.114 * b) > 140;
  }
  return true;
}

function lerp(a: number, b: number, t: number): number { return a + (b - a) * t; }

function mixHex(h1: string, h2: string, t: number): [number, number, number] {
  const a = parseInt(h1.slice(1), 16), b = parseInt(h2.slice(1), 16);
  return [
    lerp((a >> 16) & 255, (b >> 16) & 255, t),
    lerp((a >> 8) & 255, (b >> 8) & 255, t),
    lerp(a & 255, b & 255, t),
  ];
}

function rgba(c: [number, number, number], a: number): string {
  return `rgba(${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])}, ${a})`;
}

/** 旋律音高渐变：低音靛蓝 → 中音品牌蓝 → 高音冰青（与品牌气泡声波呼应；低音锚点属数据可视化色，不是主题兜底） */
function melodicColor(midi: number, minP: number, maxP: number, light: boolean, alpha: number): string {
  const t = maxP > minP ? Math.max(0, Math.min(1, (midi - minP) / (maxP - minP))) : 0.5;
  const cLow = light ? mixHex('#6366F1', '#4F63FF', 0) : [129, 140, 248] as [number, number, number];
  const cMid = light ? [10, 132, 255] as [number, number, number] : [56, 189, 248] as [number, number, number];
  const cHigh = light ? [13, 183, 186] as [number, number, number] : [94, 234, 212] as [number, number, number];
  const col = t < 0.5
    ? [lerp(cLow[0], cMid[0], t * 2), lerp(cLow[1], cMid[1], t * 2), lerp(cLow[2], cMid[2], t * 2)] as [number, number, number]
    : [
        lerp(cMid[0], cHigh[0], (t - 0.5) * 2),
        lerp(cMid[1], cHigh[1], (t - 0.5) * 2),
        lerp(cMid[2], cHigh[2], (t - 0.5) * 2),
      ] as [number, number, number];
  return rgba(col, alpha);
}

function drumColor(midi: number, light: boolean, alpha: number): string {
  let rgb: [number, number, number];
  if (midi === 35 || midi === 36) rgb = light ? [255, 94, 87] : [255, 122, 112];       // Kick 珊瑚红
  else if (midi === 38 || midi === 39 || midi === 40) rgb = light ? [245, 166, 35] : [251, 191, 36]; // Snare/Clap 琥珀
  else if (midi >= 42 && midi <= 46 && midi !== 43 && midi !== 45) rgb = light ? [13, 183, 164] : [45, 212, 191]; // Hats 青绿
  else if (midi >= 47 && midi <= 50 || midi === 41 || midi === 43 || midi === 45) rgb = light ? [124, 108, 240] : [165, 150, 255]; // Toms 紫
  else rgb = light ? [56, 158, 235] : [96, 196, 250];
  return rgba(rgb, alpha);
}

function noteColor(note: ShapeNote, model: MidiShapeModel, light: boolean, alpha: number, forceDrum = false): string {
  if (forceDrum || note.drum || model.isDrumHeavy) return drumColor(note.midi, light, alpha);
  return melodicColor(note.midi, model.minPitch, model.maxPitch, light, alpha);
}

export function getPianoWidth(opts?: MidiDrawOptions): number {
  if (!opts?.showKeyboard || opts.compact) return 0;
  return 38;
}

export function drawMidiShape(
  canvas: HTMLCanvasElement,
  model: MidiShapeModel | null,
  opts: MidiDrawOptions = {},
): void {
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(1, rect.width || canvas.clientWidth || 320);
  const h = Math.max(1, rect.height || canvas.clientHeight || 80);
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const targetW = Math.round(w * dpr), targetH = Math.round(h * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const light = isLightThemeNow();
  const compact = !!opts.compact;
  const padX = compact ? 1 : 0;
  const padY = compact ? Math.max(2, Math.round(h * 0.08)) : 6;
  const pianoW = getPianoWidth(opts);
  const rollX = pianoW + padX;
  const rollW = Math.max(1, w - rollX - (compact ? 1 : 4));
  const rollH = Math.max(1, h - padY * 2);

  const accent = opts.accentColor || (light ? '#0A84FF' : '#0A84FF');
  const progress = opts.progress != null && opts.progress >= 0 ? Math.min(1, Math.max(0, opts.progress)) : null;
  const progressX = progress !== null ? rollX + progress * rollW : -1;
  const posSec = progress !== null && model ? progress * model.duration : -1;

  // 背景（完整卷帘模式填充细腻材质底色；缩略模式保持透明以融入行背景）
  if (!compact) {
    ctx.fillStyle = light ? '#F7F8FB' : '#17171B';
    ctx.fillRect(0, 0, w, h);
  }

  if (!model || model.notes.length === 0) {
    // 空态：柔和基准线
    ctx.fillStyle = light ? 'rgba(120,120,128,0.16)' : 'rgba(235,235,245,0.16)';
    ctx.fillRect(rollX, h / 2 - 0.5, rollW, 1);
    return;
  }

  const minP = model.minPitch, maxP = model.maxPitch;
  const range = Math.max(1, maxP - minP + 1);

  // 过滤可见音轨
  const visible = (n: ShapeNote) => !opts.visibleTracks || opts.visibleTracks.has(n.tr);

  // 1) 水平音高参考线（黑键行 / C 音八度线）
  if (!compact) {
    for (let m = minP; m <= maxP; m++) {
      const yBottom = padY + ((maxP - m + 1) / range) * rollH;
      const rowH = rollH / range;
      if (BLACK_KEYS.has(m % 12)) {
        ctx.fillStyle = light ? 'rgba(120,120,128,0.045)' : 'rgba(255,255,255,0.025)';
        ctx.fillRect(rollX, yBottom - rowH, rollW, rowH);
      }
      if (m % 12 === 0) {
        ctx.fillStyle = light ? 'rgba(60,60,67,0.13)' : 'rgba(235,235,245,0.14)';
        ctx.fillRect(rollX, Math.round(yBottom - rowH) + 0.5 - 0.5, rollW, 0.75);
      }
    }
  }

  // 2) 垂直小节与拍网格（真实 BPM / 拍号对齐）
  const dur = model.duration;
  const barSec = model.barSec;
  if (barSec && barSec > 0) {
    const barCount = dur / barSec;
    const everyBars = barCount > 96 ? Math.ceil(barCount / 64) : barCount > 40 ? 2 : 1;
    // 小节线
    for (let b = 0; b <= barCount + 0.001; b += everyBars) {
      const x = rollX + ((b * barSec) / dur) * rollW;
      if (x > rollX + rollW + 1) break;
      ctx.fillStyle = compact
        ? (light ? 'rgba(60,60,67,0.10)' : 'rgba(235,235,245,0.12)')
        : (light ? 'rgba(60,60,67,0.14)' : 'rgba(235,235,245,0.16)');
      ctx.fillRect(Math.round(x) + 0.25, padY, 0.75, rollH);
    }
    // 拍线（非缩略模式下细化每拍位置）
    if (!compact && model.beatSec && (barCount * model.timeSig[0]) <= 96) {
      const beats = dur / model.beatSec;
      ctx.fillStyle = light ? 'rgba(60,60,67,0.065)' : 'rgba(235,235,245,0.07)';
      for (let s = 1; s < beats; s++) {
        if (s % model.timeSig[0] === 0) continue;
        const x = rollX + ((s * model.beatSec) / dur) * rollW;
        ctx.fillRect(Math.round(x) + 0.25, padY, 0.5, rollH);
      }
    }
  } else {
    // 无 BPM 时按等分画柔和刻度
    const segs = compact ? 8 : 16;
    ctx.fillStyle = light ? 'rgba(60,60,67,0.08)' : 'rgba(235,235,245,0.09)';
    for (let i = 1; i < segs; i++) {
      const x = rollX + (i / segs) * rollW;
      ctx.fillRect(Math.round(x), padY, 0.5, rollH);
    }
  }

  // 居中基准细线（仅在无网格或缩略模式下极淡呈现，提供视觉重心）
  if (compact) {
    ctx.fillStyle = light ? 'rgba(120,120,128,0.08)' : 'rgba(235,235,245,0.08)';
    ctx.fillRect(rollX, Math.round(h / 2), rollW, 0.5);
  }

  // 3) 计算当前正在发声的音高集合（用于点亮琴键与高亮音符）
  const sounding = new Set<number>();
  if (posSec >= 0 && progress! < 1) {
    for (const n of model.notes) {
      if (posSec >= n.time && posSec <= n.time + n.dur + 0.02) sounding.add(n.midi);
    }
  }

  // 4) 已播放区域极淡的品牌色底衬
  if (progressX > rollX) {
    const grad = ctx.createLinearGradient(rollX, 0, progressX, 0);
    grad.addColorStop(0, light ? 'rgba(10,132,255,0.02)' : 'rgba(10,132,255,0.04)');
    grad.addColorStop(1, light ? 'rgba(10,132,255,0.08)' : 'rgba(10,132,255,0.13)');
    ctx.fillStyle = grad;
    ctx.fillRect(rollX, padY, Math.min(rollW, progressX - rollX), rollH);
  }

  // 5) 绘制音符胶囊
  const forceDrum = !!opts.forceDrumPalette || model.isDrumHeavy;
  const rhythmCompact = compact && (forceDrum || model.isRhythmPattern);
  const rowH = rollH / range;
  const gapX = compact ? (rhythmCompact ? 0.7 : 1.1) : 1.4;
  const clampedMidi = (m: number) => Math.max(minP, Math.min(maxP, m));
  // 单音高节奏（拍手/军鼓/底鼓循环）：统一居中在节奏主轴上，形成清晰律动柱
  const distinctLaneSet = new Set(model.notes.filter(visible).map(n => n.midi));
  const singleLane = distinctLaneSet.size <= 2;

  for (let idx = 0; idx < model.notes.length; idx++) {
    const n = model.notes[idx];
    if (!visible(n)) continue;
    const x = rollX + n.t * rollW;
    const rawW = (n.end - n.t) * rollW;
    const nw = Math.max(compact ? (rhythmCompact ? 2.2 : 2) : 4, rawW - gapX);
    if (x > rollX + rollW || x + nw < rollX) continue;

    let y: number, nh: number;
    if (rhythmCompact) {
      // 鼓组/节奏缩略图：加粗胶囊 + 力度驱动高度起伏（重拍高、弱拍低，雕刻出律动天际线）
      const maxBand = Math.min(h * 0.52, 16);
      const laneOffset = singleLane ? 0 : ((clampedMidi(n.midi) - minP) / range - 0.5) * rollH * 0.62;
      nh = Math.max(4, maxBand * (0.52 + n.vel * 0.48));
      y = padY + rollH / 2 + laneOffset - nh / 2;
      y = Math.max(padY, Math.min(padY + rollH - nh, y));
    } else {
      const mClamped = clampedMidi(n.midi);
      const yTop = padY + ((maxP - mClamped) / range) * rollH;
      nh = compact
        ? Math.max(3, Math.min(rowH * 0.84, rowH - 0.8))
        : Math.max(Math.min(5, rowH), Math.min(rowH * 0.8, rowH - 1.2));
      y = Math.max(padY, Math.min(padY + rollH - nh, yTop + (rowH - nh) / 2));
    }

    const isHovered = opts.hoverNoteIndex === idx;
    const isSounding = sounding.has(n.midi) && posSec <= n.time + n.dur + 0.02 && posSec >= n.time - 0.02;
    const played = progressX >= 0 && x < progressX;
    const baseAlpha = compact
      ? 0.66 + n.vel * 0.32
      : 0.68 + n.vel * 0.3;

    ctx.save();
    if (isHovered || (isSounding && !compact)) {
      ctx.shadowColor = noteColor(n, model, light, 0.45, forceDrum);
      ctx.shadowBlur = 10;
    }
    ctx.fillStyle = noteColor(n, model, light, isHovered ? 1 : Math.min(1, baseAlpha + (isSounding ? 0.1 : 0) + (played ? 0.05 : 0)), forceDrum);
    ctx.beginPath();
    ctx.roundRect(x, y, Math.min(nw, rollX + rollW - x), nh, Math.min(nh / 2, compact ? 2 : 3.5));
    ctx.fill();
    ctx.restore();

    // 顶部细腻高光（让音符有 Apple 材质般的通透立体感）
    if (nh >= 6 && !rhythmCompact) {
      ctx.fillStyle = light ? 'rgba(255,255,255,0.26)' : 'rgba(255,255,255,0.18)';
      ctx.beginPath();
      ctx.roundRect(x + 1, y + 0.75, Math.max(1, Math.min(nw, rollX + rollW - x) - 2), 1, 0.5);
      ctx.fill();
    }

    if (isHovered) {
      ctx.strokeStyle = light ? 'rgba(10,132,255,0.85)' : 'rgba(94,234,212,0.9)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.roundRect(x - 0.5, y - 0.5, Math.min(nw, rollX + rollW - x) + 1, nh + 1, Math.min(nh / 2, 4));
      ctx.stroke();
    }
  }

  // 6) 左侧真实钢琴键盘条（白键 + 黑键 + C 音标注 + 发声点亮）
  if (pianoW > 0) {
    ctx.fillStyle = light ? '#FFFFFF' : '#232328';
    ctx.fillRect(0, 0, pianoW, h);
    ctx.fillStyle = light ? 'rgba(0,0,0,0.09)' : 'rgba(255,255,255,0.1)';
    ctx.fillRect(pianoW - 1, 0, 1, h);

    for (let m = minP; m <= maxP; m++) {
      const bandH = rollH / range;
      const bandTop = padY + ((maxP - m + 1) / range) * rollH - bandH;
      const isBlack = BLACK_KEYS.has(m % 12);
      const active = sounding.has(m);
      if (!isBlack) {
        ctx.fillStyle = active ? (light ? 'rgba(10,132,255,0.24)' : 'rgba(56,189,248,0.3)') : (light ? '#FFFFFF' : '#2C2C31');
        ctx.fillRect(0, bandTop + 0.5, pianoW - 1, Math.max(1, bandH - 1));
        ctx.strokeStyle = light ? 'rgba(0,0,0,0.12)' : 'rgba(255,255,255,0.1)';
        ctx.lineWidth = 0.5;
        ctx.beginPath();
        ctx.moveTo(0, Math.round(bandTop) + 0.25);
        ctx.lineTo(pianoW - 1, Math.round(bandTop) + 0.25);
        ctx.stroke();
        if (m % 12 === 0 && bandH >= 6) {
          ctx.fillStyle = active ? (light ? '#0A84FF' : '#38BDF8') : (light ? 'rgba(60,60,67,0.62)' : 'rgba(235,235,245,0.55)');
          ctx.font = '600 8.5px -apple-system, "Segoe UI", sans-serif';
          ctx.fillText(noteName(m), 4, bandTop + bandH / 2 + 3);
        }
      }
    }
    // 黑键叠画在上方（经典窄黑键造型）
    for (let m = minP; m <= maxP; m++) {
      if (!BLACK_KEYS.has(m % 12)) continue;
      const bandH = rollH / range;
      const bandTop = padY + ((maxP - m + 1) / range) * rollH - bandH;
      const active = sounding.has(m);
      ctx.fillStyle = active ? (light ? '#0A84FF' : '#38BDF8') : (light ? '#26262B' : '#121215');
      ctx.beginPath();
      ctx.roundRect(0, bandTop + bandH * 0.12, pianoW * 0.62, bandH * 0.76, [0, 2, 2, 0]);
      ctx.fill();
    }
  }

  // 7) 悬停位置参考线（缩略模式）
  if (opts.hoverX != null && opts.hoverX >= rollX && opts.hoverX <= rollX + rollW) {
    ctx.fillStyle = light ? 'rgba(60,60,67,0.32)' : 'rgba(235,235,245,0.32)';
    ctx.fillRect(opts.hoverX - 0.5, padY, 1, rollH);
  }

  // 8) 播放游标（竖向光柱 + 细线）
  if (progressX > rollX - 1 && progressX <= rollX + rollW + 1) {
    const beamW = compact ? 10 : 18;
    const beam = ctx.createLinearGradient(progressX - beamW, 0, progressX + 2, 0);
    beam.addColorStop(0, 'rgba(10,132,255,0)');
    beam.addColorStop(1, light ? 'rgba(10,132,255,0.14)' : 'rgba(56,189,248,0.18)');
    ctx.fillStyle = beam;
    ctx.fillRect(progressX - beamW, padY, beamW, rollH);

    ctx.fillStyle = light ? '#0A84FF' : '#38BDF8';
    ctx.fillRect(Math.min(rollX + rollW - 1.5, progressX - 0.75), padY, 1.5, rollH);
    if (!compact) {
      ctx.beginPath();
      ctx.arc(progressX, padY + 2, 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

/** 命中检测：返回鼠标位置对应的音符索引（优先匹配更具体的窄音符） */
export function hitTestNote(
  canvas: HTMLCanvasElement,
  model: MidiShapeModel,
  opts: Pick<MidiDrawOptions, 'showKeyboard' | 'compact' | 'visibleTracks'> & { clientX: number; clientY: number },
): number | null {
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(1, rect.width), h = Math.max(1, rect.height);
  const mx = opts.clientX - rect.left, my = opts.clientY - rect.top;
  const compact = !!opts.compact;
  const padY = compact ? Math.max(2, Math.round(h * 0.08)) : 6;
  const pianoW = getPianoWidth({ showKeyboard: opts.showKeyboard, compact });
  const rollX = pianoW + (compact ? 1 : 0);
  const rollW = Math.max(1, w - rollX - (compact ? 1 : 4));
  const rollH = Math.max(1, h - padY * 2);
  if (mx < rollX || mx > rollX + rollW || my < padY || my > padY + rollH) return null;

  const minP = model.minPitch, maxP = model.maxPitch;
  const range = Math.max(1, maxP - minP + 1);
  const rowH = rollH / range;
  const dur = model.duration;
  let best: number | null = null;
  let bestDur = Infinity;

  for (let i = 0; i < model.notes.length; i++) {
    const n = model.notes[i];
    if (opts.visibleTracks && !opts.visibleTracks.has(n.tr)) continue;
    const x = rollX + n.t * rollW;
    const nw = Math.max(4, (n.end - n.t) * rollW);
    const nh = Math.max(compact ? 3 : 4, Math.min(rowH * 0.84, compact ? rowH * 0.8 : rowH - 1.5));
    const y = padY + ((maxP - n.midi) / range) * rollH + (rowH - nh) / 2;
    if (mx >= x - 2 && mx <= x + nw + 2 && my >= y - 2 && my <= y + nh + 2) {
      if (n.dur < bestDur) { best = i; bestDur = n.dur; }
    }
  }
  void dur;
  return best;
}
