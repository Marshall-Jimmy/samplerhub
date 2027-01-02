/* ==========================================================================
   Jima's SamplerHub — Official Website interactive layer
   - LineIcon SVG shapes (ported verbatim from src/components/common/LineIcon.tsx)
   - Web Audio Stacks engine (shared voices for realtime + OfflineAudioContext WAV export)
   - Glass Light / Glass Dark theme switch, zh-CN / EN localization
   - Zero external network dependencies; works from file:// and static hosting.
   ========================================================================== */
(function () {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const prefersReducedMotion = () => Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  function smoothScrollEl(el, block = 'start') {
    if (!el) return;
    el.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block });
  }

  /* ─────────────────────────────────────────────────────────────
     1. Icons (LineIcon paths + HIG-consistent site icons)
     ───────────────────────────────────────────────────────────── */
  const STROKED = {
    sidebar: '<rect x="3.2" y="4.2" width="17.6" height="15.6" rx="3.2"/><path d="M9.4 4.2v15.6"/><path d="M6.3 8.4v3.2" stroke-width="2"/>',
    waveform: '<path d="M3 10v4M6.5 7.4v9.2M10 4.5v15M13.5 7v10M17 5.6v12.8M20.5 9.6v4.8"/>',
    music: '<path d="M9 18.2V5.4l11-2v12.8"/><circle cx="6" cy="18.2" r="3"/><circle cx="17" cy="16.2" r="3"/>',
    heart: '<path d="M12 20.3s-7.7-4.6-9.2-9C1.5 7.6 3.6 4.6 7 4.6c2.1 0 3.7 1.1 5 2.8 1.3-1.7 2.9-2.8 5-2.8 3.4 0 5.5 3 4.2 6.7-1.5 4.4-9.2 9-9.2 9Z"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.3V12l3.1 2"/>',
    cloud: '<path d="M17.4 18.8H8.6a4.9 4.9 0 0 1-.7-9.73A5.7 5.7 0 0 1 18.9 10.5a4.2 4.2 0 0 1-1.5 8.3Z"/>',
    folderPlus: '<path d="M3 7.6A2.6 2.6 0 0 1 5.6 5h3.9l2 2h7A2.5 2.5 0 0 1 21 9.5v8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5v-9.9Z"/><path d="M12 11.4v4.8M9.6 13.8h4.8"/>',
    plus: '<path d="M12 5.2v13.6M5.2 12h13.6"/>',
    grid: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.8"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.8"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.8"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.8"/>',
    equalizer: '<path d="M6 5.5v13M12 9v6M18 3.5v17"/>',
    list: '<path d="M8.5 6h11.5M8.5 12h11.5M8.5 18h11.5"/><path d="M4.5 6h.01M4.5 12h.01M4.5 18h.01" stroke-width="2.4"/>',
    sliders: '<path d="M4 7h7.7M16.3 7H20M4 17h3.7M12.3 17H20"/><circle cx="14" cy="7" r="2.3"/><circle cx="10" cy="17" r="2.3"/>',
    sparkles: '<path d="M11 3.8 12.9 9.1 18.2 11l-5.3 1.9L11 18.2l-1.9-5.3L3.8 11l5.3-1.9L11 3.8Z"/><path d="M18.5 3v3.6M16.7 4.8h3.6M18.8 16.4v3M17.3 17.9h3"/>',
    search: '<circle cx="10.8" cy="10.8" r="6.7"/><path d="m16 16 4.2 4.2"/>',
    gearshape: '<path d="M12.22 2.6h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73v.18a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43.25a2 2 0 0 1-1 1.73V4.6a2 2 0 0 0-2-2z"/><circle cx="12" cy="12.6" r="3"/>',
    book: '<path d="M12 6.5C10.4 4.9 7.8 4.6 4 4.6v13.8c3.8 0 6.4.3 8 1.9 1.6-1.6 4.2-1.9 8-1.9V4.6c-3.8 0-6.4.3-8 1.9Z"/><path d="M12 6.5v13.8"/>',
    layout: '<rect x="3.5" y="4" width="17" height="16" rx="2.6"/><path d="M9.2 4v16M9.2 14h11.3"/>',
    speaker: '<path d="M3.5 9.5h3.2L11.5 5.4v13.2l-4.8-4.1H3.5v-5Z"/><path d="M15.3 8.8a4.5 4.5 0 0 1 0 6.4M18 6.2a8 8 0 0 1 0 11.6"/>',
    repeat: '<path d="M4 10.5V9a3.5 3.5 0 0 1 3.5-3.5h12M16.5 2.5l3 3-3 3M20 13.5V15a3.5 3.5 0 0 1-3.5 3.5h-12M7.5 21.5l-3-3 3-3"/>',
    grip: '<circle cx="8.5" cy="6.5" r="1.2" fill="currentColor" stroke="none"/><circle cx="15.5" cy="6.5" r="1.2" fill="currentColor" stroke="none"/><circle cx="8.5" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="15.5" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="8.5" cy="17.5" r="1.2" fill="currentColor" stroke="none"/><circle cx="15.5" cy="17.5" r="1.2" fill="currentColor" stroke="none"/>',
    command: '<path d="M18 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3H6a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3h12Z"/>',
    xmark: '<path d="m6.5 6.5 11 11m0-11-11 11"/>',
    checkmark: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    chevronRight: '<path d="m9 5.5 6.5 6.5L9 18.5"/>',
    chevronLeft: '<path d="M15 5.5 8.5 12l6.5 6.5"/>',
    download: '<path d="M12 4v11m0 0-4.2-4.2M12 15l4.2-4.2M4.5 19.5h15"/>',
    lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.4"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
    unlock: '<rect x="5" y="10.5" width="14" height="10" rx="2.4"/><path d="M8 10.5V7.5a4 4 0 0 1 7.6-1.7"/>',
    stack: '<path d="M12 3.2 21 7.6l-9 4.4-9-4.4 9-4.4Z"/><path d="m3 12 9 4.4 9-4.4"/><path d="m3 16.2 9 4.4 9-4.4"/>',
    mic: '<rect x="9" y="3.2" width="6" height="11" rx="3"/><path d="M5.8 11a6.2 6.2 0 0 0 12.4 0M12 17.2v3.6M8.5 20.8h7"/>',
    refresh: '<path d="M20 11.2a8 8 0 0 0-13.8-4.6L4 8.8"/><path d="M4 4.4v4.4h4.4"/><path d="M4 12.8a8 8 0 0 0 13.8 4.6L20 15.2"/><path d="M20 19.6v-4.4h-4.4"/>',
    undo: '<path d="M9 13.5 4 8.5l5-5M4.5 8.5H14a5.5 5.5 0 0 1 0 11H9.5"/>',
    redo: '<path d="m15 13.5 5-5-5-5M19.5 8.5H10a5.5 5.5 0 0 0 0 11h4.5"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    sun: '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.4M12 19.1v2.4M4.2 4.2l1.7 1.7M18.1 18.1l1.7 1.7M2.5 12h2.4M19.1 12h2.4M4.2 19.8l1.7-1.7M18.1 5.9l1.7-1.7"/>',
    moon: '<path d="M20.2 14.6A8.5 8.5 0 0 1 9.4 3.8a8.5 8.5 0 1 0 10.8 10.8Z"/>',
    shield: '<path d="M12 3.2 19 6v5.6c0 4.5-3 7.6-7 9.2-4-1.6-7-4.7-7-9.2V6l7-2.8Z"/><path d="m8.8 12 2.1 2.1 4.3-4.4"/>',
  };

  function iconMarkup(name, size = 16) {
    const sw = size;
    if (name === 'play') {
      return `<svg class="li" width="${sw}" height="${sw}" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M7.4 5.1v13.8c0 1.18 1.3 1.9 2.3 1.23l10.2-6.9c.92-.62.92-1.84 0-2.46L9.7 3.87c-1-.67-2.3.05-2.3 1.23Z" fill="currentColor" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/></svg>`;
    }
    if (name === 'pause') {
      return `<svg class="li" width="${sw}" height="${sw}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6.2" y="4.4" width="4.2" height="15.2" rx="1.4"/><rect x="13.6" y="4.4" width="4.2" height="15.2" rx="1.4"/></svg>`;
    }
    if (name === 'heartFilled') {
      return `<svg class="li" width="${sw}" height="${sw}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 20.3s-7.7-4.6-9.2-9C1.5 7.6 3.6 4.6 7 4.6c2.1 0 3.7 1.1 5 2.8 1.3-1.7 2.9-2.8 5-2.8 3.4 0 5.5 3 4.2 6.7-1.5 4.4-9.2 9-9.2 9Z"/></svg>`;
    }
    if (name === 'backward') {
      return `<svg class="li" width="${sw}" height="${sw}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="4.4" y="5.2" width="2.6" height="13.6" rx="1.2"/><path d="M19.6 6.1v11.8c0 .96-1.05 1.53-1.87.98l-8.9-5.9c-.76-.5-.76-1.46 0-1.96l8.9-5.9c.82-.55 1.87.02 1.87.98Z"/></svg>`;
    }
    if (name === 'forward') {
      return `<svg class="li" width="${sw}" height="${sw}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="17" y="5.2" width="2.6" height="13.6" rx="1.2"/><path d="M4.4 6.1v11.8c0 .96 1.05 1.53 1.87.98l8.9-5.9c.76-.5.76-1.46 0-1.96L6.27 5.12C5.45 4.57 4.4 5.14 4.4 6.1Z"/></svg>`;
    }
    if (name === 'github') {
      return `<svg class="li" width="${sw}" height="${sw}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.34-3.37-1.34-.45-1.15-1.1-1.46-1.1-1.46-.9-.62.07-.61.07-.61 1 .07 1.52 1.03 1.52 1.03.88 1.52 2.32 1.08 2.88.83.09-.65.35-1.08.63-1.33-2.22-.25-4.55-1.11-4.55-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.65 0 0 .84-.27 2.75 1.02A9.58 9.58 0 0 1 12 6.8c.85 0 1.7.11 2.5.33 1.9-1.29 2.74-1.02 2.74-1.02.55 1.38.2 2.4.1 2.65.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.68-4.57 4.93.36.31.68.92.68 1.85v2.74c0 .27.18.58.69.48A10 10 0 0 0 12 2.2Z"/></svg>`;
    }
    if (name === 'apple') {
      return `<svg class="li" width="${sw}" height="${sw}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16.6 12.7c0-2.4 1.96-3.55 2.05-3.61-1.12-1.64-2.86-1.86-3.48-1.89-1.48-.15-2.89.87-3.64.87-.75 0-1.9-.85-3.13-.83-1.61.02-3.1.94-3.93 2.38-1.68 2.91-.43 7.22 1.2 9.58.8 1.15 1.75 2.45 3 2.4 1.2-.05 1.66-.78 3.11-.78 1.46 0 1.87.78 3.14.75 1.3-.02 2.12-1.18 2.91-2.33.92-1.35 1.3-2.65 1.32-2.72-.03-.01-2.52-.97-2.56-3.82ZM14.3 5.62c.66-.8 1.1-1.91.98-3.02-.95.04-2.1.63-2.78 1.43-.61.71-1.15 1.84-1 2.93 1.06.08 2.14-.54 2.8-1.34Z"/></svg>`;
    }
    if (name === 'windows') {
      return `<svg class="li" width="${sw}" height="${sw}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="3" y="3.5" width="8.2" height="8.2" rx="1.2"/><rect x="12.8" y="3.5" width="8.2" height="8.2" rx="1.2"/><rect x="3" y="12.8" width="8.2" height="7.7" rx="1.2"/><rect x="12.8" y="12.8" width="8.2" height="7.7" rx="1.2"/></svg>`;
    }
    if (name === 'linux') {
      return `<svg class="li" width="${sw}" height="${sw}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 20.5h5c3 0 4.5-1.5 3.5-4l-1.4-3.2c-.5-1.2-.8-2.5-.8-4.3 0-3.5-1.5-5.8-3.8-5.8s-3.8 2.3-3.8 5.8c0 1.8-.3 3.1-.8 4.3L6 16.5c-1 2.5.5 4 3.5 4Z"/><path d="M10.2 9.8h.01M13.8 9.8h.01" stroke-width="2.4"/><path d="M9.8 11.8c1.4.9 3 .9 4.4 0"/></svg>`;
    }
    const body = STROKED[name] || STROKED.waveform;
    return `<svg class="li" width="${sw}" height="${sw}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  }

  function hydrateIcons(root = document) {
    $$('[data-icon]', root).forEach((el) => {
      const name = el.getAttribute('data-icon');
      const size = Number(el.getAttribute('data-icon-size') || el.dataset.iconSize || 16);
      el.insertAdjacentHTML('afterbegin', iconMarkup(name, size));
      el.removeAttribute('data-icon');
    });
  }

  /* ─────────────────────────────────────────────────────────────
     2. Localization dictionary
     ───────────────────────────────────────────────────────────── */
  const I18N = {
    'zh-CN': {
      title: 'Jima\'s SamplerHub — 找到声音，留在律动里',
      'a11y.skip': '跳到主要内容',
      'theme.group': '外观主题',
      'nav.aria': '主导航',
      'nav.stacks': 'Stacks 叠层', 'nav.features': '核心能力', 'nav.modes': '三种模式',
      'nav.gallery': '界面实拍', 'nav.opensource': '开源与安全', 'nav.download': '免费下载',
      'hero.badge': 'Rust 原生版 v2.1.1 现已发布',
      'hero.title1': '找到声音，', 'hero.title2': '留在律动里。',
      'hero.sub': 'Rust 极速索引、AI 选样、8 层 Stacks 与原生拖入 DAW，融进一块本地工作台。',
      'hero.tryStacks': '在线体验 Stacks',
      'hero.meta1': 'MIT 开源免费', 'hero.meta2': '本地优先，音频不上云', 'hero.meta3': '无需账号',
      'hero.showcaseHint': '可交互预览 · 点击任意采样试听，或输入关键词筛选', 'hero.metaLine': 'MIT 免费开源 · 音频不上传 · 无需账号',
      'app.addFolder': '添加文件夹', 'app.searchPlaceholder': '搜索采样名称、标签…',
      'app.similarSearch': '相似音检索', 'app.all': '全部',
      'sidebar.library': '采样库', 'sidebar.favorites': '收藏夹', 'sidebar.online': '在线采样',
      'sidebar.stacks': 'Stacks 灵感叠层', 'sidebar.ai': 'AI 选样', 'sidebar.categories': '分类',
      'sidebar.expandAll': '展开全部', 'sidebar.smartFolder': 'AI 选样 · 低保真嘻哈',
      'app.statusReady': '准备播放', 'app.statusPlaying': '正在试听',
      'app.onlineSub': '免费渠道精选 · 跨源收藏 · 自动去重',
      'app.libSub': '12,680 个采样 · 本地索引',
      'app.favSub': '你的收藏 · 跨源同步收藏夹',
      'app.noResults': '没有匹配的采样，换个关键词试试',
      'app.toastImport': '桌面端支持一键扫描本地文件夹并自动导入分析（此页面为交互预览）',
      'app.toastDownloaded': '已加入导入队列（演示）：桌面端会做内容哈希去重',
      'app.toastSimilar': '下方可查看相似音检索的交互演示',
      'hero.downloadWin': '下载 Windows 版', 'hero.downloadMac': '下载 macOS 版（选芯片）',
      'hero.downloadLinux': '下载 Linux 版', 'hero.downloadOther': '选择你的平台下载',
      'proof.p1': 'Rust 导入提速', 'proof.s1': '相对纯 JS 分析管线*',
      'proof.p2': '内置分类', 'proof.s2': '141 条分类规则',
      'proof.p3': '全文毫秒检索', 'proof.s3': 'SQLite 增量索引',
      'proof.p4': '自动化测试', 'proof.s4': 'CI 含桌面端 E2E',
      'proof.p5': '界面语言', 'proof.s5': '各 701 键全覆盖',
      'proof.note': '* 2026-12 10k 样本性能基准快照',
      'stacks.heading': '八层叠拍，每一层都在同一个拍点上。',
      'stacks.sub': 'WSOLA 整拍变速变调、单层锁定重摇与 M/S 微混音。在浏览器里直接试听，或离线渲染导出 16-bit 48 kHz WAV。',
      'stacks.play': '播放', 'stacks.pause': '暂停', 'stacks.spin': '换一批', 'stacks.export': '导出 WAV',
      'stacks.exporting': '离线渲染中…', 'stacks.loop': '循环',
      'stacks.colRole': '角色', 'stacks.colSample': '采样 / 音色', 'stacks.colWave': '波形 · 点击跳转',
      'stacks.colMix': '音量 · M / S', 'stacks.colLock': '锁定',
      'stacks.lockAll': '锁定全部', 'stacks.unlockAll': '全部解锁',
      'stacks.tips': 'M 静音 · S 独奏',
      'stacks.synthBadge': '合成演示音色',
      'stacks.statusLine': '自动保存 · 4 小节循环',
      'stacks.statusSpin': '已换一批未锁定层 · Ctrl+Z 可撤销',
      'stacks.statusBpm': '速度已调整 · 所有层已重新对齐到拍网格',
      'stacks.statusKey': '调性已切换 · 贝斯/和弦/旋律已整体移调',
      'stacks.lockedToast': '已锁定 / 解锁选中层',
      'stacks.lockAllDone': '已锁定全部 8 层，重摇不会替换它们',
      'stacks.unlockAllDone': '已解锁全部层，可以随机重组了',
      'stacks.undoEmpty': '没有可撤销的操作',
      'stacks.exportOk': '已导出 16-bit 48 kHz 立体声 WAV（完整 4 小节循环）',
      'stacks.exportErr': '当前浏览器不支持离线音频渲染，请用最新版 Chrome / Edge / Safari 打开',
      'stacks.allMuted': '所有层都被静音或取消独奏了，点 M 恢复声音',
      'features.eyebrow': 'CORE CAPABILITIES',
      'features.heading': '不止整理文件夹，而是把声音用起来。',
      'features.sub': '从找回多年乱库里的那一声鼓，到在 DAW 里听见刚好的调性——每一步都为音乐制作现场设计。',
      'features.simBadge': 'v2.1.1 新能力', 'features.simTitle': '相似音检索：用声音找声音',
      'features.simSub': '拖入音频、现场录 5 秒，或选中曲库任意采样当种子，用 12 维频谱特征离线比对全库。',
      'features.simOffline': '100% 本地计算',
      'features.dawBadge': '原生 OS 拖拽', 'features.dawTitle': '从波形，直接落进工程轨道。',
      'features.dawSub': '拖进右侧任意轨道试试（触屏点一下即可发送）。',
      'features.dawReset': '重置', 'features.dawDrop': '拖到此处', 'features.dawPlaced': '已放入轨道',
      'features.dawToast': '已发送 Velvet_Loop_122_Am.wav 到',
      'features.padBadge': 'QWE / ASD / ZXC', 'features.padTitle': '9-Pad 打击垫，随手就能敲',
      'features.padHint': '点击色垫，或悬停时敲击键盘字母',
      'features.onlineBadge': '4 个免费源', 'features.onlineTitle': '在线选样，默认干净透明',
      'features.onlineSub': '跨源收藏、筛选预设、内容哈希自动去重入库。',
      'features.spliceTitle': 'Splice 直连 · 默认关闭', 'features.spliceTag': '可自选开启',
      'features.spliceDesc': '需在设置手动开启并同意协议。仅限个人试听，存在第三方条款风险。',
      'features.aiBadge': '支持本地模型', 'features.aiTitle': 'AI 选样，把需求变成叠层',
      'features.aiSub': '一句话描述情绪与风格，生成调性速度方案并推荐可叠采样。',
      'features.aiPrompt': '“日落公路感的 Melodic House，124 BPM，温暖的和弦与流动琶音”',
      'features.aiCompose': '按此方案体验 Stacks',
      'modes.eyebrow': 'MUSIC · GAME · POST',
      'modes.heading': '一套曲库，三种专业工作流。',
      'modes.sub': '大多数采样管理器只为音乐制作而生。SamplerHub 把游戏音频与影视后期的分类、响度与交付规则直接做进了同一套索引。',
      'modes.music': '音乐制作', 'modes.game': '游戏音频', 'modes.post': '影视后期',
      'modes.sampleCaption': '界面结构示意 · 数据为演示样例',
      'gallery.eyebrow': 'REAL INTERFACE', 'gallery.heading': '真实软件界面，不用渲染图冒充。',
      'gallery.sub': '每一张截图都来自正在运行的桌面应用本体。点击可放大查看细节。',
      'gallery.zoom': '点击放大',
      'os.eyebrow': 'OPEN SOURCE · BUILT IN THE OPEN',
      'os.heading': '把每一行代码，放在阳光下。',
      'os.lead': 'MIT 开源，所有安装包由公开 CI 从源码编译。没有账户墙，也没有黑盒。',
      'os.n1': 'WSOLA 变速变调 Worker · SMF MIDI 解析与合成 · LineIcon',
      'os.n2': '131 个类型化通道 · 禁用 sendSync · 白名单与主进程双向校验',
      'os.n3': 'safeStorage 钥匙串 · realpath 路径白名单 · 协议同意门禁',
      'os.n4': '多格式并行解码 · BPM / 调性 / 频谱特征 · catch_unwind 坏文件隔离',
      'os.n5': '零 eval · 严格 CSP · 一次性能力令牌 · 独立 KV 存储',
      'os.trustTitle': '隐私与数据主权',
      'os.t1': '索引与分析留在本机', 'os.t1d': '扫描与特征分析在本机完成，sidecar 仅绑定 127.0.0.1。',
      'os.t2': 'API Key 进系统钥匙串', 'os.t2d': 'safeStorage 钥匙串加密，请求做 DNS 钉扎防 SSRF。',
      'os.t3': 'Ollama 本地推理免 Key', 'os.t3d': '无需 API Key，需求文本也不出你的电脑。',
      'os.t4': '自动备份与秒级恢复', 'os.t4d': '每 24 小时自动备份并保留最近 5 份。',
      'os.l1': '漏洞报告与安全模型', 'os.l2': '数据收集与隐私说明', 'os.l3t': '模组开发指南', 'os.l3': 'Mod API · 权限模型 · .mod.js',
      'dl.heading': '今天就把曲库理顺。',
      'dl.sub': '没有订阅，没有积分，没有隐藏功能墙。选一个适合你的平台安装包，立刻开始整理你的声音。',
      'dl.yourOs': '你的系统', 'dl.winSetup': '下载 Windows 版 (.zip)',
      'dl.winPortable': '免安装便携版 · 解压即用', 'dl.winAll': '查看发布说明',
      'dl.newTag': 'v2.1.1 最新', 'dl.linuxBtn': '下载 Linux 版 (.zip)',
      'dl.noteTitle': '首次打开说明',
      'dl.noteDesc': '未使用商业签名证书。macOS 请在「隐私与安全性」点「仍要打开」；Windows 选择「更多信息 → 仍要运行」。',
      'dl.allReleases': '全部版本与 SHA512',
      'faq.heading': '常见问题',
      'final.title': '把找采样的时间，还给做音乐。',
      'final.sub': '下载安装包，或者去 GitHub 点亮一颗 Star、提交 Issue、一起把它做得更好。',
      'footer.tagline': '开源、本地优先的采样与 Loop 工作站',
      'footer.col1': '产品', 'footer.col2': '资源', 'footer.col3': '开源社区',
      'footer.bottomNote': '用心打磨每一次试听与创作',
      'tool.pad': '打击垫', 'tool.seq': '步进音序器',
      'os.h2': 'contextIsolation + sandbox + IPC 白名单',
      'os.h3': '64 个服务 · SQLite + Drizzle + FTS5',
      'os.h5': '原生 ESM 模组沙箱',
      'dl.macSub': 'Apple Silicon 与 Intel 原生构建', 'dl.macArm': 'Apple Silicon (.zip)', 'dl.macIntel': 'Intel x64 (.zip)', 'dl.linuxHint': '解压后运行 SamplerHub/SamplerHub', 'features.simFeatureNote': '12 维频谱特征：质心、滚降、平坦度、扩散度、过零率与五频带能量', 'features.providerNote': 'Ollama 本地免 Key · 支持 DeepSeek / OpenAI 等兼容接口', 'features.aiComposed': '已按 124 BPM · Am 生成叠层',
      'mini.play': '继续播放', 'mini.pause': '暂停试听', 'mini.stop': '停止试听并收起悬浮条', 'mini.back': '返回工作台播放器',
      'audio.unavailable': '当前环境无法启动音频（请检查浏览器音频权限或输出设备）',
    },
    en: {
      title: 'Jima\'s SamplerHub — Find the sound. Stay in the groove.',
      'a11y.skip': 'Skip to main content',
      'theme.group': 'Appearance theme',
      'nav.aria': 'Primary navigation',
      'nav.stacks': 'Stacks', 'nav.features': 'Features', 'nav.modes': 'Modes',
      'nav.gallery': 'Screenshots', 'nav.opensource': 'Open Source', 'nav.download': 'Download',
      'hero.badge': 'Native Rust build v2.1.1 is out now',
      'hero.title1': 'Find the sound.', 'hero.title2': 'Stay in the groove.',
      'hero.sub': 'Rust-speed indexing, AI discovery, 8-layer beat-locked Stacks and native drag-to-DAW in one clean, local-first workspace.',
      'hero.tryStacks': 'Try Stacks live',
      'hero.meta1': 'Free & MIT open source', 'hero.meta2': 'Local-first, no audio upload', 'hero.meta3': 'No account required',
      'hero.showcaseHint': 'Interactive preview · click a sample to listen, or type to filter', 'hero.metaLine': 'Free & MIT open source · No audio upload · No account',
      'app.addFolder': 'Add Folder', 'app.searchPlaceholder': 'Search samples, tags…',
      'app.similarSearch': 'Similar sound', 'app.all': 'All',
      'sidebar.library': 'Library', 'sidebar.favorites': 'Favorites', 'sidebar.online': 'Online Samples',
      'sidebar.stacks': 'Stacks', 'sidebar.ai': 'AI Finder', 'sidebar.categories': 'Categories',
      'sidebar.expandAll': 'Expand All', 'sidebar.smartFolder': 'AI Pick · Lo-fi hip hop',
      'app.statusReady': 'Ready to play', 'app.statusPlaying': 'Now auditioning',
      'app.onlineSub': 'Curated free sources · cross-source favorites · auto-dedup',
      'app.libSub': '12,680 samples · indexed locally',
      'app.favSub': 'Your favorites · synced across sources',
      'app.noResults': 'No matching samples — try another keyword',
      'app.toastImport': 'In the desktop app you can scan whole folders for automatic import (this is an interactive preview)',
      'app.toastDownloaded': 'Added to import queue (demo): desktop import deduplicates by content hash',
      'app.toastSimilar': 'Scroll down to try the interactive Similar Sound demo',
      'hero.downloadWin': 'Download for Windows', 'hero.downloadMac': 'Download macOS (choose chip)',
      'hero.downloadLinux': 'Download for Linux', 'hero.downloadOther': 'Choose your platform',
      'proof.p1': 'Faster Rust import', 'proof.s1': 'vs. JS analysis pipeline*',
      'proof.p2': 'Categories', 'proof.s2': '141 built-in rules',
      'proof.p3': 'Full-text search', 'proof.s3': 'SQLite incremental index',
      'proof.p4': 'Automated tests', 'proof.s4': 'CI with desktop E2E',
      'proof.p5': 'Languages', 'proof.s5': '701 keys each',
      'proof.note': '* 10k-sample benchmark snapshot, Dec 2026',
      'stacks.heading': 'Eight layers. One unbreakable grid.',
      'stacks.sub': 'WSOLA time-stretch, per-layer lock and spin, and M/S micro-mixing. Audition live in your browser and export a real 16-bit 48 kHz WAV.',
      'stacks.play': 'Play', 'stacks.pause': 'Pause', 'stacks.spin': 'Spin Unlocked', 'stacks.export': 'Export WAV',
      'stacks.exporting': 'Rendering…', 'stacks.loop': 'Loop',
      'stacks.colRole': 'Role', 'stacks.colSample': 'Sample / Voice', 'stacks.colWave': 'Waveform · click to seek',
      'stacks.colMix': 'Level · M / S', 'stacks.colLock': 'Lock',
      'stacks.lockAll': 'Lock all', 'stacks.unlockAll': 'Unlock all',
      'stacks.tips': 'M mute · S solo',
      'stacks.synthBadge': 'Synth demo voices',
      'stacks.statusLine': 'Autosaved · 4-bar loop',
      'stacks.statusSpin': 'Rerolled unlocked layers · Ctrl+Z to undo',
      'stacks.statusBpm': 'Tempo changed · all layers re-aligned to the beat grid',
      'stacks.statusKey': 'Key changed · bass, chords & melody transposed',
      'stacks.lockedToast': 'Layer lock toggled',
      'stacks.lockAllDone': 'All 8 layers locked — Spin won\'t replace them',
      'stacks.unlockAllDone': 'All layers unlocked and ready to remix',
      'stacks.undoEmpty': 'Nothing to undo',
      'stacks.exportOk': 'Exported 16-bit 48 kHz stereo WAV (full 4-bar loop)',
      'stacks.exportErr': 'Offline audio rendering is unavailable in this browser. Try the latest Chrome, Edge or Safari.',
      'stacks.allMuted': 'Every layer is muted or excluded by solo — press M to bring sound back',
      'features.eyebrow': 'CORE CAPABILITIES',
      'features.heading': 'More than a folder tree. A place to make music.',
      'features.sub': 'From finding that one kick buried in years of messy drives to hearing it in key inside your DAW — every detail is built for the studio.',
      'features.simBadge': 'New in v2.1.1', 'features.simTitle': 'Similar Sound: search by sound',
      'features.simSub': 'Drop audio, record 5 seconds, or seed from any library sample — matched offline with 12 spectral features.',
      'features.simOffline': '100% on-device',
      'features.dawBadge': 'Native OS drag', 'features.dawTitle': 'From waveform straight into your track.',
      'features.dawSub': 'Drag the sample into any DAW lane on the right (or tap to send on touch devices).',
      'features.dawReset': 'Reset demo', 'features.dawDrop': 'Drop here', 'features.dawPlaced': 'Placed in track',
      'features.dawToast': 'Sent Velvet_Loop_122_Am.wav to',
      'features.padBadge': 'QWE / ASD / ZXC', 'features.padTitle': '9-Pad Drum Pad, playable anywhere',
      'features.padHint': 'Click a pad, or hover here and type its key',
      'features.onlineBadge': '4 free sources', 'features.onlineTitle': 'Online discovery, transparent by default',
      'features.onlineSub': 'Cross-source favorites, saved filter presets, content-hash deduplication.',
      'features.spliceTitle': 'Splice direct · Off by default', 'features.spliceTag': 'Opt-in only',
      'features.spliceDesc': 'Manual opt-in in Settings with consent required. Personal audition only.',
      'features.aiBadge': 'Local models ready', 'features.aiTitle': 'AI Sample Finder that builds Stacks',
      'features.aiSub': 'Describe a vibe in one sentence; get a key/BPM plan and matching samples.',
      'features.aiPrompt': '"Melodic House at sunset on an open highway, 124 BPM, warm chords and flowing arps"',
      'features.aiCompose': 'Try this in Stacks',
      'modes.eyebrow': 'MUSIC · GAME · POST',
      'modes.heading': 'One library. Three professional workflows.',
      'modes.sub': 'Most sample managers are built only for music. SamplerHub brings game-audio and post-production taxonomy, loudness and delivery rules into the same index.',
      'modes.music': 'Music', 'modes.game': 'Game Audio', 'modes.post': 'Post',
      'modes.sampleCaption': 'UI structure illustration · demo data shown',
      'gallery.eyebrow': 'REAL INTERFACE', 'gallery.heading': 'Real software screenshots, not mockups.',
      'gallery.sub': 'Every screenshot comes from the running desktop app itself. Click to inspect at full size.',
      'gallery.zoom': 'Click to enlarge',
      'os.eyebrow': 'OPEN SOURCE · BUILT IN THE OPEN',
      'os.heading': 'Every line, in the open.',
      'os.lead': 'MIT licensed. Every build is compiled from source by public GitHub Actions. No account wall, no closed-source black box.',
      'os.n1': 'WSOLA time-stretch Worker · SMF MIDI parser & synth · LineIcon',
      'os.n2': '131 typed channels · sendSync disabled · whitelist verified both ways',
      'os.n3': 'safeStorage keychain · realpath whitelist · agreement gates',
      'os.n4': 'Parallel multi-format decode · BPM / key / spectral features · catch_unwind isolation',
      'os.n5': 'Zero eval · strict CSP · one-time capability tokens · isolated KV store',
      'os.trustTitle': 'Privacy & data sovereignty',
      'os.t1': 'Indexing & analysis stay local', 'os.t1d': 'Scanning, BPM/key and 12-d spectral features run locally; the optional CLAP/PANNs sidecar binds only to 127.0.0.1.',
      'os.t2': 'API keys in the OS keychain', 'os.t2d': 'Secrets are encrypted via Electron safeStorage; AI requests use DNS pinning and address checks against SSRF.',
      'os.t3': 'Local Ollama inference, no key needed', 'os.t3d': 'Connect to Ollama on your machine with zero API key — prompt text never leaves your computer.',
      'os.t4': 'Automatic database backups', 'os.t4d': 'Backs up SQLite every 24 hours and keeps the latest 5 snapshots, so favorites, rules and playlists survive.',
      'os.l1': 'Vulnerability reporting & security model', 'os.l2': 'Data collection & privacy policy', 'os.l3t': 'Modding Guide', 'os.l3': 'Mod API · permissions · .mod.js',
      'dl.heading': 'Get your sample library in shape today.',
      'dl.sub': 'No subscription, no credits, no feature walls. Grab the build for your platform and start organizing your sound.',
      'dl.yourOs': 'Your OS', 'dl.winSetup': 'Download for Windows (.zip)',
      'dl.winPortable': 'Portable · unzip and run', 'dl.winAll': 'Release notes',
      'dl.newTag': 'Latest v2.1.1', 'dl.linuxBtn': 'Download for Linux (.zip)',
      'dl.noteTitle': 'First launch note',
      'dl.noteDesc': 'No commercial code signing yet. On macOS choose Open Anyway in Privacy & Security; on Windows choose More info → Run anyway.',
      'dl.allReleases': 'All releases & SHA512',
      'faq.heading': 'Frequently asked questions',
      'final.title': 'Spend less time hunting. Make more music.',
      'final.sub': 'Download a build, or head to GitHub to star the repo, file an issue and help shape what comes next.',
      'footer.tagline': 'Open-source, local-first sample & loop workstation',
      'footer.col1': 'Product', 'footer.col2': 'Resources', 'footer.col3': 'Community',
      'footer.bottomNote': 'Crafted for flow, built for sound',
      'tool.pad': 'Drum Pad', 'tool.seq': 'Sequencer',
      'os.h2': 'contextIsolation + sandbox + IPC whitelist',
      'os.h3': '64 services · SQLite + Drizzle + FTS5',
      'os.h5': 'Native ESM mod sandbox',
      'dl.macSub': 'Native builds for Apple Silicon & Intel', 'dl.macArm': 'Apple Silicon (.zip)', 'dl.macIntel': 'Intel x64 (.zip)', 'dl.linuxHint': 'Unzip and run SamplerHub/SamplerHub', 'features.simFeatureNote': '12 spectral features: centroid, rolloff, flatness, spread, ZCR & band energies', 'features.providerNote': 'Ollama local (key-free) · DeepSeek, OpenAI & compatible APIs', 'features.aiComposed': 'Composed at 124 BPM · Am',
      'mini.play': 'Resume', 'mini.pause': 'Pause audition', 'mini.stop': 'Stop audition and dismiss', 'mini.back': 'Back to workstation player',
      'audio.unavailable': 'Audio could not start in this environment (check browser audio permissions or output device)',
    },
  };

  let lang = (() => {
    try {
      const saved = localStorage.getItem('samplerhub-site-lang');
      if (saved === 'zh-CN' || saved === 'en') return saved;
    } catch (_) {}
    return (navigator.language || 'zh-CN').toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
  })();

  const t = (key) => (I18N[lang] && I18N[lang][key] != null ? I18N[lang][key] : (I18N.en[key] != null ? I18N.en[key] : key));

  /* ─────────────────────────────────────────────────────────────
     3. Toasts (glass popup, mirrors app feedback layer aesthetic)
     ───────────────────────────────────────────────────────────── */
  function toast(message, type = 'info') {
    const region = $('#toast-region');
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    const ic = type === 'success' ? 'checkmark' : type === 'warning' ? 'lock' : 'waveform';
    el.innerHTML = `<span class="toast-ic">${iconMarkup(ic, 15)}</span><span></span>`;
    el.lastElementChild.textContent = message;
    region.appendChild(el);
    while (region.children.length > 3) region.firstElementChild.remove();
    setTimeout(() => {
      el.classList.add('is-leaving');
      setTimeout(() => el.remove(), 240);
    }, 3200);
  }

  /* ─────────────────────────────────────────────────────────────
     4. Theme manager (glass-light / glass-dark only)
     ───────────────────────────────────────────────────────────── */
  let currentTheme = (() => {
    try {
      const s = localStorage.getItem('samplerhub-site-theme');
      if (s === 'glass-light' || s === 'glass-dark') return s;
    } catch (_) {}
    return 'glass-dark';
  })();

  function setTheme(theme, persist = true) {
    currentTheme = theme === 'glass-light' ? 'glass-light' : 'glass-dark';
    document.documentElement.setAttribute('data-theme', currentTheme);
    $$('.theme-seg button').forEach((b) => b.classList.toggle('is-active', b.dataset.siteTheme === currentTheme));
    const iconSrc = currentTheme === 'glass-light' ? 'assets/appIcon-light.png' : 'assets/appIcon.png';
    $$('.brand-icon, .final-icon').forEach((img) => { img.src = iconSrc; });
    const metaTheme = $('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', currentTheme === 'glass-light' ? '#F5F5F7' : '#071016');
    if (persist) { try { localStorage.setItem('samplerhub-site-theme', currentTheme); } catch (_) {} }
    // Let canvases repaint with resolved theme tokens
    requestAnimationFrame(() => {
      window.dispatchEvent(new CustomEvent('samplerhub-theme-changed'));
    });
  }

  /* ─────────────────────────────────────────────────────────────
     5. Shared Web Audio synthesis voices
     Used by hero preview, Stacks engine, pads and OfflineAudioContext WAV export.
     ───────────────────────────────────────────────────────────── */
  const AC = window.AudioContext || window.webkitAudioContext;
  let audioCtx = null;
  const ctxResources = new WeakMap();

  function seededRandom(seed) {
    let s = seed >>> 0;
    return function () {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  function getResources(ctx) {
    let res = ctxResources.get(ctx);
    if (res) return res;
    const sr = ctx.sampleRate;
    // Deterministic noise buffer (1.5s)
    const noise = ctx.createBuffer(1, Math.floor(sr * 1.5), sr);
    const nd = noise.getChannelData(0);
    const rnd = seededRandom(20261230);
    for (let i = 0; i < nd.length; i++) nd[i] = rnd() * 2 - 1;

    // Warm plate-like stereo impulse response (1.35s)
    const irLen = Math.floor(sr * 1.35);
    const ir = ctx.createBuffer(2, irLen, sr);
    for (let ch = 0; ch < 2; ch++) {
      const r2 = seededRandom(7001 + ch * 97);
      const data = ir.getChannelData(ch);
      for (let i = 0; i < irLen; i++) {
        const x = i / irLen;
        const decay = Math.pow(1 - x, 3.2);
        const pre = i < sr * 0.012 ? i / (sr * 0.012) : 1;
        data[i] = (r2() * 2 - 1) * decay * pre * 0.65;
      }
    }

    // Soft saturation curve
    const curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) {
      const x = (i / 1023) * 2 - 1;
      curve[i] = Math.tanh(x * 1.8) / Math.tanh(1.8);
    }

    res = { noise, ir, curve };
    ctxResources.set(ctx, res);
    return res;
  }

  function getAudioContext() {
    if (!AC) throw new Error('Web Audio unavailable');
    if (!audioCtx) audioCtx = new AC({ latencyHint: 'interactive' });
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    return audioCtx;
  }

  function midiToFreq(m) { return 440 * Math.pow(2, (m - 69) / 12); }

  function makeBus(ctx, masterVal = 0.8) {
    const r = getResources(ctx);
    const master = ctx.createGain();
    master.gain.value = masterVal;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 16;
    comp.ratio.value = 3.5;
    comp.attack.value = 0.006;
    comp.release.value = 0.16;
    master.connect(comp);
    comp.connect(ctx.destination);

    // Dotted-eighth delay bus (delayTime updated by engine when tempo changes)
    const delaySend = ctx.createGain();
    const delay = ctx.createDelay(2.0);
    delay.delayTime.value = 0.32;
    const fb = ctx.createGain(); fb.gain.value = 0.31;
    const dlp = ctx.createBiquadFilter(); dlp.type = 'lowpass'; dlp.frequency.value = 2500;
    delaySend.connect(delay);
    delay.connect(dlp);
    dlp.connect(master);
    dlp.connect(fb);
    fb.connect(delay);

    // Convolution reverb bus
    const reverbSend = ctx.createGain();
    const conv = ctx.createConvolver(); conv.buffer = r.ir;
    const rhp = ctx.createBiquadFilter(); rhp.type = 'highpass'; rhp.frequency.value = 240;
    reverbSend.connect(conv);
    conv.connect(rhp);
    rhp.connect(master);

    return { master, delaySend, reverbSend, delay, setMaster(v) { master.gain.setTargetAtTime(v, ctx.currentTime || 0, 0.02); } };
  }

  function envGain(ctx, t, peak, attack, decay) {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(Math.max(0.0002, peak), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(attack + 0.01, decay));
    return g;
  }

  function noiseSource(ctx, t, dur, r) {
    const s = ctx.createBufferSource();
    s.buffer = r.noise;
    s.loop = true;
    s.start(t, (t * 0.137) % 1.0);
    s.stop(t + dur + 0.03);
    return s;
  }

  // 1. Kick
  function voiceKick(ctx, out, t, vel = 1, tone = 1) {
    const r = getResources(ctx);
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    const base = 46 * tone;
    osc.frequency.setValueAtTime(base * 3.3, t);
    osc.frequency.exponentialRampToValueAtTime(base, t + 0.045);
    const g = envGain(ctx, t, 0.72 * vel, 0.003, 0.34);
    osc.connect(g); g.connect(out);
    osc.start(t); osc.stop(t + 0.38);

    const click = noiseSource(ctx, t, 0.018, r);
    const hp = ctx.createBiquadFilter(); hp.type = 'bandpass'; hp.frequency.value = 2100; hp.Q.value = 1.2;
    const cg = envGain(ctx, t, 0.14 * vel, 0.001, 0.018);
    click.connect(hp); hp.connect(cg); cg.connect(out);
  }

  // 2. Snare / Clap
  function voiceSnare(ctx, out, buses, t, vel = 1, variant = 0) {
    const r = getResources(ctx);
    const clapMode = variant === 0 || variant === 3;
    const offsets = clapMode ? [0, 0.011, 0.022] : [0];
    offsets.forEach((off, idx) => {
      const tt = t + off;
      const dur = idx === offsets.length - 1 ? 0.19 : 0.035;
      const n = noiseSource(ctx, tt, dur, r);
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = clapMode ? 1650 : 2100; bp.Q.value = clapMode ? 1.1 : 0.8;
      const g = envGain(ctx, tt, (idx === offsets.length - 1 ? 0.34 : 0.26) * vel, 0.002, dur);
      n.connect(bp); bp.connect(g);
      g.connect(out);
      if (buses) {
        const send = ctx.createGain(); send.gain.value = 0.14;
        g.connect(send); send.connect(buses.reverbSend);
      }
    });
    const body = ctx.createOscillator();
    body.type = 'triangle';
    body.frequency.setValueAtTime(210, t);
    body.frequency.exponentialRampToValueAtTime(135, t + 0.06);
    const bg = envGain(ctx, t, 0.24 * vel, 0.002, 0.09);
    body.connect(bg); bg.connect(out);
    body.start(t); body.stop(t + 0.12);
  }

  // 3. Hi-hat
  function voiceHat(ctx, out, t, vel = 0.8, open = false, tone = 1) {
    const r = getResources(ctx);
    const dur = open ? 0.17 : 0.042;
    const n = noiseSource(ctx, t, dur, r);
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 7600 * tone;
    const pk = ctx.createBiquadFilter(); pk.type = 'peaking'; pk.frequency.value = 10500; pk.gain.value = 3;
    const g = envGain(ctx, t, (open ? 0.13 : 0.16) * vel, 0.001, dur);
    n.connect(hp); hp.connect(pk); pk.connect(g); g.connect(out);
  }

  // 4. Perc (shaker / rim)
  function voicePerc(ctx, out, t, vel = 0.6, variant = 0) {
    const r = getResources(ctx);
    const rim = variant === 2;
    if (rim) {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(980, t);
      osc.frequency.exponentialRampToValueAtTime(620, t + 0.025);
      const g = envGain(ctx, t, 0.13 * vel, 0.001, 0.035);
      osc.connect(g); g.connect(out);
      osc.start(t); osc.stop(t + 0.05);
      return;
    }
    const dur = 0.055;
    const n = noiseSource(ctx, t, dur, r);
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = variant === 1 ? 3600 : 5200; bp.Q.value = 1.6;
    const g = envGain(ctx, t, 0.12 * vel, 0.004, dur);
    n.connect(bp); bp.connect(g); g.connect(out);
  }

  // 5. Bass
  function voiceBass(ctx, out, t, midi, dur, vel = 1, variant = 0, curve = null) {
    const saw = ctx.createOscillator(); saw.type = variant === 3 ? 'square' : 'sawtooth';
    const sub = ctx.createOscillator(); sub.type = 'sine';
    const f = midiToFreq(midi);
    saw.frequency.setValueAtTime(f * 2, t); // saw one octave up adds harmonics for small speakers
    sub.frequency.setValueAtTime(f, t);

    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass';
    const baseCut = [240, 180, 420, 300][variant % 4];
    lp.Q.value = variant === 1 ? 2.6 : 1.8;
    lp.frequency.setValueAtTime(baseCut * 4.5 * (0.85 + 0.3 * vel), t);
    lp.frequency.exponentialRampToValueAtTime(baseCut, t + Math.min(0.16, dur * 0.7));

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.28 * vel, t + 0.008);
    g.gain.setValueAtTime(0.22 * vel, t + Math.max(0.01, dur - 0.04));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.03);

    const subG = ctx.createGain(); subG.gain.value = 0.55;
    saw.connect(lp);
    sub.connect(subG);
    subG.connect(lp);
    if (curve) {
      const ws = ctx.createWaveShaper(); ws.curve = curve; ws.oversample = '2x';
      lp.connect(ws); ws.connect(g);
    } else {
      lp.connect(g);
    }
    g.connect(out);
    saw.start(t); sub.start(t);
    saw.stop(t + dur + 0.06); sub.stop(t + dur + 0.06);
  }

  // 6. Chords (Rhodes-like warm poly voice)
  function voiceChords(ctx, out, buses, t, notes, dur, vel = 1) {
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2300; lp.Q.value = 0.7;
    const mix = ctx.createGain(); mix.gain.value = 0.5;
    lp.connect(mix); mix.connect(out);
    if (buses) {
      const ds = ctx.createGain(); ds.gain.value = 0.13; mix.connect(ds); ds.connect(buses.delaySend);
      const rs = ctx.createGain(); rs.gain.value = 0.24; mix.connect(rs); rs.connect(buses.reverbSend);
    }
    notes.forEach((m, idx) => {
      [-4, 4].forEach((det) => {
        const o = ctx.createOscillator();
        o.type = idx === 0 ? 'sine' : 'triangle';
        o.frequency.value = midiToFreq(m);
        o.detune.value = det;
        const g = ctx.createGain();
        const peak = (0.09 * vel) * (idx === 0 ? 0.7 : 1);
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(peak, t + 0.014 + idx * 0.004);
        g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak * 0.45), t + Math.min(0.35, dur * 0.55));
        g.gain.setValueAtTime(Math.max(0.0002, peak * 0.45), t + Math.max(0.04, dur - 0.06));
        g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.06);
        o.connect(g); g.connect(lp);
        o.start(t); o.stop(t + dur + 0.1);
      });
    });
  }

  // 7. Lead (pluck synth with delay/reverb send)
  function voiceLead(ctx, out, buses, t, midi, dur, vel = 1, variant = 0) {
    const osc = ctx.createOscillator(); osc.type = variant === 1 ? 'triangle' : 'sawtooth';
    osc.frequency.value = midiToFreq(midi);
    const osc2 = ctx.createOscillator(); osc2.type = 'sine'; osc2.frequency.value = midiToFreq(midi);
    osc2.detune.value = 3;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 2.2;
    lp.frequency.setValueAtTime(variant === 2 ? 2600 : 3600, t);
    lp.frequency.exponentialRampToValueAtTime(650, t + Math.min(0.3, dur * 0.85));

    const g = ctx.createGain();
    const peak = 0.105 * vel;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + 0.006);
    g.gain.exponentialRampToValueAtTime(peak * 0.35, t + Math.min(0.18, dur * 0.5));
    g.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(0.08, dur));

    const o2g = ctx.createGain(); o2g.gain.value = 0.45;
    osc.connect(lp); osc2.connect(o2g); o2g.connect(lp);
    lp.connect(g); g.connect(out);
    if (buses) {
      const ds = ctx.createGain(); ds.gain.value = 0.32; g.connect(ds); ds.connect(buses.delaySend);
      const rs = ctx.createGain(); rs.gain.value = 0.2; g.connect(rs); rs.connect(buses.reverbSend);
    }
    osc.start(t); osc2.start(t);
    osc.stop(t + dur + 0.05); osc2.stop(t + dur + 0.05);
  }

  // 8. Pad (lush warm stereo swell)
  function voicePad(ctx, out, buses, t, notes, dur, vel = 1) {
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 980; lp.Q.value = 0.6;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.11 * vel, t + Math.min(0.45, dur * 0.32));
    g.gain.setValueAtTime(0.1 * vel, t + Math.max(0.5, dur - 0.5));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.35);
    lp.connect(g); g.connect(out);
    if (buses) {
      const rs = ctx.createGain(); rs.gain.value = 0.42; g.connect(rs); rs.connect(buses.reverbSend);
    }
    notes.forEach((m, idx) => {
      [-9, 9].forEach((det, side) => {
        const o = ctx.createOscillator(); o.type = side === 0 ? 'sawtooth' : 'triangle';
        o.frequency.value = midiToFreq(m);
        o.detune.value = det + (idx - 1.5) * 2;
        o.connect(lp);
        o.start(t); o.stop(t + dur + 0.4);
      });
    });
  }

  /* ─────────────────────────────────────────────────────────────
     6. Musical data: chords, pentatonic scales, patterns, stacks layers
     ───────────────────────────────────────────────────────────── */
  const KEY_OPTIONS = [
    { label: 'C', pc: 0 }, { label: 'C♯', pc: 1 }, { label: 'D', pc: 2 }, { label: 'E♭', pc: 3 },
    { label: 'E', pc: 4 }, { label: 'F', pc: 5 }, { label: 'F♯', pc: 6 }, { label: 'G', pc: 7 },
    { label: 'A♭', pc: 8 }, { label: 'A', pc: 9 }, { label: 'B♭', pc: 10 }, { label: 'B', pc: 11 },
  ];

  function keyShortName(pc, mode) {
    const base = KEY_OPTIONS[pc].label;
    return mode === 'min' ? `${base}m` : base;
  }

  // Returns 4 chord voicings (midi arrays) for a 4-bar loop
  function getProgression(pc, mode) {
    let r = 48 + pc;
    if (r > 57) r -= 12; // keep root voicing in C3..A3
    if (mode === 'min') {
      return [
        [0, 3, 7, 10].map((x) => r + x),          // i m7
        [-4, 0, 3, 7].map((x) => r + x),          // VI maj7
        [3, 7, 10, 14].map((x) => r + x),         // III maj7 (Cmaj7 relative Am)
        [-2, 2, 5, 7].map((x) => r + x),          // VII 6
      ];
    }
    return [
      [0, 4, 7, 11].map((x) => r + x),            // I maj7
      [7, 11, 14, 17].map((x) => r + x),          // V 7
      [9, 12, 16, 19].map((x) => r + x),          // vi m7
      [5, 9, 12, 16].map((x) => r + x),           // IV maj7
    ];
  }

  function getScale(pc, mode) {
    const root = 60 + ((pc % 12) + 12) % 12; // root in octave 4 (C4=60, A4=69)
    const offsets = mode === 'min' ? [0, 3, 5, 7, 10] : [0, 2, 4, 7, 9];
    return offsets.map((o) => root + o);
  }

  // 8 roles with deterministic musical variants
  const ROLE_DEFS = [
    { id: 'kick', color: '#EF4444', zh: '底鼓', en: 'Kick', names: ['Deep Punch Kick', 'Sub Weight 808', 'Tight Vinyl Kick', 'Club Knock 09'] },
    { id: 'snare', color: '#F59E0B', zh: '军鼓', en: 'Clap / Snare', names: ['Velvet Clap 03', 'Tight Studio Snare', 'Rim & Snap', 'Wide Layer Clap'] },
    { id: 'hihat', color: '#EAB308', zh: '踩镲', en: 'Hi-Hat', names: ['Closed Hat Groove', 'Shuffled 16ths', 'Open Air Hat', 'Dusty Swing Hat'] },
    { id: 'perc', color: '#A78BFA', zh: '打击', en: 'Perc', names: ['Soft Shaker Top', 'Syncopated Maraca', 'Wood Rim Clicks', 'Organic Perc Loop'] },
    { id: 'bass', color: '#22D3EE', zh: '贝斯', en: 'Bass', names: ['Analog Reese Sub', 'Deep Dub Bass', 'Octave Pulse Bass', 'Filter Glide Bass'] },
    { id: 'chords', color: '#34D399', zh: '和弦', en: 'Chords', names: ['Warm Rhodes Stabs', 'Velvet Keys Comp', 'Electric Piano Wide', 'Sunset House Keys'] },
    { id: 'lead', color: '#0A84FF', zh: '旋律', en: 'Lead', names: ['Glass Pluck Motif', 'Bell Arp Cascade', 'Pulse Arp Line', 'Silk Synth Phrase'] },
    { id: 'pad', color: '#EC4899', zh: '铺底', en: 'Pad', names: ['Nebula Air Pad', 'Deep Space Strings', 'Morning Mist Pad', 'Analog Choir Air'] },
  ];

  function emptySteps() { return Array.from({ length: 64 }, () => null); }

  // Build deterministic musical pattern for layer kind & variant
  function buildPattern(kind, variant) {
    const v = variant % 4;
    if (kind === 'kick') {
      const hits = emptySteps();
      const patterns = [
        [0, 16, 32, 48].map((s) => [s, 1]),
        [[0, 1], [6, 0.7], [10, 0.85], [16, 1], [26, 0.75], [32, 1], [38, 0.7], [42, 0.88], [48, 1], [58, 0.8]].map((x) => x),
        [[0, 1], [8, 0.8], [14, 0.75], [16, 1], [22, 0.7], [32, 1], [40, 0.85], [46, 0.78], [48, 1], [56, 0.8], [62, 0.65]].map((x) => x),
        [[0, 1], [3, 0.55], [16, 1], [19, 0.5], [32, 1], [42, 0.8], [48, 1], [51, 0.5]].map((x) => x),
      ];
      patterns[v].forEach(([s, vel]) => { hits[s] = { vel }; });
      return hits;
    }
    if (kind === 'snare') {
      const hits = emptySteps();
      const templates = [
        [[4, 0.9], [20, 0.95], [36, 0.9], [52, 0.95], [59, 0.35]],
        [[4, 0.9], [12, 0.35], [20, 0.95], [28, 0.4], [36, 0.9], [44, 0.35], [52, 0.95], [61, 0.5], [63, 0.4]],
        [[4, 0.85], [20, 0.9], [36, 0.85], [48, 0.5], [52, 0.9]],
        [[4, 0.95], [14, 0.4], [20, 0.95], [34, 0.35], [36, 0.95], [52, 0.95], [56, 0.4], [58, 0.45]],
      ];
      templates[v].forEach(([s, vel]) => { hits[s] = { vel }; });
      return hits;
    }
    if (kind === 'hihat') {
      const hits = emptySteps();
      for (let s = 0; s < 64; s++) {
        if (v === 0) {
          if (s % 4 === 2) hits[s] = { vel: 0.95, open: false };
          else if (s % 4 === 0) hits[s] = { vel: 0.5 };
        } else if (v === 1) {
          if (s % 2 === 0) hits[s] = { vel: s % 4 === 2 ? 0.95 : 0.42, open: s % 32 === 30 };
          else if (s % 4 === 3) hits[s] = { vel: 0.28 };
        } else if (v === 2) {
          if (s % 4 === 2) hits[s] = { vel: 0.85, open: true };
          else if (s % 4 === 0) hits[s] = { vel: 0.55 };
        } else {
          if (s % 4 === 2 || s % 16 === 11 || s % 16 === 15) hits[s] = { vel: s % 4 === 2 ? 0.8 : 0.42, open: s % 16 === 14 };
          else if (s % 2 === 0) hits[s] = { vel: 0.36 };
        }
      }
      return hits;
    }
    if (kind === 'perc') {
      const hits = emptySteps();
      const idxs = [2, 5, 7, 9, 11, 14, 18, 21, 23, 25, 27, 30, 34, 37, 39, 41, 43, 46, 50, 53, 55, 57, 59, 62];
      idxs.forEach((s, i) => {
        if (v === 0 && i % 2 === 1) return;
        if (v === 3 && i % 3 === 0) return;
        hits[s] = { vel: s % 4 === 0 ? 0.85 : (i % 2 ? 0.5 : 0.7) };
      });
      return hits;
    }
    if (kind === 'bass') {
      const st = emptySteps();
      const sets = [
        [[0, 0, 3], [6, 0, 2], [10, 12, 2], [12, 0, 3], [16, 0, 3], [22, 0, 2], [26, 12, 2], [28, 7, 3], [32, 0, 3], [38, 0, 2], [42, 12, 2], [44, 0, 3], [48, 0, 3], [54, 7, 2], [58, 12, 3], [62, 10, 1]],
        [[0, 0, 6], [8, 0, 3], [14, 7, 2], [16, 0, 5], [24, 12, 3], [32, 0, 6], [40, 10, 3], [46, 12, 2], [48, 0, 5], [56, 7, 4]],
        [[0, 0, 2], [4, 12, 2], [6, 0, 2], [12, 0, 2], [14, 7, 2], [16, 0, 2], [20, 12, 2], [22, 0, 2], [28, 10, 2], [32, 0, 2], [36, 12, 2], [38, 0, 2], [44, 0, 2], [46, 7, 2], [48, 0, 2], [52, 12, 2], [54, 0, 2], [60, 12, 2], [62, 10, 2]],
        [[0, 0, 4], [5, 0, 1], [8, 12, 2], [11, 7, 3], [16, 0, 4], [21, 12, 1], [24, 0, 2], [27, 10, 4], [32, 0, 4], [37, 0, 1], [40, 12, 2], [43, 7, 3], [48, 0, 4], [53, 12, 1], [56, 10, 3], [59, 7, 3]],
      ];
      sets[v].forEach(([s, off, len]) => { st[s] = { off, dur: Math.max(0.8, len * 0.92) }; });
      return st;
    }
    if (kind === 'chords') {
      const st = emptySteps();
      const rhythms = [
        [[0, 5, 0.85], [10, 2, 0.6], [14, 2, 0.55], [16, 4, 0.75], [22, 2, 0.6], [32, 5, 0.85], [42, 2, 0.6], [46, 2, 0.55], [48, 4, 0.75], [54, 3, 0.65]],
        [[0, 8, 0.8], [12, 3, 0.6], [16, 6, 0.75], [28, 3, 0.6], [32, 8, 0.8], [44, 3, 0.6], [48, 6, 0.75], [58, 3, 0.6]],
        [[0, 3, 0.8], [6, 2, 0.55], [8, 2, 0.6], [16, 3, 0.8], [22, 2, 0.55], [24, 2, 0.6], [32, 3, 0.8], [38, 2, 0.55], [40, 2, 0.6], [48, 3, 0.8], [54, 2, 0.55], [56, 2, 0.6]],
        [[0, 14, 0.75], [16, 5, 0.65], [24, 5, 0.6], [32, 14, 0.75], [48, 6, 0.65], [56, 5, 0.6]],
      ];
      rhythms[v].forEach(([s, dur, vel]) => { st[s] = { dur, vel }; });
      return st;
    }
    if (kind === 'lead') {
      // Seeded pentatonic melody: rhythm templates + varied scale degrees
      const rng = seededRandom(4400 + v * 917);
      const st = emptySteps();
      const rhythms = [
        [0, 3, 6, 8, 12, 16, 19, 22, 24, 28, 32, 35, 38, 40, 44, 48, 51, 54, 56, 60],
        [0, 2, 4, 7, 10, 12, 14, 16, 18, 20, 23, 26, 32, 34, 36, 39, 42, 44, 46, 48, 50, 52, 55, 58, 62],
        [2, 6, 8, 10, 16, 18, 24, 26, 32, 34, 40, 42, 48, 50, 56, 58, 62],
        [0, 4, 6, 12, 16, 20, 22, 28, 32, 36, 38, 44, 48, 52, 54, 60],
      ];
      rhythms[v].forEach((s, idx) => {
        const scaleDegree = v === 1
          ? [4, 3, 2, 1, 0][idx % 5]
          : [0, 2, 4, 3, 5, 4, 2, 1][Math.floor(rng() * 8)];
        st[s] = { scaleIdx: Math.max(0, Math.min(6, scaleDegree)), dur: (v === 3 ? 3 : 1.6), vel: 0.65 + rng() * 0.35 };
      });
      // Anchor root on bar 1 beat 1
      st[0] = { scaleIdx: 0, dur: 2.2, vel: 0.9 };
      return st;
    }
    // pad: long swells at bar boundaries
    const st = emptySteps();
    st[0] = { dur: 16, vel: 0.9 };
    st[16] = { dur: 16, vel: 0.85 };
    st[32] = { dur: 16, vel: 0.92 };
    st[48] = { dur: 16, vel: 0.9 };
    return st;
  }

  // Trigger a layer voice for a given 16th-note step (shared realtime + offline)
  function triggerLayerStep(ctx, out, buses, layer, pattern, step, t, stepDur, musical) {
    const kind = layer.kind;
    const item = pattern[step];
    if (!item) return;
    const v = layer.variant % 4;
    const barIdx = Math.floor(step / 16) % 4;
    const chord = musical.chords[barIdx];
    const chRoot = chord[0];

    if (kind === 'kick') {
      voiceKick(ctx, out, t, item.vel, [1, 0.92, 1.06, 1][v]);
    } else if (kind === 'snare') {
      voiceSnare(ctx, out, buses, t, item.vel, v);
    } else if (kind === 'hihat') {
      voiceHat(ctx, out, t, item.vel, Boolean(item.open), [1, 1.08, 0.95, 1.04][v]);
    } else if (kind === 'perc') {
      voicePerc(ctx, out, t, item.vel, v);
    } else if (kind === 'bass') {
      // chord root is around octave 3; drop 2 octaves for deep sub root
      const rootMidi = chRoot - 24;
      const midi = rootMidi + item.off;
      voiceBass(ctx, out, t, midi, item.dur * stepDur, item.vel || 0.9, v, buses.curve);
    } else if (kind === 'chords') {
      voiceChords(ctx, out, buses, t, chord, item.dur * stepDur, item.vel);
    } else if (kind === 'lead') {
      const scale = musical.scale;
      const midi = scale[item.scaleIdx % scale.length] + (item.scaleIdx >= scale.length ? 12 : 0);
      voiceLead(ctx, out, buses, t, midi, item.dur * stepDur, item.vel, v);
    } else if (kind === 'pad') {
      // Soft voicing shifted down an octave for airy pad bed
      voicePad(ctx, out, buses, t, chord.map((n) => n - 12), item.dur * stepDur, item.vel);
    }
  }

  // Compute 84 waveform bar amplitudes from the layer's pattern (looks like real loop energy)
  function patternWaveform(layer, pattern) {
    const bars = 84;
    const raw = [];
    let maxV = 0.001;
    const sustain = kindSustain(layer.kind);
    for (let i = 0; i < bars; i++) {
      const pos = (i / bars) * 64;
      let energy = 0;
      for (let s = 0; s < 64; s++) {
        const item = pattern[s];
        if (!item) continue;
        const vel = item.vel != null ? item.vel : (item.vel === 0 ? 0 : 0.8);
        if (sustain) {
          const durSteps = (item.dur || 2);
          const dx = pos - s;
          if (dx >= -0.3 && dx <= durSteps + 2.5) {
            const env = dx < 0 ? 1 + dx / 0.3 : (dx <= durSteps * 0.7 ? 0.92 : Math.max(0.12, 0.92 * Math.exp(-(dx - durSteps * 0.7) / 1.1)));
            energy = Math.max(energy, vel * env);
          }
        } else {
          const dx = pos - s;
          if (dx >= -0.35 && dx < 5.5) {
            const env = dx < 0 ? 1 + dx / 0.35 : Math.exp(-dx / 1.65);
            energy += vel * env * 0.95;
          }
        }
      }
      const texture = 0.05 * Math.sin(i * 1.9) + 0.04 * Math.cos(i * 0.73);
      const floor = sustain ? 0.2 : 0.13;
      const val = Math.max(0, energy + floor + texture);
      raw.push(val);
      if (val > maxV) maxV = val;
    }
    return raw.map((v) => Math.max(0.14, Math.min(1, (v / maxV) * 0.94)));
  }
  function kindSustain(kind) { return kind === 'bass' || kind === 'chords' || kind === 'lead' || kind === 'pad'; }

  /* ─────────────────────────────────────────────────────────────
     7. WAV encoder (16-bit PCM stereo)
     ───────────────────────────────────────────────────────────── */
  function encodeWav16(buffer) {
    const channels = 2;
    const sr = buffer.sampleRate;
    const len = buffer.length;
    const dataBytes = len * channels * 2;
    const ab = new ArrayBuffer(44 + dataBytes);
    const view = new DataView(ab);
    const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataBytes, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, sr, true);
    view.setUint32(28, sr * channels * 2, true);
    view.setUint16(32, channels * 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, dataBytes, true);

    const ch0 = buffer.getChannelData(0);
    const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;
    let offset = 44;
    for (let i = 0; i < len; i++) {
      const a = Math.max(-1, Math.min(1, ch0[i]));
      const b = Math.max(-1, Math.min(1, ch1[i]));
      view.setInt16(offset, a < 0 ? a * 0x8000 : a * 0x7fff, true);
      view.setInt16(offset + 2, b < 0 ? b * 0x8000 : b * 0x7fff, true);
      offset += 4;
    }
    return new Blob([ab], { type: 'audio/wav' });
  }

  /* ─────────────────────────────────────────────────────────────
     8. Hero interactive library preview
     ───────────────────────────────────────────────────────────── */
  const CAT_META = {
    kick: { color: '#EF4444', icon: 'waveform', zh: 'Kick 底鼓', en: 'Kick' },
    snare: { color: '#F59E0B', icon: 'grid', zh: 'Snare 军鼓', en: 'Snare' },
    bass: { color: '#22D3EE', icon: 'equalizer', zh: 'Bass 贝斯', en: 'Bass' },
    hihat: { color: '#EAB308', icon: 'sliders', zh: 'Hi-Hat 踩镲', en: 'Hi-Hat' },
    chord: { color: '#34D399', icon: 'music', zh: 'Chord 和弦', en: 'Chord' },
    loop: { color: '#F472B6', icon: 'repeat', zh: 'Loop 循环', en: 'Loop' },
    fx: { color: '#38BDF8', icon: 'sparkles', zh: 'FX 效果', en: 'FX' },
  };

  const LOCAL_SAMPLES = [
    { id: 1, name: 'Velvet_Kick_Weight_01.wav', bpm: 120, key: '—', dur: 8.0, cat: 'kick', kind: 'kick', tag: 'One-shot', durText: '0:08', count: 3842 },
    { id: 2, name: 'Aurelia_Bass_Groove_122_Am.wav', bpm: 122, key: 'Am', dur: 31.5, cat: 'bass', kind: 'bass', tag: 'Loop', durText: '0:32', count: 1290 },
    { id: 3, name: 'Amber_Rhodes_Stabs_120_Cm.wav', bpm: 120, key: 'Cm', dur: 31.8, cat: 'chord', kind: 'chords', tag: 'Loop', durText: '0:32', count: 864 },
    { id: 4, name: 'Silk_Pluck_Melody_122_Am.wav', bpm: 122, key: 'Am', dur: 31.5, cat: 'loop', kind: 'lead', tag: 'Melodic', durText: '0:31', count: 2210 },
    { id: 5, name: 'Mono_Swung_Hat_Tight_04.wav', bpm: 120, key: '—', dur: 8.2, cat: 'hihat', kind: 'hihat', tag: 'One-shot', durText: '0:08', count: 3104 },
    { id: 6, name: 'Velvet_Clap_Snare_Layer_09.wav', bpm: 120, key: '—', dur: 0.8, cat: 'snare', kind: 'snare', tag: 'One-shot', durText: '0:01', count: 1793 },
    { id: 7, name: 'Nebula_Air_Pad_122_Am.wav', bpm: 122, key: 'Am', dur: 47.2, cat: 'loop', kind: 'pad', tag: 'Ambient', durText: '0:47', count: 640 },
    { id: 8, name: 'House_Perc_Shuffle_124_C.wav', bpm: 124, key: '—', dur: 15.6, cat: 'fx', kind: 'perc', tag: 'Perc', durText: '0:16', count: 938 },
  ];

  const ONLINE_SAMPLES = [
    { id: 101, name: 'Freesound · Urban Alley Footsteps Texture.wav', bpm: 0, key: '—', dur: 12.4, cat: 'fx', kind: 'perc', src: 'Freesound', durText: '0:12' },
    { id: 102, name: 'Pixabay · Deep Analog Bass Loop 110 Am.wav', bpm: 110, key: 'Am', dur: 26.2, cat: 'bass', kind: 'bass', src: 'Pixabay', durText: '0:26' },
    { id: 103, name: 'SND.dev · Synth Pluck Sequence 128 Gm.wav', bpm: 128, key: 'Gm', dur: 30.0, cat: 'loop', kind: 'lead', src: 'SND.dev', durText: '0:30' },
    { id: 104, name: 'LotsOfSounds · Dusty Snare Break 95 Bpm.wav', bpm: 95, key: '—', dur: 20.2, cat: 'snare', kind: 'snare', src: 'LotsOfSounds', durText: '0:20' },
    { id: 105, name: 'Pixabay · Warm Felt Piano Chords 90 C.wav', bpm: 90, key: 'C', dur: 42.7, cat: 'chord', kind: 'chords', src: 'Pixabay', durText: '0:43' },
  ];

  // Per-kind pattern builders for single-track preview (pattern of 32 or 64 steps, simpler)
  function previewPattern(kind) {
    const p = buildPattern(kind, kind === 'hihat' ? 0 : 0);
    return p;
  }

  const heroState = {
    view: 'library',
    category: 'all',
    query: '',
    favorites: new Set([2, 4]),
    filtered: [],
    currentId: null,
    playing: false,
    loop: true,
    volume: 0.72,
    pausedSec: 0,
    startCtxTime: 0,
    stepIndex: 0,
    nextNoteTime: 0,
    timer: null,
    stopTimer: null,
    pattern: null,
    bus: null,
    musical: null,
    cycleSteps: 64,
    inView: true,
  };
  let heroTransportVisible = true;

  function stepDurForBpm(bpm) { return 60 / bpm / 4; }

  function initHeroBus() {
    if (!heroState.bus) {
      heroState.bus = makeBus(getAudioContext(), heroState.volume * 0.85);
      heroState.bus.curve = getResources(heroState.bus.master.context).curve;
    }
  }

  function clearHeroTimers() {
    if (heroState.timer) { clearInterval(heroState.timer); heroState.timer = null; }
    if (heroState.stopTimer) { clearTimeout(heroState.stopTimer); heroState.stopTimer = null; }
  }

  function stopHeroPreview(resetPos = true) {
    heroState.playing = false;
    clearHeroTimers();
    if (heroState.bus && audioCtx) {
      const now = audioCtx.currentTime;
      if (resetPos) {
        heroState.pausedSec = 0;
        heroState.stepIndex = 0;
      } else {
        heroState.pausedSec = Math.max(0, now - heroState.startCtxTime) % (heroState.cycleSteps * heroState.curStepDur || 0.1);
      }
    }
    updateHeroStatus();
  }

  function heroScheduleTick() {
    if (!heroState.playing || !audioCtx) return;
    const ctx = audioCtx;
    const sample = [...LOCAL_SAMPLES, ...ONLINE_SAMPLES].find((s) => s.id === heroState.currentId) || LOCAL_SAMPLES[0];
    const bpm = sample.bpm || 120;
    const sd = stepDurForBpm(bpm);
    heroState.curStepDur = sd;
    heroState.cycleSteps = sample.kind === 'kick' || sample.kind === 'hihat' || sample.kind === 'snare' ? 32 : 64;
    // Background-tab throttle guard: skip missed steps instead of burst-scheduling them
    if (heroState.nextNoteTime < ctx.currentTime - sd) {
      const skipped = Math.ceil((ctx.currentTime - heroState.nextNoteTime) / sd);
      heroState.stepIndex += skipped;
      heroState.nextNoteTime += skipped * sd;
      heroState.startCtxTime = heroState.nextNoteTime - heroState.stepIndex * sd;
    }
    while (heroState.nextNoteTime < ctx.currentTime + 0.12) {
      const step = heroState.stepIndex % heroState.cycleSteps;
      const swing = (heroState.layerKind === 'hihat' || sample.kind === 'hihat') && step % 2 === 1 ? sd * 0.14 : 0;
      const t = heroState.nextNoteTime + swing;
      const fakeLayer = { kind: sample.kind, variant: 0, gain: 85 };
      triggerLayerStep(ctx, heroState.bus.master, heroState.bus, fakeLayer, heroState.pattern, step, t, sd, heroState.musical);
      heroState.stepIndex++;
      heroState.nextNoteTime += sd;
      if (heroState.stepIndex % heroState.cycleSteps === 0 && !heroState.loop) {
        const endTime = heroState.nextNoteTime;
        if (heroState.timer) { clearInterval(heroState.timer); heroState.timer = null; }
        if (heroState.stopTimer) clearTimeout(heroState.stopTimer);
        heroState.stopTimer = setTimeout(() => stopHeroPreview(true), Math.max(0, (endTime - ctx.currentTime) * 1000));
        return;
      }
    }
  }

  function startHeroPreview(sampleId, fromOffsetSec = null) {
    try {
      getAudioContext();
      initHeroBus();
    } catch (e) {
      toast(t('audio.unavailable'), 'warning');
      return;
    }
    pauseStacksForExternalPreview();
    clearHeroTimers();

    const sample = [...LOCAL_SAMPLES, ...ONLINE_SAMPLES].find((s) => s.id === sampleId) || LOCAL_SAMPLES[0];
    heroState.currentId = sample.id;
    heroState.layerKind = sample.kind;
    heroState.pattern = previewPattern(sample.kind);
    const keyMap = { C: 0, F: 5, G: 7, A: 9 };
    const keyMatch = /^([A-G])m?/.exec(sample.key || '');
    const kp = keyMatch && keyMap[keyMatch[1]] != null ? keyMap[keyMatch[1]] : 9;
    const km = keyMatch && sample.key.endsWith('m') ? 'min' : 'maj';
    heroState.musical = { chords: getProgression(kp, km), scale: getScale(kp, km) };
    heroState.cycleSteps = sample.kind === 'kick' || sample.kind === 'hihat' || sample.kind === 'snare' ? 32 : 64;
    const sd = stepDurForBpm(sample.bpm || 120);
    heroState.curStepDur = sd;

    const offset = fromOffsetSec != null ? fromOffsetSec : 0;
    const cycleSec = heroState.cycleSteps * sd;
    const wrapped = ((offset % cycleSec) + cycleSec) % cycleSec;
    heroState.stepIndex = Math.floor(wrapped / sd);
    heroState.nextNoteTime = audioCtx.currentTime + 0.05;
    heroState.startCtxTime = heroState.nextNoteTime - heroState.stepIndex * sd;
    heroState.playing = true;

    heroScheduleTick();
    heroState.timer = setInterval(heroScheduleTick, 25);
    updateHeroStatus();
  }

  function toggleHeroPlay() {
    if (heroState.playing) {
      stopHeroPreview(false);
    } else {
      startHeroPreview(heroState.currentId || (heroState.filtered[0] && heroState.filtered[0].id) || 1, heroState.pausedSec);
    }
  }

  function updateHeroStatus() {
    const sample = [...LOCAL_SAMPLES, ...ONLINE_SAMPLES].find((s) => s.id === heroState.currentId);
    const statusText = $('#hero-status-text');
    const pill = $('#hero-status-pill');
    const pbTitle = $('#hero-pb-title');
    const playBtn = $('#hero-play-btn');
    if (heroState.playing && sample) {
      statusText.textContent = `${t('app.statusPlaying')} · ${sample.name.slice(0, 28)}`;
      pill.classList.add('is-playing');
      pbTitle.textContent = sample.name;
      playBtn.innerHTML = iconMarkup('pause', 16);
    } else {
      statusText.textContent = t('app.statusReady');
      pill.classList.remove('is-playing');
      pbTitle.textContent = t('app.statusReady');
      playBtn.innerHTML = iconMarkup('play', 16);
    }
    // Keep row highlight and play icons in sync with actual playback state (including pause and mutual exclusion)
    $$('#hero-sample-list .sample-row').forEach((row) => {
      const active = Boolean(heroState.playing && Number(row.dataset.sampleId) === heroState.currentId);
      row.classList.toggle('is-playing', active);
      const btn = row.querySelector('.s-row-play');
      if (btn) btn.innerHTML = iconMarkup(active ? 'pause' : 'play', 12);
    });
    updateMiniPlayer(true);
  }

  // Floating mini player state (shown when playing and hero transport bar is offscreen; zero layout reads)
  let lastMiniPct = '';
  function updateMiniPlayer(forceText = false) {
    const box = $('#mini-player');
    if (!box) return;
    const shouldShow = Boolean(heroState.playing && !heroTransportVisible && !lightboxOpen);
    if (box.hidden === shouldShow) box.hidden = !shouldShow;
    if (!shouldShow) return;

    const sample = [...LOCAL_SAMPLES, ...ONLINE_SAMPLES].find((s) => s.id === heroState.currentId);
    const titleEl = $('#mini-player-title');
    const txt = sample ? sample.name : '';
    if (forceText || titleEl.textContent !== txt) titleEl.textContent = txt;

    if (audioCtx && heroState.playing && sample) {
      const cycleSec = heroState.cycleSteps * heroState.curStepDur;
      const frac = cycleSec > 0 ? ((Math.max(0, audioCtx.currentTime - heroState.startCtxTime) % cycleSec) / cycleSec) : 0;
      const pct = `${(frac * 100).toFixed(1)}%`;
      if (pct !== lastMiniPct) { lastMiniPct = pct; $('#mini-player-fill').style.width = pct; }
    }

    const playBtn = $('#mini-play-btn');
    const iconState = heroState.playing ? 'pause' : 'play';
    if (playBtn.dataset.state !== iconState) {
      playBtn.dataset.state = iconState;
      playBtn.innerHTML = iconMarkup(iconState, 16);
    }
    playBtn.setAttribute('aria-label', t(heroState.playing ? 'mini.pause' : 'mini.play'));
    playBtn.title = t(heroState.playing ? 'mini.pause' : 'mini.play');
    $('#mini-close-btn').setAttribute('aria-label', t('mini.stop'));
    $('#mini-close-btn').title = t('mini.stop');
    $('#mini-info').title = t('mini.back');
  }

  function initMiniPlayer() {
    $('#mini-play-btn').addEventListener('click', () => { toggleHeroPlay(); updateMiniPlayer(true); });
    $('#mini-close-btn').addEventListener('click', () => { stopHeroPreview(true); updateMiniPlayer(true); });
    $('#mini-info').addEventListener('click', () => smoothScrollEl($('#hero-app-window'), 'center'));
    window.addEventListener('scroll', () => updateMiniPlayer(false), { passive: true });
  }

  function sampleWaveBars(sample) {
    const bars = 110;
    const arr = [];
    const rnd = seededRandom(sample.id * 1337);
    for (let i = 0; i < bars; i++) {
      const x = i / bars;
      let h = 0.3;
      if (sample.kind === 'kick') {
        h = 0.85 * Math.exp(-((x % 0.125) / 0.06)) + 0.08 + rnd() * 0.08;
      } else if (sample.kind === 'snare') {
        h = 0.15 + 0.8 * Math.exp(-x * 3.5) * (0.6 + 0.4 * rnd()) + (x > 0.45 && x < 0.55 ? 0.4 : 0);
      } else if (sample.kind === 'hihat' || sample.kind === 'perc') {
        h = (i % 3 === 0 ? 0.85 : 0.35) * (0.65 + 0.35 * rnd());
      } else if (sample.kind === 'pad') {
        h = 0.42 + 0.34 * Math.sin(x * Math.PI * 3) + 0.12 * rnd();
      } else if (sample.kind === 'chords') {
        h = (i % 14 < 6 ? 0.78 : 0.26) * (0.8 + 0.2 * rnd());
      } else {
        h = 0.28 + 0.62 * Math.abs(Math.sin(i * 0.37)) * (0.65 + 0.35 * rnd());
      }
      arr.push(Math.max(0.08, Math.min(1, h)));
    }
    return arr;
  }

  function filterHeroSamples() {
    const pool = heroState.view === 'online'
      ? ONLINE_SAMPLES
      : heroState.view === 'favorites'
        ? [...LOCAL_SAMPLES, ...ONLINE_SAMPLES].filter((s) => heroState.favorites.has(s.id))
        : LOCAL_SAMPLES;
    const q = heroState.query.trim().toLowerCase();
    return pool.filter((s) => {
      if (heroState.category !== 'all' && s.cat !== heroState.category) return false;
      if (!q) return true;
      return s.name.toLowerCase().includes(q) || String(s.bpm).includes(q) || (s.key && s.key.toLowerCase().includes(q)) || (s.tag && s.tag.toLowerCase().includes(q)) || (s.src && s.src.toLowerCase().includes(q)) || (CAT_META[s.cat] && CAT_META[s.cat][(lang === 'zh-CN' ? 'zh' : 'en')].toLowerCase().includes(q));
    });
  }

  function renderHeroTree() {
    const tree = $('#hero-cat-tree');
    tree.innerHTML = `<div class="tree-header"><span>${t('sidebar.categories')}</span></div>`;
    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = 'tree-node' + (heroState.category === 'all' ? ' is-active' : '');
    allBtn.style.setProperty('--cat-color', 'var(--brand-primary)');
    allBtn.innerHTML = `${iconMarkup('folderPlus', 14)}<span>${t('app.all')}</span><span class="count">${LOCAL_SAMPLES.length}</span>`;
    allBtn.addEventListener('click', () => { heroState.category = 'all'; renderHeroTree(); renderHeroRows(true); renderHeroChips(); });
    tree.appendChild(allBtn);

    Object.entries(CAT_META).forEach(([key, m]) => {
      const count = LOCAL_SAMPLES.filter((s) => s.cat === key).length;
      if (!count) return;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tree-node' + (heroState.category === key ? ' is-active' : '');
      btn.style.setProperty('--cat-color', m.color);
      const cleanCounts = { kick: 1840, snare: 960, bass: 1240, hihat: 1620, chord: 740, loop: 1920, fx: 420 };
      btn.innerHTML = `${iconMarkup(m.icon, 14)}<span>${m[(lang === 'zh-CN' ? 'zh' : 'en')]}</span><span class="count">${cleanCounts[key] || 300}</span>`;
      btn.addEventListener('click', () => {
        heroState.category = key;
        if (heroState.view === 'online') heroState.view = 'library';
        syncHeroViewButtons();
        renderHeroTree(); renderHeroRows(true); renderHeroChips();
      });
      tree.appendChild(btn);
    });
  }

  function renderHeroChips() {
    const wrap = $('#hero-filter-chips');
    wrap.innerHTML = '';
    const cats = ['all', 'kick', 'bass', 'chord', 'loop', 'hihat', 'snare'];
    cats.forEach((c) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'f-chip' + (heroState.category === c ? ' is-active' : '');
      btn.textContent = c === 'all' ? t('app.all') : CAT_META[c][(lang === 'zh-CN' ? 'zh' : 'en')].split(' ')[0];
      btn.addEventListener('click', () => {
        heroState.category = c;
        renderHeroChips(); renderHeroRows(true); renderHeroTree();
      });
      wrap.appendChild(btn);
    });
  }

  function renderHeroRows(rebuild = true) {
    if (rebuild || heroState.filtered.length === 0 && heroState.query === '') {
      heroState.filtered = filterHeroSamples();
    } else {
      heroState.filtered = filterHeroSamples();
    }
    const list = $('#hero-sample-list');
    list.innerHTML = '';
    if (!heroState.filtered.length) {
      list.innerHTML = `<div class="s-empty">${t('app.noResults')}</div>`;
      return;
    }
    heroState.filtered.forEach((s) => {
      const cm = CAT_META[s.cat] || CAT_META.loop;
      const row = document.createElement('div');
      row.className = 'sample-row' + (heroState.playing && heroState.currentId === s.id ? ' is-playing' : '');
      row.setAttribute('role', 'listitem');
      row.style.setProperty('--row-color', cm.color);
      row.dataset.sampleId = s.id;

      const fav = heroState.favorites.has(s.id);
      const subMeta = s.src
        ? `<span>${s.src}</span>`
        : `<span class="s-row-bpm">${s.bpm} BPM</span>${s.key && s.key !== '—' ? `<span class="s-row-key">${s.key}</span>` : ''}`;
      const bars = sampleWaveBars(s);
      const spans = bars.map((h) => `<span style="height:${Math.round(h * 100)}%"></span>`).join('');

      row.innerHTML = `
        <button type="button" class="s-row-play" aria-label="Play">${iconMarkup(heroState.playing && heroState.currentId === s.id ? 'pause' : 'play', 12)}</button>
        <div class="s-row-icon">${iconMarkup(cm.icon, 16)}</div>
        <div class="s-row-name"><strong>${s.name}</strong><div class="s-row-meta">${subMeta}</div></div>
        <div class="s-row-wave wave-wrap" style="--played:${heroState.currentId === s.id ? '0%' : '0%'}">
          <div class="wave-layer">${spans}</div>
          <div class="wave-layer wave-played">${spans}</div>
        </div>
        <span class="s-row-dur">${s.durText}</span>
        <button type="button" class="s-row-fav ${fav ? 'is-fav' : ''}" aria-label="Favorite">${iconMarkup(fav ? 'heartFilled' : 'heart', 14)}</button>
      `;

      row.addEventListener('click', (e) => {
        const favBtn = e.target.closest('.s-row-fav');
        if (favBtn) {
          e.stopPropagation();
          if (heroState.favorites.has(s.id)) heroState.favorites.delete(s.id); else heroState.favorites.add(s.id);
          $('#sidebar-fav-count').textContent = String(heroState.favorites.size);
          renderHeroRows(true);
          return;
        }
        if (heroState.currentId === s.id && heroState.playing) toggleHeroPlay();
        else startHeroPreview(s.id);
      });
      list.appendChild(row);
    });
    $('#sidebar-fav-count').textContent = String(heroState.favorites.size);
    updateHeroStatus();
  }

  function syncHeroViewButtons() {
    $$('.source-item[data-view]').forEach((b) => b.classList.toggle('is-active', b.dataset.view === heroState.view));
    const title = $('#hero-page-title');
    const sub = $('#hero-page-sub');
    if (heroState.view === 'online') { title.textContent = t('sidebar.online'); sub.textContent = t('app.onlineSub'); }
    else if (heroState.view === 'favorites') { title.textContent = t('sidebar.favorites'); sub.textContent = t('app.favSub'); }
    else { title.textContent = t('sidebar.library'); sub.textContent = t('app.libSub'); }
  }

  function initHeroWindow() {
    renderHeroTree();
    renderHeroChips();
    syncHeroViewButtons();
    renderHeroRows(true);

    $$('.source-item[data-view]').forEach((b) => b.addEventListener('click', () => {
      heroState.view = b.dataset.view;
      heroState.category = 'all';
      heroState.query = '';
      $('#hero-search-input').value = '';
      syncHeroViewButtons();
      renderHeroTree();
      renderHeroChips();
      renderHeroRows(true);
    }));
    $$('[data-scroll-stacks]').forEach((b) => b.addEventListener('click', () => scrollToStacks()));
    $$('[data-scroll-features]').forEach((b) => b.addEventListener('click', () => smoothScrollEl($('#features'))));

    $('#hero-search-input').addEventListener('input', (e) => {
      heroState.query = e.target.value;
      renderHeroRows(true);
    });
    $('#hero-search-input').addEventListener('keydown', (e) => { e.stopPropagation(); });

    $('#hero-play-btn').addEventListener('click', toggleHeroPlay);
    $('#hero-prev-btn').addEventListener('click', () => stepHeroTrack(-1));
    $('#hero-next-btn').addEventListener('click', () => stepHeroTrack(1));
    $('#hero-loop-btn').addEventListener('click', (e) => {
      heroState.loop = !heroState.loop;
      e.currentTarget.classList.toggle('is-on', heroState.loop);
    });

    const vol = $('#hero-volume');
    vol.addEventListener('input', () => {
      heroState.volume = Number(vol.value) / 100;
      setRangeFill(vol);
      if (heroState.bus && audioCtx) heroState.bus.master.gain.setTargetAtTime(heroState.volume * 0.85, audioCtx.currentTime, 0.02);
    });
    setRangeFill(vol);

    const ruler = $('#hero-pb-ruler');
    const seekRulerFrac = (frac) => {
      if (!heroState.currentId) return;
      const f = Math.max(0, Math.min(0.999, frac));
      const sample = LOCAL_SAMPLES.find((s) => s.id === heroState.currentId) || ONLINE_SAMPLES.find((s) => s.id === heroState.currentId);
      const sd = stepDurForBpm(sample ? sample.bpm || 120 : 120);
      const cycleSteps = sample && (sample.kind === 'kick' || sample.kind === 'hihat' || sample.kind === 'snare') ? 32 : 64;
      startHeroPreview(heroState.currentId, f * cycleSteps * sd);
    };
    ruler.addEventListener('click', (e) => {
      const r = ruler.getBoundingClientRect();
      seekRulerFrac((e.clientX - r.left) / r.width);
    });
    ruler.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const cur = Number(ruler.getAttribute('aria-valuenow') || 0) / 100;
        seekRulerFrac(cur + (e.key === 'ArrowRight' ? 0.06 : -0.06));
      } else if (e.key === 'Home') { e.preventDefault(); seekRulerFrac(0); }
    });

    const importBtns = ['#hero-add-folder', '#hero-head-import'];
    importBtns.forEach((id) => $(id).addEventListener('click', () => toast(t('app.toastImport'), 'info')));
    $('#hero-top-search-btn').addEventListener('click', () => {
      smoothScrollEl($('#hero-search-input'), 'center');
      $('#hero-search-input').focus({ preventScroll: true });
    });
    $('#hero-similar-shortcut').addEventListener('click', () => {
      toast(t('app.toastSimilar'), 'info');
      smoothScrollEl($('#similar-card'), 'center');
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '')) {
        e.preventDefault();
        $('#hero-search-input').focus();
      }
    });

    const pbEl = $('.app-playerbar');
    if (pbEl && 'IntersectionObserver' in window) {
      const pbIo = new IntersectionObserver((entries) => {
        heroTransportVisible = entries[0] ? entries[0].isIntersecting : true;
        updateMiniPlayer(false);
      }, { threshold: 0 });
      pbIo.observe(pbEl);
    }

    // Smooth progress animation loop: hero DOM updates only while hero transport is onscreen
    let lastPbTimeText = '';
    const tick = () => {
      if (heroState.playing && audioCtx && heroTransportVisible) {
        const frac = Math.max(0, (audioCtx.currentTime - heroState.startCtxTime)) / (heroState.cycleSteps * heroState.curStepDur);
        const pct = `${(Math.max(0, Math.min(1, frac % 1))).toFixed(1)}%`;
        $('#hero-pb-fill').style.setProperty('--played', pct);
        ruler.setAttribute('aria-valuenow', String(Math.round((frac % 1) * 100)));
        const secs = (frac % 1) * heroState.cycleSteps * heroState.curStepDur;
        const timeText = `0:${String(Math.floor(secs)).padStart(2, '0')}`;
        if (timeText !== lastPbTimeText) { lastPbTimeText = timeText; $('#hero-pb-time').textContent = timeText; }
        const activeRow = $('#hero-sample-list .sample-row.is-playing .s-row-wave');
        if (activeRow) activeRow.style.setProperty('--played', pct);
      }
      updateMiniPlayer(false);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  function stepHeroTrack(dir) {
    const pool = heroState.filtered.length ? heroState.filtered : filterHeroSamples();
    if (!pool.length) return;
    const idx = pool.findIndex((s) => s.id === heroState.currentId);
    const nextIdx = idx < 0 ? (dir > 0 ? 0 : pool.length - 1) : (idx + dir + pool.length) % pool.length;
    startHeroPreview(pool[nextIdx].id);
  }

  function setRangeFill(input) {
    const min = Number(input.min || 0), max = Number(input.max || 100), val = Number(input.value || 0);
    input.style.setProperty('--range-pct', `${((val - min) / (max - min)) * 100}%`);
  }

  function pauseHeroForExternal() {
    if (heroState.playing) stopHeroPreview(false);
  }

  /* ─────────────────────────────────────────────────────────────
     9. Interactive Stacks Console (8 layers + real WAV export)
     ───────────────────────────────────────────────────────────── */
  const STACK_STEPS = 64;
  const stacks = {
    bpm: 122,
    keyPc: 9,
    mode: 'min',
    playing: false,
    loop: true,
    masterGain: 0.82,
    layers: [],
    history: [],
    timer: null,
    stopTimer: null,
    pausedFrac: 0,
    inView: true,
    dirty: true,
    lastReadout: '',
    stepIndex: 0,
    nextNoteTime: 0,
    anchorTime: 0,
    bus: null,
    layerGains: [],
    vu: new Float32Array(8),
    visualQueue: [],
    rowRefs: [],
    statusKey: 'stacks.statusLine',
    rendering: false,
  };

  function initStackLayers() {
    stacks.layers = ROLE_DEFS.map((r, i) => ({
      id: r.id, kind: r.id, color: r.color, variant: [0, 0, 1, 1, 0, 0, 1, 0][i],
      gain: [84, 58, 46, 38, 76, 54, 52, 46][i],
      locked: i === 0, muted: false, solo: false,
      pattern: buildPattern(r.id, [0, 0, 1, 1, 0, 0, 1, 0][i]),
      name: r.names[[0, 0, 1, 1, 0, 0, 1, 0][i]],
    }));
    stacks.layers.forEach((l) => { l.bars = patternWaveform(l, l.pattern); l.color = l.color || ROLE_DEFS.find((r) => r.id === l.kind).color; });
  }

  function stacksMusical() {
    return { chords: getProgression(stacks.keyPc, stacks.mode), scale: getScale(stacks.keyPc, stacks.mode) };
  }

  function stacksCurStepDur() { return stepDurForBpm(stacks.bpm); }

  function effectiveMuted(layer) {
    // Mute always wins (matches lit M indicator); otherwise solo excludes non-soloed layers
    if (layer.muted) return true;
    const anySolo = stacks.layers.some((l) => l.solo);
    return anySolo ? !layer.solo : false;
  }

  function initStacksBus() {
    if (!stacks.bus) {
      stacks.bus = makeBus(getAudioContext(), stacks.masterGain);
      stacks.bus.curve = getResources(getAudioContext()).curve;
    }
    if (stacks.layerGains.length !== stacks.layers.length && audioCtx) {
      stacks.layerGains.forEach((g) => { try { g.disconnect(); } catch (_) {} });
      stacks.layerGains = stacks.layers.map((l) => {
        const g = audioCtx.createGain();
        g.gain.value = l.gain / 65;
        g.connect(stacks.bus.master);
        return g;
      });
    }
  }

  function stacksScheduleTick() {
    if (!stacks.playing || !audioCtx) return;
    const ctx = audioCtx;
    const sd = stacksCurStepDur();
    stacks.bus.delay.delayTime.setTargetAtTime(sd * 3, ctx.currentTime, 0.02);
    const musical = stacksMusical();
    // Background-tab throttle guard: advance past missed steps rather than burst-scheduling them
    if (stacks.nextNoteTime < ctx.currentTime - sd) {
      const skipped = Math.ceil((ctx.currentTime - stacks.nextNoteTime) / sd);
      stacks.stepIndex = (stacks.stepIndex + skipped) % STACK_STEPS;
      stacks.nextNoteTime += skipped * sd;
      stacks.anchorTime = stacks.nextNoteTime - stacks.stepIndex * sd;
    }
    while (stacks.nextNoteTime < ctx.currentTime + 0.12) {
      const step = stacks.stepIndex % STACK_STEPS;
      const swingOffset = step % 2 === 1 ? sd * 0.11 : 0;
      stacks.layers.forEach((layer, idx) => {
        if (effectiveMuted(layer)) return;
        const tt = stacks.nextNoteTime + swingOffset;
        const layerOut = stacks.layerGains[idx] || stacks.bus.master;
        triggerLayerStep(ctx, layerOut, stacks.bus, layer, layer.pattern, step, tt, sd, musical);
        stacks.visualQueue.push({ time: tt, idx, gain: layer.gain / 100 });
      });
      stacks.stepIndex = (stacks.stepIndex + 1) % STACK_STEPS;
      stacks.nextNoteTime += sd;
      if (stacks.stepIndex === 0 && !stacks.loop) {
        const endT = stacks.nextNoteTime;
        if (stacks.timer) { clearInterval(stacks.timer); stacks.timer = null; }
        if (stacks.stopTimer) clearTimeout(stacks.stopTimer);
        stacks.stopTimer = setTimeout(() => {
          stacks.stopTimer = null;
          if (!stacks.loop && stacks.playing) { stopStacks(); stacks.stepIndex = 0; }
        }, Math.max(0, (endT - ctx.currentTime) * 1000));
        break;
      }
    }
  }

  function clearStacksTimers() {
    if (stacks.timer) { clearInterval(stacks.timer); stacks.timer = null; }
    if (stacks.stopTimer) { clearTimeout(stacks.stopTimer); stacks.stopTimer = null; }
  }

  function playStacks() {
    try {
      getAudioContext();
      initStacksBus();
    } catch (e) {
      toast(t('audio.unavailable'), 'warning');
      return;
    }
    pauseHeroForExternal();
    clearStacksTimers();
    const sd = stacksCurStepDur();
    stacks.nextNoteTime = audioCtx.currentTime + 0.06;
    stacks.anchorTime = stacks.nextNoteTime - stacks.stepIndex * sd;
    stacks.visualQueue.length = 0;
    stacks.playing = true;
    stacksScheduleTick();
    stacks.timer = setInterval(stacksScheduleTick, 25);
    updateStacksPlayUi();
  }

  function stopStacks() {
    stacks.playing = false;
    stacks.pausedFrac = stacksPositionFraction() || stacks.pausedFrac;
    clearStacksTimers();
    stacks.visualQueue.length = 0;
    stacks.dirty = true;
    updateStacksPlayUi();
  }

  function toggleStacksPlay() {
    if (stacks.playing) stopStacks(); else playStacks();
  }

  function pauseStacksForExternalPreview() {
    if (stacks.playing) stopStacks();
  }

  function seekStacksToStep(targetStep) {
    const step = ((Math.floor(targetStep) % STACK_STEPS) + STACK_STEPS) % STACK_STEPS;
    stacks.stepIndex = step;
    stacks.pausedFrac = step / STACK_STEPS;
    stacks.dirty = true;
    if (!audioCtx) return;
    const sd = stacksCurStepDur();
    if (stacks.stopTimer) { clearTimeout(stacks.stopTimer); stacks.stopTimer = null; }
    stacks.nextNoteTime = audioCtx.currentTime + 0.04;
    stacks.anchorTime = stacks.nextNoteTime - stacks.stepIndex * sd;
    stacks.visualQueue = stacks.visualQueue.filter((ev) => ev.time > audioCtx.currentTime + 0.2);
    if (!stacks.playing && stacks.inView) {
      stacks.rowRefs.forEach((rf, i) => drawLayerWave(rf, stacks.layers[i], i, stacks.pausedFrac));
      stacks.dirty = false;
      stacks.lastReadout = '';
      updateStacksPositionReadout(stacks.stepIndex);
    }
  }

  function updateStacksPositionReadout(elapsedSteps) {
    const sd = stacksCurStepDur();
    const s = ((elapsedSteps % STACK_STEPS) + STACK_STEPS) % STACK_STEPS;
    const bar = Math.floor(s / 16) + 1;
    const beat = Math.floor((s % 16) / 4) + 1;
    const sec = s * sd;
    const text = `${bar}.${beat} · 00:${sec < 10 ? '0' : ''}${sec.toFixed(1)}`;
    if (text !== stacks.lastReadout) { stacks.lastReadout = text; $('#sc-position-readout').textContent = text; }
  }

  function updateStacksPlayUi() {
    const btn = $('#sc-play-btn');
    btn.innerHTML = `${iconMarkup(stacks.playing ? 'pause' : 'play', 13)}<span id="sc-play-label">${t(stacks.playing ? 'stacks.pause' : 'stacks.play')}</span>`;
    btn.classList.toggle('is-playing', stacks.playing);
  }

  function stacksStatus(msgKey) {
    stacks.statusKey = msgKey;
    $('#sc-status-text').textContent = t(msgKey);
  }

  function renderKeyOptions() {
    const sel = $('#sc-key-select');
    sel.innerHTML = '';
    KEY_OPTIONS.forEach((k) => {
      const minOpt = document.createElement('option');
      minOpt.value = `${k.pc}-min`; minOpt.textContent = keyShortName(k.pc, 'min');
      const majOpt = document.createElement('option');
      majOpt.value = `${k.pc}-maj`; majOpt.textContent = `${keyShortName(k.pc, 'maj')}`;
      sel.appendChild(minOpt); sel.appendChild(majOpt);
    });
    sel.value = `${stacks.keyPc}-${stacks.mode === 'min' ? 'min' : 'maj'}`;
  }

  function pushHistory() {
    stacks.history.push({
      bpm: stacks.bpm, keyPc: stacks.keyPc, mode: stacks.mode,
      layers: stacks.layers.map((l) => ({ variant: l.variant, gain: l.gain, locked: l.locked })),
    });
    if (stacks.history.length > 30) stacks.history.shift();
  }

  function spinUnlockedLayers() {
    pushHistory();
    stacks.layers.forEach((layer) => {
      if (layer.locked) return;
      const stepShift = Math.random() < 0.5 ? 1 : 3;
      layer.variant = (layer.variant + stepShift) % 4;
      layer.pattern = buildPattern(layer.kind, layer.variant);
      layer.name = ROLE_DEFS.find((r) => r.id === layer.kind).names[layer.variant];
      layer.bars = patternWaveform(layer, layer.pattern);
    });
    stacksStatus('stacks.statusSpin');
    renderStackRows();
  }

  function undoStacks() {
    const prev = stacks.history.pop();
    if (!prev) { toast(t('stacks.undoEmpty'), 'warning'); return; }
    stacks.bpm = prev.bpm; stacks.keyPc = prev.keyPc; stacks.mode = prev.mode;
    prev.layers.forEach((p, i) => {
      const l = stacks.layers[i];
      l.variant = p.variant; l.gain = p.gain; l.locked = p.locked;
      l.pattern = buildPattern(l.kind, l.variant);
      l.name = ROLE_DEFS.find((r) => r.id === l.kind).names[l.variant];
      l.bars = patternWaveform(l, l.pattern);
    });
    $('#sc-bpm-value').textContent = `${stacks.bpm} BPM`;
    $('#sc-key-select').value = `${stacks.keyPc}-${stacks.mode === 'min' ? 'min' : 'maj'}`;
    stacksStatus('stacks.statusSpin');
    renderStackRows();
    if (audioCtx) {
      stacks.layerGains.forEach((g, i) => g.gain.setTargetAtTime(stacks.layers[i].gain / 65, audioCtx.currentTime, 0.02));
      if (stacks.playing) {
        const sd = stacksCurStepDur();
        stacks.anchorTime = audioCtx.currentTime + 0.02 - stacks.stepIndex * sd;
        stacks.nextNoteTime = audioCtx.currentTime + 0.02;
      }
    }
  }

  function drawLayerWave(rowRef, layer, idx, progressFrac) {
    const canvas = rowRef.canvas;
    const ctx = canvas.getContext('2d');
    if (!canvas.width || !canvas.height) return;
    const w = canvas.width, h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    const dpr = window.devicePixelRatio || 1;
    const cssW = w / dpr, cssH = h / dpr;
    ctx.save();
    ctx.scale(dpr, dpr);

    // Beat grid lines (bars)
    const style = getComputedStyle(document.documentElement);
    const hairline = style.getPropertyValue('--glass-hairline-soft').trim() || 'rgba(128,128,128,0.12)';
    ctx.strokeStyle = hairline;
    ctx.lineWidth = 1;
    for (let bar = 1; bar < 4; bar++) {
      const x = (cssW / 4) * bar;
      ctx.beginPath(); ctx.moveTo(x, 3); ctx.lineTo(x, cssH - 3); ctx.stroke();
    }

    // Waveform bars
    const n = layer.bars.length;
    const gap = 1.2;
    const bw = Math.max(1, (cssW - 6 - gap * (n - 1)) / n);
    const playedX = cssW * progressFrac;
    const muted = effectiveMuted(layer);
    ctx.fillStyle = layer.color;
    for (let i = 0; i < n; i++) {
      const bh = Math.max(2, layer.bars[i] * (cssH - 8));
      const x = 3 + i * (bw + gap);
      ctx.globalAlpha = muted ? 0.2 : (x + bw <= playedX ? 0.96 : 0.68);
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x, (cssH - bh) / 2, bw, bh, 1.2);
      else ctx.rect(x, (cssH - bh) / 2, bw, bh);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // Playhead
    ctx.fillStyle = progressFrac >= 0 ? (style.getPropertyValue('--brand-primary').trim() || '#0A84FF') : 'transparent';
    if (stacks.playing && progressFrac >= 0) {
      ctx.fillRect(playedX, 2, 1.4, cssH - 4);
    }
    ctx.restore();
  }

  function resizeStackCanvases() {
    stacks.rowRefs.forEach((ref) => {
      const dpr = window.devicePixelRatio || 1;
      const rect = ref.canvas.getBoundingClientRect();
      if (rect.width > 0) {
        ref.canvas.width = Math.round(rect.width * dpr);
        ref.canvas.height = Math.round(rect.height * dpr);
      }
    });
  }

  function renderStackRows() {
    const wrap = $('#sc-rows');
    wrap.innerHTML = '';
    stacks.rowRefs = [];
    const keyName = keyShortName(stacks.keyPc, stacks.mode);

    stacks.layers.forEach((layer, idx) => {
      const role = ROLE_DEFS[idx];
      const row = document.createElement('div');
      row.className = 'sc-row' + (layer.muted ? ' is-muted' : '') + (layer.locked ? ' is-locked' : '');
      row.style.setProperty('--layer-color', role.color);
      row.dataset.layerId = layer.id;

      row.innerHTML = `
        <div>
          <div class="sc-role-pill"><span class="sc-role-dot"></span><span>${role[(lang === 'zh-CN' ? 'zh' : 'en')]}</span></div>
          <div class="sc-meter" style="height:3px;width:42px;margin-top:5px;border-radius:2px;background:var(--glass-fill-2);overflow:hidden"><i style="display:block;height:100%;width:0%;background:${role.color};border-radius:2px"></i></div>
        </div>
        <div class="sc-name-cell">
          <div class="sc-name-line"><span class="sc-layer-name">${layer.name}</span><span class="sc-variant-badge">V${layer.variant + 1}</span></div>
          <div class="sc-layer-sub">SamplerHub Synth · <span class="sc-bpm-tag">${stacks.bpm}</span> BPM · <span class="key-tag">${keyName}</span></div>
        </div>
        <div class="sc-wave-box" title="${t('stacks.colWave')}"><canvas></canvas></div>
        <div class="sc-mix-cell">
          <div class="sc-vu-wrap">
            <div class="sc-fader-row">
              <span class="sc-gain-num">${layer.gain}</span>
              <input type="range" min="0" max="100" value="${layer.gain}" class="app-range sc-gain-range" aria-label="${role[(lang === 'zh-CN' ? 'zh' : 'en')]} volume" />
            </div>
          </div>
          <button type="button" class="sc-ms-btn is-mute ${layer.muted ? 'is-on' : ''}" data-role="mute" title="Mute">M</button>
          <button type="button" class="sc-ms-btn ${layer.solo ? 'is-on' : ''}" data-role="solo" title="Solo">S</button>
        </div>
        <button type="button" class="sc-lock-btn ${layer.locked ? 'is-locked' : ''}" title="${t('stacks.colLock')}" aria-label="${t('stacks.colLock')}">${iconMarkup(layer.locked ? 'lock' : 'unlock', 16)}</button>
      `;

      const range = $('.sc-gain-range', row);
      setRangeFill(range);
      range.addEventListener('input', () => {
        layer.gain = Number(range.value);
        $('.sc-gain-num', row).textContent = String(layer.gain);
        setRangeFill(range);
        if (stacks.layerGains[idx] && audioCtx) {
          stacks.layerGains[idx].gain.setTargetAtTime(layer.gain / 65, audioCtx.currentTime, 0.02);
        }
      });

      $('[data-role="mute"]', row).addEventListener('click', (e) => {
        layer.muted = !layer.muted;
        e.currentTarget.classList.toggle('is-on', layer.muted);
        row.classList.toggle('is-muted', effectiveMuted(layer));
      });
      $('[data-role="solo"]', row).addEventListener('click', (e) => {
        const wasSolo = layer.solo;
        stacks.layers.forEach((l) => { l.solo = false; });
        if (!wasSolo) layer.solo = true;
        stacks.rowRefs.forEach((ref, i2) => {
          $('[data-role="solo"]', ref.row).classList.toggle('is-on', stacks.layers[i2].solo);
          ref.row.classList.toggle('is-muted', effectiveMuted(stacks.layers[i2]));
        });
        if (e.currentTarget.classList) e.currentTarget.classList.toggle('is-on', layer.solo);
      });
      $('.sc-lock-btn', row).addEventListener('click', (e) => {
        layer.locked = !layer.locked;
        row.classList.toggle('is-locked', layer.locked);
        e.currentTarget.classList.toggle('is-locked', layer.locked);
        e.currentTarget.innerHTML = iconMarkup(layer.locked ? 'lock' : 'unlock', 16);
        stacksStatus('stacks.statusLine');
      });

      const box = $('.sc-wave-box', row);
      box.addEventListener('pointerdown', (e) => {
        const r = box.getBoundingClientRect();
        const frac = Math.max(0, Math.min(0.999, (e.clientX - r.left) / r.width));
        seekStacksToStep(frac * STACK_STEPS);
        // seekStacksToStep already repaints waveforms and readout when paused
      });

      const canvas = $('canvas', row);
      const ref = { row, canvas, meter: $('.sc-meter i', row), roleDot: $('.sc-role-dot', row) };
      stacks.rowRefs.push(ref);
      wrap.appendChild(row);
    });

    // Paint waveforms at next frame after layout
    requestAnimationFrame(() => {
      resizeStackCanvases();
      const pos = stacks.playing ? stacksPositionFraction() : stacks.pausedFrac;
      stacks.rowRefs.forEach((rf, i) => drawLayerWave(rf, stacks.layers[i], i, pos));
      stacks.dirty = false;
    });
    stacks.dirty = true;
  }

  function stacksPositionFraction() {
    if (!audioCtx || !stacks.playing) return 0;
    const sd = stacksCurStepDur();
    return (((audioCtx.currentTime - stacks.anchorTime) / sd) % STACK_STEPS + STACK_STEPS) % STACK_STEPS / STACK_STEPS;
  }

  function initStacksEngine() {
    initStackLayers();
    renderKeyOptions();
    renderStackRows();

    $('#sc-play-btn').addEventListener('click', toggleStacksPlay);
    $('#sc-stop-btn').addEventListener('click', () => {
      stopStacks();
      stacks.stepIndex = 0;
      stacks.pausedFrac = 0;
      if (audioCtx) stacks.anchorTime = audioCtx.currentTime;
      stacks.lastReadout = '';
      stacks.rowRefs.forEach((rf, i) => drawLayerWave(rf, stacks.layers[i], i, -1));
      $('#sc-position-readout').textContent = '1.1 · 00:00.0';
    });
    $('#sc-bpm-minus').addEventListener('click', () => changeStacksBpm(-1));
    $('#sc-bpm-plus').addEventListener('click', () => changeStacksBpm(1));
    $('#sc-key-select').addEventListener('change', (e) => {
      pushHistory();
      const [pc, m] = e.target.value.split('-');
      stacks.keyPc = Number(pc); stacks.mode = m === 'min' ? 'min' : 'maj';
      stacksStatus('stacks.statusKey');
      stacks.rowRefs.forEach((rf, i) => {
        $('.key-tag', rf.row).textContent = keyShortName(stacks.keyPc, stacks.mode);
      });
    });
    $('#sc-spin-btn').addEventListener('click', spinUnlockedLayers);
    $('#sc-undo-btn').addEventListener('click', undoStacks);
    $('#sc-export-btn').addEventListener('click', exportStacksWav);

    $('#sc-lock-all').addEventListener('click', () => {
      stacks.layers.forEach((l) => { l.locked = true; });
      renderStackRows(); stacksStatus('stacks.statusLine');
      toast(t('stacks.lockAllDone'), 'info');
    });
    $('#sc-unlock-all').addEventListener('click', () => {
      stacks.layers.forEach((l) => { l.locked = false; });
      renderStackRows(); stacksStatus('stacks.statusLine');
      toast(t('stacks.unlockAllDone'), 'info');
    });

    const loopSwitch = $('#sc-loop-switch');
    loopSwitch.addEventListener('click', () => {
      stacks.loop = !stacks.loop;
      loopSwitch.classList.toggle('is-on', stacks.loop);
      loopSwitch.setAttribute('aria-checked', String(stacks.loop));
    });

    const master = $('#sc-master-gain');
    master.addEventListener('input', () => {
      stacks.masterGain = Number(master.value) / 100;
      setRangeFill(master);
      if (stacks.bus) stacks.bus.setMaster(stacks.masterGain);
    });
    setRangeFill(master);

    $('#sc-name-input').addEventListener('keydown', (e) => e.stopPropagation());

    // Keyboard shortcuts scoped to Stacks focus
    const consoleEl = $('#stacks-console');
    consoleEl.addEventListener('click', (e) => {
      if (!e.target.closest('button, input, select, canvas, .sc-wave-box')) {
        consoleEl.focus({ preventScroll: true });
      }
    });
    document.addEventListener('keydown', (e) => {
      const active = document.activeElement;
      if (!consoleEl.contains(active)) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        if (active.tagName === 'INPUT') return; // native input undo
        e.preventDefault(); undoStacks(); return;
      }
      if (active.tagName === 'INPUT' || active.tagName === 'SELECT') return;
      // Space on a focused button natively clicks that button; only handle on console container itself
      if (e.code === 'Space' && active === consoleEl) { e.preventDefault(); toggleStacksPlay(); }
      else if (e.key.toLowerCase() === 'r' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); spinUnlockedLayers(); }
    });

    window.addEventListener('resize', () => {
      if ($('#stacks-console')) { resizeStackCanvases(); stacks.dirty = true; }
    });
    window.addEventListener('samplerhub-theme-changed', () => { stacks.dirty = true; });

    const stacksEl = $('#stacks-console');
    if (stacksEl && 'IntersectionObserver' in window) {
      const scIo = new IntersectionObserver((entries) => {
        const vis = entries[0] ? entries[0].isIntersecting : true;
        if (vis && !stacks.inView) stacks.dirty = true; // repaint once when returning into view
        stacks.inView = vis;
      }, { threshold: 0 });
      scIo.observe(stacksEl);
    }

    // rAF playhead & VU loop: skips canvas/DOM work when offscreen or paused & unchanged
    const animate = () => {
      const now = audioCtx ? audioCtx.currentTime : 0;
      // Always drain scheduled visual events (bounded memory) and decay meter levels
      if (stacks.visualQueue.length) {
        for (let i = stacks.visualQueue.length - 1; i >= 0; i--) {
          const ev = stacks.visualQueue[i];
          if (ev.time <= now) {
            stacks.vu[ev.idx] = Math.max(stacks.vu[ev.idx], ev.gain * 1.15);
            stacks.visualQueue.splice(i, 1);
          } else if (ev.time > now + 3) {
            stacks.visualQueue.splice(i, 1);
          }
        }
      }
      for (let i = 0; i < stacks.vu.length; i++) stacks.vu[i] *= 0.86;

      if (stacks.inView) {
        if (stacks.playing) {
          const sd = stacksCurStepDur();
          const elapsedSteps = (((now - stacks.anchorTime) / sd) % STACK_STEPS + STACK_STEPS) % STACK_STEPS;
          updateStacksPositionReadout(elapsedSteps);
        }
        if (stacks.playing || stacks.dirty) {
          const pos = stacks.playing ? stacksPositionFraction() : stacks.pausedFrac;
          stacks.rowRefs.forEach((rf, i) => {
            drawLayerWave(rf, stacks.layers[i], i, pos);
            const w = `${Math.round(Math.min(1, stacks.vu[i]) * 100)}%`;
            if (rf.meter && rf._lastW !== w) { rf._lastW = w; rf.meter.style.width = w; }
          });
          stacks.dirty = false;
        } else {
          stacks.rowRefs.forEach((rf, i) => {
            const w = `${Math.round(Math.min(1, stacks.vu[i]) * 100)}%`;
            if (rf.meter && rf._lastW !== w) { rf._lastW = w; rf.meter.style.width = w; }
          });
        }
      }
      requestAnimationFrame(animate);
    };
    requestAnimationFrame(animate);
  }

  function stacksContainerHasFocus() {
    const el = $('#stacks-console');
    return Boolean(el && el.contains(document.activeElement));
  }

  function changeStacksBpm(delta) {
    pushHistory();
    stacks.bpm = Math.max(60, Math.min(180, stacks.bpm + delta));
    $('#sc-bpm-value').textContent = `${stacks.bpm} BPM`;
    if (audioCtx) {
      const sd = stacksCurStepDur();
      stacks.anchorTime = audioCtx.currentTime + 0.02 - stacks.stepIndex * sd;
      stacks.nextNoteTime = audioCtx.currentTime + 0.02;
    }
    stacks.rowRefs.forEach((rf, i) => {
      $('.sc-bpm-tag', rf.row).textContent = String(stacks.bpm);
    });
    stacksStatus('stacks.statusBpm');
  }

  async function exportStacksWav() {
    if (stacks.rendering) return;
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OAC) { toast(t('stacks.exportErr'), 'warning'); return; }

    // Abort when every layer is inaudible (never export a silent file)
    if (!stacks.layers.some((l) => !effectiveMuted(l))) {
      toast(t('stacks.allMuted'), 'warning');
      return;
    }

    stacks.rendering = true;
    const btn = $('#sc-export-btn');
    const label = $('#sc-export-label');
    btn.disabled = true;
    label.textContent = t('stacks.exporting');

    try {
      const bpm = stacks.bpm;
      const sd = stepDurForBpm(bpm);
      const totalSec = STACK_STEPS * sd;
      const sampleRate = 48000;
      const loopFrames = Math.round(totalSec * sampleRate);
      const offline = new OAC(2, loopFrames, sampleRate);
      const bus = makeBus(offline, stacks.masterGain * 1.12);
      bus.delay.delayTime.value = sd * 3;
      bus.curve = getResources(offline).curve;
      const musical = stacksMusical();

      stacks.layers.forEach((layer) => {
        if (effectiveMuted(layer)) return;
        const gainNode = offline.createGain();
        // Normalize relative to live master balance (each layer voice has its own level)
        gainNode.gain.value = layer.gain / 65;
        gainNode.connect(bus.master);
        for (let step = 0; step < STACK_STEPS; step++) {
          const item = layer.pattern[step];
          if (!item) continue;
          const swing = step % 2 === 1 ? sd * 0.11 : 0;
          const t = 0.05 + step * sd + swing;
          triggerLayerStep(offline, gainNode, bus, layer, layer.pattern, step, t, sd, musical);
        }
      });

      const rendered = await offline.startRendering();
      const wavBlob = encodeWav16(rendered);
      const sizeMB = (wavBlob.size / 1048576).toFixed(2);
      const rawName = String($('#sc-name-input').value || '')
        .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
        .replace(/_+/g, '_')
        .replace(/^[._\s]+|[._\s]+$/g, '')
        .slice(0, 48);
      const name = rawName || 'SamplerHub_Stack';
      const filename = `${name}_${bpm}BPM_${keyShortName(stacks.keyPc, stacks.mode)}_16bit48k.wav`;
      const url = URL.createObjectURL(wavBlob);
      const a = document.createElement('a');
      a.href = url; a.download = filename;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 15000);
      toast(`${t('stacks.exportOk')} · ${sizeMB} MB`, 'success');
    } catch (err) {
      console.error('Stacks WAV export failed:', err);
      toast(t('stacks.exportErr'), 'warning');
    } finally {
      stacks.rendering = false;
      btn.disabled = false;
      label.textContent = t('stacks.export');
    }
  }


  function scrollToStacks(autoPlay = false) {
    smoothScrollEl($('#stacks'), 'start');
    if (autoPlay) setTimeout(() => { if (!stacks.playing) playStacks(); }, prefersReducedMotion() ? 80 : 650);
  }

  /* ─────────────────────────────────────────────────────────────
     10. Similar Sound mini-demo (seed presets + feature radar)
     ───────────────────────────────────────────────────────────── */
  const SIM_SEEDS = [
    { label: 'Kick', kind: 'kick', radar: [0.25, 0.32, 0.3, 0.22, 0.28, 0.95], feats: [0.16, 0.21, 0.12, 0.18, 0.15, 0.82, 0.74, 0.62, 0.21, 0.11, 0.04, 0.02] },
    { label: 'Pad', kind: 'pad', radar: [0.32, 0.38, 0.78, 0.72, 0.12, 0.48], feats: [0.24, 0.3, 0.68, 0.64, 0.09, 0.42, 0.35, 0.34, 0.31, 0.24, 0.09, 0.02] },
    { label: 'Lead', kind: 'lead', radar: [0.74, 0.68, 0.46, 0.4, 0.58, 0.38], feats: [0.58, 0.66, 0.38, 0.42, 0.52, 0.56, 0.62, 0.12, 0.21, 0.34, 0.23, 0.1] },
  ];

  const SIM_POOL = [
    { name: 'Sub_Kick_Deep_Punch_01.wav', meta: '124 BPM · Kick · WAV', vec: [0.14, 0.19, 0.11, 0.16, 0.14, 0.84, 0.78, 0.66, 0.2, 0.1, 0.03, 0.01], kind: 'kick', delay: 0 },
    { name: 'Bass_Drum_Warm_Weight_07.wav', meta: '120 BPM · Kick · WAV', vec: [0.18, 0.23, 0.13, 0.2, 0.17, 0.8, 0.71, 0.58, 0.24, 0.12, 0.04, 0.02], kind: 'kick', delay: 40 },
    { name: 'Kick_Tape_Saturator_B.wav', meta: '118 BPM · Kick · WAV', vec: [0.2, 0.24, 0.16, 0.21, 0.19, 0.78, 0.7, 0.54, 0.26, 0.13, 0.05, 0.02], kind: 'kick', delay: 80 },
    { name: 'Ambient_Granular_Mist.wav', meta: 'F♯m · Pad · 42s', vec: [0.26, 0.32, 0.72, 0.66, 0.11, 0.45, 0.38, 0.32, 0.34, 0.23, 0.08, 0.03], kind: 'pad', delay: 0 },
    { name: 'Glass_Pad_Stereo_Wide.wav', meta: 'Amin · Pad · 31s', vec: [0.22, 0.28, 0.7, 0.62, 0.08, 0.44, 0.37, 0.36, 0.32, 0.22, 0.08, 0.02], kind: 'pad', delay: 40 },
    { name: 'Ethereal_Velvet_Drone.wav', meta: 'Dm · Pad · 38s', vec: [0.29, 0.35, 0.64, 0.6, 0.14, 0.46, 0.4, 0.3, 0.33, 0.26, 0.09, 0.02], kind: 'pad', delay: 80 },
    { name: 'Bright_Synth_Arp_Pulse.wav', meta: '128 BPM · Lead · Gm', vec: [0.6, 0.68, 0.4, 0.44, 0.55, 0.58, 0.64, 0.1, 0.19, 0.35, 0.25, 0.11], kind: 'lead', delay: 0 },
    { name: 'Crystal_Pluck_Motif_04.wav', meta: '122 BPM · Melodic · C', vec: [0.55, 0.62, 0.42, 0.39, 0.5, 0.52, 0.58, 0.14, 0.22, 0.31, 0.2, 0.11], kind: 'lead', delay: 40 },
    { name: 'Neon_Key_Shimmer_Lead.wav', meta: '118 BPM · Synth · F', vec: [0.64, 0.7, 0.36, 0.45, 0.6, 0.6, 0.66, 0.09, 0.18, 0.32, 0.27, 0.14], kind: 'lead', delay: 80 },
  ];

  let simSeedIndex = 0;

  function cosine(a, b) {
    let dot = 0, na = 0, nb = 0;
    for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
    return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
  }

  function drawSimRadar(radarValues) {
    const canvas = $('#sim-radar');
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const size = 168;
    canvas.width = size * dpr; canvas.height = size * dpr;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    const style = getComputedStyle(document.documentElement);
    const brand = style.getPropertyValue('--brand-primary').trim() || '#007AFF';
    const grid = style.getPropertyValue('--border-default').trim() || 'rgba(128,128,128,0.14)';
    const labelCol = style.getPropertyValue('--text-tertiary').trim() || 'rgba(128,128,128,0.6)';
    const aqua = style.getPropertyValue('--tone-aqua').trim() || '#38E8E4';

    const cx = size / 2, cy = size / 2 - 2, maxR = 54, n = radarValues.length;
    const labelsZh = ['质心', '滚降', '平坦度', '扩散', '过零率', '能量'];
    const labelsEn = ['Cent', 'Roll', 'Flat', 'Sprd', 'ZCR', 'Ener'];
    const labels = lang === 'zh-CN' ? labelsZh : labelsEn;

    ctx.strokeStyle = grid; ctx.lineWidth = 1;
    for (let l = 1; l <= 4; l++) {
      ctx.beginPath();
      for (let i = 0; i <= n; i++) {
        const a = (i * 2 * Math.PI) / n - Math.PI / 2;
        const r = (maxR / 4) * l;
        const x = cx + r * Math.cos(a), y = cy + r * Math.sin(a);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    for (let i = 0; i < n; i++) {
      const a = (i * 2 * Math.PI) / n - Math.PI / 2;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + maxR * Math.cos(a), cy + maxR * Math.sin(a)); ctx.stroke();
    }

    // Polygon
    ctx.beginPath();
    for (let i = 0; i <= n; i++) {
      const idx = i % n;
      const a = (idx * 2 * Math.PI) / n - Math.PI / 2;
      const r = maxR * radarValues[idx];
      const x = cx + r * Math.cos(a), y = cy + r * Math.sin(a);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fillStyle = hexWithAlpha(brand, 0.2);
    ctx.fill();
    ctx.strokeStyle = brand; ctx.lineWidth = 1.6; ctx.stroke();

    // Highlight accent dot at top
    ctx.fillStyle = aqua;
    ctx.beginPath(); ctx.arc(cx, cy - maxR * radarValues[0], 2.6, 0, Math.PI * 2); ctx.fill();

    ctx.fillStyle = labelCol; ctx.font = '10px ' + style.getPropertyValue('--font-sans');
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let i = 0; i < n; i++) {
      const a = (i * 2 * Math.PI) / n - Math.PI / 2;
      ctx.fillText(labels[i], cx + (maxR + 15) * Math.cos(a), cy + (maxR + 13) * Math.sin(a));
    }
  }

  function hexWithAlpha(hex, alpha) {
    const h = hex.replace('#', '').trim();
    if (h.length !== 6) return `rgba(10,132,255,${alpha})`;
    const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
    return `rgba(${r},${g},${b},${alpha})`;
  }

  function renderSimResults() {
    const seed = SIM_SEEDS[simSeedIndex];
    const results = SIM_POOL
      .map((p) => ({ ...p, sim: cosine(seed.feats, p.vec) }))
      .sort((a, b) => b.sim - a.sim)
      .slice(0, 4);

    const wrap = $('#sim-results');
    wrap.innerHTML = '';
    results.forEach((r, idx) => {
      const pct = Math.round(Math.max(0.58, Math.min(0.99, r.sim * 0.82 + 0.08)) * 100);
      const row = document.createElement('div');
      row.className = 'sim-result-row';
      row.style.animationDelay = `${idx * 55}ms`;
      row.style.cursor = 'pointer';
      row.title = `${r.meta} · ${lang === 'zh-CN' ? '点击试听音色' : 'Click to audition'}`;
      row.innerHTML = `
        <div class="sim-res-top"><strong>${r.name}</strong><span>${pct}%</span></div>
        <div class="sim-bar-track"><div class="sim-bar-fill" style="width:0%"></div></div>
      `;
      row.addEventListener('click', () => {
        const match = LOCAL_SAMPLES.find((s) => s.kind === r.kind) || LOCAL_SAMPLES[0];
        startHeroPreview(match.id);
      });
      wrap.appendChild(row);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        $('.sim-bar-fill', row).style.width = `${pct}%`;
      }));
    });

    drawSimRadar(seed.radar);
    $$('#sim-seeds .sim-seed').forEach((b) => b.classList.toggle('is-active', Number(b.dataset.seed) === simSeedIndex));
  }

  function renderFeatureChips() {
    const el = $('#feature-chip-cloud');
    if (el) el.innerHTML = '';
  }

  function initSimCard() {
    $$('#sim-seeds .sim-seed').forEach((btn) => {
      btn.addEventListener('click', () => {
        simSeedIndex = Number(btn.dataset.seed);
        renderSimResults();
        // Audition the selected seed sound as well (controllable via floating mini player)
        const match = LOCAL_SAMPLES.find((s) => s.kind === SIM_SEEDS[simSeedIndex].kind) || LOCAL_SAMPLES[0];
        startHeroPreview(match.id);
      });
    });
    renderFeatureChips();
    renderSimResults();
    window.addEventListener('samplerhub-theme-changed', () => drawSimRadar(SIM_SEEDS[simSeedIndex].radar));
  }

  /* ─────────────────────────────────────────────────────────────
     11. Drag-to-DAW & 9-Pad mini demos
     ───────────────────────────────────────────────────────────── */
  function initDawDemo() {
    const chipWave = $('#daw-chip-wave');
    chipWave.innerHTML = Array.from({ length: 32 }, (_, i) => `<span style="height:${Math.round(25 + 70 * Math.abs(Math.sin(i * 0.55 + 0.4)))}%"></span>`).join('');

    const chip = $('#daw-chip');
    let currentDropLane = null;

    chip.addEventListener('dragstart', (e) => {
      chip.classList.add('is-dragging');
      e.dataTransfer.effectAllowed = 'copy';
      e.dataTransfer.setData('text/plain', 'Velvet_Loop_122_Am.wav');
    });
    chip.addEventListener('dragend', () => {
      chip.classList.remove('is-dragging');
      $$('.daw-lane').forEach((l) => l.classList.remove('is-over'));
    });

    function placeInto(laneEl) {
      if (!laneEl) return;
      $$('.daw-lane').forEach((l) => {
        l.classList.remove('is-filled', 'is-over');
        $('.lane-drop', l).textContent = t('features.dawDrop');
      });
      laneEl.classList.add('is-filled');
      $('.lane-drop', laneEl).innerHTML = iconMarkup('checkmark', 11) + ' ' + t('features.dawPlaced');
      chip.classList.remove('is-placed');
      void chip.offsetWidth;
      chip.classList.add('is-placed');
      toast(`${t('features.dawToast')} ${laneEl.dataset.lane}`, 'success');
    }

    $$('.daw-lane').forEach((lane) => {
      lane.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        lane.classList.add('is-over');
      });
      lane.addEventListener('dragleave', () => lane.classList.remove('is-over'));
      lane.addEventListener('drop', (e) => {
        e.preventDefault();
        lane.classList.remove('is-over');
        placeInto(lane);
      });
      lane.addEventListener('click', () => placeInto(lane));
    });

    chip.addEventListener('click', () => {
      const lanes = $$('.daw-lane');
      const next = lanes.find((l) => !l.classList.contains('is-filled')) || lanes[0];
      placeInto(next);
    });
    chip.addEventListener('keydown', (e) => { if (e.key === 'Enter') chip.click(); });

    $('#daw-reset-btn').addEventListener('click', () => {
      $$('.daw-lane').forEach((l) => {
        l.classList.remove('is-filled', 'is-over');
        $('.lane-drop', l).textContent = t('features.dawDrop');
      });
    });
  }

  const PAD_DEFS = [
    { key: 'Q', label: 'KICK', color: '#EF4444', sound: 'kick' },
    { key: 'W', label: 'SNARE', color: '#F59E0B', sound: 'snare' },
    { key: 'E', label: 'HI-HAT C', color: '#D6A300', sound: 'hatC' },
    { key: 'A', label: 'HI-HAT O', color: '#14B8A6', sound: 'hatO' },
    { key: 'S', label: 'CRASH', color: '#0A84FF', sound: 'crash' },
    { key: 'D', label: 'RIDE', color: '#6366F1', sound: 'ride' },
    { key: 'Z', label: 'TOM HI', color: '#A855F7', sound: 'tomHi' },
    { key: 'X', label: 'TOM MID', color: '#EC4899', sound: 'tomMid' },
    { key: 'C', label: 'TOM LO', color: '#10B981', sound: 'tomLo' },
  ];

  let padBus = null;
  let padCardHover = false;

  function triggerPadSound(sound) {
    try {
      getAudioContext();
      if (!padBus) {
        padBus = makeBus(audioCtx, 0.78);
        padBus.curve = getResources(audioCtx).curve;
      }
    } catch (e) {
      toast(t('audio.unavailable'), 'warning');
      return;
    }
    const t = audioCtx.currentTime + 0.005;
    const out = padBus.master, buses = padBus, r = getResources(audioCtx);
    if (sound === 'kick') voiceKick(audioCtx, out, t, 1, 1);
    else if (sound === 'snare') voiceSnare(audioCtx, out, buses, t, 1, 0);
    else if (sound === 'hatC') voiceHat(audioCtx, out, t, 1, false, 1);
    else if (sound === 'hatO') voiceHat(audioCtx, out, t, 1, true, 1);
    else if (sound === 'crash' || sound === 'ride') {
      const dur = sound === 'crash' ? 1.4 : 0.8;
      const n = noiseSource(audioCtx, t, dur, r);
      const hp = audioCtx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = sound === 'crash' ? 4200 : 6500;
      const g = envGain(audioCtx, t, 0.16, 0.004, dur);
      n.connect(hp); hp.connect(g); g.connect(out);
      const send = audioCtx.createGain(); send.gain.value = 0.4; g.connect(send); send.connect(buses.reverbSend);
    } else if (sound === 'tomHi' || sound === 'tomMid' || sound === 'tomLo') {
      const freq = sound === 'tomHi' ? 220 : sound === 'tomMid' ? 165 : 120;
      const o = audioCtx.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(freq * 1.6, t);
      o.frequency.exponentialRampToValueAtTime(freq * 0.7, t + 0.16);
      const g = envGain(audioCtx, t, 0.55, 0.003, 0.28);
      o.connect(g); g.connect(out);
      o.start(t); o.stop(t + 0.32);
    }
  }

  function hitPadByIndex(idx) {
    const pads = $$('#mini-pads .mini-pad');
    const pad = pads[idx];
    if (!pad) return;
    triggerPadSound(PAD_DEFS[idx].sound);
    pad.classList.add('is-hit');
    setTimeout(() => pad.classList.remove('is-hit'), 150);
  }

  function initPads() {
    const wrap = $('#mini-pads');
    PAD_DEFS.forEach((p, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mini-pad';
      btn.style.setProperty('--pad-color', p.color);
      btn.innerHTML = `<span class="pk">${p.key}</span>${iconMarkup('speaker', 20)}<strong>${p.label}</strong>`;
      btn.addEventListener('click', () => hitPadByIndex(idx));
      wrap.appendChild(btn);
    });
    const card = $('#pad-card');
    card.addEventListener('pointerenter', () => { padCardHover = true; });
    card.addEventListener('pointerleave', () => { padCardHover = false; });

    document.addEventListener('keydown', (e) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '')) return;
      if (!padCardHover && !card.contains(document.activeElement)) return;
      const idx = PAD_DEFS.findIndex((p) => p.key.toLowerCase() === e.key.toLowerCase());
      if (idx >= 0) { e.preventDefault(); hitPadByIndex(idx); }
    });
  }

  /* ─────────────────────────────────────────────────────────────
     12. Modes switcher
     ───────────────────────────────────────────────────────────── */
  let activeMode = 'music';

  const MODES_CONTENT = {
    music: {
      kicker: 'PROFILE · MUSIC',
      zh: {
        title: '为写歌与做 Beat 的灵感流而设计',
        desc: '8 层锁相 Stacks、9-Pad 打击垫、步进音序器、调性移调器与统一播放器，让试听、组合与导出在一屏内完成。',
        bullets: [
          'WSOLA Worker 离线变速变调，Stack 叠层严格整拍锁相',
          '统一 Howler / Web Audio 状态机：本地与在线试听互斥、点击波形跳转',
          '9-Pad 打击垫 + 8/16/32 步进音序器 + 通道混音台（Pan / Delay / Reverb）',
          'Stems ZIP、16-bit 48 kHz WAV、Recipe JSON 与拖拽入 DAW',
        ],
      },
      en: {
        title: 'Designed for songwriting and beat flow',
        desc: '8-layer locked Stacks, 9-Pad drum pads, step sequencer, pitch transposer and one unified player — audition, arrange and export on a single screen.',
        bullets: [
          'WSOLA Worker time-stretch & pitch keeps every layer on the beat grid',
          'One Howler / Web Audio state machine with strict audition mutual exclusion',
          '9-Pad drum pad + 8/16/32 step sequencer + mixer channels (Pan / Delay / Reverb)',
          'Stems ZIP, 16-bit 48 kHz WAV, Recipe JSON and native drag-to-DAW',
        ],
      },
    },
    game: {
      kicker: 'PROFILE · GAME',
      zh: {
        title: '按 UCS 标准整理，按引擎规范交付',
        desc: '游戏音频团队需要的不是“差不多能打标签”，而是 UCS 分类、可执行的交付质检，以及能直接落进 Unity / Unreal / Godot 目录与代码的导出结构。',
        bullets: [
          'UCS 分类树视图（CatID 编码）与独立游戏模式侧栏',
          '8 条交付质检规则，按 Error / Warning / Info 分级列出问题文件',
          '一键导出到 Unity (Assets/Audio/SFX)、Unreal (Content/Audio/SFX)、Godot',
          'Godot 导出自动生成 AudioRegistry.gd 单例注册脚本与 UCS 清单',
        ],
      },
      en: {
        title: 'Classified with UCS. Delivered for game engines.',
        desc: 'Game audio needs more than approximate tags: UCS categories, actionable delivery QA, and exports that map straight into Unity, Unreal or Godot folder structures.',
        bullets: [
          'UCS category tree view (CatID codes) and a dedicated game-mode sidebar',
          '8 delivery QA rules with Error / Warning / Info severities per file',
          'One-click export to Unity (Assets/Audio/SFX), Unreal (Content/Audio/SFX) and Godot',
          'Godot export generates an AudioRegistry.gd autoload script plus UCS manifest',
        ],
      },
    },
    post: {
      kicker: 'PROFILE · POST',
      zh: {
        title: '按场次、角色与响度标准对齐片场',
        desc: '后期场景编辑器把声音库组织成片场语言：场次、角色、用途分类与帧率、交付响度标准放在同一个项目上下文里，并自动保存。',
        bullets: [
          '场次（Scenes）与角色（Characters）双维度筛选采样用途',
          'Dialogue / BG / SFX / Foley / MX Stem 五大后期分类',
          '23.976 / 24 / 25 / 29.97 fps 帧率与 23 / 24 / 27 / 14 LUFS 交付响度预设',
          '项目信息自动保存，自定义目标响度灵活适配不同发行渠道',
        ],
      },
      en: {
        title: 'Aligned to scenes, characters and loudness specs',
        desc: 'The Post Scene Editor organizes sound into production language: scenes, characters, usage categories, frame rate and delivery loudness inside one auto-saved project.',
        bullets: [
          'Filter sample usage by Scenes and Characters simultaneously',
          'Five post categories: Dialogue, BG, SFX, Foley and MX Stem',
          '23.976 / 24 / 25 / 29.97 fps frame rates and -24 / -27 / -14 LUFS loudness presets',
          'Auto-saved project metadata and custom target loudness for delivery',
        ],
      },
    },
  };

  function renderMode() {
    const c = MODES_CONTENT[activeMode];
    const local = c[(lang === 'zh-CN' ? 'zh' : 'en')];
    $('#mode-kicker').textContent = c.kicker;
    $('#mode-title').textContent = local.title;
    $('#mode-desc').textContent = local.desc;
    $('#mode-bullets').innerHTML = local.bullets.map((b) => `<li><span class="ck">${iconMarkup('checkmark', 11)}</span><span>${b}</span></li>`).join('');

    $$('[data-mode-tab]').forEach((b) => {
      const on = b.dataset.modeTab === activeMode;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', String(on));
    });

    const vis = $('#mode-visual');
    const cap = `<div class="mv-caption">${t('modes.sampleCaption')}</div>`;
    if (activeMode === 'music') {
      const rows = [
        { zh: '鼓组', en: 'Drums', c: '#EF4444', seed: 11, bpm: 122 },
        { zh: '踩镲', en: 'Hats', c: '#EAB308', seed: 22, bpm: 122 },
        { zh: '贝斯', en: 'Bass', c: '#22D3EE', seed: 33, bpm: 122 },
        { zh: '旋律', en: 'Lead', c: '#0A84FF', seed: 44, bpm: 122 },
        { zh: '和弦', en: 'Keys', c: '#34D399', seed: 55, bpm: 122 },
        { zh: '铺底', en: 'Pad', c: '#EC4899', seed: 66, bpm: 122 },
      ];
      vis.innerHTML = `<div class="mv-music">${rows.map((r) => {
        const rnd = seededRandom(r.seed);
        const bars = Array.from({ length: 56 }, (_, i) => `<span style="height:${Math.round(22 + 72 * Math.abs(Math.sin(i * 0.43 + r.seed)) * (0.5 + 0.5 * rnd()))}%"></span>`).join('');
        return `<div class="mv-mini-row" style="--c:${r.c}"><span class="role"><i></i>${r[(lang === 'zh-CN' ? 'zh' : 'en')]}</span><div class="mv-mini-bars">${bars}</div><span class="bpm">${r.bpm}</span></div>`;
      }).join('')}${cap}</div>`;
    } else if (activeMode === 'game') {
      vis.innerHTML = `<div class="mv-game">
        <div class="ucs-cloud">
          <span class="ucs-chip is-on">AMB · Ambience</span><span class="ucs-chip">FOLY · Foley</span><span class="ucs-chip is-on">FOOT · Footsteps</span><span class="ucs-chip">UI · Interface</span><span class="ucs-chip">WEPN · Weapons</span><span class="ucs-chip is-on">MECH · Mechanical</span><span class="ucs-chip">VOX · Voice</span>
        </div>
        <div class="engine-grid">
          <div class="engine-box"><strong>Unity</strong><code>Assets/Audio/SFX</code></div>
          <div class="engine-box"><strong>Unreal</strong><code>Content/Audio/SFX</code></div>
          <div class="engine-box"><strong>Godot</strong><code>assets/audio/sfx<br/>AudioRegistry.gd</code></div>
        </div>
        <div class="qa-bar">
          <span>${lang === 'zh-CN' ? '交付质检 · 8 项规则' : 'Delivery QA · 8 rules'}</span>
          <div class="qa-counts"><span class="qa-e">0 Error</span><span class="qa-w">2 Warn</span><span class="qa-i">3 Info</span></div>
        </div>${cap}</div>`;
    } else {
      const zh = lang === 'zh-CN';
      vis.innerHTML = `<div class="mv-post">
        <div class="post-cols">
          <div class="post-col"><span>${zh ? '场次 Scenes' : 'Scenes'}</span><div class="post-chip" style="--cc:#007AFF">01 · ${zh ? '雨夜街头' : 'Rainy Alley'}</div><div class="post-chip" style="--cc:#F59E0B">02 · ${zh ? '天台对峙' : 'Rooftop Standoff'}</div></div>
          <div class="post-col"><span>${zh ? '角色 Characters' : 'Characters'}</span><div class="post-chip" style="--cc:#14B8A6">${zh ? '林 · 主角' : 'Lin · Lead'}</div><div class="post-chip" style="--cc:#8B5CF6">${zh ? '顾 · 侦探' : 'Gu · Detective'}</div></div>
          <div class="post-col"><span>${zh ? '用途分类' : 'Categories'}</span><div class="post-chip" style="--cc:#F59E0B">SFX · ${zh ? '音效' : 'Effects'}</div><div class="post-chip" style="--cc:#EC4899">Foley · ${zh ? '拟音' : 'Footsteps'}</div><div class="post-chip" style="--cc:#10B981">BG · Ambience</div></div>
        </div>
        <div class="post-meta-row">
          <span>${zh ? '帧率' : 'Frame rate'} <strong class="mono">24 fps</strong></span>
          <span>${zh ? '交付响度' : 'Target loudness'} <span class="lufs">-24 LUFS</span></span>
          <span style="color:var(--status-success);display:inline-flex;align-items:center;gap:4px">${iconMarkup('checkmark', 12)}${zh ? '项目已自动保存' : 'Project auto-saved'}</span>
        </div>${cap}</div>`;
    }
    vis.style.animation = 'none';
    void vis.offsetWidth;
    vis.style.animation = 'rowIn 0.35s var(--ease-fluid)';
  }

  /* ─────────────────────────────────────────────────────────────
     13. Screenshot gallery + lightbox
     ───────────────────────────────────────────────────────────── */
  const SHOTS = [
    { file: 'main-library.png', icon: 'list', tabZh: '采样库', tabEn: 'Library', tZh: '本地智能曲库', tEn: 'Smart local library', dZh: '三种视图、真实预计算波形、分类树、智能文件夹与底部全局播放器。', dEn: 'Three view modes, real precomputed waveforms, category tree, smart folders and a global player bar.' },
    { file: 'stacks-editor.png', icon: 'stack', tabZh: 'Stacks', tabEn: 'Stacks', tZh: 'Stacks 8 层灵感叠层', tEn: 'Stacks 8-layer arranger', dZh: '每层锁定/换一批、音量推子与 M/S、小节时间轴、BPM 微调与一键导出。', dEn: 'Per-layer lock & reroll, faders and M/S, bar timeline, BPM stepper and one-click export.' },
    { file: 'online-samples.png', icon: 'cloud', tabZh: '在线采样', tabEn: 'Online', tZh: '多源在线采样浏览', tEn: 'Multi-source online browser', dZh: 'BPM/调性/标签筛选、SVG 包络波形并发加载、免费源与可自选开启的实验性渠道。', dEn: 'BPM/key/tag filters, concurrent SVG envelope waveforms, free sources and an opt-in experimental channel.' },
    { file: 'step-sequencer.png', icon: 'sliders', tabZh: '步进音序器', tabEn: 'Sequencer', tZh: '多轨步进音序器', tEn: 'Multi-track step sequencer', dZh: '8/16/32 步刷入编辑、随机生成 Pattern、BPM/摇摆调节与 MIDI 导出。', dEn: 'Drag-paint 8/16/32 steps, random pattern generation, BPM/swing control and MIDI export.' },
    { file: 'drum-pad.png', icon: 'grid', tabZh: '打击垫', tabEn: 'Drum Pad', tZh: '9-Pad 打击垫与混音台', tEn: '9-Pad Drum Pad & mixer', dZh: 'QWE/ASD/ZXC 键盘触发、逐垫音量声像精调与底部多通道混音台。', dEn: 'QWE/ASD/ZXC key triggering, per-pad volume and pan, and a multi-channel mixer.' },
    { file: 'ai-online-finder.png', icon: 'sparkles', tabZh: 'AI 选样', tabEn: 'AI Finder', tZh: 'AI 选样与 Stacks 组合', tEn: 'AI Sample Finder', dZh: '本地/在线/混合来源切换、BPM 与调性方案推荐，一键把在线推荐组成 Stacks。', dEn: 'Local, online or mixed sources, BPM/key suggestions and one-click composition into Stacks.' },
    { file: 'settings-themes.png', icon: 'layout', tabZh: '外观与主题', tabEn: 'Appearance', tZh: '统一玻璃材质与主题管理', tEn: 'Glass materials & themes', dZh: 'Apple HIG Light / Dark 玻璃材质、语义色令牌与自定义主题管理。', dEn: 'Apple HIG light and dark glass materials, semantic color tokens and custom theme management.' },
  ];
  let galleryIndex = 0;
  let lightboxOpen = false;

  function renderGalleryTabs() {
    const wrap = $('#gallery-tabs');
    wrap.innerHTML = '';
    SHOTS.forEach((s, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.role = 'tab';
      b.className = 'gallery-tab' + (i === galleryIndex ? ' is-active' : '');
      b.setAttribute('aria-selected', String(i === galleryIndex));
      b.innerHTML = `${iconMarkup(s.icon, 15)}<span>${lang === 'zh-CN' ? s.tabZh : s.tabEn}</span>`;
      b.addEventListener('click', () => setGalleryIndex(i));
      wrap.appendChild(b);
    });
  }

  function setGalleryIndex(i, animate = true) {
    galleryIndex = (i + SHOTS.length) % SHOTS.length;
    const s = SHOTS[galleryIndex];
    const img = $('#gallery-img');
    const apply = () => {
      img.src = `assets/screenshots/${s.file}`;
      img.alt = lang === 'zh-CN' ? s.tZh : s.tEn;
      img.setAttribute('aria-label', (lang === 'zh-CN' ? s.tZh : s.tEn) + ' — ' + t('gallery.zoom'));
      img.onload = () => img.classList.remove('is-fading');
      setTimeout(() => img.classList.remove('is-fading'), 200);
      $('#gallery-title').textContent = lang === 'zh-CN' ? s.tZh : s.tEn;
      $('#gallery-desc').textContent = lang === 'zh-CN' ? s.dZh : s.dEn;
      $('#gallery-counter').textContent = `${galleryIndex + 1} / ${SHOTS.length}`;
      $$('#gallery-tabs .gallery-tab').forEach((b, bi) => {
        b.classList.toggle('is-active', bi === galleryIndex);
        b.setAttribute('aria-selected', String(bi === galleryIndex));
      });
      if (lightboxOpen) syncLightbox();
    };
    if (animate) {
      img.classList.add('is-fading');
      setTimeout(apply, 120);
    } else apply();
  }

  function syncLightbox() {
    const s = SHOTS[galleryIndex];
    $('#lightbox-img').src = `assets/screenshots/${s.file}`;
    $('#lightbox-title').textContent = lang === 'zh-CN' ? s.tZh : s.tEn;
    $('#lightbox-counter').textContent = `${galleryIndex + 1} / ${SHOTS.length}`;
  }

  let lastLightboxFocus = null;

  function openLightbox() {
    lastLightboxFocus = document.activeElement;
    lightboxOpen = true;
    $('#lightbox').hidden = false;
    document.body.style.overflow = 'hidden';
    syncLightbox();
    updateMiniPlayer(true);
    const closeBtn = $('#lightbox .lightbox-bar button[data-close-lightbox]');
    if (closeBtn) closeBtn.focus({ preventScroll: true });
  }

  function closeLightbox() {
    if (!lightboxOpen) return;
    lightboxOpen = false;
    $('#lightbox').hidden = true;
    document.body.style.overflow = '';
    if (lastLightboxFocus && typeof lastLightboxFocus.focus === 'function' && document.contains(lastLightboxFocus)) {
      lastLightboxFocus.focus({ preventScroll: true });
    }
    updateMiniPlayer(true);
  }

  function initGallery() {
    renderGalleryTabs();
    setGalleryIndex(0, false);
    $('#gallery-prev').addEventListener('click', () => setGalleryIndex(galleryIndex - 1));
    $('#gallery-next').addEventListener('click', () => setGalleryIndex(galleryIndex + 1));
    $('#gallery-img').addEventListener('click', openLightbox);
    $('#gallery-img').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.code === 'Space') { e.preventDefault(); openLightbox(); }
    });
    $('#gallery-zoom').addEventListener('click', openLightbox);
    $('#lightbox-prev').addEventListener('click', () => setGalleryIndex(galleryIndex - 1));
    $('#lightbox-next').addEventListener('click', () => setGalleryIndex(galleryIndex + 1));
    $$('[data-close-lightbox]').forEach((el) => el.addEventListener('click', closeLightbox));

    document.addEventListener('keydown', (e) => {
      if (!lightboxOpen) return;
      if (e.key === 'Escape') { e.preventDefault(); closeLightbox(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); setGalleryIndex(galleryIndex + 1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); setGalleryIndex(galleryIndex - 1); }
      else if (e.key === 'Tab') {
        const focusables = $$('#lightbox button:not([disabled])').filter((b) => b.offsetParent !== null);
        if (!focusables.length) return;
        const first = focusables[0], last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });
  }

  /* ─────────────────────────────────────────────────────────────
     14. FAQ, OS download detection, nav, reveal
     ───────────────────────────────────────────────────────────── */
  function getFaqData() {
    return lang === 'zh-CN' ? [
      ['完全免费吗？有没有隐藏的功能墙？', '完全免费，采用 MIT 开源许可证。本地曲库索引、Stacks 叠层、打击垫、步进音序器、相似音检索、拖拽入 DAW 与游戏/后期导出都不设订阅与积分限制。'],
      ['Splice 直连安全吗？不用 Splice 能在线选样吗？', 'Splice 直连在 v1.2.0 起默认关闭，属于实验性功能：必须在设置中手动开启并单独阅读同意版本化协议。它不绕过订阅积分，只能获取公开 128 kbps 预览并封装为 WAV，仅限个人学习与试听评估，可能违反 Splice 服务条款并带来账号风险。不想承担风险完全可以不开——Freesound、Pixabay、SND.dev 和 LotsOfSounds 四个免费源开箱即用。'],
      ['AI 功能必须把音频上传到云端吗？', '不需要。本地扫描、BPM/调性、12 维频谱相似度都在本机计算，可选的 CLAP / PANNs 语义 sidecar 也只运行在本机回环地址 127.0.0.1。使用 AI 选样时，你也可以选择本地 Ollama 模型（免 Key、数据不出电脑），或填入自己的 OpenAI / DeepSeek / Kimi / 通义千问 Key——Key 只通过系统钥匙串（safeStorage）加密保存，只发给你配置的服务商。'],
      ['macOS 能下载了吗？M 芯片和 Intel 芯片都有吗？', '可以。当前 v2.1.1 版本为纯 Rust 桌面版：GitHub Release 提供 Apple Silicon (arm64) 与 Intel (x64) 的便携 ZIP 包，解压后即可运行。Intel Mac 用户请选 macOS-x64，M1/M2/M3/M4 用户请选 macOS-arm64。'],
      ['支持 Linux 吗？', '支持。当前版提供 x86_64 Linux 原生 ZIP 包，解压后运行 SamplerHub/SamplerHub 即可，无需安装。'],
      ['模组安全吗？怎么参与开发？', '模组运行在原生 ESM 沙箱里：零 eval、严格 CSP、DOM 只读净化、一次性能力令牌与独立 KV 存储，主进程还会校验权限令牌。你可以阅读 <a href="https://github.com/Marshall-Jimmy/samplerhub/blob/master/docs/modding-guide.md" target="_blank" rel="noopener">Modding Guide</a> 编写 .mod.js 模组，或在 <a href="https://github.com/Marshall-Jimmy/samplerhub/issues" target="_blank" rel="noopener">GitHub Issues</a> 提交想法与问题。'],
    ] : [
      ['Is it completely free? Any hidden feature walls?', 'Completely free and MIT licensed. Local indexing, Stacks, drum pads, step sequencer, similar-sound search, drag-to-DAW and game/post export have no subscription or credit limits.'],
      ['Is Splice direct safe? Can I browse online samples without it?', 'Splice direct is off by default since v1.2.0 and marked experimental: you must enable it manually in Settings and accept the versioned agreement. It does not bypass subscription credits — it fetches public 128 kbps previews into WAV containers for personal study/audition only, which may conflict with Splice terms and carry account risk. You can leave it off forever: Freesound, Pixabay, SND.dev and LotsOfSounds work out of the box.'],
      ['Do AI features upload my audio to the cloud?', 'No. Scanning, BPM/key detection and 12-d spectral similarity run on-device, and the optional CLAP/PANNs semantic sidecar binds only to 127.0.0.1. For AI Sample Finder you can use local Ollama (no key, prompts never leave your machine) or your own OpenAI / DeepSeek / Kimi / Qwen key — stored encrypted via OS safeStorage and sent only to your chosen provider.'],
      ['Can I download for macOS now — both Apple Silicon and Intel?', 'Yes. v2.1.1 is a pure Rust desktop release: GitHub Releases ship portable ZIP archives for Apple Silicon (arm64) and Intel (x64); unzip and run. Pick macOS-x64 for Intel Macs and macOS-arm64 for M1/M2/M3/M4.'],
      ['Is Linux supported?', 'Yes. Latest releases include an x86_64 Linux ZIP archive — unzip and run SamplerHub/SamplerHub directly, no installation needed.'],
      ['Are mods safe, and how can I contribute?', 'Mods run inside a native ESM sandbox: zero eval, strict CSP, sanitized DOM access, one-time capability tokens and isolated KV storage, with main-process permission checks. Read the <a href="https://github.com/Marshall-Jimmy/samplerhub/blob/master/docs/modding-guide.md" target="_blank" rel="noopener">Modding Guide</a> to write .mod.js mods, or open an issue on <a href="https://github.com/Marshall-Jimmy/samplerhub/issues" target="_blank" rel="noopener">GitHub Issues</a>.'],
    ];
  }

  function renderFaq() {
    const wrap = $('#faq-list');
    wrap.innerHTML = '';
    getFaqData().forEach(([q, a], i) => {
      const det = document.createElement('details');
      det.className = 'faq-item';
      if (i === 0) det.open = true;
      det.innerHTML = `<summary><span>${q}</span><span class="faq-chev">${iconMarkup('chevronRight', 15)}</span></summary><div class="faq-body">${a}</div>`;
      wrap.appendChild(det);
    });
  }

  function detectOS() {
    const ua = navigator.userAgent || '';
    const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
    if (isMobile) return 'other';
    if (/Mac|Macintosh/.test(ua)) return 'mac';
    if (/Win/i.test(ua)) return 'windows';
    if (/Linux/i.test(ua)) return 'linux';
    return 'other';
  }

  function applyOsDownload() {
    const os = detectOS();
    const btn = $('#hero-download-btn');
    const label = $('#hero-download-label');
    const release = 'v2.1.1';
    const base = `https://github.com/Marshall-Jimmy/samplerhub/releases/download/${release}/`;
    const file = (platform) => `SamplerHub-2.1.1-Rust-${platform}.zip`;
    if (os === 'windows') { btn.href = base + file('Windows-x64'); label.textContent = t('hero.downloadWin'); }
    else if (os === 'mac') { btn.href = '#download'; label.textContent = t('hero.downloadMac'); }
    else if (os === 'linux') { btn.href = base + file('Linux-x64'); label.textContent = t('hero.downloadLinux'); }
    else { btn.href = '#download'; label.textContent = t('hero.downloadOther'); }

    $$('[data-os-card]').forEach((card) => {
      const isUser = card.dataset.osCard === os;
      card.classList.toggle('is-user-os', isUser);
      const badge = $('.is-os-badge', card);
      if (badge) badge.hidden = !isUser;
    });
  }

  function applyLanguage() {
    document.documentElement.lang = lang;
    document.title = t('title');
    const descMeta = $('meta[name="description"]');
    if (descMeta) descMeta.setAttribute('content', lang === 'zh-CN' ? 'Jima\'s SamplerHub：面向音乐制作人的开源桌面采样工作站。Rust 并行音频分析、SQLite FTS5 毫秒检索、Stacks 8 层整拍锁相 Loop 叠层、相似音检索、原生拖入 DAW，支持 Windows、macOS 与 Linux。' : 'Jima\'s SamplerHub: an open-source desktop sample workstation for music producers. Rust parallel analysis, SQLite FTS5 search, 8-layer beat-locked Stacks, similar-sound search and native drag-to-DAW for Windows, macOS and Linux.');
    $$('[data-i18n]').forEach((el) => { el.textContent = t(el.getAttribute('data-i18n')); });
    $$('[data-i18n-placeholder]').forEach((el) => { el.setAttribute('placeholder', t(el.getAttribute('data-i18n-placeholder'))); });
    $$('[data-i18n-aria]').forEach((el) => { el.setAttribute('aria-label', t(el.getAttribute('data-i18n-aria'))); });
    $$('.lang-seg button').forEach((b) => b.classList.toggle('is-active', b.dataset.lang === lang));

    syncHeroViewButtons();
    renderHeroTree();
    renderHeroChips();
    renderHeroRows(true);
    updateHeroStatus();

    stacksStatus(stacks.statusKey);
    renderKeyOptions();
    renderStackRows();
    updateStacksPlayUi();

    renderFeatureChips();
    renderSimResults();
    renderMode();
    renderGalleryTabs();
    setGalleryIndex(galleryIndex, false);
    renderFaq();
    applyOsDownload();

    // Update placed lanes to localized label
    $$('.daw-lane.is-filled .lane-drop').forEach((el) => { el.innerHTML = iconMarkup('checkmark', 11) + ' ' + t('features.dawPlaced'); });
  }

  function setLang(next) {
    if (next !== 'zh-CN' && next !== 'en') return;
    lang = next;
    try { localStorage.setItem('samplerhub-site-lang', next); } catch (_) {}
    applyLanguage();
  }

  function initShell() {
    setTheme(currentTheme, false);
    applyLanguage();
    hydrateIcons();

    $$('.lang-seg button').forEach((b) => b.addEventListener('click', () => setLang(b.dataset.lang)));
    $$('.theme-seg button').forEach((b) => b.addEventListener('click', () => setTheme(b.dataset.siteTheme)));

    $('#hero-try-stacks').addEventListener('click', () => scrollToStacks(true));

    $$('[data-mode-tab]').forEach((b) => b.addEventListener('click', () => {
      activeMode = b.dataset.modeTab;
      renderMode();
    }));

    // AI card -> applies 124 BPM / Am plan to Stacks, spins unlocked layers and plays
    $('#ai-compose-btn').addEventListener('click', () => {
      pushHistory();
      stacks.bpm = 124; stacks.keyPc = 9; stacks.mode = 'min';
      $('#sc-bpm-value').textContent = '124 BPM';
      $('#sc-key-select').value = '9-min';
      spinUnlockedLayers();
      stacks.rowRefs.forEach((rf) => {
        $('.sc-bpm-tag', rf.row).textContent = '124';
        $('.key-tag', rf.row).textContent = 'Am';
      });
      if (audioCtx && stacks.playing) {
        const sd = stacksCurStepDur();
        stacks.anchorTime = audioCtx.currentTime + 0.02 - stacks.stepIndex * sd;
        stacks.nextNoteTime = audioCtx.currentTime + 0.02;
      }
      toast(t('features.aiComposed'), 'success');
      scrollToStacks(true);
    });

    // Mobile nav menu (closes on link, outside click, Escape and desktop resize)
    const burger = $('#nav-burger');
    const menu = $('#mobile-menu');
    const closeMobileMenu = (restoreFocus = false) => {
      if (menu.hidden) return;
      menu.hidden = true;
      burger.setAttribute('aria-expanded', 'false');
      if (restoreFocus) burger.focus({ preventScroll: true });
    };
    burger.addEventListener('click', () => {
      const open = menu.hidden;
      if (open) { menu.hidden = false; burger.setAttribute('aria-expanded', 'true'); }
      else closeMobileMenu(false);
    });
    $$('#mobile-menu a').forEach((a) => a.addEventListener('click', () => closeMobileMenu(false)));
    document.addEventListener('pointerdown', (e) => {
      if (!menu.hidden && !e.target.closest('#site-nav')) closeMobileMenu(false);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !menu.hidden) closeMobileMenu(true);
    });
    const desktopMq = window.matchMedia('(min-width: 681px)');
    if (desktopMq.addEventListener) desktopMq.addEventListener('change', (e) => { if (e.matches) closeMobileMenu(false); });
    else window.addEventListener('resize', () => { if (window.innerWidth >= 681) closeMobileMenu(false); });

    // Cross-tab preference sync
    window.addEventListener('storage', (e) => {
      if (e.key === 'samplerhub-site-theme' && (e.newValue === 'glass-light' || e.newValue === 'glass-dark') && e.newValue !== currentTheme) {
        setTheme(e.newValue, false);
      } else if (e.key === 'samplerhub-site-lang' && (e.newValue === 'zh-CN' || e.newValue === 'en') && e.newValue !== lang) {
        setLang(e.newValue);
      }
    });

    window.addEventListener('scroll', () => {
      $('#site-nav').classList.toggle('is-scrolled', window.scrollY > 24);
    }, { passive: true });

    // Scroll reveal
    const reveals = $$('.reveal');
    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) { entry.target.classList.add('is-visible'); io.unobserve(entry.target); }
        });
      }, { threshold: 0.06, rootMargin: '0px 0px -30px 0px' });
      reveals.forEach((el) => io.observe(el));
    } else {
      reveals.forEach((el) => el.classList.add('is-visible'));
    }

    // Active nav link highlight
    const sectionIds = ['stacks', 'features', 'modes', 'gallery', 'opensource'];
    const spy = () => {
      let current = '';
      sectionIds.forEach((id) => {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top < 180) current = id;
      });
      $$('.nav-links a').forEach((a) => a.classList.toggle('is-active', a.getAttribute('href') === `#${current}`));
    };
    window.addEventListener('scroll', spy, { passive: true });
  }

  /* ─────────────────────────────────────────────────────────────
     15. Boot
     ───────────────────────────────────────────────────────────── */
  function boot() {
    if (lang === 'en') $('#sc-name-input').value = 'Melodic House Stack';
    initShell();
    initHeroWindow();
    initStacksEngine();
    initSimCard();
    initDawDemo();
    initPads();
    renderMode();
    initGallery();
    initMiniPlayer();
    document.documentElement.dataset.ready = 'true';
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
