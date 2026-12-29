import { Checkbox } from 'antd';
import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import { feedback } from '../../utils/feedback';
import type { Sample } from '@shared/types/sample.types';
import { LineIcon } from '../common/LineIcon';
import { useSettingsStore } from '../../stores/settingsStore';
import { usePlayerStore } from '../../stores/playerStore';
import { useLibraryStore } from '../../stores/libraryStore';
import { usePlaylistStore } from '../../stores/playlistStore';
import { ipcClient } from '../../services/ipcClient';
import {
  resolvePlan,
  searchGroupsForPlan,
  isAiConfigured,
  type ResolvedPlan,
  type GroupMatchResult,
} from '../../services/aiMusicAdvisor';
import { getWaveformOrFallback, drawWaveformToCanvas } from '../../utils/waveformCache';
import { startSmartLocalDrag, getLocalSamplePitch } from '../../utils/pitchedDrag';
import { keyCompatibility } from '../../services/aiMusicAdvisor';
import { NiceSelect } from '../common/NiceSelect';
import OnlineAiCard from './OnlineAiCard';
import ChannelAgreementModal from '../online/ChannelAgreementModal';
import { SPLICE_AGREEMENT } from '@shared/constants/onlineChannels';
import { toCompactKey } from '@shared/audio/keyTheory';
import {
  getOnlineChannelAvailability,
  sanitizeChannelsForRun,
  searchOnlineGroupsForPlan,
  type OnlineChannelAvailability,
} from '../../services/stacks/onlineStacksSource';
import type { OnlineChannelId, OnlineGroupMatch } from '../../services/stacks/stackTypes';
import { useStacksStore } from '../../services/stacks/stacksStore';
import { stacksEngine } from '../../services/stacks/stacksEngine';
import { buildManualLayerFromSample, defaultVolumeForRole, generateStackFromPrompt } from '../../services/stacks/stackGenerator';
import s from '../../styles/components/ai-sample-finder.module.css';

const QUICK_GENRES = ['Afrobeat', 'Amapiano', 'Trap', 'Drill', 'Lofi', 'House', 'Techno', 'Drum & Bass', 'Jersey Club', 'Phonk', 'R&B'];
const PAGE_SIZE = 4;

interface AiSampleFinderProps {
  onBrowseLibrary?: () => void;
  onOpenAiSettings?: () => void;
  onOpenGeneralSettings?: () => void;
}

const MiniWave: React.FC<{ sample: Sample; active: boolean }> = ({ sample, active }) => {
  const ref = useRef<HTMLCanvasElement>(null);
  const progress = usePlayerStore(st => (active ? st.progress : 0));

  useEffect(() => {
    let cancelled = false;
    const paint = () => {
      if (cancelled || !ref.current) return;
      const values = getWaveformOrFallback(sample.id, sample.waveformData, sample.filePath);
      const fallback = values.length ? values : [0.3, 0.6, 0.4, 0.8, 0.5, 0.3, 0.7, 0.45];
      drawWaveformToCanvas(ref.current, fallback, {
        accentColor: '#007AFF',
        isPlaying: active,
        progressRatio: active ? Math.min(1, Math.max(0, progress / 100)) : 0,
        barGap: 0.65,
        showCenterLine: false,
      });
    };
    paint();
    const ro = new ResizeObserver(paint);
    if (ref.current) ro.observe(ref.current);
    return () => { cancelled = true; ro.disconnect(); };
  }, [sample, active, progress]);

  return <canvas ref={ref} className={s.waveCanvas} aria-hidden="true"  data-ui={uiClassTokens([s], (s.waveCanvas))}/>;
};

