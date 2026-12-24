import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useState } from 'react';
import s from './CollapsibleSection.module.css';

interface CollapsibleSectionProps {
  title: string;
  icon?: React.ReactNode;
  children: React.ReactNode;
  defaultOpen?: boolean;
}

const CollapsibleSection: React.FC<CollapsibleSectionProps> = ({ title, icon, children, defaultOpen = false }) => {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <section>
      <div
        onClick={() => setOpen(!open)}
        className={s.p1} style={{ marginBottom: open ? 12 : 0 }}
       data-ui={uiClassTokens([s], (s.p1))}>
        {icon}
        <span className={s.c1} data-ui={uiClassTokens([s], (s.c1))}>{title}</span>
        <span className={s.p2} style={{ transform: open ? 'rotate(90deg)' : 'rotate(0deg)' }} data-ui={uiClassTokens([s], (s.p2))}>
          {'\u25B6'}
        </span>
      </div>
      {open && children}
    </section>
  );
};

export default CollapsibleSection;
