import React, { useRef, useId, useCallback } from 'react';

export interface MiniKnobProps {
  value: number;
  min: number;
  max: number;
  defaultValue: number;
  label: string;
  displayValue: string;
  onChange: (value: number) => void;
  size?: number;
  ariaLabel?: string;
}

function polarPoint(cx: number, cy: number, r: number, degFromTop: number): [number, number] {
  const rad = ((degFromTop - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
}

function arcPath(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const [sx, sy] = polarPoint(cx, cy, r, startDeg);
  const [ex, ey] = polarPoint(cx, cy, r, endDeg);
  const largeArc = Math.abs(endDeg - startDeg) > 180 ? 1 : 0;
  const sweep = endDeg >= startDeg ? 1 : 0;
  return `M ${sx.toFixed(2)} ${sy.toFixed(2)} A ${r} ${r} 0 ${largeArc} ${sweep} ${ex.toFixed(2)} ${ey.toFixed(2)}`;
}

export const MiniKnob: React.FC<MiniKnobProps> = ({
  value,
  min,
  max,
  defaultValue,
  label,
  displayValue,
  onChange,
  size = 28,
  ariaLabel,
}) => {
  const uid = useId().replace(/:/g, '');
  const dragRef = useRef<{ startY: number; startVal: number } | null>(null);

  const clamp = useCallback((v: number) => Math.max(min, Math.min(max, v)), [min, max]);
  const range = max - min || 1;
  const pct = Math.max(0, Math.min(1, (value - min) / range));
  const angle = -135 + pct * 270;
  const [px, py] = polarPoint(18, 18, 7.5, angle);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    dragRef.current = { startY: e.clientY, startVal: value };
    (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const dy = dragRef.current.startY - e.clientY;
    const sensitivity = e.shiftKey ? 0.22 : 1;
    const delta = (dy / 110) * range * sensitivity;
    onChange(Math.round(clamp(dragRef.current.startVal + delta) * 1000) / 1000);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    dragRef.current = null;
    try { (e.currentTarget as HTMLDivElement).releasePointerCapture(e.pointerId); } catch { /* noop */ }
  };

  const handleWheel = (e: React.WheelEvent) => {
    const step = (e.shiftKey ? 0.012 : 0.04) * range;
    const next = e.deltaY < 0 ? value + step : value - step;
    onChange(Math.round(clamp(next) * 1000) / 1000);
  };

  return (
    <div
      className="mixer-knob-cell"
      style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1, userSelect: 'none', minWidth: 0 }}
      title={`${label}: ${displayValue}（上下拖动调节，Shift 精调，双击复位）`}
    >
      <span style={{ fontSize: 8.5, fontWeight: 600, letterSpacing: '0.02em', color: 'var(--text-tertiary)', lineHeight: '10px' }}>
        {label}
      </span>
      <div
        role="slider"
        tabIndex={0}
        aria-label={ariaLabel || label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={Math.round(value * 100) / 100}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={() => onChange(defaultValue)}
        onWheel={handleWheel}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowRight') { e.preventDefault(); onChange(clamp(value + range * 0.04)); }
          if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') { e.preventDefault(); onChange(clamp(value - range * 0.04)); }
          if (e.key === 'Home') { e.preventDefault(); onChange(defaultValue); }
        }}
        style={{
          width: size,
          height: size,
          cursor: 'ns-resize',
          touchAction: 'none',
          outline: 'none',
          flexShrink: 0,
        }}
      >
        <svg width={size} height={size} viewBox="0 0 36 36" aria-hidden="true">
          <defs>
            <linearGradient id={`kg-${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--glass-knob-top, #ffffff)" />
              <stop offset="100%" stopColor="var(--glass-knob-bottom, #e9e9ee)" />
            </linearGradient>
          </defs>
          <path d={arcPath(18, 18, 14.5, -135, 135)} fill="none" stroke="rgba(120,120,128,0.2)" strokeWidth="2.2" strokeLinecap="round" />
          {pct > 0.004 && (
            <path d={arcPath(18, 18, 14.5, -135, angle)} fill="none" stroke="var(--brand-primary)" strokeWidth="2.2" strokeLinecap="round" />
          )}
          <circle cx="18" cy="18.5" r="10.8" fill="rgba(0,0,0,0.12)" />
          <circle cx="18" cy="18" r="10.5" fill={`url(#kg-${uid})`} stroke="rgba(0,0,0,0.1)" strokeWidth="0.5" />
          <line x1="18" y1="18" x2={px.toFixed(2)} y2={py.toFixed(2)} stroke="var(--text-primary)" strokeWidth="1.9" strokeLinecap="round" />
        </svg>
      </div>
      <span style={{ fontSize: 9.5, fontWeight: 500, color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums', lineHeight: '11px', maxWidth: 46, overflow: 'hidden', whiteSpace: 'nowrap' }}>
        {displayValue}
      </span>
    </div>
  );
};
