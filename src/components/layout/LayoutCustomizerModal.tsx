import { Checkbox } from 'antd';
import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useEffect, useRef, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { tr } from '../../i18n/uiLang';
import { CloseOutlined, UndoOutlined, CheckOutlined, DragOutlined } from '@ant-design/icons';
import { useSettingsStore, DEFAULT_LAYOUT_PREFS, type LayoutPrefs } from '../../stores/settingsStore';
import { useModalPresence } from '../../hooks/useModalPresence';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import s from '../../styles/components/layout-customizer.module.css';
import sInline from './LayoutCustomizerModal.module.css';

interface LayoutCustomizerModalProps {
  open: boolean;
  onClose: () => void;
}

type DragTarget = 'sidebarWidth' | 'detailPanelWidth' | 'playerBarHeight' | 'listRowHeight';

interface DragState {
  target: DragTarget;
  startX: number;
  startY: number;
  startValue: number;
  scale: number;
  min: number;
  max: number;
}

const PRESETS: Array<{ key: string; labelKey: string; defaultLabel: string; prefs: LayoutPrefs }> = [
  { key: 'default', labelKey: 'layoutCustomizer.presetDefault', defaultLabel: tr('标准默认', 'Standard'), prefs: DEFAULT_LAYOUT_PREFS },
  { key: 'compact', labelKey: 'layoutCustomizer.presetCompact', defaultLabel: tr('紧凑高效', 'Compact'), prefs: { uiScale: 0.95, sidebarWidth: 208, detailPanelWidth: 280, listRowHeight: 42, playerBarHeight: 60, uiRadius: 6 } },
  { key: 'comfort', labelKey: 'layoutCustomizer.presetComfort', defaultLabel: tr('舒适宽屏', 'Comfort'), prefs: { uiScale: 1.05, sidebarWidth: 280, detailPanelWidth: 380, listRowHeight: 60, playerBarHeight: 80, uiRadius: 14 } },
  { key: 'large', labelKey: 'layoutCustomizer.presetLarge', defaultLabel: tr('大屏高可读', 'Large'), prefs: { uiScale: 1.15, sidebarWidth: 300, detailPanelWidth: 420, listRowHeight: 68, playerBarHeight: 86, uiRadius: 12 } },
];

const WAVE_HEIGHTS = [35, 62, 88, 50, 72, 95, 44, 68, 82, 38, 56, 74, 48, 66, 90, 40, 60, 78, 52, 70, 86, 45, 64, 58];
const REF_W = 1280;
const REF_H = 800;

const DragHandleIcon: React.FC<{ vertical?: boolean }> = ({ vertical }) => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" style={vertical ? { transform: 'rotate(90deg)' } : undefined}>
    <path d="M8 6v12M12 6v12M16 6v12" />
  </svg>
);

