import { logger } from '../../utils/logger';
import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useState, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { useSettingsStore } from '../../stores/settingsStore';
import { useProfileStore } from '../../stores/profileStore';
import { ipcClient } from '../../services/ipcClient';
import {
  SoundOutlined, AppstoreOutlined, VideoCameraOutlined,
  FolderOpenOutlined, FolderOutlined, CheckOutlined, LeftOutlined,
} from '@ant-design/icons';
import sInline from './Onboarding.module.css';
import brandIconDark from '../../assets/brand-icon.png';
import brandIconLight from '../../assets/brand-icon-light.png';

const WaveformHeroMark = () => {
  const theme = useSettingsStore(st => st.theme);
  const isDark = typeof document !== 'undefined'
    ? document.documentElement.getAttribute('data-theme') === 'glass-dark'
    : theme === 'glass-dark';
  return (
    <img
      src={isDark ? brandIconDark : brandIconLight}
      width="108"
      height="108"
      alt=""
      draggable={false}
      style={{ display: 'block', width: 108, height: 108 }}
    />
  );
};

const LANGUAGES = [
  { code: 'zh-CN', label: '中文', short: '中' },
  { code: 'en', label: 'English', short: 'EN' },
  { code: 'ja', label: '日本語', short: '日' },
  { code: 'ko', label: '한국어', short: '한' },
  { code: 'fr', label: 'Français', short: 'FR' },
  { code: 'de', label: 'Deutsch', short: 'DE' },
  { code: 'es', label: 'Español', short: 'ES' },
  { code: 'pt-BR', label: 'Português', short: 'PT' },
  { code: 'ru', label: 'Русский', short: 'RU' },
  { code: 'it', label: 'Italiano', short: 'IT' },
  { code: 'ug', label: 'ئۇيغۇرچە', short: 'UG' },
];

const MODES = [
  {
    id: 'music' as const,
    icon: <SoundOutlined />,
    gradient: 'from-indigo-500 via-purple-500 to-pink-500',
  },
  {
    id: 'game' as const,
    icon: <AppstoreOutlined />,
    gradient: 'from-emerald-500 via-teal-500 to-cyan-500',
  },
  {
    id: 'post' as const,
    icon: <VideoCameraOutlined />,
    gradient: 'from-orange-500 via-amber-500 to-yellow-500',
  },
];

const TOTAL_STEPS = 4;

const slideVariants = {
  enter: (direction: number) => ({
    x: direction > 0 ? 300 : -300,
    opacity: 0,
    scale: 0.95,
  }),
  center: {
    x: 0,
    opacity: 1,
    scale: 1,
  },
  exit: (direction: number) => ({
    x: direction < 0 ? 300 : -300,
    opacity: 0,
    scale: 0.95,
  }),
};

