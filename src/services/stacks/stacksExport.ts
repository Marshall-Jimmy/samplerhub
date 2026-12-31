/**
 * Stacks 离线导出：
 *  1) Stems 分轨 WAV —— 每层已对齐到 Stack 的 BPM、调性与音量，循环铺满整周期（One-shot 层也按内置节奏排点生成），
 *     并附带工程参数清单与授权说明。任何 DAW（Logic / FL Studio / Cubase / Live）设好 BPM 后拖入即对齐。
 *  2) Original 原始采样 —— 未变速、未转调的原始 WAV（录音层导出原始录音），自由重新对速度与调。
 *  3) Stereo Mix 立体声混音 —— 应用当前 mute / solo / volume / pan 混成一条立体声 WAV（附带安全峰值归一化）。
 *
 * 全部本地离线渲染，无会员或 credits 限制；但必须先在本地保存 Stack（未保存时自动先保存）。
 */
import { logger } from '../../utils/logger';
import { tr } from '../../i18n/uiLang';
import JSZip from 'jszip';
import { encodeWavPcm16 } from '@shared/audio/pitchDsp';
import { ipcClient } from '../ipcClient';
import { fetchOnlineAudioBuffer } from './onlineStacksSource';
import { computeLayerSemitones, getLayerLoopBeats, getLayerOneShotPattern, getProjectCycleBeats, isOneShotLayer, parseSampleBpm } from './stackTheory';
import { serializeStackRecipeJson, useStacksStore } from './stacksStore';
import { getWarpedAudioBuffer } from './warpLoopAsync';
import type { StackLayer, StackProject } from './stackTypes';
import { STACK_ROLE_SHORT_LABELS, sourceBadgeLabel } from './stackTypes';

export type StackExportKind = 'stems' | 'original' | 'mix';
export type ExportProgressFn = (percent: number, label: string) => void;

