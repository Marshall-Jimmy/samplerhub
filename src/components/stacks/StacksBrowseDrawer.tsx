/**
 * Dockable right-side Splice / Online / Favorites live layer picker for StacksPage.
 * Never closes after adding or swapping so users can audition and layer rapidly.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Input, Switch, Tooltip } from 'antd';
import { LineIcon } from '../common/LineIcon';
import { feedback } from '../../utils/feedback';
import { uiClassTokens } from '../../utils/uiClassTokens';
import type { GroupRole } from '../../services/aiMusicAdvisor';
import { searchStackDrawerSamples } from '../../services/stacks/stackGenerator';
import { stacksEngine } from '../../services/stacks/stacksEngine';
import { useStacksStore } from '../../services/stacks/stacksStore';
import {
  addOnlineSampleToStacks,
  previewOnlineSampleStandard,
} from '../../services/stacks/onlinePreviewBridge';
import { parseSampleBpm, parseSampleKey } from '../../services/stacks/stackTheory';
import { MAX_STACK_LAYERS, sourceBadgeLabel, type OnlineChannelId, type OnlineSampleItem, type StackLayer } from '../../services/stacks/stackTypes';
import { onlineSampleKey, useOnlineLibraryStore } from '../../stores/onlineLibraryStore';
import { usePlayerStore } from '../../stores/playerStore';
import s from '../../styles/components/stacks-browse-drawer.module.css';

const u = (...cls: Array<string | false | undefined>) => uiClassTokens([s], cls.filter(Boolean).join(' '));

const ROLE_OPTIONS: Array<{ value: GroupRole | 'all'; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'perc', label: '鼓组' },
  { value: 'kick', label: '底鼓' },
  { value: 'snare', label: '军鼓' },
  { value: 'hat', label: '踩镲' },
  { value: 'bass', label: '贝斯' },
  { value: 'melody', label: '旋律' },
  { value: 'pad', label: '键盘/Pad' },
  { value: 'vocal', label: '人声' },
  { value: 'fx', label: '纹理' },
];

export interface StacksBrowseDrawerProps {
  open: boolean;
  onClose: () => void;
  bpm: number;
  targetKey: string;
  channels: OnlineChannelId[] | 'auto';
  stackLayers: StackLayer[];
  enginePlaying: boolean;
  syncedPreviewId: string | null;
  swapTargetLayer: StackLayer | null;
  onCancelSwapTarget: () => void;
  onOpenLocalImport: () => void;
  onSeedFromSample: (sample: OnlineSampleItem) => void;
}

export const StacksBrowseDrawer: React.FC<StacksBrowseDrawerProps> = ({
  open,
  onClose,
  bpm,
  targetKey,
  channels,
  stackLayers,
  enginePlaying,
  syncedPreviewId,
  swapTargetLayer,
  onCancelSwapTarget,
  onOpenLocalImport,
  onSeedFromSample,
}) => {
  const [tab, setTab] = useState<'online' | 'favorites'>('online');
  const [query, setQuery] = useState('');
  const [role, setRole] = useState<GroupRole | 'all'>('all');
  const [type, setType] = useState<'loop' | 'oneshot' | 'all'>('loop');
  const [matchStack, setMatchStack] = useState(true);
  const [results, setResults] = useState<OnlineSampleItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [previewBusyId, setPreviewBusyId] = useState<string | null>(null);

  const favorites = useOnlineLibraryStore(st => st.favorites);
  const toggleFavorite = useOnlineLibraryStore(st => st.toggleFavorite);
  const currentOnlineKey = usePlayerStore(st => st.currentOnlineKey);
  const playerIsPlaying = usePlayerStore(st => st.isPlaying);

  const favoriteKeySet = useMemo(() => new Set(favorites.map(f => f.key)), [favorites]);
  const inStackKeySet = useMemo(
    () => new Set(stackLayers.map(l => onlineSampleKey(l.sample.source, l.sample.id))),
    [stackLayers],
  );

  // When entering swap-target mode, align the role filter automatically
  useEffect(() => {
    if (swapTargetLayer) {
      setRole(swapTargetLayer.role);
      setTab('online');
    }
  }, [swapTargetLayer]);

  const runSearch = useCallback(async (overrideRole?: GroupRole | 'all', overrideQuery?: string, overrideType?: 'loop' | 'oneshot' | 'all', overrideMatch?: boolean) => {
    setLoading(true);
    try {
      const items = await searchStackDrawerSamples({
        query: overrideQuery ?? query,
        role: overrideRole ?? role,
        type: overrideType ?? type,
        bpm,
        targetKey,
        matchStack: overrideMatch ?? matchStack,
        channels,
      });
      setResults(items);
    } catch (err) {
      feedback.toast.error((err as Error)?.message || '检索在线采样失败');
    } finally {
      setLoading(false);
    }
  }, [query, role, type, bpm, targetKey, matchStack, channels]);

  // Initial load on open or when role/type/matchStack changes
  useEffect(() => {
    if (!open || tab !== 'online') return;
    void runSearch();
  }, [open, tab, role, type, matchStack]);

  const handleAudition = useCallback(async (sample: OnlineSampleItem) => {
    if (previewBusyId === sample.id) return;
    setPreviewBusyId(sample.id);
    try {
      if (stackLayers.length > 0) {
        if (!enginePlaying) {
          stacksEngine.play();
        }
        if (syncedPreviewId === sample.id) {
          stacksEngine.stopSyncedPreview();
          return;
        }
        const ok = await stacksEngine.playSyncedPreview(sample);
        if (ok) return;
      }
      await previewOnlineSampleStandard(sample);
    } catch (err) {
      feedback.toast.warning(`${(err as Error)?.message || '同步试听失败'}，改用普通试听`);
      try { await previewOnlineSampleStandard(sample); } catch { /* noop */ }
    } finally {
      setPreviewBusyId(null);
    }
  }, [previewBusyId, stackLayers.length, enginePlaying, syncedPreviewId]);

  const handleAddOrSwap = useCallback((sample: OnlineSampleItem) => {
    if (swapTargetLayer) {
      useStacksStore.getState().swapLayerSample(swapTargetLayer.uid, sample);
      stacksEngine.stopSyncedPreview();
      feedback.toast.success(`已替换「${swapTargetLayer.sample.name.slice(0, 18)}」`);
      return;
    }
    if (stackLayers.length === 0) {
      onSeedFromSample(sample);
      return;
    }
    const res = addOnlineSampleToStacks(sample, role === 'all' ? undefined : role);
    if (res.ok) {
      feedback.toast.success(`已叠入：${sample.name.replace(/\.[a-z0-9]+$/i, '')}`);
    }
  }, [swapTargetLayer, stackLayers.length, onSeedFromSample, role]);

  const displayList = useMemo(() => {
    if (tab === 'favorites') {
      const q = query.trim().toLowerCase();
      return favorites
        .map(f => f.sample)
        .filter(item => !q || item.name.toLowerCase().includes(q) || (item.tags || []).some(t => t.toLowerCase().includes(q)));
    }
    return results;
  }, [tab, favorites, results, query]);

  if (!open) return null;

  const isStackFull = stackLayers.length >= MAX_STACK_LAYERS;

  return (
    <aside className={s.drawer} data-testid="stacks-browse-drawer" aria-label="实时挑层抽屉" data-ui={u(s.drawer)}>
      <div className={s.header} data-ui={u(s.header)}>
        <div className={s.titleWrap} data-ui={u(s.titleWrap)}>
          <div className={s.title} data-ui={u(s.title)}>
            {swapTargetLayer ? `替换层：${swapTargetLayer.sample.name.replace(/\.[a-z0-9]+$/i, '')}` : 'Splice 实时挑层'}
          </div>
          <div className={s.subtitle} data-ui={u(s.subtitle)}>
            <span>{Math.round(bpm)} BPM · {targetKey}</span>
            {swapTargetLayer && (
              <button type="button" className={s.cancelSwapBtn} onClick={onCancelSwapTarget} data-ui={u(s.cancelSwapBtn)}>
                取消替换
              </button>
            )}
          </div>
        </div>
        <div className={s.headerActions} data-ui={u(s.headerActions)}>
          <button type="button" className="ui-icon-btn" onClick={onClose} aria-label="关闭挑层抽屉" data-ui="iconBtn">
            <LineIcon name="xmark" size={14} />
          </button>
        </div>
      </div>

      <div className={`ui-tabs ${s.tabs}`} role="tablist" data-ui={u(s.tabs)}>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'online'}
          className={`ui-tabs__item ${s.tabBtn} ${tab === 'online' ? `ui-tabs__item--active ${s.tabBtnActive}` : ''}`}
          onClick={() => setTab('online')}
          data-ui={u(s.tabBtn, tab === 'online' && s.tabBtnActive)}
        >
          在线挑层
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'favorites'}
          className={`ui-tabs__item ${s.tabBtn} ${tab === 'favorites' ? `ui-tabs__item--active ${s.tabBtnActive}` : ''}`}
          onClick={() => setTab('favorites')}
          data-ui={u(s.tabBtn, tab === 'favorites' && s.tabBtnActive)}
        >
          收藏夹 ({favorites.length})
        </button>
      </div>

      <div className={s.controls} data-ui={u(s.controls)}>
        <div className={s.searchRow} data-ui={u(s.searchRow)}>
          <Input
            size="small"
            className="ui-search-field"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onPressEnter={() => { if (tab === 'online') void runSearch(); }}
            placeholder={tab === 'favorites' ? '筛选收藏采样…' : '搜 Splice / 在线采样…'}
            prefix={<LineIcon name="search" size={13} />}
            allowClear
          />
          {tab === 'online' && (
            <Button size="small" type="primary" loading={loading} onClick={() => void runSearch()}>
              搜索
            </Button>
          )}
        </div>

        {tab === 'online' && (
          <>
            <div className={s.filterRow} data-ui={u(s.filterRow)}>
              <div className={s.typeGroup} data-ui={u(s.typeGroup)}>
                {([
                  ['loop', 'Loop'],
                  ['oneshot', 'One-shot'],
                  ['all', '全部'],
                ] as const).map(([v, label]) => (
                  <button
                    key={v}
                    type="button"
                    className={`${s.typeChip} ${type === v ? s.typeChipActive : ''}`}
                    onClick={() => setType(v)}
                    data-ui={u(s.typeChip, type === v && s.typeChipActive)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <label className={s.matchToggle} data-ui={u(s.matchToggle)}>
                <span>贴合速度/调</span>
                <Switch size="small" checked={matchStack} onChange={setMatchStack} />
              </label>
            </div>

            <div className={s.roleRow} data-ui={u(s.roleRow)}>
              {ROLE_OPTIONS.map(opt => (
                <button
                  key={opt.value}
                  type="button"
                  className={`${s.roleChip} ${role === opt.value ? s.roleChipActive : ''}`}
                  onClick={() => setRole(opt.value)}
                  data-ui={u(s.roleChip, role === opt.value && s.roleChipActive)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      <div className={s.list} data-ui={u(s.list)}>
        {loading && tab === 'online' && displayList.length === 0 ? (
          <div className={s.emptyWrap} data-ui={u(s.emptyWrap)}>
            <LineIcon name="refresh" size={16} className={s.spinIcon} />
            <span>正在匹配兼容采样…</span>
          </div>
        ) : displayList.length === 0 ? (
          <div className={s.emptyWrap} data-ui={u(s.emptyWrap)}>
            <span>{tab === 'favorites' ? '收藏夹暂无采样，在在线采样页点击红心即可同步到这里' : '暂无匹配结果，试试关闭「贴合速度/调」或换个关键词'}</span>
          </div>
        ) : (
          displayList.map(sample => {
            const key = onlineSampleKey(sample.source, sample.id);
            const isInStack = inStackKeySet.has(key);
            const isFav = favoriteKeySet.has(key);
            const isPlaying = syncedPreviewId === sample.id || (currentOnlineKey === sample.id && playerIsPlaying);
            const sBpm = parseSampleBpm(sample);
            const sKey = parseSampleKey(sample);
            const metaParts = [
              sourceBadgeLabel(sample.source),
              sBpm ? `${sBpm} BPM` : '',
              sKey || '',
              sample.duration > 0 ? `${sample.duration.toFixed(1)}s` : '',
            ].filter(Boolean);

            return (
              <div key={key} className={`${s.item} ${isPlaying ? s.itemPlaying : ''}`} data-ui={u(s.item, isPlaying && s.itemPlaying)}>
                <button
                  type="button"
                  className={`${s.playBtn} ui-icon-btn`}
                  onClick={() => void handleAudition(sample)}
                  aria-label={isPlaying ? '停止试听' : '同步试听'}
                  title={stackLayers.length > 0 ? '随当前 Stack 实时对齐试听' : '试听采样'}
                  data-ui={u(s.playBtn)}
                >
                  {previewBusyId === sample.id
                    ? <LineIcon name="refresh" size={13} className={s.spinIcon} />
                    : isPlaying
                      ? <LineIcon name="pause" size={13} />
                      : <LineIcon name="play" size={13} />}
                </button>

                <div className={s.itemInfo} data-ui={u(s.itemInfo)}>
                  <div className={s.itemName} title={sample.name} data-ui={u(s.itemName)}>
                    {sample.name.replace(/\.[a-z0-9]+$/i, '').replace(/_/g, ' ')}
                  </div>
                  <div className={s.itemMeta} data-ui={u(s.itemMeta)}>{metaParts.join(' · ')}</div>
                </div>

                <div className={s.itemActions} data-ui={u(s.itemActions)}>
                  <Tooltip title={isFav ? '取消收藏' : '加入收藏夹'}>
                    <button
                      type="button"
                      className={`${s.favBtn} ui-icon-btn ${isFav ? s.favBtnActive : ''}`}
                      onClick={() => toggleFavorite(sample)}
                      aria-label={isFav ? '取消收藏' : '收藏'}
                      data-ui={u(s.favBtn, isFav && s.favBtnActive)}
                    >
                      {isFav ? <LineIcon name="heartFilled" size={13} /> : <LineIcon name="heart" size={13} />}
                    </button>
                  </Tooltip>

                  <Button
                    size="small"
                    type={swapTargetLayer || (!isInStack && !isStackFull) ? 'primary' : 'default'}
                    disabled={!swapTargetLayer && (isInStack || (isStackFull && stackLayers.length > 0))}
                    onClick={() => handleAddOrSwap(sample)}
                  >
                    {swapTargetLayer ? '替换' : stackLayers.length === 0 ? '开局' : isInStack ? '已在栈' : '+ 叠入'}
                  </Button>
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className={s.footer} data-ui={u(s.footer)}>
        <Button size="small" block onClick={onOpenLocalImport}>
          <LineIcon name="folderPlus" size={13} /> 本地音频 / 麦克风录音叠层
        </Button>
      </div>
    </aside>
  );
};

export default StacksBrowseDrawer;