const AiSampleCard: React.FC<{ sample: Sample; planKeys: string[]; pitchMatched: boolean; onInspect?: () => void }> = ({ sample, planKeys, pitchMatched, onInspect }) => {
  const currentSampleId = usePlayerStore(st => st.currentSampleId);
  const currentOnlineKey = usePlayerStore(st => st.currentOnlineKey);
  const isPlayingStore = usePlayerStore(st => st.isPlaying);
  const isCurrent = currentOnlineKey === null && currentSampleId === sample.id;
  const playing = isCurrent && isPlayingStore;
  const semis = getLocalSamplePitch(sample);

  const affinity = useMemo(
    () => (pitchMatched ? keyCompatibility(sample.key, planKeys) : { kind: 'none' as const, score: 0 }),
    [pitchMatched, sample.key, planKeys],
  );

  const handlePlay = (e: React.MouseEvent) => {
    e.stopPropagation();
    const st = usePlayerStore.getState();
    if (isCurrent) {
      if (st.isPlaying) st.pause(); else st.resume();
    } else {
      st.play(sample.id, sample.filePath, sample.fileName);
    }
  };

  const handleInspectInLibrary = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (onInspect) onInspect();
  };

  return (
    <div
      className={`${s.sampleCard} ${playing ? s.sampleCardPlaying : ''}`}
      draggable
      onDragStart={(e) => {
        e.preventDefault();
        e.stopPropagation();
        startSmartLocalDrag([sample]);
      }}
      title="按住拖到 DAW 直接导入（若已设变调将导出变调后 WAV），或点播放试听"
      data-ai-sample-card={sample.id}
     data-ui={uiClassTokens([s], (`${s.sampleCard} ${playing ? s.sampleCardPlaying : ''}`))}>
      <div className={s.cardTopRow} data-ui={uiClassTokens([s], (s.cardTopRow))}>
        <button
          type="button"
          className={`${s.cardPlayBtn} ${playing ? s.cardPlayBtnActive : ''}`}
          onClick={handlePlay}
          aria-label={playing ? '暂停试听' : `播放采样 ${sample.fileName}`}
         data-ui={uiClassTokens([s], (`${s.cardPlayBtn} ${playing ? s.cardPlayBtnActive : ''}`))}>
          <LineIcon name={playing ? 'pause' : 'play'} size={14} />
        </button>

        {sample.key ? (
          <span className={`${s.keyChip} ${pitchMatched && (affinity.kind === 'exact' || affinity.kind === 'relative') ? s.keyChipMatch : ''}`} data-ui={uiClassTokens([s], (`${s.keyChip} ${pitchMatched && (affinity.kind === 'exact' || affinity.kind === 'relative') ? s.keyChipMatch : ''}`))}>
            {sample.key}
          </span>
        ) : (
          <span className={s.keyChipEmpty} data-ui={uiClassTokens([s], (s.keyChipEmpty))}>无调</span>
        )}
        {semis !== 0 && <span className={s.pitchBadge} data-ui={uiClassTokens([s], (s.pitchBadge))}>{semis > 0 ? `+${semis}` : semis}st</span>}
      </div>

      <div className={s.cardName} title={sample.fileName} data-ui={uiClassTokens([s], (s.cardName))}>{sample.fileName}</div>

      <div className={s.waveWrap} data-ui={uiClassTokens([s], (s.waveWrap))}>
        <MiniWave sample={sample} active={isCurrent} />
      </div>

      <div className={s.cardFooter} data-ui={uiClassTokens([s], (s.cardFooter))}>
        <div className={s.cardMeta} data-ui={uiClassTokens([s], (s.cardMeta))}>
          {sample.bpm != null ? <span>{Math.round(sample.bpm)} BPM</span> : <span className={s.muted} data-ui={uiClassTokens([s], (s.muted))}>— BPM</span>}
          <span className={s.metaDot} data-ui={uiClassTokens([s], (s.metaDot))}>·</span>
          <span>{(sample.duration || 0).toFixed(1)}s</span>
        </div>
        <div className={s.cardFooterRight} data-ui={uiClassTokens([s], (s.cardFooterRight))}>
          {pitchMatched && affinity.kind === 'relative' && <span className={s.affBadge} data-ui={uiClassTokens([s], (s.affBadge))}>关系调</span>}
          {pitchMatched && affinity.kind === 'exact' && <span className={s.affBadge} data-ui={uiClassTokens([s], (s.affBadge))}>同调</span>}
          <button
            type="button"
            className={s.inspectBtn}
            onClick={handleInspectInLibrary}
            title="在曲库中定位并打开详情（可调变调 / 标签 / 精修）"
            aria-label="在曲库中查看详情"
           data-ui={uiClassTokens([s], (s.inspectBtn))}>
            <LineIcon name="chevronRight" size={13} />
          </button>
        </div>
      </div>
    </div>
  );
};

