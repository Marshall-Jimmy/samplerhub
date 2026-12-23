import React from 'react';
import { Modal } from 'antd';
import {
  QuestionCircleOutlined,
  SearchOutlined,
  DragOutlined,
  SoundOutlined,
  FolderOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

interface HelpModalProps { open: boolean; onClose: () => void; }

const HelpModal: React.FC<HelpModalProps> = ({ open, onClose }) => {
  const { t } = useTranslation();

  const cardStyle: React.CSSProperties = {
    display: 'flex', gap: 11, alignItems: 'flex-start',
    padding: '12px 13px', borderRadius: 11,
    background: 'var(--bg-base)', border: '1px solid var(--border-subtle)',
  };
  const iconBox: React.CSSProperties = {
    width: 32, height: 32, borderRadius: 9, flexShrink: 0,
    background: 'var(--brand-soft)', color: 'var(--brand-primary)',
    display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 15,
  };

  const row: React.CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '7px 0', borderBottom: '1px solid var(--border-subtle)' };

  return (
    <Modal
      title={
        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
          <QuestionCircleOutlined style={{ color: 'var(--brand-primary)' }} />
          <span>{t('help.title')}</span>
        </div>
      }
      open={open}
      onCancel={onClose}
      footer={null}
      width={780}
    >
      <div style={{ display: 'grid', gridTemplateColumns: '1.15fr 1fr', gap: 22 }}>
        {/* Left: Quick start */}
        <div>
          <h3 style={{ fontSize: 11.5, fontWeight: 650, color: 'var(--text-tertiary)', marginBottom: 10, letterSpacing: '0.06em', textTransform: 'uppercase' }}>
            {t('help.quickStart')}
          </h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {[
              { icon: <FolderOutlined />, title: t('help.addSampleFolder'), desc: t('help.addSampleFolderDesc') },
              { icon: <SearchOutlined />, title: t('help.searchAndFilter'), desc: t('help.searchAndFilterDesc') },
              { icon: <SoundOutlined />, title: t('help.previewPlay'), desc: t('help.previewPlayDesc') },
              { icon: <DragOutlined />, title: t('help.dragToDaw'), desc: t('help.dragToDawDesc') },
            ].map((item, i) => (
              <div key={i} style={cardStyle}>
                <span style={iconBox}>{item.icon}</span>
                <div>
                  <p style={{ fontSize: 13, color: 'var(--text-primary)', margin: 0, fontWeight: 600 }}>{item.title}</p>
                  <p style={{ fontSize: 11.5, color: 'var(--text-tertiary)', margin: '3px 0 0', lineHeight: 1.5 }}>{item.desc}</p>
                </div>
              </div>
            ))}
          </div>

          <h3 style={{ fontSize: 11.5, fontWeight: 650, color: 'var(--text-tertiary)', margin: '18px 0 10px', letterSpacing: '0.06em', textTransform: 'uppercase' }}>
            {t('help.supportedFormats')}
          </h3>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {['WAV', 'MP3', 'FLAC', 'OGG', 'AAC', 'AIFF', 'M4A', 'WMA'].map(fmt => (
              <span key={fmt} style={{
                padding: '3px 10px', borderRadius: 6, background: 'var(--bg-base)',
                border: '1px solid var(--border-subtle)', fontSize: 11,
                fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--text-secondary)',
              }}>{fmt}</span>
            ))}
          </div>
        </div>

        {/* Right: Shortcuts */}
        <div style={{ background: 'var(--bg-base)', border: '1px solid var(--border-subtle)', borderRadius: 12, padding: '12px 16px', alignSelf: 'start' }}>
          <h3 style={{ fontSize: 11.5, fontWeight: 650, color: 'var(--text-tertiary)', margin: '0 0 6px', letterSpacing: '0.06em', textTransform: 'uppercase' }}>
            {t('help.keyboardShortcuts')}
          </h3>
          {[
            { label: t('help.shortcutPlayPause'), keys: ['Space'] },
            { label: t('help.shortcutSearch'), keys: ['Ctrl', 'F'] },
            { label: t('help.shortcutPrev'), keys: ['Ctrl', '←'] },
            { label: t('help.shortcutNext'), keys: ['Ctrl', '→'] },
            { label: t('help.shortcutVolumeUp'), keys: ['Ctrl', '↑'] },
            { label: t('help.shortcutVolumeDown'), keys: ['Ctrl', '↓'] },
          ].map((s, i, arr) => (
            <div key={i} style={{ ...row, borderBottom: i === arr.length - 1 ? 'none' : row.borderBottom }}>
              <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{s.label}</span>
              <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                {s.keys.map((k, ki) => <kbd key={ki}>{k}</kbd>)}
              </div>
            </div>
          ))}
        </div>
      </div>
    </Modal>
  );
};

export default HelpModal;