const Onboarding: React.FC<{ onComplete: () => void }> = ({ onComplete }) => {
  const { i18n: i18nInstance } = useTranslation();
  const [step, setStep] = useState(0);
  const [direction, setDirection] = useState(1);
  const [selectedLang, setSelectedLang] = useState(
    i18nInstance.resolvedLanguage || i18nInstance.language || 'zh-CN'
  );
  const [selectedMode, setSelectedMode] = useState<'music' | 'game' | 'post'>('music');
  const [addedFolders, setAddedFolders] = useState<string[]>([]);
  const [isAdding, setIsAdding] = useState(false);
  const setHasCompletedOnboarding = useSettingsStore((s: any) => s.setHasCompletedOnboarding);
  const setAppMode = useProfileStore((s: any) => s.setAppMode);

  const goNext = useCallback(() => {
    setDirection(1);
    if (step < TOTAL_STEPS - 1) {
      setStep(step + 1);
    } else {
      // Final step - complete onboarding
      setHasCompletedOnboarding(true);
      setAppMode(selectedMode);
      onComplete();
    }
  }, [step, selectedMode, setHasCompletedOnboarding, setAppMode, onComplete]);

  const goBack = useCallback(() => {
    setDirection(-1);
    setStep(Math.max(0, step - 1));
  }, [step]);

  const handleSelectLang = useCallback((code: string) => {
    setSelectedLang(code);
    i18nInstance.changeLanguage(code);
  }, [i18nInstance]);

  const handleAddFolder = useCallback(async () => {
    setIsAdding(true);
    try {
      const result = await ipcClient.openFoldersDialog();
      if (result && result.length > 0) {
        for (const folder of result) {
          if (!addedFolders.includes(folder)) {
            await ipcClient.addWatchedFolder(folder);
            setAddedFolders((prev) => [...prev, folder]);
          }
        }
      }
    } catch (err) {
      logger.error('[Onboarding] Failed to add folder:', err);
    } finally {
      setIsAdding(false);
    }
  }, [addedFolders]);

  const progress = ((step + 1) / TOTAL_STEPS) * 100;

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.4 }}
      className={sInline.c1}
    >
      {/* Animated background gradient */}
      <div className={sInline.c2}  data-ui={uiClassTokens([sInline], (sInline.c2))}/>

      {/* Content container */}
      <div className={sInline.c3} data-ui={uiClassTokens([sInline], (sInline.c3))}>
        {/* Progress bar */}
        <div className={sInline.c4} data-ui={uiClassTokens([sInline], (sInline.c4))}>
          <motion.div
            initial={{ width: '25%' }}
            animate={{ width: `${progress}%` }}
            transition={{ duration: 0.4, ease: 'easeInOut' }}
            className={sInline.c5}
          />
        </div>

        {/* Step indicator dots */}
        <div className={sInline.c6} data-ui={uiClassTokens([sInline], (sInline.c6))}>
          {Array.from({ length: TOTAL_STEPS }).map((_, i) => (
            <motion.div
              key={i}
              animate={{
                width: i === step ? 24 : 8,
                background: i <= step ? 'var(--brand-primary)' : 'var(--border-default)',
              }}
              transition={{ duration: 0.3 }}
              className={sInline.c7}
            />
          ))}
        </div>

        {/* Step content */}
        <AnimatePresence mode="wait" custom={direction}>
          <motion.div
            key={step}
            custom={direction}
            variants={slideVariants}
            initial="enter"
            animate="center"
            exit="exit"
            transition={{ duration: 0.35, ease: [0.25, 0.46, 0.45, 0.94] }}
          >
            {step === 0 && (
              <WelcomeStep onNext={goNext} />
            )}
            {step === 1 && (
              <LanguageStep
                selectedLang={selectedLang}
                onSelect={handleSelectLang}
                onNext={goNext}
                onBack={goBack}
              />
            )}
            {step === 2 && (
              <ModeStep
                selectedMode={selectedMode}
                onSelect={setSelectedMode}
                onNext={goNext}
                onBack={goBack}
              />
            )}
            {step === 3 && (
              <FolderStep
                addedFolders={addedFolders}
                isAdding={isAdding}
                onAdd={handleAddFolder}
                onNext={goNext}
                onBack={goBack}
              />
            )}
          </motion.div>
        </AnimatePresence>
      </div>
    </motion.div>
  );
};

/* ─── Step Components ─── */

const WelcomeStep: React.FC<{ onNext: () => void }> = ({ onNext }) => {
  const { t } = useTranslation();
  return (
    <div className={sInline.c8} data-ui={uiClassTokens([sInline], (sInline.c8))}>
      {/* Logo / Icon */}
      <motion.div
        initial={{ scale: 0.5, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ duration: 0.6, ease: 'backOut', delay: 0.1 }}
        className={sInline.c9}
      >
        <WaveformHeroMark />
      </motion.div>

      <motion.h1
        initial={{ y: 20, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ delay: 0.2 }}
        className={sInline.c10}
      >
        {t('onboarding.welcome.title', "Jima's SamplerHub")}
      </motion.h1>

      <motion.p
        initial={{ y: 20, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ delay: 0.3 }}
        className={sInline.c11}
      >
        {t('onboarding.welcome.subtitle', 'Your intelligent sample management workstation')}
      </motion.p>

      <motion.p
        initial={{ y: 20, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ delay: 0.4 }}
        className={sInline.c12}
      >
        {t('onboarding.welcome.description', 'Scan, classify, search, and play your samples with AI-powered tools. Let\'s get you set up.')}
      </motion.p>

      <motion.div
        initial={{ y: 20, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ delay: 0.5 }}
      >
        <button
          onClick={onNext}
          className={sInline.c13}
          onMouseEnter={(e) => {
            (e.currentTarget as HTMLElement).style.transform = 'translateY(-2px)';
            (e.currentTarget as HTMLElement).style.boxShadow = '0 8px 30px color-mix(in srgb, var(--brand-primary) 36%, transparent)';
          }}
          onMouseLeave={(e) => {
            (e.currentTarget as HTMLElement).style.transform = 'translateY(0)';
            (e.currentTarget as HTMLElement).style.boxShadow = '0 4px 20px color-mix(in srgb, var(--brand-primary) 26%, transparent)';
          }}
         data-ui={uiClassTokens([sInline], (sInline.c13))}>
          {t('onboarding.common.getStarted', 'Get Started')}
        </button>
      </motion.div>
    </div>
  );
};

