import React, { useRef } from 'react';
import s from './Fader.module.css';

export interface FaderProps {
  value: number;
  min?: number;
  max?: number;
  defaultValue: number;
  onChange: (value: number) => void;
  ariaLabel: string;
  meterRef?: (el: HTMLDivElement | null) => void;
}

export const formatDb = (v: number): string => {
  if (v <= 0.001) return '-∞';
  const db = 20 * Math.log10(v);
  return (db > 0 ? '+' : '') + db.toFixed(1);
};

export const Fader: React.FC<FaderProps> = ({
  value,
  min = 0,
  max = 1,
  defaultValue,
  onChange,
  ariaLabel,
  meterRef,
}) => {
  const trackRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef(false);

  const clamp = (v: number) => Math.max(min, Math.min(max, v));
  const pct = Math.max(0, Math.min(1, (value - min) / (max - min)));

  const setFromClientY = (clientY: number) => {
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 7; // half of 14px handle height
    const usable = Math.max(1, rect.height - pad * 2);
    const rel = 1 - (clientY - rect.top - pad) / usable;
    const next = min + Math.max(0, Math.min(1, rel)) * (max - min);
    onChange(Math.round(next * 100) / 100);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    dragRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    setFromClientY(e.clientY);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    setFromClientY(e.clientY);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    dragRef.current = false;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* noop */ }
  };

  const handleWheel = (e: React.WheelEvent) => {
    const step = e.shiftKey ? 0.005 : 0.02;
    onChange(Math.round(clamp(e.deltaY < 0 ? value + step : value - step) * 100) / 100);
  };

  return (
    <div
      className={s.c1}
      title={`${ariaLabel}：拖动调节，Shift+滚轮精调，双击复位`}
    >
      {/* Fader track + cap */}
      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label={ariaLabel}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={Math.round(value * 100)}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={() => onChange(defaultValue)}
        onWheel={handleWheel}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp') { e.preventDefault(); onChange(clamp(Math.round((value + 0.02) * 100) / 100)); }
          if (e.key === 'ArrowDown') { e.preventDefault(); onChange(clamp(Math.round((value - 0.02) * 100) / 100)); }
        }}
        className={s.c2}
      >
        {/* Track groove */}
        <div
          className={s.c3}
        />
        {/* Active fill below cap */}
        <div
          style={{
            position: 'absolute',
            left: '50%',
            bottom: 6,
            width: 2.5,
            transform: 'translateX(-50%)',
            height: `calc(${pct.toFixed(4)} * (100% - 12px))`,
            borderRadius: 1.5,
            background: 'var(--brand-primary)',
            opacity: 0.55,
            pointerEvents: 'none',
          }}
        />
        {/* White hardware-style cap */}
        <div
          style={{
            position: 'absolute',
            left: 1,
            right: 1,
            height: 14,
            top: `calc(${(1 - pct).toFixed(4)} * (100% - 14px))`,
            borderRadius: 3.5,
            background: 'linear-gradient(180deg, #ffffff 0%, #f2f2f6 50%, #e6e6ec 100%)',
            boxShadow: '0 1.5px 3px rgba(0,0,0,0.22), 0 0.5px 0.5px rgba(0,0,0,0.16), inset 0 0.5px 0 rgba(255,255,255,0.95)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            pointerEvents: 'none',
          }}
        >
          <div className={s.c4} />
        </div>
      </div>

      {/* Segmented LED meter — driven directly via meterRef.clipPath by parent rAF */}
      <div
        className={s.c5}
      >
        <div
          ref={meterRef}
          className={s.c6}
        />
      </div>
    </div>
  );
};
