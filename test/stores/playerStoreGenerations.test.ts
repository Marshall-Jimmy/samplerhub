/**
 * playerStore 代际守卫守护（P2：清单点名“已做对、别动”的关键逻辑，此前无直接单测）
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ instances: [] as any[], pending: [] as Array<(b: ArrayBuffer) => void> }));

vi.mock('howler', () => ({
  default: {
    Howl: class {
      options: any;
      duration = vi.fn(() => 9.5);
      play = vi.fn();
      pause = vi.fn();
      stop = vi.fn();
      unload = vi.fn();
      seek = vi.fn();
      volume = vi.fn();
      rate = vi.fn();
      loop = vi.fn();
      once = vi.fn();
      on = vi.fn();
      state = vi.fn(() => 'loaded');
      constructor(opts: any) { this.options = opts; h.instances.push(this); }
    },
  },
}));
vi.mock('../../src/utils/logger', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../../src/services/ipcClient', () => ({
  ipcClient: {
    recordPlay: vi.fn(async () => ({ success: true })),
    getAudioBuffer: vi.fn(() => new Promise((resolve) => h.pending.push(resolve))),
  },
}));
vi.mock('../../src/hooks/useMidiPreview', () => ({
  midiPlay: vi.fn(), midiStop: vi.fn(), midiPause: vi.fn(), midiResume: vi.fn(),
  midiSeek: vi.fn(), midiSetVolume: vi.fn(), midiGetClock: vi.fn(() => 0),
  midiIsLoaded: vi.fn(() => false), midiIsPlaying: vi.fn(() => false),
  midiSetLoop: vi.fn(), midiSetABLoop: vi.fn(), midiSetPlaybackRate: vi.fn(),
  onMidiEnded: vi.fn(),
}));
vi.mock('../../src/stores/pitchStore', () => ({ usePitchStore: { getState: () => ({ pitches: {} }) } }));
vi.mock('../../src/stores/settingsStore', () => ({ useSettingsStore: { getState: () => ({ volume: 0.75 }) } }));
vi.mock('../../src/services/pitchService', () => ({ renderPitchedWav: vi.fn() }));

import { usePlayerStore } from '../../src/stores/playerStore';

beforeEach(() => {
  h.instances.length = 0;
  h.pending.length = 0;
  vi.stubGlobal('URL', {
    createObjectURL: vi.fn(() => 'blob:mock'),
    revokeObjectURL: vi.fn(),
  });
  usePlayerStore.setState({
    currentSampleId: null, currentSampleName: '', currentSamplePath: '',
    isPlaying: false, duration: 0, currentTime: 0, progress: 0, isLooping: false,
    loopStart: null, loopEnd: null, isABLooping: false, playQueue: [], queueIndex: -1,
    recentSamples: [],
  });
});

describe('playerStore playGeneration / preloadGeneration 代际守卫', () => {
  it('旧 IPC 音频请求晚到时直接丢弃，不为过期播放创建 Howl', async () => {
    usePlayerStore.getState().play(1, '/a.wav', 'a.wav');
    usePlayerStore.getState().play(2, '/b.wav', 'b.wav');
    expect(h.pending).toHaveLength(2);
    // 旧请求后解析
    h.pending[0](new ArrayBuffer(8));
    await Promise.resolve();
    expect(h.instances).toHaveLength(0);
    h.pending[1](new ArrayBuffer(8));
    await Promise.resolve(); await Promise.resolve();
    expect(h.instances).toHaveLength(1);
    expect(usePlayerStore.getState().currentSampleId).toBe(2);
  });

  it('新播放递增代数后，旧 Howl 的异步回调不能覆盖新状态', async () => {
    usePlayerStore.getState().play(1, '/a.wav', 'a.wav');
    h.pending[0](new ArrayBuffer(8));
    await Promise.resolve(); await Promise.resolve();
    expect(h.instances).toHaveLength(1);
    const oldHowl = h.instances[0];

    usePlayerStore.getState().play(2, '/b.wav', 'b.wav');
    h.pending[1](new ArrayBuffer(8));
    await Promise.resolve(); await Promise.resolve();
    expect(h.instances).toHaveLength(2);
    const newHowl = h.instances[1];

    usePlayerStore.setState({ duration: 3.25, isPlaying: true });
    oldHowl.options.onload();
    oldHowl.options.onplay();
    oldHowl.options.onpause();
    oldHowl.options.onend();
    expect(usePlayerStore.getState().duration).toBe(3.25);
    expect(usePlayerStore.getState().isPlaying).toBe(true);

    newHowl.options.onload();
    newHowl.options.onplay();
    expect(usePlayerStore.getState().duration).toBe(9.5);
    expect(usePlayerStore.getState().isPlaying).toBe(true);
  });
});
