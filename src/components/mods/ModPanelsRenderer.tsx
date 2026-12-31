/**
 * 模组面板统一渲染器
 *
 * 支持三种挂载位置：
 * - floating：可拖动浮动窗口（顶栏按钮打开，统一入场动画）
 * - modal：居中模态框（使用全应用统一的遮罩/弹出/关闭动效规范）
 * - sidebar：左侧停靠侧边卡片
 *
 * 每个面板独立包裹 ErrorBoundary：某个模组界面崩溃只影响该面板自身。
 */
import React, { Component, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CloseOutlined } from '@ant-design/icons';
import { modUIRegistry, type ModPanel } from '../../mods/modUIRegistry';
import { ModIcon } from './ModIcon';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { clampOverlayToViewport } from '../../hooks/useOverlayPosition';
import { tr } from '../../i18n/uiLang';

class ModPanelErrorBoundary extends Component<{ title: string; children: React.ReactNode }, { error: string | null }> {
  state: { error: string | null } = { error: null };
  static getDerivedStateFromError(err: any) {
    return { error: err?.message || String(err) };
  }
  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 20, fontSize: 12, color: 'var(--text-secondary)' }}>
          <div style={{ color: '#EF4444', fontWeight: 600, marginBottom: 6 }}>{tr('模组面板「{{title}}」渲染出错', 'Mod panel “{{title}}” failed to render').replace('{{title}}', this.props.title)}</div>
          <div style={{ fontFamily: 'monospace', fontSize: 11, wordBreak: 'break-word' }}>{this.state.error}</div>
        </div>
      );
    }
    return this.props.children;
  }
}

const panelShellStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  borderRadius: 16,
  background: 'var(--bg-elevated, #ffffff)',
  color: 'var(--text-primary, #111827)',
  border: '0.5px solid rgba(120, 120, 128, 0.2)',
  boxShadow: '0 20px 56px rgba(0, 0, 0, 0.22), 0 2px 8px rgba(0, 0, 0, 0.06)',
  overflow: 'hidden',
};

function ModPanelHeader({ panel, onClose, dragHandlers }: { panel: ModPanel; onClose: () => void; dragHandlers?: React.HTMLAttributes<HTMLDivElement> }) {
  return (
    <div
      {...dragHandlers}
      style={{
        height: 40,
        flexShrink: 0,
        padding: '0 10px 0 14px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
        borderBottom: '0.5px solid rgba(120, 120, 128, 0.14)',
        background: 'var(--bg-surface, rgba(120,120,128,0.04))',
        cursor: dragHandlers ? 'grab' : 'default',
        userSelect: 'none',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0, fontSize: 12.5, fontWeight: 600 }}>
        <span style={{ color: 'var(--brand-primary)', display: 'inline-flex', flexShrink: 0 }}>
          <ModIcon icon={panel.icon} context={{ id: panel.id, label: panel.title }} size={14} strokeWidth={1.8} />
        </span>
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{panel.title}</span>
      </div>
      <button
        type="button"
        onClick={onClose}
        aria-label={tr('关闭模组面板', 'Close mod panel')}
        style={{
          width: 24, height: 24, borderRadius: 7, border: 'none', background: 'transparent',
          color: 'var(--text-tertiary)', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        }}
      >
        <CloseOutlined style={{ fontSize: 12 }} />
      </button>
    </div>
  );
}