function safeFilePart(s: string): string {
  return String(s || '')
    .replace(/\.[a-zA-Z0-9]{2,4}$/, '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 48) || 'layer';
}

function audioKeyFor(layer: StackLayer): string {
  const s = layer.sample;
  return s.source === 'recording'
    ? `rec:${s.extras?.filePath || s.id}`
    : `${s.source}:${s.id}:${s.previewUrl}`;
}

/** 将任意源采样率的通道数据线性重采样到目标采样率，保证导出 WAV 音高与速度严格对齐 */
export function resampleAudioChannels(
  channels: Float32Array[],
  srcSampleRate: number,
  dstSampleRate: number,
): Float32Array[] {
  if (
    channels.length === 0 ||
    !Number.isFinite(srcSampleRate) ||
    !Number.isFinite(dstSampleRate) ||
    srcSampleRate <= 0 ||
    dstSampleRate <= 0 ||
    srcSampleRate === dstSampleRate
  ) {
    return channels;
  }
  const srcLen = channels[0].length;
  if (srcLen === 0) return channels;
  const ratio = srcSampleRate / dstSampleRate;
  const outLen = Math.max(1, Math.round(srcLen / ratio));
  return channels.map((src) => {
    const out = new Float32Array(outLen);
    const maxIdx = src.length - 1;
    for (let i = 0; i < outLen; i++) {
      const readPos = i * ratio;
      const idx = Math.floor(readPos);
      if (idx >= maxIdx) {
        out[i] = src[maxIdx] || 0;
        continue;
      }
      const frac = readPos - idx;
      const s0 = src[idx] || 0;
      const s1 = src[idx + 1] || 0;
      out[i] = s0 + (s1 - s0) * frac;
    }
    return out;
  });
}

/** 把单个小节网格周期内的 Layer 渲染为立体声（或双声道）通道数据，未乘 layer.volume */
async function renderLayerCycleChannels(
  layer: StackLayer,
  project: StackProject,
  cycleSamples: number,
  sampleRate: number,
): Promise<Float32Array[]> {
  const semis = computeLayerSemitones(layer, project.targetKey);
  const stereoL = new Float32Array(cycleSamples);
  const stereoR = new Float32Array(cycleSamples);

  if (isOneShotLayer(layer)) {
    const original = await fetchOnlineAudioBuffer(layer.sample);
    const rate = Math.pow(2, semis / 12);
    // 同时补偿 AudioContext 采样率与目标导出采样率差异（如 44100 Hz -> 48000 Hz）
    const pitchAndRateRatio = rate * (original.sampleRate / sampleRate);
    const srcCh = Array.from({ length: original.numberOfChannels }, (_, c) => original.getChannelData(c));
    const n = original.length;
    const pattern = getLayerOneShotPattern(layer);
    const beatsPerCycle = project.bars * 4;
    for (let b = 0; b < beatsPerCycle; b += 4) {
      for (const pat of pattern) {
        const beatPos = b + pat;
        const startSample = Math.round((beatPos * 60 / project.bpm) * sampleRate);
        // 按变调倍速线性重采样叠加（打击乐音高偏移的经典采样器方式）
        const maxOut = Math.min(Math.ceil(n / pitchAndRateRatio), cycleSamples - startSample);
        for (let i = 0; i < maxOut; i++) {
          const readPos = i * pitchAndRateRatio;
          const idx = Math.floor(readPos);
          if (idx >= n) break;
          const frac = readPos - idx;
          const a = srcCh[0][idx] || 0;
          const aNext = srcCh[0][Math.min(n - 1, idx + 1)] || 0;
          const b0 = (srcCh[1] || srcCh[0])[idx] || 0;
          const bNext = (srcCh[1] || srcCh[0])[Math.min(n - 1, idx + 1)] || 0;
          const o = startSample + i;
          stereoL[o] += a + (aNext - a) * frac;
          stereoR[o] += b0 + (bNext - b0) * frac;
        }
      }
    }
    return [stereoL, stereoR];
  }

  const original = await fetchOnlineAudioBuffer(layer.sample);
  const targetLoopBeats = getLayerLoopBeats(layer);
  const warped = await getWarpedAudioBuffer(audioKeyFor(layer), original, {
    semitones: semis,
    targetBeats: targetLoopBeats,
    targetBpm: project.bpm,
    sourceBpm: parseSampleBpm(layer.sample),
  });
  const [wl, wr] = resampleAudioChannels(
    [warped.getChannelData(0), warped.getChannelData(warped.numberOfChannels > 1 ? 1 : 0)],
    warped.sampleRate,
    sampleRate,
  );
  const wn = wl.length;
  for (let i = 0; i < cycleSamples; i++) {
    stereoL[i] = wl[i % wn];
    stereoR[i] = wr[i % wn];
  }
  return [stereoL, stereoR];
}

function buildReadme(project: StackProject, kind: StackExportKind, skipped: string[] = []): string {
  const lines = [
    `${project.name} — ${tr('Stacks 导出说明', 'Stacks Export Notes')}`,
    '='.repeat(52),
    `${tr('导出类型', 'Export type')}：${kind === 'stems' ? tr('Stems 分轨 WAV（已变速/变调对齐）', 'Stems WAV (tempo/pitch aligned)') : kind === 'original' ? tr('Original 原始采样 WAV（未变速/未转调）', 'Original sample WAV (unwarped, unpitched)') : tr('Stereo Mix 立体声混音 WAV', 'Stereo Mix WAV')}`,
    `${tr('工程速度（BPM）', 'Project tempo (BPM)')}：${project.bpm}`,
    `${tr('目标调性', 'Target key')}：${project.targetKey}`,
    `${tr('循环周期', 'Loop length')}：${getProjectCycleBeats(project) / 4} ${tr('小节', 'bars')} (${getProjectCycleBeats(project)} ${tr('拍', 'beats')})`,
    `${tr('导出时间', 'Exported at')}：${new Date().toLocaleString()}`,
    '',
    tr('【如何在 DAW 中使用】', '[How to use in your DAW]'),
    kind === 'original'
      ? tr('· 本包为未处理的原始采样，请按各文件原始速度与调性自由编排。', '· This pack contains untouched original samples — arrange them freely at their original tempo and key.')
      : kind === 'stems'
        ? tr('· 请先将宿主工程速度（Tempo）设为上方 BPM，再直接拖入本包 WAV。', '· Set your DAW project tempo to the BPM above, then drag the WAV files straight in.')
        : tr('· 混音文件时长与 Stack 循环周期完全一致，设为对应 BPM 后可作为 Demo 参考循环播放。', '· The mix length matches the Stack loop exactly; set the BPM above to play it as a demo reference loop.'),
  ];
  if (kind === 'stems') {
    lines.push(
      tr('· 重要：在 FL Studio 等会自动拉伸采样的宿主里，若拖入后速度被二次拉伸，请把该音频 Clip 的 Stretch 模式改为 (none) / Resample，', '· Important: in DAWs that auto-stretch audio (such as FL Studio), if the tempo gets stretched twice, set the audio clip Stretch mode to (none) / Resample,'),
      tr('  或将 Channel 采样率拉伸保持关闭 —— 因为本包每轨已经精确对齐到上方 BPM！', '  or keep Channel resampling/time-stretch off — every stem is already aligned to the BPM above!'),
      tr('· 所有分轨长度严格相同，起点对齐即自动合拍；各层音量已按 Stacks 混音比例烘焙。', '· All stems have identical length; aligning their start points keeps them in sync, with Stacks mix levels baked in.'),
      '',
      tr('各轨明细：', 'Stem details:'),
    );
    let idx = 1;
    for (const layer of project.layers) {
      if (layer.muted) continue;
      lines.push(`  ${String(idx).padStart(2, '0')}. [${STACK_ROLE_SHORT_LABELS[layer.role]}] ${layer.sample.name} — ${tr('音量', 'Volume')} ${(layer.volume * 100).toFixed(0)}%`);
      idx++;
    }
  }
  if (kind === 'original') {
    lines.push('', tr('手动对速 / 变调参数（Original 原采样对应 Stacks 当前状态）：', 'Manual tempo / pitch parameters (original samples relative to current Stack state):'));
    project.layers.forEach((layer, i) => {
      const bpm0 = parseSampleBpm(layer.sample);
      const speed = bpm0 ? (project.bpm / bpm0).toFixed(3) : '1.000';
      const semis = computeLayerSemitones(layer, project.targetKey);
      lines.push(`  ${i + 1}. ${layer.sample.name} — 原速 ${bpm0 || '?'} BPM → ${tr('变速倍率', 'Speed ratio')} ×${speed}, ${tr('音高偏移', 'Pitch offset')} ${semis >= 0 ? '+' : ''}${semis} ${tr('半音', 'semitones')}`);
    });
  }
  if (skipped.length) {
    lines.push('', tr('以下层因在线源拉取失败（预览 404/超时）未包含在本次导出中：', 'The following layers were excluded because their online audio could not be fetched (preview 404/timeout):'));
    for (const n of skipped) lines.push(`  - ${n}`);
  }
  lines.push('', tr('授权与版权提醒请见同目录 CREDITS_AND_LICENSE.txt。', 'See CREDITS_AND_LICENSE.txt in the same folder for licensing and copyright notes.'));
  return lines.join('\n');
}

function buildCreditsFile(project: StackProject): string {
  const lines = [
    `${project.name} — ${tr('采样来源与授权清单 (Credits & Licensing)', 'Sample Credits & Licensing')}`,
    '='.repeat(64),
    tr('1. 本导出由 Jima\'s SamplerHub Stacks 在本地离线生成，软件本身不收取会员费或 credits。', '1. This export was generated offline by Jima\'s SamplerHub Stacks; the app itself charges no membership fees or credits.'),
    tr('2. 你仍需遵守各采样提供方的授权条款，以及应用内《在线采样渠道使用协议》：', '2. You must still follow each provider\'s license terms and the in-app Online Channel Agreement:'),
    tr('   - Splice 渠道：通过公开预览接口获取的 16-bit WAV 仅用于个人试听、参考与灵感评估；', '   - Splice: 16-bit WAVs obtained via the public preview API are for personal audition, reference and inspiration only;'),
    tr('     若要将作品正式商用发行，请使用你已订阅/购买的 Splice 正式采样原文件（在 DAW 中替换同名分轨）。', '     for commercial release, use the licensed Splice sample files from your subscription/purchase (replace matching stems in your DAW).'),
    tr('   - Freesound：逐条遵循每个采样自身的 Creative Commons 许可（CC0 可自由商用；CC-BY 必须署名；', '   - Freesound: follow each sample\'s Creative Commons license (CC0 is free for commercial use; CC-BY requires attribution;'),
    tr('     CC-BY-NC 不可商用）。如需商用，请优先选用 CC0 或已获授权的采样。', '     CC-BY-NC prohibits commercial use). For commercial work, prefer CC0 or licensed samples.'),
    tr('   - LotsOfSounds / Pixabay / SND.dev：遵循对应平台的许可条款。', '   - LotsOfSounds / Pixabay / SND.dev: follow the respective platform\'s license terms.'),
    tr('   - 录音层：使用你自己的麦克风录制，权利归你所有。', '   - Recording layers: recorded with your own microphone; rights belong to you.'),
    '',
    tr('逐层来源明细：', 'Per-layer source details:'),
  ];
  project.layers.forEach((layer, i) => {
    const s = layer.sample;
    const url = s.extras?.sourcePageUrl || s.previewUrl || s.downloadUrl || '';
    lines.push(
      `${i + 1}. ${s.name}`,
      `   ${tr('角色', 'Role')}: ${STACK_ROLE_SHORT_LABELS[layer.role]} | ${tr('渠道', 'Channel')}: ${sourceBadgeLabel(s.source)}`,
      `   ${tr('许可标注', 'License')}: ${s.license || (s.source === 'recording' ? tr('用户自有录音', 'User-owned recording') : tr('请前往来源页面核查', 'Check the source page'))}`,
      url ? `   ${tr('来源地址', 'Source URL')}: ${url}` : '',
    );
  });
  return lines.filter(Boolean).join('\n');
}

async function makeZipBlobBytes(files: Array<{ path: string; data: Uint8Array | string }>): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const f of files) zip.file(f.path, f.data);
  return zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 3 },
  });
}

