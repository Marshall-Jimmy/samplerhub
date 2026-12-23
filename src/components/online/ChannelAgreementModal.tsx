import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { CloseOutlined } from '@ant-design/icons';
import type { ChannelAgreement } from '@shared/constants/onlineChannels';
import { gsap, motionEnabled, shake, MOTION_EASE } from '../../utils/motion';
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
  const checkRowRef = useRef<HTMLLabelElement>(null);
  const acceptRef = useRef<HTMLButtonElement>(null);

  // Reset consent state every time the dialog opens
  useEffect(() => {
    if (open) {
      setChecked(false);
      setInvalid(false);
    }
  }, [open]);

  // GSAP entrance: backdrop fade + card flip-up + staggered sections
  useLayoutEffect(() => {
    if (!open || !cardRef.current || !backdropRef.current) return;
    const card = cardRef.current;
    const backdrop = backdropRef.current;
    const ctx = gsap.context(() => {
      if (!motionEnabled()) return;
      gsap.fromTo(backdrop, { opacity: 0 }, { opacity: 1, duration: 0.24, ease: 'power2.out' });
      gsap.fromTo(
        card,
        { opacity: 0, y: 34, scale: 0.94, rotateX: 9 },
        {
          opacity: 1,
          y: 0,
          scale: 1,
          rotateX: 0,
          duration: 0.56,
          ease: MOTION_EASE.expo,
          clearProps: 'transform,opacity',
        },
      );
      gsap.fromTo(
        bodyRef.current?.querySelectorAll('[data-agreement-section]') ?? [],
        { opacity: 0, y: 10 },
        { opacity: 1, y: 0, duration: 0.34, stagger: 0.045, delay: 0.12, ease: MOTION_EASE.out, clearProps: 'transform,opacity' },
      );
      gsap.fromTo(
        card.querySelectorAll('[data-agreement-footer]'),
        { opacity: 0, y: 8 },
        { opacity: 1, y: 0, duration: 0.3, stagger: 0.05, delay: 0.22, ease: MOTION_EASE.out, clearProps: 'transform,opacity' },
      );
    }, cardRef);
    return () => ctx.revert();
  }, [open]);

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

  if (!open) return null;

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
      className={s.backdrop}
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onDecline();
      }}
    >
      <div
        ref={cardRef}
        className={s.card}
        role="dialog"
        aria-modal="true"
        aria-labelledby="channel-agreement-title"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className={s.hero}>
          <div className={s.heroGlow} />
          <div className={s.heroBadge} aria-hidden="true"><svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3l7.5 3v5.5c0 4.6-3.1 7.9-7.5 9.5-4.4-1.6-7.5-4.9-7.5-9.5V6L12 3z"/><path d="M9 12.5l2 2 4-4.5"/></svg></div>
          <div className={s.heroText}>
            <h2 id="channel-agreement-title" className={s.title}>{t(agreement.title)}</h2>
            <p className={s.subtitle}>{t(agreement.subtitle)}</p>
            <span className={s.versionPill}>
              v{agreement.version} · {agreement.updatedAt}
            </span>
          </div>
          <button
            type="button"
            className={s.closeBtn}
            aria-label={lang === 'zh' ? '关闭' : 'Close'}
            onClick={() => { if (!busy) onDecline(); }}
          >
            <CloseOutlined />
          </button>
        </div>

        <div ref={bodyRef} className={s.body} tabIndex={0} aria-label={t(agreement.title)}>
          {agreement.sections.map((section, idx) => (
            <div className={s.section} key={idx} data-agreement-section>
              <div className={s.sectionHeading}>{t(section.heading)}</div>
              <p className={s.sectionBody}>{t(section.body)}</p>
            </div>
          ))}
        </div>

        <div className={s.footer}>
          <p className={s.footerNote} data-agreement-footer>{t(agreement.footer)}</p>
          <label
            ref={checkRowRef}
            className={`${s.checkRow} ${invalid && !checked ? s.checkRowInvalid : ''}`}
            data-agreement-footer
          >
            <input
              type="checkbox"
              className={s.checkInput}
              checked={checked}
              onChange={(e) => {
                setChecked(e.target.checked);
                if (e.target.checked) setInvalid(false);
              }}
            />
            <span className={s.checkLabel}>{t(agreement.checkboxLabel)}</span>
          </label>
          {invalid && !checked && (
            <div className={s.checkHint} role="alert">
              {lang === 'zh' ? '请先勾选同意协议后再继续' : 'Please tick the checkbox to accept the terms first.'}
            </div>
          )}
          <div className={s.actions} data-agreement-footer>
            <button type="button" className={s.declineBtn} onClick={onDecline} disabled={busy}>
              {t(agreement.declineLabel)}
            </button>
            <button
              ref={acceptRef}
              type="button"
              className={s.acceptBtn}
              onClick={handleAcceptClick}
              disabled={busy}
              data-agreement-accept={checked ? 'ready' : 'locked'}
            >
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