export const AiSampleFinder: React.FC<AiSampleFinderProps> = ({ onBrowseLibrary, onOpenAiSettings, onOpenGeneralSettings }) => {
  const aiConfig = useSettingsStore(st => st.aiConfig);
  const aiReady = isAiConfigured(aiConfig);

  const [prompt, setPrompt] = useState('');
  const [phase, setPhase] = useState<'idle' | 'thinking' | 'searching'>('idle');
  const [resolved, setResolved] = useState<ResolvedPlan | null>(null);
  const [matches, setMatches] = useState<GroupMatchResult[]>([]);
  const [pages, setPages] = useState<Record<number, number>>({});
  const [strictKeys, setStrictKeys] = useState(true);
  const [packing, setPacking] = useState(false);
  const [packedCount, setPackedCount] = useState<number | null>(null);
  const [sourceMode, setSourceMode] = useState<'local' | 'online' | 'mixed'>('local');
  const [onlineChannelMode, setOnlineChannelMode] = useState<'auto' | OnlineChannelId>('auto');
  const [avail, setAvail] = useState<OnlineChannelAvailability | null>(null);
  const [onlineMatches, setOnlineMatches] = useState<OnlineGroupMatch[]>([]);
  const [onlinePages, setOnlinePages] = useState<Record<number, number>>({});
  const [agreementOpen, setAgreementOpen] = useState(false);
  const [agreementBusy, setAgreementBusy] = useState(false);
  const [stacking, setStacking] = useState(false);

  useEffect(() => {
    void getOnlineChannelAvailability().then(setAvail).catch(() => {});
  }, []);

  const runSearch = useCallback(async (
    plan: ResolvedPlan,
    strict: boolean,
    modeOverride?: 'local' | 'online' | 'mixed',
    chansOverride?: 'auto' | OnlineChannelId,
  ) => {
    const effMode = modeOverride ?? sourceMode;
    const effChans = chansOverride ?? onlineChannelMode;
    setPhase('searching');
    try {
      const tasks: Array<Promise<void>> = [];
      if (effMode !== 'online') {
        tasks.push(searchGroupsForPlan(plan.plan, { strictKeys: strict })
          .then(r => { setMatches(r); })
          .catch(err => { feedback.toast.error(`曲库匹配失败：${(err as Error).message}`); }));
      } else {
        setMatches([]);
      }
      if (effMode !== 'local') {
        tasks.push((async () => {
          const a = await getOnlineChannelAvailability();
          setAvail(a);
          const { channels, spliceBlocked } = sanitizeChannelsForRun(effChans === 'auto' ? 'auto' : [effChans], a);
          if (spliceBlocked) feedback.toast.info('Splice 渠道尚未同意协议，本次已自动改用其它在线渠道');
          const res = await searchOnlineGroupsForPlan(plan.plan, {
            channels,
            strictKeys: strict,
            randomSeed: String(Math.floor(Math.random() * Number.MAX_SAFE_INTEGER)),
            maxCandidates: 48,
          });
          setOnlineMatches(res);
        })().catch(err => {
          feedback.toast.error(`在线采样搜索失败：${(err as Error).message}`);
          setOnlineMatches([]);
        }));
      } else {
        setOnlineMatches([]);
      }
      await Promise.all(tasks);
      setPages({});
      setOnlinePages({});
      setPackedCount(null);
    } finally {
      setPhase('idle');
    }
  }, [sourceMode, onlineChannelMode]);

  const handleAnalyze = useCallback(async (overridePrompt?: string) => {
    const text = (overridePrompt !== undefined ? overridePrompt : prompt).trim();
    if (!text) {
      feedback.toast.info('先描述一下你想做的音乐风格，比如「我想做个 afrobeat」');
      return;
    }
    setPrompt(text);
    setPhase('thinking');
    setPackedCount(null);
    try {
      const planRes = await resolvePlan(text, useSettingsStore.getState().aiConfig);
      setResolved(planRes);
      if (planRes.warning) feedback.toast.warning(planRes.warning, { duration: 6000 });
      await runSearch(planRes, strictKeys);
    } catch (err) {
      feedback.toast.error(`风格分析失败：${(err as Error).message}`);
      setPhase('idle');
    }
  }, [prompt, strictKeys, runSearch]);

  const toggleStrictKeys = async (next: boolean) => {
    setStrictKeys(next);
    if (resolved) {
      await runSearch(resolved, next);
    }
  };

  const handlePackPlaylist = async () => {
    if (!resolved || packing) return;
    const ids: number[] = [];
    const seen = new Set<number>();
    for (const m of matches) {
      const page = pages[matches.indexOf(m)] || 0;
      const shown = getVisibleSlice(m, page);
      for (const s of shown) {
        if (!seen.has(s.id)) { seen.add(s.id); ids.push(s.id); }
      }
    }
    if (ids.length === 0) {
      feedback.toast.info('当前没有可打包的采样（曲库匹配为空）');
      return;
    }
    setPacking(true);
    try {
      const plName = `AI 选样 · ${resolved.plan.genreZh}`.slice(0, 60);
      const pl = await ipcClient.createPlaylist(plName, `${resolved.plan.bpm} BPM · ${resolved.plan.keys.join(' / ')}`, '#007AFF');
      await ipcClient.addToPlaylist(pl.id, ids);
      await usePlaylistStore.getState().fetchPlaylists();
      setPackedCount(ids.length);
      feedback.toast.success(`已打包 ${ids.length} 个推荐采样到播放列表「${plName}」`);
    } catch (err) {
      feedback.toast.error(`创建播放列表失败：${(err as Error).message}`);
    } finally {
      setPacking(false);
    }
  };

  const handleBrowseAllInLibrary = () => {
    if (!resolved) return;
    useLibraryStore.getState().setSearchQuery('');
    onBrowseLibrary?.();
  };

  const handleSwitchSourceMode = (next: 'local' | 'online' | 'mixed') => {
    setSourceMode(next);
    if (next === 'online' && onlineChannelMode === 'splice' && avail && !avail.spliceAccepted && avail.spliceDirectEnabled) {
      setAgreementOpen(true);
    }
    if (resolved && next !== sourceMode) {
      void runSearch(resolved, strictKeys, next, onlineChannelMode);
    }
  };

  const handleChangeOnlineChannel = (v: string) => {
    const next = v as 'auto' | OnlineChannelId;
    if (next === 'splice' && avail && !avail.spliceAccepted) {
      if (!avail.spliceDirectEnabled) {
        feedback.toast.info('Splice 直连是默认关闭的实验性功能，请先在 设置 → 通用 中开启', {
          description: '仅限个人学习与试听评估，可能违反第三方服务条款',
        });
        return;
      }
      setAgreementOpen(true);
    }
    setOnlineChannelMode(next);
    if (resolved && sourceMode !== 'local') {
      void runSearch(resolved, strictKeys, sourceMode, next);
    }
  };

  const handleAgreementAccept = async () => {
    setAgreementBusy(true);
    try {
      await ipcClient.onlineAcceptChannelAgreement('splice', SPLICE_AGREEMENT.version);
      setAvail(await getOnlineChannelAvailability());
      setAgreementOpen(false);
      feedback.toast.success('已同意协议，Splice 渠道已启用');
      if (sourceMode !== 'local' && resolved) {
        const nextChans = onlineChannelMode === 'auto' ? 'splice' : onlineChannelMode;
        setOnlineChannelMode(nextChans);
        void runSearch(resolved, strictKeys, sourceMode, nextChans);
      }
    } catch (err) {
      feedback.toast.error(`启用失败：${(err as Error).message}`);
    } finally {
      setAgreementBusy(false);
    }
  };

  const handleGoStacksGenerate = () => {
    window.dispatchEvent(new CustomEvent('samplerhub:open-stacks'));
    window.dispatchEvent(new CustomEvent('samplerhub:stacks-generate', {
      detail: { prompt: prompt.trim() || plan?.genreZh || plan?.genre || 'House' },
    }));
  };

  const handleComposeOnlineStacks = async () => {
    if (!resolved || stacking) return;
    setStacking(true);
    try {
      const bpm = resolved.plan.bpm || 120;
      const targetKey = toCompactKey(resolved.plan.keys[0] || 'Cmin') || 'Cmin';
      let layers = [];
      if (onlineMatches.length > 0) {
        const used = new Set<string>();
        for (const m of onlineMatches) {
          if (layers.length >= 8) break;
          const c = m.pool.find(x => !used.has(x.sample.id));
          if (!c) continue;
          used.add(c.sample.id);
          const l = buildManualLayerFromSample(c.sample, m.group.role);
          l.volume = defaultVolumeForRole(m.group.role);
          layers.push(l);
        }
      }
      if (layers.length === 0) {
        const generated = await generateStackFromPrompt(prompt.trim() || resolved.plan.genreZh || resolved.plan.genre, {
          channels: onlineChannelMode === 'auto' ? 'auto' : [onlineChannelMode],
          layerCount: 6,
        });
        useStacksStore.getState().replaceGeneratedLayers({
          name: generated.name,
          prompt: generated.prompt,
          bpm: generated.bpm,
          targetKey: generated.targetKey,
          layers: generated.layers,
        });
      } else {
        useStacksStore.getState().replaceGeneratedLayers({
          name: `${resolved.plan.genreZh || resolved.plan.genre} AI Stack`,
          prompt: prompt.trim() || resolved.plan.genreZh || resolved.plan.genre,
          bpm,
          targetKey,
          layers,
        });
      }
      stacksEngine.stop();
      window.dispatchEvent(new CustomEvent('samplerhub:open-stacks'));
      feedback.toast.success('已把在线推荐组成 Stack，进入 Stacks 页播放微调');
    } catch (err) {
      feedback.toast.error(`组成 Stacks 失败：${(err as Error).message}`);
    } finally {
      setStacking(false);
    }
  };

  const busy = phase !== 'idle';
  const plan = resolved?.plan;

  return (
    <div className={`${s.page} ui-ai-finder`} data-ai-finder data-ui={uiClassTokens([s], (`${s.page} ui-ai-finder`))}>
      {/* Top Hero Input */}
      <div className={s.hero} data-ui={uiClassTokens([s], (s.hero))}>
        <div className={s.heroTop} data-ui={uiClassTokens([s], (s.heroTop))}>
          <div className={s.heroTitleWrap} data-ui={uiClassTokens([s], (s.heroTitleWrap))}>
            <span className={s.heroIcon} data-ui={uiClassTokens([s], (s.heroIcon))}><LineIcon name="sparkles" size={20} /></span>
            <div>
              <h1 className={s.heroTitle} data-ui={uiClassTokens([s], (s.heroTitle))}>AI 选样</h1>
              <p className={s.heroSub} data-ui={uiClassTokens([s], (s.heroSub))}>{sourceMode === 'local' ? '说出你想做的音乐，自动分析曲风、BPM、调性与配器，从你的曲库挑出能直接搭的一套采样' : '说出你想做的音乐，自动分析曲风、BPM、调性与配器，去在线采样库（含 Splice 在线目录）挑一套兼容 Loop，可直接叠成 Stacks'}</p>
            </div>
          </div>

          <div className={s.statusWrap} data-ui={uiClassTokens([s], (s.statusWrap))}>
            <span className={`${s.statusBadge} ${aiReady ? s.statusBadgeOn : ''}`} data-ui={uiClassTokens([s], (`${s.statusBadge} ${aiReady ? s.statusBadgeOn : ''}`))}>
              <span className={`${s.statusDot} ${aiReady ? s.statusDotOn : ''}`}  data-ui={uiClassTokens([s], (`${s.statusDot} ${aiReady ? s.statusDotOn : ''}`))}/>
              {aiReady ? `已启用 AI · ${aiConfig.model}` : '内置曲风库（22 种曲风）'}
            </span>
            <button type="button" className={s.settingsLinkBtn} onClick={onOpenAiSettings} data-ui={uiClassTokens([s], (s.settingsLinkBtn))}>
              {aiReady ? 'AI 设置' : '配置 AI API'}
            </button>
          </div>
        </div>

        <div className={s.searchRow} data-ui={uiClassTokens([s], (s.searchRow))}>
          <div className={s.inputShell} data-ui={uiClassTokens([s], (s.inputShell))}>
            <LineIcon name="search" size={16} className={s.inputIcon} />
            <input
              type="text"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !busy) void handleAnalyze(); }}
              placeholder="例如：我想做个 afrobeat、雨夜开车的 dark synth、140bpm 的暗黑 drill…"
              className={s.promptInput}
              aria-label="描述你想要的音乐风格"
              data-ai-prompt-input
             data-ui={uiClassTokens([s], (s.promptInput))}/>
            {prompt && (
              <button type="button" className={s.clearInputBtn} onClick={() => setPrompt('')} aria-label="清空" data-ui={uiClassTokens([s], (s.clearInputBtn))}>
                <LineIcon name="xmark" size={13} />
              </button>
            )}
          </div>
          <button
            type="button"
            className={s.analyzeBtn}
            onClick={() => void handleAnalyze()}
            disabled={busy}
            data-ai-analyze-btn
           data-ui={uiClassTokens([s], (s.analyzeBtn))}>
            <LineIcon name="sparkles" size={15} />
            <span>{phase === 'thinking' ? 'AI 分析风格中…' : phase === 'searching' ? (sourceMode === 'local' ? '曲库匹配中…' : '在线采样匹配中…') : '分析并推荐'}</span>
          </button>
        </div>

        <div className={s.quickRow} data-ui={uiClassTokens([s], (s.quickRow))}>
          <span className={s.quickLabel} data-ui={uiClassTokens([s], (s.quickLabel))}>试试：</span>
          {QUICK_GENRES.map(g => (
            <button
              key={g}
              type="button"
              className={s.quickChip}
              onClick={() => { void handleAnalyze(`我想做个 ${g}`); }}
              disabled={busy}
             data-ui={uiClassTokens([s], (s.quickChip))}>
              {g}
            </button>
          ))}
        </div>

        {/* 选样来源：本地 / 在线 / 混合 */}
        <div className={s.sourceBar} data-testid="ai-source-bar" data-ui={uiClassTokens([s], (s.sourceBar))}>
          <div className={s.sourceSwitch} role="tablist" aria-label="AI 选样来源" data-ui={uiClassTokens([s], (s.sourceSwitch))}>
            {([
              { key: 'local', label: '本地曲库' },
              { key: 'online', label: '在线采样' },
              { key: 'mixed', label: '本地 + 在线' },
            ] as const).map(opt => (
              <button
                key={opt.key}
                type="button"
                role="tab"
                aria-selected={sourceMode === opt.key}
                className={`${s.sourceSwitchItem} ${sourceMode === opt.key ? s.sourceSwitchItemActive : ''}`}
                onClick={() => handleSwitchSourceMode(opt.key)}
                disabled={busy}
                data-ai-source={opt.key}
                data-ui={uiClassTokens([s], (`${s.sourceSwitchItem} ${sourceMode === opt.key ? s.sourceSwitchItemActive : ''}`))}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {sourceMode !== 'local' && (
            <div className={s.channelRow} data-ui={uiClassTokens([s], (s.channelRow))}>
              <span data-ui={uiClassTokens([s], (s.channelRow))}>在线渠道：</span>
              <div className={s.channelSelectWrap} data-ui={uiClassTokens([s], (s.channelSelectWrap))}>
                <NiceSelect
                  value={onlineChannelMode}
                  options={[
                    { value: 'auto', label: '自动（优先可用渠道）' },
                    { value: 'splice', label: `Splice 在线目录${avail?.spliceAccepted ? '' : (avail && !avail.spliceDirectEnabled ? '（实验性 · 需在设置开启）' : '（需同意协议）')}` },
                    { value: 'lotsofsounds', label: 'LotsOfSounds（免费）' },
                    { value: 'freesound', label: `Freesound${avail?.freesoundConfigured ? '' : '（需 API Key）'}`, disabled: !avail?.freesoundConfigured },
                    { value: 'pixabay', label: `Pixabay${avail?.pixabayConfigured ? '' : '（需 API Key）'}`, disabled: !avail?.pixabayConfigured },
                  ]}
                  onChange={handleChangeOnlineChannel}
                  aria-label="AI 在线选样渠道"
                  data-testid="ai-online-channel-select"
                />
              </div>
              {onlineChannelMode === 'auto' && avail && !avail.spliceAccepted && (
                <button type="button" className={s.secondaryBtn} onClick={() => {
                  if (!avail.spliceDirectEnabled) {
                    feedback.toast.info('Splice 直连是默认关闭的实验性功能，请先在 设置 → 通用 中开启');
                    return;
                  }
                  setAgreementOpen(true);
                }} data-ui={uiClassTokens([s], (s.secondaryBtn))}>
                  启用 Splice（实验性）
                </button>
              )}
              {(!avail?.freesoundConfigured || !avail?.pixabayConfigured) && onOpenGeneralSettings && (
                <button type="button" className={s.textBtn} onClick={onOpenGeneralSettings} title="在设置 → 常规中填写 Freesound / Pixabay API Key" data-ui={uiClassTokens([s], (s.textBtn))}>
                  配置更多渠道 Key
                </button>
              )}
            </div>
          )}
        </div>
        {sourceMode !== 'local' && (
          <div className={s.sourceHint} data-ui={uiClassTokens([s], (s.sourceHint))}>
            在线推荐卡片支持：点 ▶ 试听（若 Stacks 正在播放会自动跟节拍/调性同步）· 按住拖到 DAW ·「+ Stacks」加入叠层 · 下载到本地曲库。
          </div>
        )}
      </div>

      {/* Plan Summary */}
      {plan && (
        <div className={s.planCard} data-ai-plan-card data-ui={uiClassTokens([s], (s.planCard))}>
          <div className={s.planMain} data-ui={uiClassTokens([s], (s.planMain))}>
            <div className={s.planHeaderRow} data-ui={uiClassTokens([s], (s.planHeaderRow))}>
              <h2 className={s.planTitle} data-ui={uiClassTokens([s], (s.planTitle))}>
                {plan.genre}
                {plan.genreZh && plan.genreZh !== plan.genre ? <span className={s.planTitleZh} data-ui={uiClassTokens([s], (s.planTitleZh))}> · {plan.genreZh}</span> : null}
              </h2>
              <span className={`${s.sourceBadge} ${resolved?.source === 'ai' ? s.sourceBadgeAi : ''}`} data-ui={uiClassTokens([s], (`${s.sourceBadge} ${resolved?.source === 'ai' ? s.sourceBadgeAi : ''}`))}>
                {resolved?.source === 'ai' ? `AI 定制方案${resolved.model ? ` · ${resolved.model}` : ''}` : resolved?.source === 'builtin' ? '曲风知识库方案' : '关键词探索方案'}
              </span>
            </div>
            <p className={s.planSummary} data-ui={uiClassTokens([s], (s.planSummary))}>{plan.summary}</p>

            <div className={s.specRow} data-ui={uiClassTokens([s], (s.specRow))}>
              <div className={s.specItem} data-ui={uiClassTokens([s], (s.specItem))}>
                <span className={s.specLabel} data-ui={uiClassTokens([s], (s.specLabel))}>推荐速度</span>
                <span className={s.specBpm} data-ui={uiClassTokens([s], (s.specBpm))}>{plan.bpm} <small>BPM</small></span>
                <span className={s.specRange} data-ui={uiClassTokens([s], (s.specRange))}>区间 {plan.bpmMin}–{plan.bpmMax}</span>
              </div>
              <div className={s.specDivider}  data-ui={uiClassTokens([s], (s.specDivider))}/>
              <div className={s.specItem} data-ui={uiClassTokens([s], (s.specItem))}>
                <span className={s.specLabel} data-ui={uiClassTokens([s], (s.specLabel))}>推荐调性（旋律同调搭配）</span>
                <div className={s.keyList} data-ui={uiClassTokens([s], (s.keyList))}>
                  {plan.keys.map(k => <span key={k} className={s.planKeyPill} data-ui={uiClassTokens([s], (s.planKeyPill))}>{k}</span>)}
                </div>
              </div>
            </div>

            {plan.grooveTips.length > 0 && (
              <div className={s.tipsBlock} data-ui={uiClassTokens([s], (s.tipsBlock))}>
                <div className={s.tipsTitle} data-ui={uiClassTokens([s], (s.tipsTitle))}>编曲与节奏建议</div>
                <div className={s.tipsList} data-ui={uiClassTokens([s], (s.tipsList))}>
                  {plan.grooveTips.map((tip, i) => (
                    <div key={i} className={s.tipItem} data-ui={uiClassTokens([s], (s.tipItem))}>
                      <span className={s.tipNum} data-ui={uiClassTokens([s], (s.tipNum))}>{i + 1}</span>
                      <span>{tip}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className={s.planActions} data-ui={uiClassTokens([s], (s.planActions))}>
            <div className={s.strictToggle} data-ui={uiClassTokens([s], (s.strictToggle))}>
              <Checkbox checked={strictKeys} onChange={(e) => void toggleStrictKeys(e.target.checked)}>优先同调 / 近关系调旋律</Checkbox>
            </div>
            {sourceMode !== 'online' && (
              <button
                type="button"
                className={s.packBtn}
                onClick={handlePackPlaylist}
                disabled={packing || busy || matches.every(m => m.pool.length === 0)}
                title={sourceMode === 'mixed' ? '仅将下方本地曲库推荐打包为播放列表' : undefined}
                data-ai-pack-playlist
               data-ui={uiClassTokens([s], (s.packBtn))}>
                <LineIcon name="plus" size={14} />
                <span>{packing ? '打包中…' : packedCount ? `已打包 ${packedCount} 个到列表` : '一键打包成播放列表'}</span>
              </button>
            )}
            {sourceMode === 'local' ? (
              <button
                type="button"
                className={s.secondaryBtn}
                onClick={handleGoStacksGenerate}
                disabled={busy}
                title="跳到 Stacks 用在线采样按此风格生成最多 8 层 Loop 叠层"
                data-ai-goto-stacks
               data-ui={uiClassTokens([s], (s.secondaryBtn))}>
                去 Stacks 在线叠层
              </button>
            ) : (
              <button
                type="button"
                className={s.packBtn}
                onClick={() => void handleComposeOnlineStacks()}
                disabled={stacking || busy}
                data-ai-compose-stacks
               data-ui={uiClassTokens([s], (s.packBtn))}>
                <LineIcon name="stack" size={14} />
                <span>{stacking ? '组成中…' : '将在线推荐组成 Stacks'}</span>
              </button>
            )}
            <button type="button" className={s.secondaryBtn} onClick={() => { void handleAnalyze(); }} disabled={busy} data-ui={uiClassTokens([s], (s.secondaryBtn))}>
              重新生成方案
            </button>
            <button type="button" className={s.textBtn} onClick={handleBrowseAllInLibrary} data-ui={uiClassTokens([s], (s.textBtn))}>
              返回曲库列表 <LineIcon name="chevronRight" size={13} />
            </button>
          </div>
        </div>
      )}

      {/* Searching skeleton */}
      {phase === 'searching' && (
        <div className={s.loadingBanner} data-ui={uiClassTokens([s], (s.loadingBanner))}>
          <span className={s.spinner}  data-ui={uiClassTokens([s], (s.spinner))}/>
          {sourceMode === 'online' ? '正在在线采样库按分层关键词、BPM 与调性关系智能检索…' : sourceMode === 'mixed' ? '正在同时检索本地曲库与在线采样库…' : '正在曲库中按分层关键词、BPM 与调性关系智能检索匹配采样…'}
        </div>
      )}

      {/* Grouped sample recommendations */}
      {((sourceMode !== 'online' && matches.length > 0) || (sourceMode !== 'local' && onlineMatches.length > 0)) && (
        <div className={s.groupsContainer} data-ui={uiClassTokens([s], (s.groupsContainer))}>
          {Array.from({ length: plan?.groups.length || Math.max(matches.length, onlineMatches.length) }).map((_, gi) => {
            const group = plan?.groups[gi] || matches[gi]?.group || onlineMatches[gi]?.group;
            if (!group) return null;
            const localM = matches[gi];
            const onlineM = onlineMatches[gi];
            const localPage = pages[gi] || 0;
            const onlinePage = onlinePages[gi] || 0;
            const localShown = localM ? getVisibleSlice(localM, localPage) : [];
            const onlinePool = onlineM?.pool || [];
            const onlineShown = onlinePool.length ? (() => {
              const start = (onlinePage * PAGE_SIZE) % onlinePool.length;
              const out = [];
              for (let k = 0; k < Math.min(PAGE_SIZE, onlinePool.length); k++) out.push(onlinePool[(start + k) % onlinePool.length]);
              return out;
            })() : [];
            const localTotal = sourceMode !== 'online' ? (localM?.totalMatched || 0) : 0;
            const onlineTotal = sourceMode !== 'local' ? (onlineM?.totalMatched || 0) : 0;
            const canRotate = (sourceMode !== 'online' && (localM?.pool.length || 0) > PAGE_SIZE) || (sourceMode !== 'local' && onlinePool.length > PAGE_SIZE);
            const hasAnything = (sourceMode !== 'online' && localShown.length > 0) || (sourceMode !== 'local' && onlineShown.length > 0);

            return (
              <section key={group.title + gi} className={s.groupSection} data-ai-group={gi} data-ui={uiClassTokens([s], (s.groupSection))}>
                <div className={s.groupHeader} data-ui={uiClassTokens([s], (s.groupHeader))}>
                  <div className={s.groupTitleWrap} data-ui={uiClassTokens([s], (s.groupTitleWrap))}>
                    <h3 className={s.groupTitle} data-ui={uiClassTokens([s], (s.groupTitle))}>{group.title}</h3>
                    <span className={s.groupMeta} data-ui={uiClassTokens([s], (s.groupMeta))}>
                      {group.type === 'oneshot' ? 'One-shot' : group.type === 'loop' ? 'Loop' : '采样'}
                      {group.pitchMatched ? ' · 按调性搭配' : ''}
                      {sourceMode !== 'online' ? ` · 库内 ${localTotal}` : ''}
                      {sourceMode !== 'local' ? ` · 在线 ${onlineTotal}` : ''}
                      {((localM?.relaxedKeywords && sourceMode !== 'online') || (onlineM?.relaxedKeywords && sourceMode !== 'local')) ? ' · 已放宽筛选' : ''}
                    </span>
                  </div>
                  {canRotate ? (
                    <button
                      type="button"
                      className={s.rotateBtn}
                      onClick={() => {
                        setPages(p => ({ ...p, [gi]: (p[gi] || 0) + 1 }));
                        setOnlinePages(p => ({ ...p, [gi]: (p[gi] || 0) + 1 }));
                      }}
                     data-ui={uiClassTokens([s], (s.rotateBtn))}>
                      换一批
                    </button>
                  ) : hasAnything ? (
                    <span className={s.allShownLabel} data-ui={uiClassTokens([s], (s.allShownLabel))}>已展示当前候选</span>
                  ) : null}
                </div>

                {sourceMode !== 'online' && localShown.length > 0 && (
                  <>
                    {sourceMode === 'mixed' && <div className={s.subGroupLabel} data-ui={uiClassTokens([s], (s.subGroupLabel))}>本地曲库推荐</div>}
                    <div className={s.cardGrid} data-ui={uiClassTokens([s], (s.cardGrid))}>
                      {localShown.map(sample => (
                        <AiSampleCard
                          key={sample.id}
                          sample={sample}
                          planKeys={plan?.keys || []}
                          pitchMatched={group.pitchMatched}
                          onInspect={() => {
                            useLibraryStore.getState().setSelectedSample(sample.id);
                            onBrowseLibrary?.();
                            setTimeout(() => {
                              window.dispatchEvent(new CustomEvent('samplerhub:open-sample-detail', { detail: { sampleId: sample.id } }));
                            }, 180);
                          }}
                        />
                      ))}
                    </div>
                  </>
                )}

                {sourceMode !== 'local' && onlineShown.length > 0 && (
                  <>
                    {sourceMode === 'mixed' && <div className={s.subGroupLabel} data-ui={uiClassTokens([s], (s.subGroupLabel))}>在线采样推荐</div>}
                    <div className={s.cardGrid} data-online-cards data-ui={uiClassTokens([s], (s.cardGrid))}>
                      {onlineShown.map(c => (
                        <OnlineAiCard
                          key={`${c.sample.source}-${c.sample.id}`}
                          sample={c.sample}
                          score={c.score}
                          planKeys={plan?.keys || []}
                          pitchMatched={group.pitchMatched}
                          groupRole={group.role}
                        />
                      ))}
                    </div>
                  </>
                )}

                {!hasAnything && (
                  <div className={s.emptyGroup} data-ui={uiClassTokens([s], (s.emptyGroup))}>
                    {sourceMode === 'local'
                      ? '本地曲库暂未找到该分层匹配的采样，可换用更宽泛的关键词、切换上方「在线采样」模式或导入更多采样包。'
                      : '在线渠道暂未找到该分层的匹配采样，可换更宽泛的描述、勾选「配置更多渠道 Key」或启用 Splice 渠道后重试。'}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}

      {/* Empty initial state guide */}
      {!plan && !busy && (
        <div className={s.guideGrid} data-ui={uiClassTokens([s], (s.guideGrid))}>
          {[
            { title: '1. 描述你的想法', desc: '直接说曲风（如 afrobeat、drill），也可以描述场景、情绪或想要的律动感觉（需配置 AI API）。' },
            { title: '2. 智能搭配推荐', desc: '自动计算配器分层、BPM 区间和调性组合，优先推荐同调 / 关系大小调的和弦、贝斯与旋律 Loop。' },
            { title: '3. 在线叠成 Stacks', desc: '切到「在线采样」可跨渠道搜兼容 Loop，一键组成 Stacks 在线叠层试听与导出 Stems。' },
          ].map(item => (
            <div key={item.title} className={s.guideCard} data-ui={uiClassTokens([s], (s.guideCard))}>
              <div className={s.guideTitle} data-ui={uiClassTokens([s], (s.guideTitle))}>{item.title}</div>
              <p className={s.guideDesc} data-ui={uiClassTokens([s], (s.guideDesc))}>{item.desc}</p>
            </div>
          ))}
        </div>
      )}

      <ChannelAgreementModal
        open={agreementOpen}
        agreement={SPLICE_AGREEMENT}
        busy={agreementBusy}
        onAccept={handleAgreementAccept}
        onDecline={() => setAgreementOpen(false)}
      />
    </div>
  );
};

function getVisibleSlice(m: GroupMatchResult, page: number): Sample[] {
  if (m.pool.length === 0) return [];
  const start = (page * PAGE_SIZE) % m.pool.length;
  const out: Sample[] = [];
  for (let i = 0; i < Math.min(PAGE_SIZE, m.pool.length); i++) {
    out.push(m.pool[(start + i) % m.pool.length]);
  }
  return out;
}

export default AiSampleFinder;
