/**
 * OnlinePickerPanel — SamplePickerModal 的「在线采样」标签页。
 *
 * 支持直接在步进音序器 / 鼓垫内搜索 Splice（实验性开关 + 协议双门禁）或免登录 LotsOfSounds 等渠道，
 * 预览走共享解码缓存即时播放；选用时先把音频持久化到本地应用音频目录（不依赖 20 分钟过期的内存预览缓存），
 * 再交由父组件完成轨道 / 打击垫绑定。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FixedSizeList as List } from 'react-window';
import AutoSizer from 'react-virtualized-auto-sizer';
import { CaretRightOutlined, PauseOutlined } from '@ant-design/icons';
import s from './SamplePickerModal.module.css';
import { uiClassTokens } from '../../utils/uiClassTokens';
import { ipcClient } from '../../services/ipcClient';
import { getOnlineChannelAvailability, type OnlineChannelAvailability } from '../../services/stacks/onlineStacksSource';
import type { OnlineSampleItem } from '../../services/stacks/stackTypes';
import { getSampleSearchHints } from '../../utils/sampleFilter';

interface OnlinePickerPanelProps {
  query: string;
  targetLabel: string;
  trackType?: 'drum' | 'loop';
  selectedOnlineKey: string | null;
  previewingKey: string | null;
  onSelectOnlineKey: (key: string | null, item?: OnlineSampleItem) => void;
  onPreviewOnline: (item: OnlineSampleItem) => void;
  onAssignOnline: (item: OnlineSampleItem) => void;
  onOpenSettings: () => void;
}

type OnlineChannelChoice = 'splice' | 'lotsofsounds';

export const OnlinePickerPanel: React.FC<OnlinePickerPanelProps> = ({
  query,
  targetLabel,
  trackType,
  selectedOnlineKey,
  previewingKey,
  onSelectOnlineKey,
  onPreviewOnline,
  onAssignOnline,
  onOpenSettings,
}) => {
  const { t } = useTranslation();
  const [channel, setChannel] = useState<OnlineChannelChoice>('lotsofsounds');
  const [channelInit, setChannelInit] = useState(false);
  const [avail, setAvail] = useState<OnlineChannelAvailability | null>(null);
  const [items, setItems] = useState<OnlineSampleItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const pageRef = useRef(1);
  const reqSeqRef = useRef(0);
  const loadingMoreRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void getOnlineChannelAvailability().then((a) => {
      if (cancelled) return;
      setAvail(a);
      setChannel(a.spliceAccepted ? 'splice' : 'lotsofsounds');
      setChannelInit(true);
    });
    return () => { cancelled = true; };
  }, []);

  const spliceBlocked = channel === 'splice' && avail !== null && !avail.spliceAccepted;
  const defaultQuery = useRef('');
  defaultQuery.current = (() => {
    const hints = getSampleSearchHints(targetLabel, trackType);
    return hints.keywords[0] || targetLabel || 'drum';
  })();

  const effectiveQuery = query.trim() || defaultQuery.current;

  const runSearch = useCallback(async (page: number, append: boolean) => {
    if (spliceBlocked || !channelInit) return;
    const mySeq = append ? reqSeqRef.current : ++reqSeqRef.current;
    if (append) {
      if (loadingMoreRef.current) return;
      loadingMoreRef.current = true;
    } else {
      setLoading(true);
      setErrorMsg('');
    }
    try {
      const res = await ipcClient.onlineSearch({
        source: channel,
        query: effectiveQuery,
        page,
        pageSize: 24,
        ...(channel === 'splice' ? { type: trackType === 'loop' ? 'loop' : 'oneshot' } : {}),
      });
      if (mySeq !== reqSeqRef.current) return;
      const list = (res?.samples || []) as OnlineSampleItem[];
      setItems(prev => (append ? [...prev, ...list.filter(it => !prev.some(p => p.id === it.id && p.source === it.source))] : list));
      setTotal(Number(res?.total ?? list.length));
      pageRef.current = page;
    } catch (err) {
      if (mySeq !== reqSeqRef.current) return;
      setErrorMsg((err as Error)?.message || t('onlinePicker.searchFailed'));
      if (!append) setItems([]);
    } finally {
      if (append) {
        loadingMoreRef.current = false;
      } else {
        setLoading(false);
      }
    }
  }, [channel, channelInit, spliceBlocked, effectiveQuery, trackType]);

  useEffect(() => {
    if (!channelInit || spliceBlocked) return;
    void runSearch(1, false);
  }, [runSearch, channelInit, spliceBlocked]);

  const onlineKeyOf = (it: OnlineSampleItem) => `${it.source}:${it.id}`;

  const rowRenderer = ({ index, style }: { index: number; style: React.CSSProperties }) => {
    const item = items[index];
    if (!item) return null;
    const key = onlineKeyOf(item);
    const isSelected = selectedOnlineKey === key;
    const isPlaying = previewingKey === key;
    return (
      <div
        role="option"
        aria-selected={isSelected}
        tabIndex={0}
        style={{ ...style, marginLeft: 6, marginRight: 6, width: 'calc(100% - 12px)' }}
        className={`${s.row} ${isSelected ? s.rowSelected : ''}`}
        onClick={() => {
          onSelectOnlineKey(key, item);
          onPreviewOnline(item);
        }}
        onDoubleClick={() => onAssignOnline(item)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && e.target === e.currentTarget) {
            e.preventDefault();
            e.stopPropagation();
            onAssignOnline(item);
          }
        }}
        title={t('onlinePicker.itemTitle', { name: item.name })}
        data-online-row={item.id}
        data-ui={uiClassTokens([s], `${s.row} ${isSelected ? s.rowSelected : ''}`)}
      >
        <button
          type="button"
          tabIndex={-1}
          className={`${s.playBtn} ${isPlaying ? s.playBtnPlaying : ''}`}
          onClick={(e) => { e.stopPropagation(); onSelectOnlineKey(key, item); onPreviewOnline(item); }}
          aria-label={t('onlinePicker.previewAria')}
          data-ui={uiClassTokens([s], `${s.playBtn} ${isPlaying ? s.playBtnPlaying : ''}`)}
        >
          {isPlaying ? <PauseOutlined /> : <CaretRightOutlined />}
        </button>
        <span className={s.info} data-ui={uiClassTokens([s], s.info)}>
          <span className={s.fileName} data-ui={uiClassTokens([s], s.fileName)}>{item.name}</span>
          <span className={s.meta} data-ui={uiClassTokens([s], s.meta)}>
            {[item.source === 'splice' ? 'Splice' : item.source, item.duration > 0 ? `${item.duration.toFixed(2)}s` : '', item.extras?.bpm ? `${item.extras.bpm} BPM` : '', item.extras?.key || ''].filter(Boolean).join(' · ')}
          </span>
        </span>
        <button
          type="button"
          className={s.assignBtn}
          onClick={(e) => { e.stopPropagation(); onSelectOnlineKey(key, item); onAssignOnline(item); }}
          data-ui={uiClassTokens([s], s.assignBtn)}
        >
          {t('onlinePicker.useBtn')}
        </button>
      </div>
    );
  };

  if (!channelInit) {
    return <div className={s.body}><div className={s.loading}>{t('onlinePicker.checkingChannels')}</div></div>;
  }

  return (
    <>
      <div className={`${s.hintLine} ${s.channelRow}`} data-ui={uiClassTokens([s], `${s.hintLine} ${s.channelRow}`)}>
        <span>{t('onlinePicker.sourceChannel')}</span>
        <button
          type="button"
          className={`${s.tab} ${channel === 'splice' ? s.tabActive : ''}`}
          onClick={() => setChannel('splice')}
          data-online-channel="splice"
          data-ui={uiClassTokens([s], `${s.tab} ${channel === 'splice' ? s.tabActive : ''}`)}
        >
          Splice {avail?.spliceAccepted ? '' : t('onlinePicker.spliceExperimentalOff')}
        </button>
        <button
          type="button"
          className={`${s.tab} ${channel === 'lotsofsounds' ? s.tabActive : ''}`}
          onClick={() => setChannel('lotsofsounds')}
          data-online-channel="lotsofsounds"
          data-ui={uiClassTokens([s], `${s.tab} ${channel === 'lotsofsounds' ? s.tabActive : ''}`)}
        >
          {t('onlinePicker.channelLotsOfSounds')}
        </button>
        <span className={s.channelCount} data-ui={uiClassTokens([s], s.channelCount)}>{total > 0 && !spliceBlocked ? t('onlinePicker.resultCount', { count: total.toLocaleString() }) : ''}</span>
      </div>

      {spliceBlocked ? (
        <div className={s.body}>
          <div className={`${s.empty} ${s.emptyCard}`} data-ui={uiClassTokens([s], `${s.empty} ${s.emptyCard}`)}>
            <div className={s.emptyTitle} data-ui={uiClassTokens([s], s.emptyTitle)}>{t('onlinePicker.spliceLockTitle')}</div>
            <div className={s.emptyDesc} data-ui={uiClassTokens([s], s.emptyDesc)}>
              {t('onlinePicker.spliceLockDesc')}
            </div>
            <div className={s.emptyActions} data-ui={uiClassTokens([s], s.emptyActions)}>
              <button type="button" className={`${s.btn} ${s.btnPrimary}`} onClick={() => setChannel('lotsofsounds')} data-ui={uiClassTokens([s], `${s.btn} ${s.btnPrimary}`)}>
                {t('onlinePicker.useFreeChannel')}
              </button>
              <button type="button" className={s.btn} onClick={onOpenSettings} data-ui={uiClassTokens([s], s.btn)}>
                {t('onlinePicker.openSpliceSettings')}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className={s.body}>
          {loading ? (
            <div className={s.loading}>{t('onlinePicker.searchingOnline')}</div>
          ) : errorMsg ? (
            <div className={s.empty}>
              <span>{t('onlinePicker.searchError', { message: errorMsg.slice(0, 100) })}</span>
              <button type="button" className={s.btn} onClick={() => void runSearch(1, false)}>{t('onlinePicker.retry')}</button>
            </div>
          ) : items.length === 0 ? (
            <div className={s.empty}>{t('onlinePicker.emptyOnline')}</div>
          ) : (
            <AutoSizer disableWidth>
              {({ height }) => (
                <List
                  height={height}
                  itemCount={items.length}
                  itemSize={52}
                  width="100%"
                  overscanCount={6}
                  onItemsRendered={({ visibleStopIndex }) => {
                    if (!loadingMoreRef.current && visibleStopIndex >= items.length - 8 && items.length < total) {
                      void runSearch(pageRef.current + 1, true);
                    }
                  }}
                >
                  {rowRenderer}
                </List>
              )}
            </AutoSizer>
          )}
        </div>
      )}
    </>
  );
};

export default OnlinePickerPanel;
