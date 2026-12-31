/**
 * Dockable right-side Splice / Online / Favorites live layer picker for StacksPage.
 * Never closes after adding or swapping so users can audition and layer rapidly.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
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

/** 角色筛选项：all 用本抽屉键，其余复用 StackRow 的层角色标签，保证同一工作区用词一致 */
const ROLE_OPTIONS: Array<{ value: GroupRole | 'all'; labelKey: string }> = [
  { value: 'all', labelKey: 'stacksDrawer.roleAll' },
  { value: 'perc', labelKey: 'stackRow.rolePerc' },
  { value: 'kick', labelKey: 'stackRow.roleKick' },
  { value: 'snare', labelKey: 'stackRow.roleSnare' },
  { value: 'hat', labelKey: 'stackRow.roleHat' },
  { value: 'bass', labelKey: 'stackRow.roleBass' },
  { value: 'melody', labelKey: 'stackRow.roleMelody' },
  { value: 'pad', labelKey: 'stackRow.rolePad' },
  { value: 'vocal', labelKey: 'stackRow.roleVocal' },
  { value: 'fx', labelKey: 'stackRow.roleFx' },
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
  const { t } = useTranslation();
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
      feedback.toast.error((err as Error)?.message || t('stacksDrawer.searchFailed'));
    } finally {
      setLoading(false);
    }
  }, [query, role, type, bpm, targetKey, matchStack, channels, t]);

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
      const message = (err as Error)?.message || t('stacksDrawer.syncPreviewFailed');
      feedback.toast.warning(t('stacksDrawer.fallbackPreviewToast', { message }));
      try { await previewOnlineSampleStandard(sample); } catch { /* noop */ }
    } finally {
      setPreviewBusyId(null);
    }
  }, [previewBusyId, stackLayers.length, enginePlaying, syncedPreviewId, t]);

  const handleAddOrSwap = useCallback((sample: OnlineSampleItem) => {
    if (swapTargetLayer) {
      useStacksStore.getState().swapLayerSample(swapTargetLayer.uid, sample);
      stacksEngine.stopSyncedPreview();
      feedback.toast.success(t('stacksDrawer.replacedToast', { name: swapTargetLayer.sample.name.slice(0, 18) }));
      return;
    }
    if (stackLayers.length === 0) {
      onSeedFromSample(sample);
      return;
    }
    const res = addOnlineSampleToStacks(sample, role === 'all' ? undefined : role);
    if (res.ok) {
      feedback.toast.success(t('stacksDrawer.addedToast', { name: sample.name.replace(/\.[a-z0-9]+$/i, '') }));
    }
  }, [swapTargetLayer, stackLayers.length, onSeedFromSample, role, t]);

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
    <aside className={s.drawer} data-testid="stacks-browse-drawer" aria-label={t('stacksDrawer.drawerAria')} data-ui={u(s.drawer)}>
      <div className={s.header} data-ui={u(s.header)}>
        <div className={s.titleWrap} data-ui={u(s.titleWrap)}>
          <div className={s.title} data-ui={u(s.title)}>
            {swapTargetLayer
              ? t('stacksDrawer.swapTitle', { name: swapTargetLayer.sample.name.replace(/\.[a-z0-9]+$/i, '') })
              : t('stacksDrawer.title')}
          </div>
          <div className={s.subtitle} data-ui={u(s.subtitle)}>
            <span>{Math.round(bpm)} BPM · {targetKey}</span>
            {swapTargetLayer && (
              <button type="button" className={s.cancelSwapBtn} onClick={onCancelSwapTarget} data-ui={u(s.cancelSwapBtn)}>
                {t('stacksDrawer.cancelSwap')}
              </button>
            )}
          </div>
        </div>
        <div className={s.headerActions} data-ui={u(s.headerActions)}>
          <button type="button" className="ui-icon-btn" onClick={onClose} aria-label={t('stacksDrawer.closeAria')} data-ui="iconBtn">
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
          {t('stacksDrawer.tabOnline')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'favorites'}
          className={`ui-tabs__item ${s.tabBtn} ${tab === 'favorites' ? `ui-tabs__item--active ${s.tabBtnActive}` : ''}`}
          onClick={() => setTab('favorites')}
          data-ui={u(s.tabBtn, tab === 'favorites' && s.tabBtnActive)}
        >
          {t('stacksDrawer.tabFavorites', { count: favorites.length })}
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
            placeholder={tab === 'favorites' ? t('stacksDrawer.searchFavoritesPlaceholder') : t('stacksDrawer.searchPlaceholder')}
            prefix={<LineIcon name="search" size={13} />}
            allowClear
          />
          {tab === 'online' && (
            <Button size="small" type="primary" loading={loading} onClick={() => void runSearch()}>
              {t('stacksDrawer.search')}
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
                  ['all', t('stacksDrawer.roleAll')],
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
                <span>{t('stacksDrawer.matchStack')}</span>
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
                  {t(opt.labelKey)}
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
            <span>{t('stacksDrawer.matching')}</span>
          </div>
        ) : displayList.length === 0 ? (
          <div className={s.emptyWrap} data-ui={u(s.emptyWrap)}>
            <span>{tab === 'favorites' ? t('stacksDrawer.emptyFavorites') : t('stacksDrawer.emptyResults')}</span>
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
                  aria-label={isPlaying ? t('stacksDrawer.stopAudition') : t('stacksDrawer.syncedAudition')}
                  title={stackLayers.length > 0 ? t('stacksDrawer.auditionSyncedTip') : t('stacksDrawer.auditionTip')}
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
                  <Tooltip title={isFav ? t('stackRow.favRemoveTip') : t('stacksDrawer.favAddTip')}>
                    <button
                      type="button"
                      className={`${s.favBtn} ui-icon-btn ${isFav ? s.favBtnActive : ''}`}
                      onClick={() => toggleFavorite(sample)}
                      aria-label={isFav ? t('stackRow.favRemoveTip') : t('stackRow.favAria')}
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
                    {swapTargetLayer
                      ? t('stacksDrawer.actionSwap')
                      : stackLayers.length === 0
                        ? t('stacksDrawer.actionSeed')
                        : isInStack
                          ? t('stacksDrawer.actionInStack')
                          : t('stacksDrawer.actionAdd')}
                  </Button>
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className={s.footer} data-ui={u(s.footer)}>
        <Button size="small" block onClick={onOpenLocalImport}>
          <LineIcon name="folderPlus" size={13} /> {t('stacksDrawer.localImport')}
        </Button>
      </div>
    </aside>
  );
};

export default StacksBrowseDrawer;