const LanguageStep: React.FC<{
  selectedLang: string;
  onSelect: (code: string) => void;
  onNext: () => void;
  onBack: () => void;
}> = ({ selectedLang, onSelect, onNext, onBack }) => {
  const { t } = useTranslation();
  return (
    <div>
      <h2 className={sInline.c14} data-ui={uiClassTokens([sInline], (sInline.c14))}>
        {t('onboarding.language.title', 'Choose Your Language')}
      </h2>
      <p className={sInline.c15} data-ui={uiClassTokens([sInline], (sInline.c15))}>
        {t('onboarding.language.subtitle', 'Select your preferred language. You can change it later in settings.')}
      </p>

      <div className={sInline.c16} data-ui={uiClassTokens([sInline], (sInline.c16))}>
        {LANGUAGES.map((lang) => {
          const isSelected = selectedLang === lang.code;
          return (
            <motion.button
              key={lang.code}
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.98 }}
              onClick={() => onSelect(lang.code)}
              className={sInline.p1} style={{ color: isSelected ? 'var(--brand-primary)' : 'var(--text-primary)', background: isSelected ? 'var(--brand-soft)' : 'var(--bg-surface)', border: `1.5px solid ${isSelected ? 'var(--brand-primary)' : 'var(--border-default)'}` }}
            >
              <span className={sInline.c17} data-ui={uiClassTokens([sInline], (sInline.c17))}>{lang.short}</span>
              <span style={{ fontWeight: isSelected ? 600 : 400 }}>{lang.label}</span>
            </motion.button>
          );
        })}
      </div>

      <StepButtons onNext={onNext} onBack={onBack} nextLabel={t('onboarding.common.next', 'Next')} />
    </div>
  );
};

const ModeStep: React.FC<{
  selectedMode: 'music' | 'game' | 'post';
  onSelect: (mode: 'music' | 'game' | 'post') => void;
  onNext: () => void;
  onBack: () => void;
}> = ({ selectedMode, onSelect, onNext, onBack }) => {
  const { t } = useTranslation();
  return (
    <div>
      <h2 className={sInline.c14} data-ui={uiClassTokens([sInline], (sInline.c14))}>
        {t('onboarding.mode.title', 'Select Your Mode')}
      </h2>
      <p className={sInline.c15} data-ui={uiClassTokens([sInline], (sInline.c15))}>
        {t('onboarding.mode.subtitle', 'Choose the workflow that fits your needs. You can switch later.')}
      </p>

      <div className={sInline.c18} data-ui={uiClassTokens([sInline], (sInline.c18))}>
        {MODES.map((mode) => {
          const isSelected = selectedMode === mode.id;
          return (
            <motion.button
              key={mode.id}
              whileHover={{ scale: 1.01 }}
              whileTap={{ scale: 0.99 }}
              onClick={() => onSelect(mode.id)}
              className={sInline.p2} style={{ background: isSelected ? 'var(--bg-elevated)' : 'var(--bg-surface)', border: `1.5px solid ${isSelected ? 'var(--brand-primary)' : 'var(--border-default)'}`, boxShadow: isSelected ? '0 4px 20px color-mix(in srgb, var(--brand-primary) 12%, transparent)' : 'none' }}
            >
              <div className={sInline.p3} style={{ background: `linear-gradient(135deg, ${isSelected ? 'var(--brand-primary)' : 'var(--border-default)'}, ${isSelected ? 'var(--brand-accent)' : 'var(--border-subtle)'})` }} data-ui={uiClassTokens([sInline], (sInline.p3))}>
                <span className={sInline.c19} data-ui={uiClassTokens([sInline], (sInline.c19))}>{mode.icon}</span>
              </div>
              <div className={sInline.c20} data-ui={uiClassTokens([sInline], (sInline.c20))}>
                <div className={sInline.c21} data-ui={uiClassTokens([sInline], (sInline.c21))}>
                  {t(`onboarding.mode.${mode.id}.label`, mode.id === 'music' ? 'Music Production' : mode.id === 'game' ? 'Game Audio' : 'Post Production')}
                </div>
                <div className={sInline.c22} data-ui={uiClassTokens([sInline], (sInline.c22))}>
                  {t(`onboarding.mode.${mode.id}.desc`, mode.id === 'music' ? 'Manage samples for music production' : mode.id === 'game' ? 'Organize game sound effects & SFX' : 'Handle post-production audio')}
                </div>
              </div>
              {isSelected && (
                <motion.div
                  initial={{ scale: 0 }}
                  animate={{ scale: 1 }}
                  className={sInline.c23}
                >
                  ✓
                </motion.div>
              )}
            </motion.button>
          );
        })}
      </div>

      <StepButtons onNext={onNext} onBack={onBack} nextLabel={t('onboarding.common.next', 'Next')} />
    </div>
  );
};

