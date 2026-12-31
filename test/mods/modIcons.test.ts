import { describe, it, expect } from 'vitest';
import { resolveModIcon, sanitizeSvgMarkup, MOD_ICON_NAMES } from '../../src/mods/modIcons';

describe('模组图标解析器（禁止 emoji / 裸文本）', () => {
  it('内置图标名原样解析（支持大小写与常见别名）', () => {
    expect(resolveModIcon('synth')).toEqual({ kind: 'builtin', name: 'synth' });
    expect(resolveModIcon('keyboard')).toEqual({ kind: 'builtin', name: 'keyboard' });
    expect(resolveModIcon('FLASK')).toEqual({ kind: 'builtin', name: 'flask' });
    expect(resolveModIcon('plugin')).toEqual({ kind: 'builtin', name: 'puzzle' });
    expect(resolveModIcon('effects')).toEqual({ kind: 'builtin', name: 'fx' });
  });

  it('emoji 图标全部映射为内置 SVG，绝不返回 emoji 文本', () => {
    const cases: Array<[string, string]> = [
      ['🎹', 'keyboard'],
      ['🤖', 'sparkles'],
      ['🧪', 'flask'],
      ['🎨', 'palette'],
      ['🌐', 'globe'],
      ['🔔', 'bell'],
      ['💾', 'save'],
      ['🎧', 'headphones'],
      ['🎛️', 'sliders'],
      ['🥁', 'drum'],
      ['⚡', 'zap'],
      ['🔥', 'zap'],
    ];
    for (const [emoji, expected] of cases) {
      const res = resolveModIcon(emoji);
      expect(res.kind).toBe('builtin');
      expect(res.name).toBe(expected);
    }
    // 未知 emoji 回退到上下文推断或默认拼图，仍返回合法图标名
    const unk = resolveModIcon('🦄', { id: 'my-test-mod' });
    expect(unk.kind).toBe('builtin');
    expect(MOD_ICON_NAMES).toContain(unk.name);
  });

  it('官方模组旧写法（W / 空值 / 裸字符）按上下文推断为对应图标', () => {
    expect(resolveModIcon('W', { id: 'wavetable-synth-toggle', label: '波表合成器' }).name).toBe('synth');
    expect(resolveModIcon('', { id: 'com.samplerhub.mod-testkit', label: '测试' }).name).toBe('flask');
    expect(resolveModIcon('XYZ', { id: 'some-scale-keyboard' }).name).toBe('keyboard');
    expect(resolveModIcon(undefined, { label: 'AI 描述' }).name).toBe('sparkles');
    expect(resolveModIcon(null, {})).toEqual({ kind: 'builtin', name: 'puzzle' });
  });

  it('自定义 SVG 字符串经过消毒，剥离 script、onload 事件与 javascript: 链接', () => {
    const malicious = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" onload="alert(1)">
      <script>alert('xss')</script>
      <rect onclick="evil()" x="3" y="3" width="18" height="18" />
      <a href="javascript:alert(2)"><circle cx="12" cy="12" r="4" /></a>
    </svg>`;
    const clean = sanitizeSvgMarkup(malicious);
    expect(clean).not.toBe('');
    expect(clean.toLowerCase()).not.toContain('<script');
    expect(clean.toLowerCase()).not.toContain('onload');
    expect(clean.toLowerCase()).not.toContain('onclick');
    // eslint-disable-next-line no-script-url -- negative assertion on sanitized output
    expect(clean.toLowerCase()).not.toContain('javascript:');

    const res = resolveModIcon(malicious);
    expect(res.kind).toBe('svg');
    expect(res.svg).toBe(clean);

    // 非 SVG 标签直接拒绝
    expect(sanitizeSvgMarkup('<img src=x onerror=alert(1)>')).toBe('');
  });

  it('严格白名单剥离 <svg/onload>、foreignObject、animate 与嵌套注释，并补全 xmlns', () => {
    const sneaky = `<!-- outer <!-- inner --> --><svg/onload=alert(1) viewBox="0 0 24 24"><foreignObject><div>evil</div></foreignObject><animate attributeName="x" from="0" to="1"/><path d="M2 2h20"/></svg>`;
    const clean = sanitizeSvgMarkup(sneaky);
    expect(clean).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(clean).toContain('<path');
    expect(clean.toLowerCase()).not.toContain('onload');
    expect(clean.toLowerCase()).not.toContain('foreignobject');
    expect(clean.toLowerCase()).not.toContain('animate');
    expect(clean.toLowerCase()).not.toContain('alert');
    expect(clean).not.toContain('<!--');
  });
});
