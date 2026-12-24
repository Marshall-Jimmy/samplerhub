import { uiClassTokens } from '../../utils/uiClassTokens'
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
import sInline from './HelpModal.module.css';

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
        <div className={sInline.c1} data-ui={uiClassTokens([sInline], (sInline.c1))}>
          <QuestionCircleOutlined className={sInline.c2} />
          <span>{t('help.title')}</span>
        </div>
      }
      open={open}
      onCancel={onClose}
      footer={null}
      width={780}
    >
      <div className={sInline.c3} data-ui={uiClassTokens([sInline], (sInline.c3))}>
        {/* Left: Quick start */}
        <div>
          <h3 className={sInline.c4} data-ui={uiClassTokens([sInline], (sInline.c4))}>
            {t('help.quickStart')}
          </h3>
          <div className={sInline.c5} data-ui={uiClassTokens([sInline], (sInline.c5))}>
            {[
              { icon: <FolderOutlined />, title: t('help.addSampleFolder'), desc: t('help.addSampleFolderDesc') },
              { icon: <SearchOutlined />, title: t('help.searchAndFilter'), desc: t('help.searchAndFilterDesc') },
              { icon: <SoundOutlined />, title: t('help.previewPlay'), desc: t('help.previewPlayDesc') },
              { icon: <DragOutlined />, title: t('help.dragToDaw'), desc: t('help.dragToDawDesc') },
            ].map((item, i) => (
              <div key={i} style={cardStyle}>
                <span style={iconBox}>{item.icon}</span>
                <div>
                  <p className={sInline.c6} data-ui={uiClassTokens([sInline], (sInline.c6))}>{item.title}</p>
                  <p className={sInline.c7} data-ui={uiClassTokens([sInline], (sInline.c7))}>{item.desc}</p>
                </div>
              </div>
            ))}
          </div>

          <h3 className={sInline.c8} data-ui={uiClassTokens([sInline], (sInline.c8))}>
            {t('help.supportedFormats')}
          </h3>
          <div className={sInline.c9} data-ui={uiClassTokens([sInline], (sInline.c9))}>
            {['WAV', 'MP3', 'FLAC', 'OGG', 'AAC', 'AIFF', 'M4A', 'WMA', 'MIDI'].map(fmt => (
              <span key={fmt} className={sInline.c10} data-ui={uiClassTokens([sInline], (sInline.c10))}>{fmt}</span>
            ))}
          </div>
        </div>

        {/* Right: Shortcuts */}
        <div className={sInline.c11} data-ui={uiClassTokens([sInline], (sInline.c11))}>
          <h3 className={sInline.c12} data-ui={uiClassTokens([sInline], (sInline.c12))}>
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
              <span className={sInline.c13} data-ui={uiClassTokens([sInline], (sInline.c13))}>{s.label}</span>
              <div className={sInline.c14} data-ui={uiClassTokens([sInline], (sInline.c14))}>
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
