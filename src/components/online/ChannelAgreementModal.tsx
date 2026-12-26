import { Checkbox } from 'antd';
import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useEffect, useRef, useState } from 'react';
import { useModalPresence } from '../../hooks/useModalPresence';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { CloseOutlined } from '@ant-design/icons';
import type { ChannelAgreement } from '@shared/constants/onlineChannels';
import { shake } from '../../utils/motion';
import s from '../../styles/components/channel-agreement-modal.module.css';

interface ChannelAgreementModalProps {
  open: boolean;
  agreement: ChannelAgreement;
  busy?: boolean;
  onAccept: () => void | Promise<void>;
  onDecline: () => void;
}

/**
 * Full-screen consent dialog for an online channel.
 * The confirm button stays locked until the checkbox is ticked; trying to
 * accept without ticking produces an elastic GSAP shake + inline hint.
 */
const ChannelAgreementModal: React.FC<ChannelAgreementModalProps> = ({
  open,
  agreement,
  busy = false,
  onAccept,
  onDecline,
}) => {
  const { i18n } = useTranslation();
  const [checked, setChecked] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const backdropRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const checkRowRef = useRef<HTMLDivElement>(null);
  const acceptRef = useRef<HTMLButtonElement>(null);

  // Reset consent state every time the dialog opens
  useEffect(() => {
    if (open) {
      setChecked(false);
      setInvalid(false);
    }
  }, [open]);

  // 全应用统一模态框进出场（与其它弹窗完全一致的曲线与时长）
  const { mounted, leaving } = useModalPresence(open);
  useFocusTrap({ active: mounted, containerRef: cardRef });

  // Esc = decline, body scroll lock while open
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        onDecline();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, busy, onDecline]);

  if (!mounted) return null;

  const lang: 'zh' | 'en' = (i18n.language || 'zh').toLowerCase().startsWith('zh') ? 'zh' : 'en';
  const t = (text: { zh: string; en: string }) => text[lang];

  const handleAcceptClick = async () => {
    if (busy) return;
    if (!checked) {
      setInvalid(true);
      shake(checkRowRef.current);
      acceptRef.current?.focus();
      return;
    }
    await onAccept();
  };

  return createPortal(
    <div
      ref={backdropRef}
      className={`${s.backdrop} sh-modal-backdrop`}
      data-modal-state={leaving ? 'leaving' : 'open'}
      role="presentation"
      onMouseDown={(e) => {
        if (!leaving && e.target === e.currentTarget && !busy) onDecline();
      }}
     data-ui={uiClassTokens([s], (`${s.backdrop} sh-modal-backdrop`))}>
      <div
        ref={cardRef}
        tabIndex={-1}
        className={`${s.card} sh-modal-card`}
        data-modal-state={leaving ? 'leaving' : 'open'}
        role="dialog"
        aria-modal="true"
        aria-labelledby="channel-agreement-title"
        onMouseDown={(e) => e.stopPropagation()}
       data-ui={uiClassTokens([s], (`${s.card} sh-modal-card`))}>
        <div className={s.hero} data-ui={uiClassTokens([s], (s.hero))}>
          <div className={s.heroGlow}  data-ui={uiClassTokens([s], (s.heroGlow))}/>
          <div className={s.heroBadge} aria-hidden="true" data-ui={uiClassTokens([s], (s.heroBadge))}><svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3l7.5 3v5.5c0 4.6-3.1 7.9-7.5 9.5-4.4-1.6-7.5-4.9-7.5-9.5V6L12 3z"/><path d="M9 12.5l2 2 4-4.5"/></svg></div>
          <div className={s.heroText} data-ui={uiClassTokens([s], (s.heroText))}>
            <h2 id="channel-agreement-title" className={s.title} data-ui={uiClassTokens([s], (s.title))}>{t(agreement.title)}</h2>
            <p className={s.subtitle} data-ui={uiClassTokens([s], (s.subtitle))}>{t(agreement.subtitle)}</p>
            <span className={s.versionPill} data-ui={uiClassTokens([s], (s.versionPill))}>
              v{agreement.version} · {agreement.updatedAt}
            </span>
          </div>
          <button
            type="button"
            className={s.closeBtn}
            aria-label={lang === 'zh' ? '关闭' : 'Close'}
            onClick={() => { if (!busy) onDecline(); }}
           data-ui={uiClassTokens([s], (s.closeBtn))}>
            <CloseOutlined />
          </button>
        </div>

        <div ref={bodyRef} className={s.body} tabIndex={0} aria-label={t(agreement.title)} data-ui={uiClassTokens([s], (s.body))}>
          {agreement.sections.map((section, idx) => (
            <div className={s.section} key={idx} data-agreement-section data-ui={uiClassTokens([s], (s.section))}>
              <div className={s.sectionHeading} data-ui={uiClassTokens([s], (s.sectionHeading))}>{t(section.heading)}</div>
              <p className={s.sectionBody} data-ui={uiClassTokens([s], (s.sectionBody))}>{t(section.body)}</p>
            </div>
          ))}
        </div>

        <div className={s.footer} data-ui={uiClassTokens([s], (s.footer))}>
          <p className={s.footerNote} data-agreement-footer data-ui={uiClassTokens([s], (s.footerNote))}>{t(agreement.footer)}</p>
          <div
            ref={checkRowRef}
            className={`${s.checkRow} ${invalid && !checked ? s.checkRowInvalid : ''}`}
            data-agreement-footer
           data-ui={uiClassTokens([s], (`${s.checkRow} ${invalid && !checked ? s.checkRowInvalid : ''}`))}>
            <Checkbox
              className={s.checkInput}
              checked={checked}
              onChange={(e) => {
                setChecked(e.target.checked);
                if (e.target.checked) setInvalid(false);
              }}
            >
              <span className={s.checkLabel} data-ui={uiClassTokens([s], (s.checkLabel))}>{t(agreement.checkboxLabel)}</span>
            </Checkbox>
          </div>
          {invalid && !checked && (
            <div className={s.checkHint} role="alert" data-ui={uiClassTokens([s], (s.checkHint))}>
              {lang === 'zh' ? '请先勾选同意协议后再继续' : 'Please tick the checkbox to accept the terms first.'}
            </div>
          )}
          <div className={s.actions} data-agreement-footer data-ui={uiClassTokens([s], (s.actions))}>
            <button type="button" className={s.declineBtn} onClick={onDecline} disabled={busy} data-ui={uiClassTokens([s], (s.declineBtn))}>
              {t(agreement.declineLabel)}
            </button>
            <button
              ref={acceptRef}
              type="button"
              className={s.acceptBtn}
              onClick={handleAcceptClick}
              disabled={busy}
              data-agreement-accept={checked ? 'ready' : 'locked'}
             data-ui={uiClassTokens([s], (s.acceptBtn))}>
              {busy
                ? (lang === 'zh' ? '正在启用…' : 'Enabling…')
                : t(agreement.acceptLabel)}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
};

export default ChannelAgreementModal;
