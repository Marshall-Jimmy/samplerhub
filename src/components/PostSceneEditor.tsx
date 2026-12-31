import { uiClassTokens } from '../utils/uiClassTokens'
import React, { useState, useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { tr } from '../i18n/uiLang';
import { Modal, Input, Popconfirm, Select, Tooltip } from 'antd';
import {
  PlusOutlined,
  DeleteOutlined,
  VideoCameraOutlined,
  SoundOutlined,
  CustomerServiceOutlined,
  ThunderboltOutlined,
  AudioOutlined,
  BranchesOutlined,
  InfoCircleOutlined,
  SettingOutlined,
  SaveOutlined,
} from '@ant-design/icons';
import { feedback } from '../utils/feedback';
import sInline from './PostSceneEditor.module.css';

/* ──────────────────────────── Types ──────────────────────────── */

interface Scene {
  id: string;
  name: string;
  color: string;
}

interface Character {
  id: string;
  name: string;
  color: string;
}

type AudioCategory = 'Dialogue' | 'BG' | 'SFX' | 'Foley' | 'MX Stem';

interface AudioCategoryConfig {
  key: AudioCategory;
  label: string;
  labelKey: string;
  fallback: string;
  color: string;
  icon: React.ReactNode;
  description: string;
  descriptionKey: string;
  descriptionFallback: string;
}

interface ProjectInfo {
  projectName: string;
  frameRate: string;
  loudnessStandard: string;
  customLoudness: string;
}

/* ──────────────────────────── Constants ──────────────────────────── */

const DEFAULT_SCENE_COLORS = ['#007AFF', '#EC4899', '#F59E0B', '#10B981', '#3B82F6', '#8B5CF6', '#EF4444', '#06B6D4'];
const DEFAULT_CHAR_COLORS = ['#F97316', '#14B8A6', '#A855F7', '#E11D48', '#0EA5E9', '#84CC16'];

const AUDIO_CATEGORIES: AudioCategoryConfig[] = [
  {
    key: 'Dialogue',
    label: 'Dialogue',
    labelKey: 'post.audioCategory.dialogue',
    fallback: tr('对话', 'Dialogue'),
    color: '#6366F1', // 内容色板：音频类别强调色（非主题令牌）
    icon: <CustomerServiceOutlined />,
    description: 'Dialogue / ADR / Voice-over',
    descriptionKey: 'post.audioCategoryDesc.dialogue',
    descriptionFallback: tr('对白、自动对白替换、旁白', 'Dialogue, ADR, voice-over'),
  },
  {
    key: 'BG',
    label: 'BG',
    labelKey: 'post.audioCategory.bg',
    fallback: tr('背景', 'Background'),
    color: '#10B981',
    icon: <SoundOutlined />,
    description: 'Background Music / Ambience',
    descriptionKey: 'post.audioCategoryDesc.bg',
    descriptionFallback: tr('背景音乐、环境声', 'Background music, ambience'),
  },
  {
    key: 'SFX',
    label: 'SFX',
    labelKey: 'post.audioCategory.sfx',
    fallback: tr('音效', 'SFX'),
    color: '#F59E0B',
    icon: <ThunderboltOutlined />,
    description: 'Sound Effects / Design',
    descriptionKey: 'post.audioCategoryDesc.sfx',
    descriptionFallback: tr('音效、声音设计', 'Sound effects, sound design'),
  },
  {
    key: 'Foley',
    label: 'Foley',
    labelKey: 'post.audioCategory.foley',
    fallback: tr('拟音', 'Foley'),
    color: '#EC4899',
    icon: <AudioOutlined />,
    description: 'Foley / Footsteps / Props',
    descriptionKey: 'post.audioCategoryDesc.foley',
    descriptionFallback: tr('拟音、脚步声、道具声', 'Foley, footsteps, props'),
  },
  {
    key: 'MX Stem',
    label: 'MX Stem',
    labelKey: 'post.audioCategory.mxStem',
    fallback: tr('混音分轨', 'Mix Stems'),
    color: '#8B5CF6',
    icon: <BranchesOutlined />,
    description: 'Mix Stems / Stems for delivery',
    descriptionKey: 'post.audioCategoryDesc.mxStem',
    descriptionFallback: tr('混音分轨、交付用分轨', 'Mix stems, delivery stems'),
  },
];

const FRAME_RATE_OPTIONS = [
  { value: '23.976', label: '23.976 fps (NTSC Film)' },
  { value: '24', label: '24 fps (Film)' },
  { value: '25', label: '25 fps (PAL)' },
  { value: '29.97', label: '29.97 fps (NTSC Video)' },
  { value: '30', label: '30 fps' },
];

const LOUDNESS_OPTIONS = [
  { value: '-24', label: '-24 LUFS (Netflix / Cinema)' },
  { value: '-27', label: '-27 LUFS (Broadcast / EBU R128)' },
  { value: '-14', label: '-14 LUFS (Streaming / Podcast)' },
  { value: 'custom', label: '自定义' },
];

const STORAGE_KEY_PROJECT_INFO = 'post-project-info';

/* ──────────────────────────── Helpers ──────────────────────────── */

function loadProjectInfo(): ProjectInfo {
  try {
    const saved = localStorage.getItem(STORAGE_KEY_PROJECT_INFO);
    if (saved) return JSON.parse(saved);
  } catch { /* ignore */ }
  return {
    projectName: '',
    frameRate: '24',
    loudnessStandard: '-24',
    customLoudness: '-24',
  };
}

function saveProjectInfo(info: ProjectInfo) {
  localStorage.setItem(STORAGE_KEY_PROJECT_INFO, JSON.stringify(info));
}

/* ──────────────────────────── Component ──────────────────────────── */

const PostSceneEditor: React.FC = () => {
  const { t } = useTranslation();

  /* ── Scenes ── */
  const [scenes, setScenes] = useState<Scene[]>(() => {
    try {
      const saved = localStorage.getItem('post-scenes');
      return saved ? JSON.parse(saved) : [
        { id: 'scene-1', name: tr('开场', 'Opening'), color: DEFAULT_SCENE_COLORS[0] },
        { id: 'scene-2', name: tr('追逐', 'Chase'), color: '#EF4444' },
        { id: 'scene-3', name: tr('对白', 'Dialogue'), color: '#10B981' },
      ];
    } catch { return []; }
  });

  /* ── Characters ── */
  const [characters, setCharacters] = useState<Character[]>(() => {
    try {
      const saved = localStorage.getItem('post-characters');
      return saved ? JSON.parse(saved) : [
        { id: 'char-1', name: tr('主角', 'Protagonist'), color: '#F97316' },
        { id: 'char-2', name: tr('反派', 'Antagonist'), color: '#A855F7' },
      ];
    } catch { return []; }
  });

  /* ── Audio Category Filter ── */
  const [activeCategories, setActiveCategories] = useState<AudioCategory[]>([]);

  /* ── Project Info ── */
  const [projectInfo, setProjectInfo] = useState<ProjectInfo>(loadProjectInfo);

  /* ── UI State ── */
  const [selectedScene, setSelectedScene] = useState<string | null>(null);
  const [selectedChar, setSelectedChar] = useState<string | null>(null);
  const [showSceneModal, setShowSceneModal] = useState(false);
  const [showCharModal, setShowCharModal] = useState(false);
  const [editingScene, setEditingScene] = useState<Scene | null>(null);
  const [editingChar, setEditingChar] = useState<Character | null>(null);
  const [sceneForm, setSceneForm] = useState({ name: '', color: DEFAULT_SCENE_COLORS[0] });
  const [charForm, setCharForm] = useState({ name: '', color: '#F97316' });

  /* ── Persist project info on change ── */
  useEffect(() => {
    saveProjectInfo(projectInfo);
  }, [projectInfo]);

  /* ── Save helpers ── */
  const saveScenes = useCallback((newScenes: Scene[]) => {
    setScenes(newScenes);
    localStorage.setItem('post-scenes', JSON.stringify(newScenes));
  }, []);

  const saveCharacters = useCallback((newChars: Character[]) => {
    setCharacters(newChars);
    localStorage.setItem('post-characters', JSON.stringify(newChars));
  }, []);

  /* ── Scene CRUD ── */
  const handleAddScene = useCallback(() => {
    if (!sceneForm.name.trim()) return;
    const newScene: Scene = {
      id: `scene-${Date.now()}`,
      name: sceneForm.name.trim(),
      color: sceneForm.color,
    };
    saveScenes([...scenes, newScene]);
    setSceneForm({ name: '', color: DEFAULT_SCENE_COLORS[scenes.length % DEFAULT_SCENE_COLORS.length] });
    setShowSceneModal(false);
    feedback.toast.success(t('post.sceneAdded', '场次已添加'));
  }, [sceneForm, scenes, saveScenes, t]);

  const handleDeleteScene = useCallback((id: string) => {
    saveScenes(scenes.filter(s => s.id !== id));
    if (selectedScene === id) setSelectedScene(null);
  }, [scenes, selectedScene, saveScenes]);

  /* ── Character CRUD ── */
  const handleAddChar = useCallback(() => {
    if (!charForm.name.trim()) return;
    const newChar: Character = {
      id: `char-${Date.now()}`,
      name: charForm.name.trim(),
      color: charForm.color,
    };
    saveCharacters([...characters, newChar]);
    setCharForm({ name: '', color: DEFAULT_CHAR_COLORS[characters.length % DEFAULT_CHAR_COLORS.length] });
    setShowCharModal(false);
    feedback.toast.success(t('post.characterAdded', '角色已添加'));
  }, [charForm, characters, saveCharacters, t]);

  const handleDeleteChar = useCallback((id: string) => {
    saveCharacters(characters.filter(c => c.id !== id));
    if (selectedChar === id) setSelectedChar(null);
  }, [characters, selectedChar, saveCharacters]);

  /* ── Audio Category toggle ── */
  const toggleCategory = useCallback((key: AudioCategory) => {
    setActiveCategories(prev =>
      prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]
    );
  }, []);

  const clearCategoryFilter = useCallback(() => {
    setActiveCategories([]);
  }, []);

  /* ── Project Info handlers ── */
  const updateProjectInfo = useCallback(<K extends keyof ProjectInfo>(key: K, value: ProjectInfo[K]) => {
    setProjectInfo(prev => ({ ...prev, [key]: value }));
  }, []);

  /* ── Derived: resolved loudness value ── */
  const resolvedLoudness = projectInfo.loudnessStandard === 'custom'
    ? projectInfo.customLoudness
    : projectInfo.loudnessStandard;

  /* ──────────────────────── Render ──────────────────────── */

  return (
    <div className={sInline.c1} data-ui={uiClassTokens([sInline], (sInline.c1))}>
      {/* ═══════════════════ Scenes ═══════════════════ */}
      <div className={sInline.c2} data-ui={uiClassTokens([sInline], (sInline.c2))}>
        <div className={sInline.c3} data-ui={uiClassTokens([sInline], (sInline.c3))}>
          <div className={sInline.c4} data-ui={uiClassTokens([sInline], (sInline.c4))}>
            <VideoCameraOutlined className={sInline.c5} />
            <span className={sInline.c6} data-ui={uiClassTokens([sInline], (sInline.c6))}>
              {t('post.scenes', '场次')}
            </span>
          </div>
          <button
            onClick={() => {
              setEditingScene(null);
              setSceneForm({ name: '', color: DEFAULT_SCENE_COLORS[scenes.length % DEFAULT_SCENE_COLORS.length] });
              setShowSceneModal(true);
            }}
            className={sInline.c7}
            title={t('post.addScene', '添加场次')}
           data-ui={uiClassTokens([sInline], (sInline.c7))}>
            <PlusOutlined />
          </button>
        </div>
        {scenes.length === 0 ? (
          <div className={sInline.c8} data-ui={uiClassTokens([sInline], (sInline.c8))}>
            {t('post.noScenes', '暂无场次')}
          </div>
        ) : (
          scenes.map(scene => (
            <div
              key={scene.id}
              onClick={() => setSelectedScene(scene.id === selectedScene ? null : scene.id)}
              className={sInline.p1} style={{ background: selectedScene === scene.id ? 'var(--bg-active)' : 'transparent', color: selectedScene === scene.id ? 'var(--text-primary)' : 'var(--text-secondary)', fontWeight: selectedScene === scene.id ? 600 : 400 }}
             data-ui={uiClassTokens([sInline], (sInline.p1))}>
              <span className={sInline.p2} style={{ background: scene.color }}  data-ui={uiClassTokens([sInline], (sInline.p2))}/>
              <span className={sInline.c9} data-ui={uiClassTokens([sInline], (sInline.c9))}>{scene.name}</span>
              <Popconfirm title={t('post.deleteConfirm', '确定删除？')} onConfirm={(e) => { e?.stopPropagation(); handleDeleteScene(scene.id); }} onCancel={(e) => e?.stopPropagation()}>
                <button
                  onClick={e => e.stopPropagation()}
                  className={sInline.p3} style={{ visibility: selectedScene === scene.id ? 'visible' : 'hidden' }}
                 data-ui={uiClassTokens([sInline], (sInline.p3))}>
                  <DeleteOutlined />
                </button>
              </Popconfirm>
            </div>
          ))
        )}
      </div>

      {/* ═══════════════════ Characters ═══════════════════ */}
      <div className={sInline.c2} data-ui={uiClassTokens([sInline], (sInline.c2))}>
        <div className={sInline.c3} data-ui={uiClassTokens([sInline], (sInline.c3))}>
          <span className={sInline.c6} data-ui={uiClassTokens([sInline], (sInline.c6))}>
            {t('post.characters', '角色')}
          </span>
          <button
            onClick={() => {
              setEditingChar(null);
              setCharForm({ name: '', color: DEFAULT_CHAR_COLORS[characters.length % DEFAULT_CHAR_COLORS.length] });
              setShowCharModal(true);
            }}
            className={sInline.c7}
            title={t('post.addCharacter', '添加角色')}
           data-ui={uiClassTokens([sInline], (sInline.c7))}>
            <PlusOutlined />
          </button>
        </div>
        {characters.length === 0 ? (
          <div className={sInline.c8} data-ui={uiClassTokens([sInline], (sInline.c8))}>
            {t('post.noCharacters', '暂无角色')}
          </div>
        ) : (
          characters.map(char => (
            <div
              key={char.id}
              onClick={() => setSelectedChar(char.id === selectedChar ? null : char.id)}
              className={sInline.p4} style={{ color: selectedChar === char.id ? char.color : 'var(--text-tertiary)', fontWeight: selectedChar === char.id ? 500 : 400 }}
             data-ui={uiClassTokens([sInline], (sInline.p4))}>
              <span className={sInline.p5} style={{ background: char.color }}  data-ui={uiClassTokens([sInline], (sInline.p5))}/>
              <span className={sInline.c9} data-ui={uiClassTokens([sInline], (sInline.c9))}>{char.name}</span>
              <Popconfirm title={t('post.deleteConfirm', '确定删除？')} onConfirm={(e) => { e?.stopPropagation(); handleDeleteChar(char.id); }} onCancel={(e) => e?.stopPropagation()}>
                <button
                  onClick={e => e.stopPropagation()}
                  className={sInline.p3} style={{ visibility: selectedChar === char.id ? 'visible' : 'hidden' }}
                 data-ui={uiClassTokens([sInline], (sInline.p3))}>
                  <DeleteOutlined />
                </button>
              </Popconfirm>
            </div>
          ))
        )}
      </div>

      {/* ═══════════════════ Divider ═══════════════════ */}
      <div className={sInline.c10}  data-ui={uiClassTokens([sInline], (sInline.c10))}/>

      {/* ═══════════════════ Audio Category Filter ═══════════════════ */}
      <div className={sInline.c2} data-ui={uiClassTokens([sInline], (sInline.c2))}>
        <div className={sInline.c3} data-ui={uiClassTokens([sInline], (sInline.c3))}>
          <div className={sInline.c4} data-ui={uiClassTokens([sInline], (sInline.c4))}>
            <SoundOutlined className={sInline.c5} />
            <span className={sInline.c6} data-ui={uiClassTokens([sInline], (sInline.c6))}>
              {t('post.audioCategories', '用途分类')}
            </span>
          </div>
          {activeCategories.length > 0 && (
            <button
              onClick={clearCategoryFilter}
              className={sInline.c11}
              title={t('post.clearFilter', '清除筛选')}
             data-ui={uiClassTokens([sInline], (sInline.c11))}>
              <DeleteOutlined className={sInline.c12} />
              {t('post.clearFilter', '清除筛选')}
            </button>
          )}
        </div>

        <div className={sInline.c13} data-ui={uiClassTokens([sInline], (sInline.c13))}>
          {AUDIO_CATEGORIES.map(cat => {
            const isActive = activeCategories.includes(cat.key);
            return (
              <Tooltip
                key={cat.key}
                title={t(cat.descriptionKey, cat.descriptionFallback)}
                placement="top"
              >
                <div
                  onClick={() => toggleCategory(cat.key)}
                  className={sInline.p6} style={{ fontWeight: isActive ? 600 : 400, border: `1px solid ${isActive ? cat.color : 'var(--border-secondary, rgba(255,255,255,0.1))'}`, background: isActive ? `${cat.color}18` : 'transparent', color: isActive ? cat.color : 'var(--text-secondary)' }}
                 data-ui={uiClassTokens([sInline], (sInline.p6))}>
                  <span className={sInline.c14} data-ui={uiClassTokens([sInline], (sInline.c14))}>{cat.icon}</span>
                  <span>{t(cat.labelKey, cat.fallback)}</span>
                  {isActive && (
                    <span className={sInline.p7} style={{ background: cat.color }} data-ui={uiClassTokens([sInline], (sInline.p7))}>
                      &#10003;
                    </span>
                  )}
                </div>
              </Tooltip>
            );
          })}
        </div>

        {/* Active filter summary */}
        {activeCategories.length > 0 && (
          <div className={sInline.c15} data-ui={uiClassTokens([sInline], (sInline.c15))}>
            <InfoCircleOutlined className={sInline.c16} />
            <span>
              {t('post.filterActive', '当前筛选')}: {activeCategories.join(' / ')}
              {selectedScene && ` | ${t('post.scenes', '场次')}: ${scenes.find(s => s.id === selectedScene)?.name ?? ''}`}
              {selectedChar && ` | ${t('post.characters', '角色')}: ${characters.find(c => c.id === selectedChar)?.name ?? ''}`}
            </span>
          </div>
        )}
      </div>

      {/* ═══════════════════ Divider ═══════════════════ */}
      <div className={sInline.c10}  data-ui={uiClassTokens([sInline], (sInline.c10))}/>

      {/* ═══════════════════ Project Info ═══════════════════ */}
      <div className={sInline.c2} data-ui={uiClassTokens([sInline], (sInline.c2))}>
        <div className={sInline.c17} data-ui={uiClassTokens([sInline], (sInline.c17))}>
          <div className={sInline.c4} data-ui={uiClassTokens([sInline], (sInline.c4))}>
            <SettingOutlined className={sInline.c5} />
            <span className={sInline.c6} data-ui={uiClassTokens([sInline], (sInline.c6))}>
              {t('post.projectInfo', '项目信息')}
            </span>
          </div>
          <div className={sInline.c18} data-ui={uiClassTokens([sInline], (sInline.c18))}>
            <SaveOutlined className={sInline.c19} />
            <span>{t('post.autoSaved', '自动保存')}</span>
          </div>
        </div>

        {/* Project Name */}
        <div className={sInline.c20} data-ui={uiClassTokens([sInline], (sInline.c20))}>
          <label className={sInline.c21} data-ui={uiClassTokens([sInline], (sInline.c21))}>
            {t('post.projectName', '项目名称')}
          </label>
          <Input
            size="small"
            value={projectInfo.projectName}
            onChange={e => updateProjectInfo('projectName', e.target.value)}
            placeholder={t('post.projectNamePlaceholder', '输入项目名称')}
            style={{ fontSize: 12 }}
          />
        </div>

        {/* Frame Rate */}
        <div className={sInline.c20} data-ui={uiClassTokens([sInline], (sInline.c20))}>
          <label className={sInline.c21} data-ui={uiClassTokens([sInline], (sInline.c21))}>
            {t('post.frameRate', '帧率')}
          </label>
          <Select
            size="small"
            value={projectInfo.frameRate}
            onChange={val => updateProjectInfo('frameRate', val)}
            options={FRAME_RATE_OPTIONS}
            style={{ width: '100%', fontSize: 12 }}
            popupMatchSelectWidth={false}
          />
        </div>

        {/* Loudness Standard */}
        <div className={sInline.c22} data-ui={uiClassTokens([sInline], (sInline.c22))}>
          <label className={sInline.c21} data-ui={uiClassTokens([sInline], (sInline.c21))}>
            {t('post.loudnessStandard', '交付响度标准')}
          </label>
          <Select
            size="small"
            value={projectInfo.loudnessStandard}
            onChange={val => updateProjectInfo('loudnessStandard', val)}
            options={LOUDNESS_OPTIONS.map(o => o.value === 'custom' ? { ...o, label: tr('自定义', 'Custom') } : o)}
            style={{ width: '100%', fontSize: 12 }}
            popupMatchSelectWidth={false}
          />
        </div>

        {/* Custom Loudness (conditional) */}
        {projectInfo.loudnessStandard === 'custom' && (
          <div className={sInline.c20} data-ui={uiClassTokens([sInline], (sInline.c20))}>
            <label className={sInline.c21} data-ui={uiClassTokens([sInline], (sInline.c21))}>
              {t('post.customLoudness', '自定义响度 (LUFS)')}
            </label>
            <Input
              size="small"
              type="number"
              value={projectInfo.customLoudness}
              onChange={e => updateProjectInfo('customLoudness', e.target.value)}
              placeholder="-24"
              style={{ fontSize: 12 }}
              suffix="LUFS"
            />
          </div>
        )}

        {/* Loudness summary badge */}
        <div className={sInline.c23} data-ui={uiClassTokens([sInline], (sInline.c23))}>
          <div className={sInline.c24} data-ui={uiClassTokens([sInline], (sInline.c24))}>
            LU
          </div>
          <div className={sInline.c9} data-ui={uiClassTokens([sInline], (sInline.c9))}>
            <div className={sInline.c25} data-ui={uiClassTokens([sInline], (sInline.c25))}>
              {t('post.targetLoudness', '目标响度')}
            </div>
            <div className={sInline.c26} data-ui={uiClassTokens([sInline], (sInline.c26))}>
              {resolvedLoudness} LUFS
            </div>
          </div>
          {projectInfo.frameRate && (
            <div className={sInline.c27} data-ui={uiClassTokens([sInline], (sInline.c27))}>
              <div className={sInline.c25} data-ui={uiClassTokens([sInline], (sInline.c25))}>
                {t('post.frameRate', '帧率')}
              </div>
              <div className={sInline.c28} data-ui={uiClassTokens([sInline], (sInline.c28))}>
                {projectInfo.frameRate} fps
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ═══════════════════ Add Scene Modal ═══════════════════ */}
      <Modal
        title={editingScene ? t('post.editScene', '编辑场次') : t('post.addScene', '添加场次')}
        open={showSceneModal}
        onOk={handleAddScene}
        onCancel={() => setShowSceneModal(false)}
        okText={t('common.add', '添加')}
        cancelText={t('common.cancel', '取消')}
        width={360}
      >
        <div className={sInline.c29} data-ui={uiClassTokens([sInline], (sInline.c29))}>
          <Input
            value={sceneForm.name}
            onChange={e => setSceneForm(f => ({ ...f, name: e.target.value }))}
            placeholder={t('post.sceneNamePlaceholder', '场次名称，如：开场、追逐、高潮')}
            autoFocus
            onPressEnter={handleAddScene}
          />
          <div className={sInline.c30} data-ui={uiClassTokens([sInline], (sInline.c30))}>
            {DEFAULT_SCENE_COLORS.map(c => (
              <button
                key={c}
                onClick={() => setSceneForm(f => ({ ...f, color: c }))}
                className={sInline.p8} style={{ border: sceneForm.color === c ? '2px solid var(--text-primary)' : '2px solid transparent', background: c }}
               data-ui={uiClassTokens([sInline], (sInline.p8))}/>
            ))}
          </div>
        </div>
      </Modal>

      {/* ═══════════════════ Add Character Modal ═══════════════════ */}
      <Modal
        title={editingChar ? t('post.editCharacter', '编辑角色') : t('post.addCharacter', '添加角色')}
        open={showCharModal}
        onOk={handleAddChar}
        onCancel={() => setShowCharModal(false)}
        okText={t('common.add', '添加')}
        cancelText={t('common.cancel', '取消')}
        width={360}
      >
        <div className={sInline.c29} data-ui={uiClassTokens([sInline], (sInline.c29))}>
          <Input
            value={charForm.name}
            onChange={e => setCharForm(f => ({ ...f, name: e.target.value }))}
            placeholder={t('post.charNamePlaceholder', '角色名称，如：主角、旁白')}
            autoFocus
            onPressEnter={handleAddChar}
          />
          <div className={sInline.c30} data-ui={uiClassTokens([sInline], (sInline.c30))}>
            {DEFAULT_CHAR_COLORS.map(c => (
              <button
                key={c}
                onClick={() => setCharForm(f => ({ ...f, color: c }))}
                className={sInline.p8} style={{ border: charForm.color === c ? '2px solid var(--text-primary)' : '2px solid transparent', background: c }}
               data-ui={uiClassTokens([sInline], (sInline.p8))}/>
            ))}
          </div>
        </div>
      </Modal>
    </div>
  );
};

export default PostSceneEditor;