const LayoutCustomizerModal: React.FC<LayoutCustomizerModalProps> = ({ open, onClose }) => {
  const { t } = useTranslation();
  const uiScale = useSettingsStore(s => s.uiScale);
  const sidebarWidth = useSettingsStore(s => s.sidebarWidth);
  const detailPanelWidth = useSettingsStore(s => s.detailPanelWidth);
  const listRowHeight = useSettingsStore(s => s.listRowHeight);
  const playerBarHeight = useSettingsStore(s => s.playerBarHeight);
  const uiRadius = useSettingsStore(s => s.uiRadius);
  const setLayoutPrefs = useSettingsStore(s => s.setLayoutPrefs);
  const resetLayoutPrefs = useSettingsStore(s => s.resetLayoutPrefs);

  const [showDetailInPreview, setShowDetailInPreview] = useState(true);
  const [activeDrag, setActiveDrag] = useState<DragTarget | null>(null);
  const snapshotRef = useRef<LayoutPrefs>(DEFAULT_LAYOUT_PREFS);
  const dragRef = useRef<DragState | null>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const previewOuterRef = useRef<HTMLDivElement>(null);
  const [previewWidth, setPreviewWidth] = useState(560);

  // Snapshot current settings on open so Cancel restores cleanly
  useEffect(() => {
    if (open) {
      const st = useSettingsStore.getState();
      snapshotRef.current = {
        uiScale: st.uiScale,
        sidebarWidth: st.sidebarWidth,
        detailPanelWidth: st.detailPanelWidth,
        listRowHeight: st.listRowHeight,
        playerBarHeight: st.playerBarHeight,
        uiRadius: st.uiRadius,
      };
      setActiveDrag(null);
      dragRef.current = null;
    }
  }, [open]);

  // Measure preview container width for true-to-scale geometry
  useEffect(() => {
    if (!open || !previewOuterRef.current) return;
    const el = previewOuterRef.current;
    const update = () => setPreviewWidth(Math.max(320, el.clientWidth - 2));
    update();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(update);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [open]);

  // 全应用统一模态框进出场动效（CSS 驱动，无 3D 翻转差异）
  const { mounted, leaving } = useModalPresence(open);
  useFocusTrap({ active: mounted, containerRef: cardRef });

  const handleCancel = useCallback(() => {
    dragRef.current = null;
    setActiveDrag(null);
    setLayoutPrefs(snapshotRef.current);
    onClose();
  }, [setLayoutPrefs, onClose]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !dragRef.current && !leaving) {
        e.preventDefault();
        handleCancel();
      }
    };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [open, handleCancel]);

  // Global pointer tracking for smooth, lag-free preview dragging
  useEffect(() => {
    if (!open) return;
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const delta = (d.target === 'playerBarHeight' || d.target === 'listRowHeight')
        ? (d.target === 'playerBarHeight' ? -(e.clientY - d.startY) : (e.clientY - d.startY)) / d.scale
        : (d.target === 'sidebarWidth' ? (e.clientX - d.startX) : -(e.clientX - d.startX)) / d.scale;
      const next = Math.min(d.max, Math.max(d.min, Math.round(d.startValue + delta)));
      setLayoutPrefs({ [d.target]: next });
    };
    const onUp = () => {
      if (dragRef.current) {
        dragRef.current = null;
        setActiveDrag(null);
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [open, setLayoutPrefs]);

  if (!mounted) return null;

  const startDrag = (e: React.PointerEvent, target: DragTarget, value: number, min: number, max: number) => {
    e.preventDefault();
    e.stopPropagation();
    dragRef.current = { target, startX: e.clientX, startY: e.clientY, startValue: value, scale: previewWidth / REF_W, min, max };
    setActiveDrag(target);
  };

  const scale = previewWidth / REF_W;
  const previewHeight = Math.round(REF_H * scale);
  const sidePx = sidebarWidth * scale;
  const detailPx = detailPanelWidth * scale;
  const rowPx = listRowHeight * scale;
  const playerPx = playerBarHeight * scale;

  const sliders: Array<{ key: keyof LayoutPrefs; label: string; min: number; max: number; step: number; unit: string; value: number; display: string }> = [
    { key: 'uiScale', label: t('layoutCustomizer.uiScale', '界面缩放比例'), min: 0.8, max: 1.25, step: 0.05, unit: '%', value: uiScale, display: `${Math.round(uiScale * 100)}%` },
    { key: 'sidebarWidth', label: t('layoutCustomizer.sidebarWidth', '侧边栏宽度'), min: 180, max: 360, step: 4, unit: 'px', value: sidebarWidth, display: `${sidebarWidth}px` },
    { key: 'detailPanelWidth', label: t('layoutCustomizer.detailPanelWidth', '详情面板宽度'), min: 240, max: 560, step: 4, unit: 'px', value: detailPanelWidth, display: `${detailPanelWidth}px` },
    { key: 'listRowHeight', label: t('layoutCustomizer.listRowHeight', '列表行高 / 密度'), min: 40, max: 76, step: 2, unit: 'px', value: listRowHeight, display: `${listRowHeight}px` },
    { key: 'playerBarHeight', label: t('layoutCustomizer.playerBarHeight', '播放栏高度'), min: 56, max: 96, step: 2, unit: 'px', value: playerBarHeight, display: `${playerBarHeight}px` },
    { key: 'uiRadius', label: t('layoutCustomizer.uiRadius', '界面圆角大小'), min: 2, max: 20, step: 1, unit: 'px', value: uiRadius, display: `${uiRadius}px` },
  ];

  return createPortal(
    <div
      ref={backdropRef}
      className={`${s.backdrop} sh-modal-backdrop`}
      data-modal-state={leaving ? 'leaving' : 'open'}
      onMouseDown={(e) => { if (!leaving && e.target === backdropRef.current && !dragRef.current) handleCancel(); }}
     data-ui={uiClassTokens([s, sInline], (`${s.backdrop} sh-modal-backdrop`))}>
      <div ref={cardRef} tabIndex={-1} className={`${s.card} sh-modal-card`} data-modal-state={leaving ? 'leaving' : 'open'} role="dialog" aria-modal="true" aria-label={t('layoutCustomizer.title', '页面比例与布局定制')} data-layout-customizer data-ui={uiClassTokens([s, sInline], (`${s.card} sh-modal-card`))}>
        <div className={s.header} data-ui={uiClassTokens([s, sInline], (s.header))}>
          <div className={s.headerLeft} data-ui={uiClassTokens([s, sInline], (s.headerLeft))}>
            <div className={s.headerIcon} aria-hidden="true" data-ui={uiClassTokens([s, sInline], (s.headerIcon))}>
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="3" />
                <path d="M9 3v18M9 14h12M14 14v7" />
              </svg>
            </div>
            <div>
              <h2 className={s.title} data-ui={uiClassTokens([s, sInline], (s.title))}>{t('layoutCustomizer.title', '页面比例与布局定制')}</h2>
              <p className={s.subtitle} data-ui={uiClassTokens([s, sInline], (s.subtitle))}>{t('layoutCustomizer.subtitle', '拖动预览中的分隔线或下方滑块，预览与真实页面同步调整')}</p>
            </div>
          </div>
          <button type="button" className={s.closeBtn} onClick={handleCancel} aria-label="close" data-ui={uiClassTokens([s, sInline], (s.closeBtn))}>
            <CloseOutlined />
          </button>
        </div>

        <div className={s.body} data-ui={uiClassTokens([s, sInline], (s.body))}>
          {/* Left controls */}
          <div className={s.controls} data-ui={uiClassTokens([s, sInline], (s.controls))}>
            <div className={s.sectionLabel} data-ui={uiClassTokens([s, sInline], (s.sectionLabel))}>{t('layoutCustomizer.presets', '快速预设')}</div>
            <div className={s.presetGrid} data-ui={uiClassTokens([s, sInline], (s.presetGrid))}>
              {PRESETS.map(p => (
                <button
                  key={p.key}
                  type="button"
                  className={s.presetBtn}
                  onClick={() => setLayoutPrefs(p.prefs)}
                  data-layout-preset={p.key}
                 data-ui={uiClassTokens([s, sInline], (s.presetBtn))}>
                  {t(p.labelKey, p.defaultLabel)}
                </button>
              ))}
            </div>

            <div className={`${s.sectionLabel} ${sInline.c1}`}  data-ui={uiClassTokens([s, sInline], (`${s.sectionLabel} ${sInline.c1}`))}>{t('layoutCustomizer.fineTune', '精细比例调节')}</div>
            <div className={s.sliderList} data-ui={uiClassTokens([s, sInline], (s.sliderList))}>
              {sliders.map(item => (
                <div className={s.sliderItem} key={item.key} data-ui={uiClassTokens([s, sInline], (s.sliderItem))}>
                  <div className={s.sliderLabelRow} data-ui={uiClassTokens([s, sInline], (s.sliderLabelRow))}>
                    <span>{item.label}</span>
                    <span className={s.sliderValue} data-ui={uiClassTokens([s, sInline], (s.sliderValue))}>{item.display}</span>
                  </div>
                  <input
                    type="range"
                    className={s.range}
                    min={item.min}
                    max={item.max}
                    step={item.step}
                    value={item.value}
                    data-layout-slider={item.key}
                    aria-label={item.label}
                    onChange={e => {
                      const num = Number(e.target.value);
                      setLayoutPrefs({ [item.key]: item.key === 'uiScale' ? Math.round(num * 100) / 100 : Math.round(num) });
                    }}
                   data-ui={uiClassTokens([s, sInline], (s.range))}/>
                </div>
              ))}
            </div>
          </div>

          {/* Right interactive preview canvas */}
          <div className={s.previewColumn} data-ui={uiClassTokens([s, sInline], (s.previewColumn))}>
            <div className={s.previewToolbar} data-ui={uiClassTokens([s, sInline], (s.previewToolbar))}>
              <span className={s.previewHint} data-ui={uiClassTokens([s, sInline], (s.previewHint))}>
                <DragOutlined className={sInline.c2} />
                {t('layoutCustomizer.dragHint', '可直接拖动预览中的彩色手柄')}
              </span>
              <div className={s.toggleLabel} data-ui={uiClassTokens([s, sInline], (s.toggleLabel))}>
                <Checkbox checked={showDetailInPreview} onChange={e => setShowDetailInPreview(e.target.checked)}>
                  {t('layoutCustomizer.showDetailInPreview', '显示详情面板')}
                </Checkbox>
              </div>
            </div>

            <div className={s.previewOuter} ref={previewOuterRef} data-ui={uiClassTokens([s, sInline], (s.previewOuter))}>
              <div
                className={s.previewFrame}
                style={{ width: previewWidth, height: previewHeight, borderRadius: Math.max(6, uiRadius * scale) }}
                data-preview-frame
               data-ui={uiClassTokens([s, sInline], (s.previewFrame))}>
                {/* Mini top toolbar */}
                <div className={s.miniTopbar} style={{ height: Math.max(18, 36 * scale) }} data-ui={uiClassTokens([s, sInline], (s.miniTopbar))}>
                  <div className={s.miniLogo}  data-ui={uiClassTokens([s, sInline], (s.miniLogo))}/>
                  <div className={`${s.miniBar} ${sInline.c3}`}   data-ui={uiClassTokens([s, sInline], (`${s.miniBar} ${sInline.c3}`))}/>
                  <div className={s.miniSpacer}  data-ui={uiClassTokens([s, sInline], (s.miniSpacer))}/>
                  <div className={s.miniDotBtn}  data-ui={uiClassTokens([s, sInline], (s.miniDotBtn))}/>
                  <div className={s.miniDotBtn}  data-ui={uiClassTokens([s, sInline], (s.miniDotBtn))}/>
                </div>

                {/* Main body */}
                <div className={s.miniBody} data-ui={uiClassTokens([s, sInline], (s.miniBody))}>
                  {/* Mini sidebar */}
                  <div className={s.miniSidebar} style={{ width: sidePx }} data-ui={uiClassTokens([s, sInline], (s.miniSidebar))}>
                    <div className={`${s.miniSideTitle} ${sInline.c4}`}  data-ui={uiClassTokens([s, sInline], (`${s.miniSideTitle} ${sInline.c4}`))}>LIBRARY</div>
                    {[48, 36, 44, 56, 40, 52].map((w, i) => (
                      <div key={i} className={`${s.miniNavItem} ${i === 0 ? s.miniNavActive : ''}`} style={{ height: Math.max(10, 26 * scale) }} data-ui={uiClassTokens([s, sInline], (`${s.miniNavItem} ${i === 0 ? s.miniNavActive : ''}`))}>
                        <span className={s.miniNavDot}  data-ui={uiClassTokens([s, sInline], (s.miniNavDot))}/>
                        <span className={s.miniNavBar} style={{ width: `${w}%` }}  data-ui={uiClassTokens([s, sInline], (s.miniNavBar))}/>
                      </div>
                    ))}
                    <div className={`${s.miniDimBadge} ${sInline.c5}`}  data-ui={uiClassTokens([s, sInline], (`${s.miniDimBadge} ${sInline.c5}`))}>{sidebarWidth}px</div>
                  </div>

                  {/* Sidebar drag handle */}
                  <div
                    className={`${s.dragBarVertical} ${activeDrag === 'sidebarWidth' ? s.dragBarActive : ''}`}
                    style={{ left: sidePx - 5 }}
                    data-preview-handle="sidebarWidth"
                    onPointerDown={e => startDrag(e, 'sidebarWidth', sidebarWidth, 180, 360)}
                    title={t('layoutCustomizer.dragSidebar', '拖动调整侧边栏宽度')}
                   data-ui={uiClassTokens([s, sInline], (`${s.dragBarVertical} ${activeDrag === 'sidebarWidth' ? s.dragBarActive : ''}`))}>
                    <DragHandleIcon />
                  </div>

                  {/* Mini sample list */}
                  <div className={s.miniContent} data-ui={uiClassTokens([s, sInline], (s.miniContent))}>
                    <div className={s.miniSearch}  data-ui={uiClassTokens([s, sInline], (s.miniSearch))}/>
                    <div className={s.miniListHeader}  data-ui={uiClassTokens([s, sInline], (s.miniListHeader))}/>
                    <div className={s.miniRows} data-ui={uiClassTokens([s, sInline], (s.miniRows))}>
                      {[0, 1, 2, 3].map(i => (
                        <div key={i} className={s.miniRow} style={{ height: rowPx }} data-ui={uiClassTokens([s, sInline], (s.miniRow))}>
                          <span className={s.miniPlay}  data-ui={uiClassTokens([s, sInline], (s.miniPlay))}/>
                          <div className={s.miniWave} data-ui={uiClassTokens([s, sInline], (s.miniWave))}>
                            {WAVE_HEIGHTS.slice(0, 16).map((h, j) => (
                              <span key={j} style={{ height: `${Math.min(95, h)}%` }} />
                            ))}
                          </div>
                          <div className={s.miniMeta} data-ui={uiClassTokens([s, sInline], (s.miniMeta))}>
                            <div className={s.miniNameBar} style={{ width: `${62 + (i % 3) * 14}%` }}  data-ui={uiClassTokens([s, sInline], (s.miniNameBar))}/>
                            <div className={`${s.miniSubBar} ${sInline.c6}`}   data-ui={uiClassTokens([s, sInline], (`${s.miniSubBar} ${sInline.c6}`))}/>
                          </div>
                          <span className={s.miniPill} data-ui={uiClassTokens([s, sInline], (s.miniPill))}>{120 + i * 2}</span>
                          {i === 0 && (
                            <div
                              className={`${s.dragBarHorizontalRow} ${activeDrag === 'listRowHeight' ? s.dragBarActive : ''}`}
                              data-preview-handle="listRowHeight"
                              onPointerDown={e => startDrag(e, 'listRowHeight', listRowHeight, 40, 76)}
                              title={t('layoutCustomizer.dragRow', '拖动调整列表行高')}
                             data-ui={uiClassTokens([s, sInline], (`${s.dragBarHorizontalRow} ${activeDrag === 'listRowHeight' ? s.dragBarActive : ''}`))}>
                              <DragHandleIcon vertical />
                            </div>
                          )}
                        </div>
                      ))}
                      <div className={s.miniRowSizeTag} data-ui={uiClassTokens([s, sInline], (s.miniRowSizeTag))}>{listRowHeight}px</div>
                    </div>
                  </div>

                  {/* Mini detail panel */}
                  {showDetailInPreview && (
                    <>
                      <div
                        className={`${s.dragBarVertical}${activeDrag === 'detailPanelWidth' ? ` ${s.dragBarActive}` : ''} ${sInline.p1}`}
                        style={{ right: detailPx - 5 }}
                        data-preview-handle="detailPanelWidth"
                        onPointerDown={e => startDrag(e, 'detailPanelWidth', detailPanelWidth, 240, 560)}
                        title={t('layoutCustomizer.dragDetail', '拖动调整详情面板宽度')}
                       data-ui={uiClassTokens([s, sInline], (`${s.dragBarVertical}${activeDrag === 'detailPanelWidth' ? ` ${s.dragBarActive}` : ''} ${sInline.p1}`))}>
                        <DragHandleIcon />
                      </div>
                      <div className={s.miniDetail} style={{ width: detailPx }} data-ui={uiClassTokens([s, sInline], (s.miniDetail))}>
                        <div className={s.miniDetailTitle} data-ui={uiClassTokens([s, sInline], (s.miniDetailTitle))}>{t('layoutCustomizer.detailTitle', '详情')}</div>
                        <div className={s.miniDetailWave} data-ui={uiClassTokens([s, sInline], (s.miniDetailWave))}>
                          {WAVE_HEIGHTS.map((h, j) => <span key={j} style={{ height: `${h}%` }} />)}
                        </div>
                        {[85, 70, 78, 60].map((w, i) => (
                          <div key={i} className={s.miniDetailLine} style={{ width: `${w}%` }}  data-ui={uiClassTokens([s, sInline], (s.miniDetailLine))}/>
                        ))}
                        <div className={`${s.miniDimBadge} ${sInline.c7}`}  data-ui={uiClassTokens([s, sInline], (`${s.miniDimBadge} ${sInline.c7}`))}>{detailPanelWidth}px</div>
                      </div>
                    </>
                  )}
                </div>

                {/* Mini player bar */}
                <div className={s.miniPlayer} style={{ height: playerPx }} data-ui={uiClassTokens([s, sInline], (s.miniPlayer))}>
                  <div
                    className={`${s.dragBarPlayer} ${activeDrag === 'playerBarHeight' ? s.dragBarActive : ''}`}
                    data-preview-handle="playerBarHeight"
                    onPointerDown={e => startDrag(e, 'playerBarHeight', playerBarHeight, 56, 96)}
                    title={t('layoutCustomizer.dragPlayer', '拖动调整播放栏高度')}
                   data-ui={uiClassTokens([s, sInline], (`${s.dragBarPlayer} ${activeDrag === 'playerBarHeight' ? s.dragBarActive : ''}`))}>
                    <DragHandleIcon vertical />
                  </div>
                  <span className={s.miniPlayCircle} data-ui={uiClassTokens([s, sInline], (s.miniPlayCircle))}>
                    <svg width="9" height="9" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4l13 8-13 8V4z" /></svg>
                  </span>
                  <div className={s.miniProgress} data-ui={uiClassTokens([s, sInline], (s.miniProgress))}><div className={sInline.c8}  data-ui={uiClassTokens([s, sInline], (sInline.c8))}/></div>
                  <span className={s.miniPlayerTag} data-ui={uiClassTokens([s, sInline], (s.miniPlayerTag))}>{playerBarHeight}px</span>
                </div>
              </div>
            </div>

            {/* Live dimension summary */}
            <div className={s.summaryRow} data-layout-summary data-ui={uiClassTokens([s, sInline], (s.summaryRow))}>
              <span>{t('layoutCustomizer.summaryScale', '缩放')} <b>{Math.round(uiScale * 100)}%</b></span>
              <span>{t('layoutCustomizer.summarySide', '侧栏')} <b>{sidebarWidth}px</b></span>
              <span>{t('layoutCustomizer.summaryDetail', '详情')} <b>{detailPanelWidth}px</b></span>
              <span>{t('layoutCustomizer.summaryRow', '行高')} <b>{listRowHeight}px</b></span>
              <span>{t('layoutCustomizer.summaryPlayer', '播放栏')} <b>{playerBarHeight}px</b></span>
              <span>{t('layoutCustomizer.summaryRadius', '圆角')} <b>{uiRadius}px</b></span>
            </div>
          </div>
        </div>

        <div className={s.footer} data-ui={uiClassTokens([s, sInline], (s.footer))}>
          <button type="button" className={s.resetBtn} onClick={resetLayoutPrefs} data-ui={uiClassTokens([s, sInline], (s.resetBtn))}>
            <UndoOutlined className={sInline.c2} />
            {t('layoutCustomizer.reset', '恢复默认')}
          </button>
          <div className={s.footerRight} data-ui={uiClassTokens([s, sInline], (s.footerRight))}>
            <button type="button" className={s.cancelBtn} onClick={handleCancel} data-layout-cancel data-ui={uiClassTokens([s, sInline], (s.cancelBtn))}>
              {t('layoutCustomizer.cancel', '取消')}
            </button>
            <button type="button" className={s.saveBtn} onClick={() => { dragRef.current = null; setActiveDrag(null); onClose(); }} data-layout-save data-ui={uiClassTokens([s, sInline], (s.saveBtn))}>
              <CheckOutlined className={sInline.c2} />
              {t('layoutCustomizer.save', '保存并应用')}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
};

export default LayoutCustomizerModal;
