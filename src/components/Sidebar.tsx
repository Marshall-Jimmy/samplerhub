import { uiClassTokens } from '../utils/uiClassTokens'
import React, { useState, useCallback, useEffect, lazy, Suspense } from 'react';
import { Tooltip, Modal, Input, InputNumber, Select } from 'antd';
import { LoadingOutlined } from '@ant-design/icons';
import { LineIcon } from './common/LineIcon';
import { useTranslation } from 'react-i18next';
import { feedback } from '../utils/feedback';
import { handleIpcError } from '../utils/ipcError';
import CategoryTree from './CategoryTree';
import { useProfileStore } from '../stores/profileStore';

const GameCategoryTree = lazy(() => import('./GameCategoryTree'));
const PostSceneEditor = lazy(() => import('./PostSceneEditor'));
import {
  PlusOutlined,
  DeleteOutlined,
  ExportOutlined,
  EditOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { ipcClient } from '../services/ipcClient';
import { useLibraryStore } from '../stores/libraryStore';
import { useSettingsStore } from '../stores/settingsStore';
import { usePlaylistStore } from '../stores/playlistStore';
import { useShallow } from 'zustand/react/shallow';
import s from '../styles/components/sidebar.module.css';
import sInline from './Sidebar.module.css';

interface SidebarProps {
  collapsed?: boolean;
  onOpenOnline?: () => void;
  onOpenAi?: () => void;
  onOpenStacks?: () => void;
  onNavigateLibrary?: () => void;
  activeSectionKey?: string;
}

const COMPACT_HEIGHT = 720; // 低于此高度进入紧凑模式

const Sidebar: React.FC<SidebarProps> = ({ collapsed = false, onOpenOnline, onOpenAi, onOpenStacks, onNavigateLibrary, activeSectionKey }) => {
  const { t } = useTranslation();
  const [activeSection, setActiveSection] = useState<string>('all');
  useEffect(() => { if (activeSectionKey) setActiveSection(activeSectionKey); }, [activeSectionKey]);
  const [isCompact, setIsCompact] = useState(false);
  const onlineSampleEnabled = useSettingsStore(s => s.onlineSampleEnabled);
  const appMode = useProfileStore(s => s.appMode);
  const { setActiveSection: setStoreSection, setScanning, isScanning } = useLibraryStore(useShallow(s => ({ setActiveSection: s.setActiveSection, setScanning: s.setScanning, isScanning: s.isScanning })));
  const { playlists, activePlaylistId, fetchPlaylists, createPlaylist, deletePlaylist, setActivePlaylist, updatePlaylist, exportPlaylist } = usePlaylistStore(useShallow(s => ({ playlists: s.playlists, activePlaylistId: s.activePlaylistId, fetchPlaylists: s.fetchPlaylists, createPlaylist: s.createPlaylist, deletePlaylist: s.deletePlaylist, setActivePlaylist: s.setActivePlaylist, updatePlaylist: s.updatePlaylist, exportPlaylist: s.exportPlaylist })));
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editingName, setEditingName] = useState('');

  // 智能文件夹状态
  const [smartFolders, setSmartFolders] = useState<Array<{ id: number; name: string; icon: string; color: string }>>([]);
  const [showSmartFolderModal, setShowSmartFolderModal] = useState(false);
  const [smartFolderForm, setSmartFolderForm] = useState({
    name: '',
    query: '',
    bpmMin: undefined as number | undefined,
    bpmMax: undefined as number | undefined,
    key: undefined as string | undefined,
    isFavorite: false,
  });

  useEffect(() => {
    fetchPlaylists();
    // 加载智能文件夹
    ipcClient.getSmartFolders().then(folders => {
      setSmartFolders(folders || []);
    }).catch(() => {});
  }, [fetchPlaylists]);

  // 检测窗口高度，低高度时进入紧凑模式
  useEffect(() => {
    const checkHeight = () => {
      setIsCompact(window.innerHeight < COMPACT_HEIGHT);
    };
    checkHeight();
    window.addEventListener('resize', checkHeight);
    return () => window.removeEventListener('resize', checkHeight);
  }, []);

  const handleAddFolder = useCallback(async () => {
    try {
      setScanning(true);
      const result = await ipcClient.startScan(null);
      if (!result) {
        setScanning(false);
        return;
      }
      // 导入成功，显示提示并刷新列表
      feedback.toast.success(t('library.scanComplete', { added: result.added, updated: result.updated }));
    } catch (err) {
      handleIpcError(err, t('sidebar.addFolder'));
      setScanning(false);
    }
  }, [setScanning, t]);

  const handleSectionChange = useCallback((key: string) => {
    setActiveSection(key);
    setActivePlaylist(null);
    if (key === 'all') {
      setStoreSection('all');
      onNavigateLibrary?.();
    } else if (key === 'favorites') {
      setStoreSection('favorites');
      onNavigateLibrary?.();
    } else if (key === 'recent') {
      setStoreSection('recent');
      onNavigateLibrary?.();
    } else if (key === 'midi') {
      setStoreSection('midi');
      onNavigateLibrary?.();
    } else if (key === 'online') {
      onOpenOnline?.();
    } else if (key === 'ai') {
      onOpenAi?.();
    } else if (key === 'stacks') {
      onOpenStacks?.();
    } else if (key.startsWith('folder:')) {
      // 文件夹选择已由 CategoryTree 内部通过 setActiveFolder 处理
      onNavigateLibrary?.();
    } else if (key.startsWith('cat-')) {
      // 分类选择已由 CategoryTree 内部通过 setActiveCategory 处理
      onNavigateLibrary?.();
    } else {
      onNavigateLibrary?.();
    }
  }, [setStoreSection, setActivePlaylist, onOpenOnline, onOpenAi, onOpenStacks, onNavigateLibrary]);

  const handleCreatePlaylist = useCallback(async () => {
    const name = t('sidebar.playlistName', { index: playlists.length + 1 });
    await createPlaylist(name);
  }, [playlists.length, createPlaylist]);

  const handleSelectPlaylist = useCallback((id: number) => {
    setActiveSection('playlist');
    setActivePlaylist(id);
    setStoreSection('all');
    onNavigateLibrary?.();
  }, [setActivePlaylist, setStoreSection, onNavigateLibrary]);

  const handleDeletePlaylist = useCallback(async (e: React.MouseEvent, id: number) => {
    e.stopPropagation();
    await deletePlaylist(id);
  }, [deletePlaylist]);

  const handleExportPlaylist = useCallback(async (e: React.MouseEvent, id: number) => {
    e.stopPropagation();
    await exportPlaylist(id);
  }, [exportPlaylist]);

  const handleStartEdit = useCallback((e: React.MouseEvent, playlist: { id: number; name: string }) => {
    e.stopPropagation();
    setEditingId(playlist.id);
    setEditingName(playlist.name);
  }, []);

  const handleFinishEdit = useCallback(async (id: number) => {
    if (editingName.trim()) {
      await updatePlaylist(id, { name: editingName.trim() });
    }
    setEditingId(null);
  }, [editingName, updatePlaylist]);

  // 智能文件夹：创建
  const handleCreateSmartFolder = useCallback(async () => {
    if (!smartFolderForm.name.trim()) return;
    try {
      const filters: Record<string, any> = {};
      if (smartFolderForm.query) filters.query = smartFolderForm.query;
      if (smartFolderForm.bpmMin !== undefined) filters.bpmMin = smartFolderForm.bpmMin;
      if (smartFolderForm.bpmMax !== undefined) filters.bpmMax = smartFolderForm.bpmMax;
      if (smartFolderForm.key) filters.key = smartFolderForm.key;
      if (smartFolderForm.isFavorite) filters.isFavorite = true;

      await ipcClient.createSmartFolder(
        smartFolderForm.name.trim(),
        smartFolderForm.query,
        JSON.stringify(filters),
        'search',
        '#10B981'
      );
      const folders = await ipcClient.getSmartFolders();
      setSmartFolders(folders || []);
      setShowSmartFolderModal(false);
      setSmartFolderForm({ name: '', query: '', bpmMin: undefined, bpmMax: undefined, key: undefined, isFavorite: false });
    } catch (err) {
      handleIpcError(err);
    }
  }, [smartFolderForm]);

  // 智能文件夹：选择
  const handleSelectSmartFolder = useCallback((id: number) => {
    setActiveSection('smartFolder');
    setStoreSection('smartFolder');
    useLibraryStore.getState().setActiveSmartFolderId(id);
    onNavigateLibrary?.();
  }, [setStoreSection, onNavigateLibrary]);

  // 智能文件夹：删除
  const handleDeleteSmartFolder = useCallback(async (e: React.MouseEvent, id: number) => {
    e.stopPropagation();
    try {
      await ipcClient.deleteSmartFolder(id);
      const folders = await ipcClient.getSmartFolders();
      setSmartFolders(folders || []);
    } catch (err) {
      handleIpcError(err);
    }
  }, []);

  const sections = [
    { key: 'all', icon: <LineIcon name="waveform" size={16} strokeWidth={1.7} />, label: t('sidebar.library'), color: 'var(--brand-primary)' },
    { key: 'favorites', icon: <LineIcon name="heart" size={16} />, label: t('sidebar.favorites'), color: 'var(--brand-primary)' },
    { key: 'recent', icon: <LineIcon name="clock" size={16} />, label: t('sidebar.recent'), color: 'var(--brand-primary)' },
    { key: 'midi', icon: <LineIcon name="music" size={16} />, label: t('sidebar.midi'), color: 'var(--brand-primary)' },
  ];

  // 在线采样入口（仅在设置中启用时显示）
  if (onlineSampleEnabled) {
    sections.push({ key: 'online', icon: <LineIcon name="cloud" size={16} />, label: t('sidebar.onlineSample'), color: 'var(--brand-primary)' });
  }
  sections.push({ key: 'stacks', icon: <LineIcon name="stack" size={16} />, label: t('sidebar.stacks', 'Stacks 灵感叠层'), color: 'var(--brand-primary)' });
  sections.push({ key: 'ai', icon: <LineIcon name="sparkles" size={16} />, label: t('sidebar.aiFinder', 'AI 选样'), color: 'var(--brand-primary)' });

  // Collapsed mode: icon-only sidebar
  if (collapsed) {
    return (
      <div className={s.sidebarCollapsed} data-ui={uiClassTokens([s, sInline], (s.sidebarCollapsed))}>
        <Tooltip title={t('sidebar.addFolder')} placement="right">
          <button onClick={handleAddFolder} className={s.collapsedIconBtn} data-ui={uiClassTokens([s, sInline], (s.collapsedIconBtn))}>
            <LineIcon name="folderPlus" size={16} />
          </button>
        </Tooltip>

        <div className={s.collapsedDivider}  data-ui={uiClassTokens([s, sInline], (s.collapsedDivider))}/>

        {sections.map((section) => {
          const isActive = activeSection === section.key;
          return (
            <Tooltip key={section.key} title={section.label} placement="right">
              <button
                onClick={() => handleSectionChange(section.key)}
                className={`${s.collapsedIconBtn} ${isActive ? s.collapsedIconBtnActive : ''}`}
                style={{ '--icon-color': section.color } as React.CSSProperties}
                aria-label={section.label}
                aria-pressed={isActive}
               data-ui={uiClassTokens([s, sInline], (`${s.collapsedIconBtn} ${isActive ? s.collapsedIconBtnActive : ''}`))}>
                {section.icon}
              </button>
            </Tooltip>
          );
        })}

        <div className={s.collapsedDivider}  data-ui={uiClassTokens([s, sInline], (s.collapsedDivider))}/>

        {playlists.slice(0, 5).map(playlist => {
          const isActive = activePlaylistId === playlist.id && activeSection === 'playlist';
          return (
            <Tooltip key={playlist.id} title={playlist.name} placement="right">
              <button
                onClick={() => handleSelectPlaylist(playlist.id)}
                className={`${s.collapsedIconBtn} ${isActive ? s.collapsedIconBtnActive : ''}`}
               data-ui={uiClassTokens([s, sInline], (`${s.collapsedIconBtn} ${isActive ? s.collapsedIconBtnActive : ''}`))}>
                <span
                  className={s.collapsedPlaylistDot}
                  style={{ background: playlist.coverColor || 'var(--brand-primary)' }}
                 data-ui={uiClassTokens([s, sInline], (s.collapsedPlaylistDot))}/>
              </button>
            </Tooltip>
          );
        })}

        {playlists.length > 5 && (
          <Tooltip title={t('sidebar.morePlaylists', { count: playlists.length - 5 })} placement="right">
            <span className={s.collapsedMore} data-ui={uiClassTokens([s, sInline], (s.collapsedMore))}>+{playlists.length - 5}</span>
          </Tooltip>
        )}
      </div>
    );
  }

  // Expanded mode: full sidebar
  return (
    <div className={`${s.sidebar} ui-sidebar`} data-ui={uiClassTokens([s, sInline], (`${s.sidebar} ui-sidebar`))}>
      {/* Header: primary import action */}
      <div className={s.header} data-ui={uiClassTokens([s, sInline], (s.header))}>
        <button onClick={handleAddFolder} className={s.importCta} disabled={isScanning} title={t('sidebar.addFolder')} data-ui={uiClassTokens([s, sInline], (s.importCta))}>
          {isScanning ? <LoadingOutlined /> : <LineIcon name="folderPlus" size={16} />}
          <span>{isScanning ? t('library.scanning') : t('sidebar.addFolder')}</span>
        </button>
      </div>

      {/* Primary quick navigation */}
      <div className={s.navGroup} role="navigation" aria-label={t('sidebar.library')} data-ui={uiClassTokens([s, sInline], (s.navGroup))}>
        {sections.map((section) => {
          const isActive = activeSection === section.key || (section.key === 'all' && activeSection === 'library');
          return (
            <button
              key={section.key}
              onClick={() => handleSectionChange(section.key)}
              className={`${s.quickSectionItem} ui-nav-item ${isActive ? `${s.quickSectionItemActive} ui-nav-item--active` : ''}`}
              type="button"
              aria-label={section.label}
              aria-pressed={isActive}
             data-ui={uiClassTokens([s, sInline], (`${s.quickSectionItem} ui-nav-item ${isActive ? `${s.quickSectionItemActive} ui-nav-item--active` : ''}`))}>
              <span className={`${s.quickSectionIcon} ui-nav-item__icon`} style={{ color: section.color }} data-ui={uiClassTokens([s, sInline], (`${s.quickSectionIcon} ui-nav-item__icon`))}>{section.icon}</span>
              <span className={`${s.quickSectionLabel} ui-nav-item__label`} data-ui={uiClassTokens([s, sInline], (`${s.quickSectionLabel} ui-nav-item__label`))}>{section.label}</span>
            </button>
          );
        })}
      </div>

      {/* Category Tree / Mode-specific Tree */}
      <div className={s.treeArea} data-ui={uiClassTokens([s, sInline], (s.treeArea))}>
        {appMode === 'music' && (
          <CategoryTree
            activeSection={activeSection}
            onSectionChange={handleSectionChange}
          />
        )}
        {appMode === 'game' && (
          <Suspense fallback={null}>
            <GameCategoryTree />
          </Suspense>
        )}
        {appMode === 'post' && (
          <Suspense fallback={null}>
            <PostSceneEditor />
          </Suspense>
        )}
      </div>

      {/* Smart Folders Section - hidden in compact mode */}
      {!isCompact && (
        <div className={s.playlistsSection} data-ui={uiClassTokens([s, sInline], (s.playlistsSection))}>
          <div className={s.playlistsHeader} data-ui={uiClassTokens([s, sInline], (s.playlistsHeader))}>
            <span className={s.sectionLabel} data-ui={uiClassTokens([s, sInline], (s.sectionLabel))}>{t('sidebar.smartFolders')}</span>
            <button
              onClick={() => setShowSmartFolderModal(true)}
              className={`${s.iconBtn} ${s.iconBtnSmall}`}
              title={t('sidebar.newSmartFolder')}
             data-ui={uiClassTokens([s, sInline], (`${s.iconBtn} ${s.iconBtnSmall}`))}>
              <PlusOutlined />
            </button>
          </div>

          <div className={s.playlistList} data-ui={uiClassTokens([s, sInline], (s.playlistList))}>
            {smartFolders.map(folder => {
              const isActive = activeSection === 'smartFolder' && useLibraryStore.getState().activeSmartFolderId === folder.id;
              return (
                <div
                  key={folder.id}
                  onClick={() => handleSelectSmartFolder(folder.id)}
                  className={`${s.playlistItem} ${isActive ? s.playlistItemActive : ''}`}
                 data-ui={uiClassTokens([s, sInline], (`${s.playlistItem} ${isActive ? s.playlistItemActive : ''}`))}>
                  <SearchOutlined className={sInline.p1} style={{ color: folder.color || '#10B981' }} />
                  <span className={s.playlistName} data-ui={uiClassTokens([s, sInline], (s.playlistName))}>{folder.name}</span>
                  <div className={s.playlistActions} data-ui={uiClassTokens([s, sInline], (s.playlistActions))}>
                    <button
                      onClick={(e) => handleDeleteSmartFolder(e, folder.id)}
                      className={s.actionBtn}
                      title={t('sidebar.deleteSmartFolder')}
                     data-ui={uiClassTokens([s, sInline], (s.actionBtn))}>
                      <DeleteOutlined />
                    </button>
                  </div>
                </div>
              );
            })}
            {smartFolders.length === 0 && (
              <div className={s.emptyHint} onClick={() => setShowSmartFolderModal(true)} data-ui={uiClassTokens([s, sInline], (s.emptyHint))}>
                {t('sidebar.noSmartFolders')}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Playlists Section - hidden in compact mode */}
      {!isCompact && (
        <div className={s.playlistsSection} data-ui={uiClassTokens([s, sInline], (s.playlistsSection))}>
          <div className={s.playlistsHeader} data-ui={uiClassTokens([s, sInline], (s.playlistsHeader))}>
            <span className={s.sectionLabel} data-ui={uiClassTokens([s, sInline], (s.sectionLabel))}>{t('sidebar.playlists')}</span>
            <button
              onClick={handleCreatePlaylist}
              className={`${s.iconBtn} ${s.iconBtnSmall}`}
              title={t('sidebar.newPlaylist')}
             data-ui={uiClassTokens([s, sInline], (`${s.iconBtn} ${s.iconBtnSmall}`))}>
              <PlusOutlined />
            </button>
          </div>

          <div className={s.playlistList} data-ui={uiClassTokens([s, sInline], (s.playlistList))}>
            {playlists.map(playlist => {
              const isActive = activePlaylistId === playlist.id && activeSection === 'playlist';
              const isEditing = editingId === playlist.id;

              return (
                <div
                  key={playlist.id}
                  onClick={() => handleSelectPlaylist(playlist.id)}
                  className={`${s.playlistItem} ${isActive ? s.playlistItemActive : ''}`}
                 data-ui={uiClassTokens([s, sInline], (`${s.playlistItem} ${isActive ? s.playlistItemActive : ''}`))}>
                  <span
                    className={s.playlistDot}
                    style={{ background: playlist.coverColor || 'var(--brand-primary)' }}
                   data-ui={uiClassTokens([s, sInline], (s.playlistDot))}/>

                  {isEditing ? (
                    <input
                      value={editingName}
                      onChange={e => setEditingName(e.target.value)}
                      onBlur={() => handleFinishEdit(playlist.id)}
                      onKeyDown={e => { if (e.key === 'Enter') handleFinishEdit(playlist.id); }}
                      onClick={e => e.stopPropagation()}
                      autoFocus
                      className={s.playlistEditInput}
                     data-ui={uiClassTokens([s, sInline], (s.playlistEditInput))}/>
                  ) : (
                    <span className={s.playlistName} data-ui={uiClassTokens([s, sInline], (s.playlistName))}>
                      {playlist.name}
                    </span>
                  )}

                  <span className={s.playlistCount} data-ui={uiClassTokens([s, sInline], (s.playlistCount))}>
                    {playlist.itemCount || 0}
                  </span>

                  <div className={s.playlistActions} data-ui={uiClassTokens([s, sInline], (s.playlistActions))}>
                    <button
                      onClick={(e) => handleStartEdit(e, playlist)}
                      className={s.actionBtn}
                      title={t('sidebar.rename')}
                     data-ui={uiClassTokens([s, sInline], (s.actionBtn))}>
                      <EditOutlined />
                    </button>
                    <button
                      onClick={(e) => handleExportPlaylist(e, playlist.id)}
                      className={s.actionBtn}
                      title={t('sidebar.exportM3U')}
                     data-ui={uiClassTokens([s, sInline], (s.actionBtn))}>
                      <ExportOutlined />
                    </button>
                    <button
                      onClick={(e) => handleDeletePlaylist(e, playlist.id)}
                      className={s.actionBtn}
                      title={t('sidebar.deletePlaylist')}
                     data-ui={uiClassTokens([s, sInline], (s.actionBtn))}>
                      <DeleteOutlined />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Footer - hidden in compact mode */}
      {!isCompact && (
        <div className={s.footer} data-ui={uiClassTokens([s, sInline], (s.footer))}>
          <span className={s.footerBrand} data-ui={uiClassTokens([s, sInline], (s.footerBrand))}>SamplerHub</span>
          <span className={s.footerVersion} data-ui={uiClassTokens([s, sInline], (s.footerVersion))}>v{__APP_VERSION__}</span>
        </div>
      )}

      {/* 创建智能文件夹对话框 */}
      <Modal
        title={t('sidebar.newSmartFolder')}
        open={showSmartFolderModal}
        onOk={handleCreateSmartFolder}
        onCancel={() => { setShowSmartFolderModal(false); setSmartFolderForm({ name: '', query: '', bpmMin: undefined, bpmMax: undefined, key: undefined, isFavorite: false }); }}
        okText={t('sidebar.createSmartFolder')}
        cancelText={t('common.cancel')}
        width={480}
      >
        <div className={sInline.c1} data-ui={uiClassTokens([s, sInline], (sInline.c1))}>
          <div>
            <label className={`${sInline.c2} form-field-label`} data-ui={uiClassTokens([s, sInline], (`${sInline.c2} form-field-label`))}>{t('sidebar.smartFolderName')}</label>
            <Input
              value={smartFolderForm.name}
              onChange={e => setSmartFolderForm(f => ({ ...f, name: e.target.value }))}
              placeholder={t('sidebar.smartFolderNamePlaceholder')}
            />
          </div>
          <div>
            <label className={`${sInline.c2} form-field-label`} data-ui={uiClassTokens([s, sInline], (`${sInline.c2} form-field-label`))}>{t('sidebar.smartFolderQuery')}</label>
            <Input
              value={smartFolderForm.query}
              onChange={e => setSmartFolderForm(f => ({ ...f, query: e.target.value }))}
              placeholder={t('sidebar.smartFolderQueryPlaceholder')}
            />
          </div>
          <div className={sInline.c3} data-ui={uiClassTokens([s, sInline], (sInline.c3))}>
            <div className={sInline.c4} data-ui={uiClassTokens([s, sInline], (sInline.c4))}>
              <label className={`${sInline.c2} form-field-label`} data-ui={uiClassTokens([s, sInline], (`${sInline.c2} form-field-label`))}>BPM Min</label>
              <InputNumber
                value={smartFolderForm.bpmMin}
                onChange={v => setSmartFolderForm(f => ({ ...f, bpmMin: v ?? undefined }))}
                min={0} max={300} style={{ width: '100%' }}
              />
            </div>
            <div className={sInline.c4} data-ui={uiClassTokens([s, sInline], (sInline.c4))}>
              <label className={`${sInline.c2} form-field-label`} data-ui={uiClassTokens([s, sInline], (`${sInline.c2} form-field-label`))}>BPM Max</label>
              <InputNumber
                value={smartFolderForm.bpmMax}
                onChange={v => setSmartFolderForm(f => ({ ...f, bpmMax: v ?? undefined }))}
                min={0} max={300} style={{ width: '100%' }}
              />
            </div>
          </div>
          <div>
            <label className={`${sInline.c2} form-field-label`} data-ui={uiClassTokens([s, sInline], (`${sInline.c2} form-field-label`))}>{t('sidebar.smartFolderKey')}</label>
            <Select
              value={smartFolderForm.key}
              onChange={v => setSmartFolderForm(f => ({ ...f, key: v || undefined }))}
              allowClear
              placeholder={t('sidebar.smartFolderKeyPlaceholder')}
              style={{ width: '100%' }}
              options={[
                { value: 'C', label: 'C' }, { value: 'C#', label: 'C#' }, { value: 'D', label: 'D' },
                { value: 'D#', label: 'D#' }, { value: 'E', label: 'E' }, { value: 'F', label: 'F' },
                { value: 'F#', label: 'F#' }, { value: 'G', label: 'G' }, { value: 'G#', label: 'G#' },
                { value: 'A', label: 'A' }, { value: 'A#', label: 'A#' }, { value: 'B', label: 'B' },
              ]}
            />
          </div>
        </div>
      </Modal>
    </div>
  );
};

export default Sidebar;