const FolderStep: React.FC<{
  addedFolders: string[];
  isAdding: boolean;
  onAdd: () => void;
  onNext: () => void;
  onBack: () => void;
}> = ({ addedFolders, isAdding, onAdd, onNext, onBack }) => {
  const { t } = useTranslation();
  return (
    <div>
      <h2 className={sInline.c14} data-ui={uiClassTokens([sInline], (sInline.c14))}>
        {t('onboarding.folder.title', 'Add Your Sample Library')}
      </h2>
      <p className={sInline.c15} data-ui={uiClassTokens([sInline], (sInline.c15))}>
        {t('onboarding.folder.subtitle', 'Select folders containing your audio samples. You can add more later.')}
      </p>

      <p className={sInline.onlineNotice} data-ui={uiClassTokens([sInline], (sInline.onlineNotice))}>
        {t('onboarding.folder.onlineNotice')}
      </p>

      {/* Add folder button */}
      <motion.button
        whileHover={{ scale: 1.01 }}
        whileTap={{ scale: 0.99 }}
        onClick={onAdd}
        disabled={isAdding}
        className={sInline.p4} style={{ cursor: isAdding ? 'wait' : 'pointer' }}
      >
        <span className={sInline.c24} data-ui={uiClassTokens([sInline], (sInline.c24))}><FolderOpenOutlined /></span>
        <span>
          {isAdding
            ? t('onboarding.folder.adding', 'Adding...')
            : t('onboarding.folder.clickToAdd', 'Click to add sample folders')
          }
        </span>
      </motion.button>

      {/* Added folders list */}
      {addedFolders.length > 0 && (
        <div className={sInline.c25} data-ui={uiClassTokens([sInline], (sInline.c25))}>
          {addedFolders.map((folder) => (
            <div
              key={folder}
              className={sInline.c26}
             data-ui={uiClassTokens([sInline], (sInline.c26))}>
              <span className={sInline.c27} data-ui={uiClassTokens([sInline], (sInline.c27))}><FolderOutlined /></span>
              <span className={sInline.c28} data-ui={uiClassTokens([sInline], (sInline.c28))}>
                {folder}
              </span>
              <motion.span
                initial={{ scale: 0 }}
                animate={{ scale: 1 }}
                className={sInline.c29}><CheckOutlined /></motion.span>
            </div>
          ))}
        </div>
      )}

      <StepButtons
        onNext={onNext}
        onBack={onBack}
        nextLabel={t('onboarding.common.finish', 'Start Using')}
        showSkip={false}
      />
    </div>
  );
};

const StepButtons: React.FC<{
  onNext: () => void;
  onBack: () => void;
  nextLabel: string;
  showSkip?: boolean;
}> = ({ onNext, onBack, nextLabel, showSkip: _showSkip = true }) => {
  const { t } = useTranslation();
  return (
  <div className={sInline.c30} data-ui={uiClassTokens([sInline], (sInline.c30))}>
    <button
      type="button"
      onClick={onBack}
      className={sInline.c31}
     data-ui={uiClassTokens([sInline], (sInline.c31))}>
      <LeftOutlined className={sInline.c32} /> {t('onboarding.common.back', '上一步')}
    </button>
    <button
      onClick={onNext}
      className={sInline.c33}
      onMouseEnter={(e) => {
        (e.currentTarget as HTMLElement).style.transform = 'translateY(-1px)';
      }}
      onMouseLeave={(e) => {
        (e.currentTarget as HTMLElement).style.transform = 'translateY(0)';
      }}
     data-ui={uiClassTokens([sInline], (sInline.c33))}>
      {nextLabel}
    </button>
  </div>
  );
};

export default Onboarding;
