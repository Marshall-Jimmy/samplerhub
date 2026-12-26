import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeAnchoredPosition,
  computePointPosition,
  clampOverlayToViewport,
  clamp,
} from '../../src/hooks/useOverlayPosition';

const root = path.resolve(__dirname, '..', '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

const viewport = { width: 1000, height: 600 };
const overlay = { width: 180, height: 200 };

describe('useOverlayPosition pure geometry', () => {
  it('clamp 处理 min > max 的退化视口', () => {
    expect(clamp(50, 8, 100)).toBe(50);
    expect(clamp(5, 8, 100)).toBe(8);
    expect(clamp(500, 8, 100)).toBe(100);
    expect(clamp(50, 8, 0)).toBe(8);
  });

  it('锚点模式：下方空间足够时放 bottom 并双向钳制', () => {
    const pos = computeAnchoredPosition(
      { left: 40, right: 140, top: 100, bottom: 120 }, overlay, viewport,
    );
    expect(pos.placement).toBe('bottom');
    expect(pos.top).toBe(126);
    expect(pos.left).toBe(40);
    expect(pos.width).toBe(180);
  });

  it('锚点模式：下方空间不足时向上 flip 并钳制', () => {
    const pos = computeAnchoredPosition(
      { left: 900, right: 980, top: 520, bottom: 560 }, overlay, viewport,
    );
    expect(pos.placement).toBe('top');
    expect(pos.top).toBe(314); // anchor.top - height - offset，落在 [8, 392] 内
    expect(pos.left).toBe(812); // 1000 - 180 - 8
  });

  it('锚点模式：右对齐与 menuWidth 生效', () => {
    const pos = computeAnchoredPosition(
      { left: 700, right: 800, top: 100, bottom: 120 }, overlay, viewport,
      { align: 'right', menuWidth: 240 },
    );
    expect(pos.left).toBe(560);
    expect(pos.width).toBe(240);
  });

  it('点模式：右键菜单四向钳制 8px 内边距', () => {
    expect(computePointPosition({ x: 950, y: 580 }, overlay, viewport)).toMatchObject({ left: 812, top: 392 });
    expect(computePointPosition({ x: 2, y: 2 }, overlay, viewport)).toMatchObject({ left: 8, top: 8 });
    expect(computePointPosition({ x: 300, y: 200 }, overlay, viewport)).toMatchObject({ left: 300, top: 200 });
  });

  it('浮动面板拖拽钳制保留至少 140×60 可操作区域', () => {
    expect(clampOverlayToViewport({ x: 990, y: 590 }, overlay, viewport)).toEqual({ x: 852, y: 532 });
    expect(clampOverlayToViewport({ x: -20, y: -10 }, overlay, viewport)).toEqual({ x: 8, y: 8 });
  });
});

describe('三处浮层共用定位逻辑', () => {
  it('NiceSelect / ContextMenu / ModPanelsRenderer 已接入共享 hook 或钳制函数', () => {
    expect(read('src/components/common/NiceSelect.tsx')).toContain('useOverlayPosition({');
    expect(read('src/hooks/useOverlayPosition.ts')).toContain('dataset.placement');
    expect(read('src/components/common/ContextMenu.tsx')).toContain('useOverlayPosition({');
    expect(read('src/components/mods/ModPanelsRenderer.tsx')).toContain('clampOverlayToViewport(');
  });
});