function ModPanelBody({ panel }: { panel: ModPanel }) {
  const Comp = panel.component;
  return (
    <div style={{ flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column' }}>
      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <ModPanelErrorBoundary title={panel.title}>
          <Comp />
        </ModPanelErrorBoundary>
      </div>
    </div>
  );
}

const FloatingPanel: React.FC<{ panel: ModPanel; index: number }> = ({ panel, index }) => {
  const [pos, setPos] = useState(() => ({
    x: typeof window !== 'undefined' ? Math.max(12, window.innerWidth - 680 - index * 28) : 100,
    y: 84 + index * 32,
  }));
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  return (
    <div
      className="sh-modal-card"
      data-modal-state="open"
      data-mod-panel={panel.id}
      style={{
        ...panelShellStyle,
        position: 'fixed',
        left: pos.x,
        top: pos.y,
        width: 'min(640px, 94vw)',
        height: 'min(640px, 78vh)',
        zIndex: 2400 + index,
      }}
    >
      <ModPanelHeader
        panel={panel}
        onClose={() => modUIRegistry.closePanel(panel.id)}
        dragHandlers={{
          onPointerDown: (e) => {
            if ((e.target as HTMLElement).closest('button')) return;
            dragRef.current = { startX: e.clientX, startY: e.clientY, origX: pos.x, origY: pos.y };
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          },
          onPointerMove: (e) => {
            const d = dragRef.current;
            if (!d) return;
            setPos(clampOverlayToViewport(
              { x: d.origX + (e.clientX - d.startX), y: d.origY + (e.clientY - d.startY) },
              { width: 640, height: 640 },
              { width: window.innerWidth, height: window.innerHeight },
            ));
          },
          onPointerUp: (e) => {
            dragRef.current = null;
            try { (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId); } catch { /* noop */ }
          },
        }}
      />
      <ModPanelBody panel={panel} />
    </div>
  );
};

const ModalPanel: React.FC<{ panel: ModPanel }> = ({ panel }) => {
  const cardRef = useRef<HTMLDivElement>(null);
  useFocusTrap({ active: true, containerRef: cardRef });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); modUIRegistry.closePanel(panel.id); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [panel.id]);

  return createPortal(
    <div
      className="sh-modal-backdrop"
      data-modal-state="open"
      onMouseDown={(e) => { if (e.target === e.currentTarget) modUIRegistry.closePanel(panel.id); }}
      style={{
        position: 'fixed', inset: 0, zIndex: 3200,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        background: 'rgba(15, 23, 42, 0.36)', backdropFilter: 'blur(6px)', WebkitBackdropFilter: 'blur(6px)', padding: 20,
      }}
    >
      <div
        ref={cardRef}
        tabIndex={-1}
        className="sh-modal-card"
        data-modal-state="open"
        role="dialog"
        aria-modal="true"
        aria-label={panel.title}
        data-mod-panel={panel.id}
        style={{ ...panelShellStyle, width: 'min(680px, 94vw)', maxHeight: '86vh', height: 'auto', minHeight: 240 }}
      >
        <ModPanelHeader panel={panel} onClose={() => modUIRegistry.closePanel(panel.id)} />
        <div style={{ flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', maxHeight: 'calc(86vh - 40px)' }}>
          <ModPanelBody panel={panel} />
        </div>
      </div>
    </div>,
    document.body,
  );
};

const SidebarPanel: React.FC<{ panel: ModPanel; index: number }> = ({ panel, index }) => (
  <div
    className="sh-modal-card"
    data-modal-state="open"
    data-mod-panel={panel.id}
    style={{
      ...panelShellStyle,
      position: 'fixed',
      left: 276 + index * 12,
      top: 76 + index * 12,
      width: 340,
      maxWidth: '88vw',
      height: 'min(560px, calc(100vh - 190px))',
      zIndex: 1850 + index,
    }}
  >
    <ModPanelHeader panel={panel} onClose={() => modUIRegistry.closePanel(panel.id)} />
    <ModPanelBody panel={panel} />
  </div>
);

export const ModPanelsRenderer: React.FC = () => {
  const [, forceRender] = useState(0);
  useEffect(() => modUIRegistry.subscribe(() => forceRender(n => n + 1)), []);

  const openPanels = modUIRegistry.getPanels().filter(p => modUIRegistry.isPanelOpen(p.id));
  if (openPanels.length === 0) return null;

  return (
    <>
      {openPanels.map((p, i) => {
        if (p.position === 'modal') return <ModalPanel key={p.id} panel={p} />;
        if (p.position === 'sidebar') return <SidebarPanel key={p.id} panel={p} index={i} />;
        return <FloatingPanel key={p.id} panel={p} index={i} />;
      })}
    </>
  );
};

export default ModPanelsRenderer;