/** 导出前确保 Stack 已保存（对应 Splice Stacks 导出前提，但本地免费自动保存） */
function ensureSavedBeforeExport(): StackProject {
  const st = useStacksStore.getState();
  if (st.dirty || !st.savedProjects.some(p => p.id === st.activeProject.id)) {
    st.saveCurrent();
  }
  return useStacksStore.getState().activeProject;
}

export interface StackExportResult {
  saved: boolean;
  filePath?: string;
  skippedCount?: number;
}

export async function exportStack(
  kind: StackExportKind,
  onProgress?: ExportProgressFn,
  explicitProject?: StackProject,
): Promise<StackExportResult> {
  const project = explicitProject || ensureSavedBeforeExport();
  if (project.layers.length === 0) throw new Error(tr('当前 Stack 还没有任何一层，请先添加或生成采样层', 'This Stack has no layers yet — add or generate some layers first'));

  // 官方源码限制：低于 60 BPM 不支持导出 Stems 与 Stereo mix（拉伸质量无法保证）
  if ((kind === 'stems' || kind === 'mix') && project.bpm < 60) {
    throw new Error('Stack must be at least 60 BPM in order to export stems. Please adjust BPM or choose a different export method.（官方规则：低于 60 BPM 请改导 Original 原始采样）');
  }
  const sampleRate = 48000; // 官方 Stacks 导出统一 16-bit / 48 kHz
  const cycleSeconds = (getProjectCycleBeats(project) * 60) / project.bpm;
  const cycleSamples = Math.max(64, Math.round(cycleSeconds * sampleRate));

  if (kind === 'stems') {
    const targetLayers = project.layers.filter(l => !l.muted);
    if (!targetLayers.length) throw new Error(tr('当前所有层均为静音，没有可导出的分轨', 'All layers are muted; there are no stems to export'));
    const files: Array<{ path: string; data: Uint8Array | string }> = [];
    const skipped: string[] = [];
    let rendered = 0;
    for (let i = 0; i < targetLayers.length; i++) {
      const layer = targetLayers[i];
      onProgress?.(Math.round((i / targetLayers.length) * 80), tr('正在渲染分轨 {{i}}/{{n}}：{{name}}', 'Rendering stem {{i}}/{{n}}: {{name}}').replace('{{i}}', String(i + 1)).replace('{{n}}', String(targetLayers.length)).replace('{{name}}', layer.sample.name));
      try {
        const [l, r] = await renderLayerCycleChannels(layer, project, cycleSamples, sampleRate);
        const gain = layer.volume;
        const outL = new Float32Array(cycleSamples);
        const outR = new Float32Array(cycleSamples);
        let stemPeak = 0;
        for (let s = 0; s < cycleSamples; s++) {
          const vl = l[s] * gain;
          const vr = r[s] * gain;
          outL[s] = vl;
          outR[s] = vr;
          const a = Math.max(Math.abs(vl), Math.abs(vr));
          if (a > stemPeak) stemPeak = a;
        }
        if (stemPeak > 0.98) {
          const k = 0.98 / stemPeak;
          for (let s = 0; s < cycleSamples; s++) { outL[s] *= k; outR[s] *= k; }
        }
        const wav = encodeWavPcm16([outL, outR], sampleRate);
        rendered++;
        const fileName = `${String(rendered).padStart(2, '0')}_${STACK_ROLE_SHORT_LABELS[layer.role]}_${safeFilePart(layer.sample.name)}.wav`;
        files.push({ path: fileName, data: wav });
      } catch (err) {
        logger.warn('[Stacks export] skip failing stem:', layer.sample.name, err);
        skipped.push(layer.sample.name);
      }
      await new Promise(res => setTimeout(res, 0));
    }
    if (rendered === 0) throw new Error(tr('所有分轨在线音源均拉取失败（预览失效或网络异常），请换层后重试', 'All online stem sources failed to load (expired preview or network error) — swap layers and retry'));
    files.push({ path: 'stack-manifest.json', data: buildManifestJson(project, 'stems', skipped) });
    files.push({ path: tr('README_导入说明.txt', 'README.txt'), data: buildReadme(project, 'stems', skipped) });
    files.push({ path: 'CREDITS_AND_LICENSE.txt', data: buildCreditsFile(project) });
    onProgress?.(88, tr('正在打包 Stems ZIP…', 'Packing Stems ZIP…'));
    const zipBytes = await makeZipBlobBytes(files);
    onProgress?.(96, tr('等待选择保存位置…', 'Waiting for save location…'));
    const res = await ipcClient.stacksSaveExport({
      data: zipBytes,
      fileName: `${project.name}_Stems_${project.bpm}bpm`,
      extension: 'zip',
      filterName: tr('Stacks 分轨包 (ZIP)', 'Stacks Stems Pack (ZIP)'),
    });
    onProgress?.(100, res.saved ? tr('导出完成', 'Export complete') : tr('已取消保存', 'Save canceled'));
    return { ...res, skippedCount: skipped.length };
  }

  if (kind === 'original') {
    const targetLayers = project.layers;
    const files: Array<{ path: string; data: Uint8Array | string }> = [];
    const skipped: string[] = [];
    let rendered = 0;
    for (let i = 0; i < targetLayers.length; i++) {
      const layer = targetLayers[i];
      onProgress?.(Math.round((i / targetLayers.length) * 80), tr('正在导出原始采样 {{i}}/{{n}}：{{name}}', 'Exporting original sample {{i}}/{{n}}: {{name}}').replace('{{i}}', String(i + 1)).replace('{{n}}', String(targetLayers.length)).replace('{{name}}', layer.sample.name));
      try {
        const original = await fetchOnlineAudioBuffer(layer.sample);
        const channels: Float32Array[] = [];
        for (let c = 0; c < original.numberOfChannels; c++) {
          channels.push(new Float32Array(original.getChannelData(c)));
        }
        const wav = encodeWavPcm16(channels, original.sampleRate);
        rendered++;
        const fileName = `${String(rendered).padStart(2, '0')}_${safeFilePart(layer.sample.name)}.wav`;
        files.push({ path: fileName, data: wav });
      } catch (err) {
        logger.warn('[Stacks export] skip failing original:', layer.sample.name, err);
        skipped.push(layer.sample.name);
      }
      await new Promise(res => setTimeout(res, 0));
    }
    if (rendered === 0) throw new Error(tr('所有原始采样均拉取失败，请换层或检查网络后重试', 'All original samples failed to load — swap layers or check your connection'));
    files.push({ path: 'stack-manifest.json', data: buildManifestJson(project, 'original', skipped) });
    files.push({ path: tr('README_导入说明.txt', 'README.txt'), data: buildReadme(project, 'original', skipped) });
    files.push({ path: 'CREDITS_AND_LICENSE.txt', data: buildCreditsFile(project) });
    onProgress?.(88, tr('正在打包原始采样 ZIP…', 'Packing original samples ZIP…'));
    const zipBytes = await makeZipBlobBytes(files);
    onProgress?.(96, tr('等待选择保存位置…', 'Waiting for save location…'));
    const res = await ipcClient.stacksSaveExport({
      data: zipBytes,
      fileName: `${project.name}_Original_${project.bpm}bpm`,
      extension: 'zip',
      filterName: tr('原始采样包 (ZIP)', 'Original Samples Pack (ZIP)'),
    });
    onProgress?.(100, res.saved ? tr('导出完成', 'Export complete') : tr('已取消保存', 'Save canceled'));
    return { ...res, skippedCount: skipped.length };
  }

  // Stereo mix：只混可发声的层（solo 优先于 mute）
  const anySolo = project.layers.some(l => l.solo);
  const audible = project.layers.filter(l => !l.muted && (anySolo ? l.solo : true));
  if (!audible.length) throw new Error(tr('当前所有层均被静音，请先取消静音再导出混音', 'All layers are muted — unmute at least one before exporting the mix'));

  const mixL = new Float32Array(cycleSamples);
  const mixR = new Float32Array(cycleSamples);
  let renderedCount = 0;
  const skippedMix: string[] = [];
  for (let i = 0; i < audible.length; i++) {
    const layer = audible[i];
    onProgress?.(Math.round((i / audible.length) * 82), tr('正在混入音轨 {{i}}/{{n}}：{{name}}', 'Mixing track {{i}}/{{n}}: {{name}}').replace('{{i}}', String(i + 1)).replace('{{n}}', String(audible.length)).replace('{{name}}', layer.sample.name));
    let lr: Float32Array[];
    try {
      lr = await renderLayerCycleChannels(layer, project, cycleSamples, sampleRate);
    } catch (err) {
      logger.warn('[Stacks export] skip failing mix layer:', layer.sample.name, err);
      skippedMix.push(layer.sample.name);
      continue;
    }
    const [l, r] = lr;
    renderedCount++;
    const angle = ((layer.pan || 0) * Math.PI) / 4 + Math.PI / 4;
    const gainL = Math.cos(angle) * layer.volume;
    const gainR = Math.sin(angle) * layer.volume;
    for (let s = 0; s < cycleSamples; s++) {
      mixL[s] += l[s] * gainL;
      mixR[s] += r[s] * gainR;
    }
    await new Promise(res => setTimeout(res, 0));
  }
  if (renderedCount === 0) throw new Error(tr('所有在线音源均拉取失败，请换层或检查网络后重试', 'All online sources failed to load — swap layers or check your connection'));
  onProgress?.(90, tr('正在进行安全限幅与编码…', 'Applying safety limiter and encoding…'));
  let peak = 0;
  for (let i = 0; i < cycleSamples; i++) {
    const a = Math.max(Math.abs(mixL[i]), Math.abs(mixR[i]));
    if (a > peak) peak = a;
  }
  if (peak > 0.95) {
    const scale = 0.95 / peak;
    for (let i = 0; i < cycleSamples; i++) {
      mixL[i] *= scale;
      mixR[i] *= scale;
    }
  }
  const wav = encodeWavPcm16([mixL, mixR], sampleRate);
  onProgress?.(96, tr('等待选择保存位置…', 'Waiting for save location…'));
  const res = await ipcClient.stacksSaveExport({
    data: wav,
    fileName: `${project.name}_Mix_${project.bpm}bpm`,
    extension: 'wav',
    filterName: tr('立体声混音 WAV', 'Stereo Mix WAV'),
  });
  onProgress?.(100, res.saved ? tr('导出完成', 'Export complete') : tr('已取消保存', 'Save canceled'));
  return { ...res, skippedCount: skippedMix.length };
}

function buildManifestJson(project: StackProject, kind: StackExportKind, skipped: string[] = []): string {
  return JSON.stringify({
    format: 'samplerhub-stack-manifest',
    version: 1,
    name: project.name,
    kind,
    bpm: project.bpm,
    key: project.targetKey,
    bars: project.bars,
    beatsPerCycle: project.bars * 4,
    skipped,
    layers: project.layers
      .filter(l => kind !== 'mix' || !l.muted)
      .map(l => ({
        role: l.role,
        name: l.sample.name,
        source: l.sample.source,
        volume: l.volume,
        pan: kind === 'stems' ? 0 : l.pan,
        pitchSemitones: computeLayerSemitones(l, project.targetKey),
        originalDurationSec: l.sample.duration,
        originalBpm: parseSampleBpm(l.sample) || null,
        playbackRateMultiplier: parseSampleBpm(l.sample) ? Number((project.bpm / (parseSampleBpm(l.sample) as number)).toFixed(4)) : null,
      })),
  }, null, 2);
}

export async function exportStackRecipe(project: StackProject): Promise<{ saved: boolean; filePath?: string }> {
  const json = serializeStackRecipeJson(project);
  const bytes = new TextEncoder().encode(json);
  return ipcClient.stacksSaveExport({
    data: bytes,
    fileName: `${project.name}.samplerhub-stack`,
    extension: 'json',
    filterName: tr('Stacks 分享配方 (JSON)', 'Stacks Share Recipe (JSON)'),
  });
}
