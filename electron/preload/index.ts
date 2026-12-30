import { ipcRenderer, contextBridge, webUtils } from 'electron'
import { IPC_CHANNELS } from '../../shared/types/ipc.types'

// 合法的 IPC 通道白名单
const ALLOWED_INVOKE_CHANNELS = new Set<string>([
  IPC_CHANNELS.PITCH_REGISTER_WAV,
  IPC_CHANNELS.PITCH_EXPORT_WAV,
  IPC_CHANNELS.PITCH_SET_SAMPLE_KEY,
  IPC_CHANNELS.AI_CHAT_COMPLETION,
  IPC_CHANNELS.SECRET_GET,
  IPC_CHANNELS.SECRET_SET,
  IPC_CHANNELS.SECRET_DELETE,
  IPC_CHANNELS.GET_SAMPLES,
  IPC_CHANNELS.GET_SAMPLES_PAGINATED,
  IPC_CHANNELS.GET_SAMPLE_BY_ID,
  IPC_CHANNELS.SEARCH_SAMPLES,
  IPC_CHANNELS.UPDATE_SAMPLE,
  IPC_CHANNELS.DELETE_SAMPLE,
  IPC_CHANNELS.GET_CATEGORIES,
  IPC_CHANNELS.CREATE_CATEGORY,
  IPC_CHANNELS.UPDATE_CATEGORY,
  IPC_CHANNELS.DELETE_CATEGORY,
  IPC_CHANNELS.ADD_WATCHED_FOLDER,
  IPC_CHANNELS.REMOVE_WATCHED_FOLDER,
  IPC_CHANNELS.GET_WATCHED_FOLDERS,
  IPC_CHANNELS.GET_FOLDER_TREE,
  IPC_CHANNELS.SCAN_FOLDER,
  IPC_CHANNELS.GET_TAGS,
  IPC_CHANNELS.CREATE_TAG,
  IPC_CHANNELS.UPDATE_TAG,
  IPC_CHANNELS.DELETE_TAG,
  IPC_CHANNELS.GET_RULES,
  IPC_CHANNELS.CREATE_RULE,
  IPC_CHANNELS.UPDATE_RULE,
  IPC_CHANNELS.DELETE_RULE,
  IPC_CHANNELS.TOGGLE_FAVORITE,
  IPC_CHANNELS.GET_FAVORITES,
  IPC_CHANNELS.GET_RECENT,
  IPC_CHANNELS.ADD_RECENT,
  IPC_CHANNELS.START_SCAN,
  IPC_CHANNELS.STOP_SCAN,
  IPC_CHANNELS.CLASSIFY_SAMPLE,
  IPC_CHANNELS.CLASSIFY_ALL,
  IPC_CHANNELS.GET_CLASSIFICATION_RULES,
  IPC_CHANNELS.RESET_CLASSIFICATION_RULES,
  IPC_CHANNELS.DIALOG_OPEN_FOLDER,
  IPC_CHANNELS.DIALOG_OPEN_FOLDERS,
  IPC_CHANNELS.GET_WAVEFORM,
  IPC_CHANNELS.SAVE_WAVEFORM,
  IPC_CHANNELS.GET_PLAYLISTS,
  IPC_CHANNELS.CREATE_PLAYLIST,
  IPC_CHANNELS.UPDATE_PLAYLIST,
  IPC_CHANNELS.DELETE_PLAYLIST,
  IPC_CHANNELS.GET_PLAYLIST_ITEMS,
  IPC_CHANNELS.ADD_TO_PLAYLIST,
  IPC_CHANNELS.REMOVE_FROM_PLAYLIST,
  IPC_CHANNELS.REORDER_PLAYLIST,
  IPC_CHANNELS.EXPORT_PLAYLIST,
  IPC_CHANNELS.GET_SMART_FOLDERS,
  IPC_CHANNELS.CREATE_SMART_FOLDER,
  IPC_CHANNELS.UPDATE_SMART_FOLDER,
  IPC_CHANNELS.DELETE_SMART_FOLDER,
  IPC_CHANNELS.QUERY_SMART_FOLDER,
  IPC_CHANNELS.RECORD_PLAY,
  IPC_CHANNELS.GET_USAGE_STATS,
  IPC_CHANNELS.GET_MOST_PLAYED,
  IPC_CHANNELS.GET_LEAST_PLAYED,
  IPC_CHANNELS.DETECT_SILENCE,
  IPC_CHANNELS.GET_RENAME_SUGGESTIONS,
  IPC_CHANNELS.APPLY_RENAME,
  IPC_CHANNELS.EXPORT_SAMPLES_PACKAGE,
  IPC_CHANNELS.ONLINE_SEARCH,
  IPC_CHANNELS.ONLINE_DOWNLOAD,
  IPC_CHANNELS.ONLINE_GET_SNDDEV_CATEGORIES,
  IPC_CHANNELS.ONLINE_CACHE_PREVIEW,
  IPC_CHANNELS.ONLINE_SPLICE_WAVEFORM,
  IPC_CHANNELS.ONLINE_SPLICE_AUTOCOMPLETE,
  IPC_CHANNELS.ONLINE_PREPARE_DRAG,
  IPC_CHANNELS.STACKS_SAVE_EXPORT,
  IPC_CHANNELS.STACKS_SAVE_RECORDING,
  IPC_CHANNELS.STACKS_READ_RECORDING,
  IPC_CHANNELS.STACKS_IMPORT_LOCAL_AUDIO,
  IPC_CHANNELS.ONLINE_CHANNEL_AGREEMENT_STATUS,
  IPC_CHANNELS.ONLINE_CHANNEL_AGREEMENT_ACCEPT,
  IPC_CHANNELS.ONLINE_CHANNEL_AGREEMENT_REVOKE,
  IPC_CHANNELS.SELECT_ONLINE_DOWNLOAD_FOLDER,
  IPC_CHANNELS.GET_SIMILAR_SAMPLES,
  IPC_CHANNELS.TEXT_SIMILARITY_SEARCH,
  IPC_CHANNELS.GET_DUPLICATES,
  IPC_CHANNELS.CLEAN_CORRUPTED,
  IPC_CHANNELS.DELETE_SAMPLES,
  IPC_CHANNELS.UPDATE_SAMPLES_CATEGORY,
  IPC_CHANNELS.BATCH_ADD_TAG,
  IPC_CHANNELS.EXPORT_SELECTION,
  IPC_CHANNELS.EXPORT_SAMPLES_JSON,
  IPC_CHANNELS.EXPORT_SAMPLES_CSV,
  // 标签和音频通道（已有常量）
  IPC_CHANNELS.ADD_TAG_TO_SAMPLE,
  IPC_CHANNELS.REMOVE_TAG_FROM_SAMPLE,
  IPC_CHANNELS.GET_PEAK_ENVELOPE,
  IPC_CHANNELS.PARSE_MIDI,
  IPC_CHANNELS.GET_MIDI_PREVIEW,
  IPC_CHANNELS.EXPORT_SEQUENCER_MIDI,
  IPC_CHANNELS.SAVE_SEQUENCER_PATTERN,
  IPC_CHANNELS.LOAD_SEQUENCER_PATTERN,
  // 音频分析
  IPC_CHANNELS.AUDIO_ANALYZE_FILE,
  IPC_CHANNELS.AUDIO_ANALYZE_BATCH,
  // 备份/恢复
  IPC_CHANNELS.BACKUP_CREATE,
  IPC_CHANNELS.BACKUP_RESTORE,
  IPC_CHANNELS.BACKUP_LIST,
  // 配置导入/导出
  IPC_CHANNELS.CONFIG_EXPORT,
  IPC_CHANNELS.CONFIG_IMPORT,
  // 批量重命名 + 引擎导出
  IPC_CHANNELS.GENERATE_BATCH_RENAME,
  IPC_CHANNELS.EXPORT_TO_ENGINE,
  IPC_CHANNELS.RUN_DELIVERY_QA,
  IPC_CHANNELS.GET_QA_RULES,
  // UCS 分类
  IPC_CHANNELS.GET_UCS_CATEGORIES,
  IPC_CHANNELS.GET_UCS_SUBCATEGORIES,
  'audio:getBuffer',
  'samples:getAudioBuffer',
  'samples:restoreSamples',
  'samples:findSimilarByFeatures',
  IPC_CHANNELS.FIND_SIMILAR_BY_AUDIO,
  'samples:semanticSearch',
  'samples:getAudioSegments',
  'samples:importFiles',
  'samples:updateRatingNotes',
  'database:reset',
  'analysis:createSession',
  'analysis:startSession',
  'analysis:pauseSession',
  'analysis:resumeSession',
  'analysis:cancelSession',
  'analysis:getProgress',
  'analysis:getIncompleteSessions',
  'analysis:getSessions',
  'analysis:getPresets',
  'analysis:estimateTime',
  'perf:getMetrics',
  'check-update',
  'start-download',
  'cancel-download',
  'quit-and-install',
  // 模组系统通道
  IPC_CHANNELS.MOD_LIST,
  IPC_CHANNELS.MOD_INSTALL,
  IPC_CHANNELS.MOD_REMOVE,
  IPC_CHANNELS.MOD_SET_ENABLED,
  IPC_CHANNELS.MOD_RPC_INVOKE,
  IPC_CHANNELS.MOD_INVOKE_APP,
  IPC_CHANNELS.MOD_DB_QUERY,
  IPC_CHANNELS.MOD_DB_INSERT,
  IPC_CHANNELS.MOD_FS_READ,
  IPC_CHANNELS.MOD_FS_WRITE,
  IPC_CHANNELS.MOD_FS_LIST,
  IPC_CHANNELS.MOD_HTTP,
  IPC_CHANNELS.MOD_KV_GET,
  IPC_CHANNELS.MOD_KV_SET,
  IPC_CHANNELS.MOD_KV_DELETE,
  IPC_CHANNELS.MOD_KV_KEYS,
  IPC_CHANNELS.MOD_KV_CLEAR,
  'music-bridge:send',
  'music-bridge:drain',
])

const ALLOWED_ON_CHANNELS = new Set<string>([
  IPC_CHANNELS.SCAN_PROGRESS,
  IPC_CHANNELS.LIBRARY_CHANGED,
  'tray:toggle-play',
  'window:close-requested',
  'metadata-job:progress',
  'metadata-job:complete',
  'waveforms:updated',
  'mod:scan:complete',
  'analysis:progress',
  'update-can-available',
  'update-error',
  'download-progress',
  'update-downloaded',
  'internal-drag:state',
  'music-bridge:event',
])

const ALLOWED_SEND_CHANNELS = new Set<string>([
  'drag:start',
  'drag:start-prepared',
  'show-item-in-folder',
  'window:minimize-to-tray',
  'window:force-quit',
  'perf:metric',
  'error:report',
])

// Track wrapped IPC listeners so off() and unsubscribe remove the actual wrapper registered on ipcRenderer
const listenerMap = new Map<string, Map<(...args: unknown[]) => void, Set<(...args: unknown[]) => void>>>()

function trackListener(channel: string, callback: (...args: unknown[]) => void, wrapper: (...args: unknown[]) => void): void {
  let channelMap = listenerMap.get(channel)
  if (!channelMap) {
    channelMap = new Map()
    listenerMap.set(channel, channelMap)
  }
  let wrappers = channelMap.get(callback)
  if (!wrappers) {
    wrappers = new Set()
    channelMap.set(callback, wrappers)
  }
  wrappers.add(wrapper)
}

function untrackListener(channel: string, callback: (...args: unknown[]) => void, wrapper: (...args: unknown[]) => void): void {
  const channelMap = listenerMap.get(channel)
  if (!channelMap) return
  const wrappers = channelMap.get(callback)
  if (!wrappers) return
  wrappers.delete(wrapper)
  if (wrappers.size === 0) channelMap.delete(callback)
  if (channelMap.size === 0) listenerMap.delete(channel)
}

// --------- Expose electronAPI to the Renderer process ---------
contextBridge.exposeInMainWorld('electronAPI', {
  invoke: (channel: string, ...args: unknown[]) => {
    if (!ALLOWED_INVOKE_CHANNELS.has(channel)) {
      console.warn(`[Preload] Blocked invoke on disallowed channel: ${channel}`)
      return Promise.reject(new Error(`IPC channel not allowed: ${channel}`))
    }
    return ipcRenderer.invoke(channel, ...args)
  },
  on: (channel: string, callback: (...args: unknown[]) => void) => {
    if (!ALLOWED_ON_CHANNELS.has(channel)) {
      console.warn(`[Preload] Blocked on for disallowed channel: ${channel}`)
      return () => {}
    }
    const subscription = (_event: Electron.IpcRendererEvent, ...args: unknown[]) => callback(...args)
    trackListener(channel, callback, subscription as (...args: unknown[]) => void)
    ipcRenderer.on(channel, subscription)
    return () => {
      untrackListener(channel, callback, subscription as (...args: unknown[]) => void)
      ipcRenderer.removeListener(channel, subscription)
    }
  },
  off: (channel: string, callback?: (...args: unknown[]) => void) => {
    if (!ALLOWED_ON_CHANNELS.has(channel)) {
      console.warn(`[Preload] Blocked off for disallowed channel: ${channel}`)
      return
    }
    const channelMap = listenerMap.get(channel)
    if (callback) {
      const wrappers = channelMap?.get(callback)
      if (wrappers) {
        for (const wrapper of wrappers) {
          ipcRenderer.removeListener(channel, wrapper as (...args: unknown[]) => void)
        }
        channelMap!.delete(callback)
        if (channelMap!.size === 0) listenerMap.delete(channel)
      }
    } else {
      if (channelMap) {
        for (const wrappers of channelMap.values()) {
          for (const wrapper of wrappers) {
            ipcRenderer.removeListener(channel, wrapper as (...args: unknown[]) => void)
          }
        }
        listenerMap.delete(channel)
      }
      ipcRenderer.removeAllListeners(channel)
    }
  },
  send: (channel: string, ...args: unknown[]) => {
    if (!ALLOWED_SEND_CHANNELS.has(channel)) {
      console.warn(`[Preload] Blocked send on disallowed channel: ${channel}`)
      return
    }
    ipcRenderer.send(channel, ...args)
  },
  sendSync: (channel: string, ..._args: unknown[]) => {
    console.warn(`[Preload] sendSync is blocked for security: ${channel}`)
    return undefined
  },
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  // 窗口控制
  minimize: () => ipcRenderer.invoke('window:minimize'),
  maximize: () => ipcRenderer.invoke('window:maximize'),
  close: () => ipcRenderer.invoke('window:close'),
  createPadWindow: () => ipcRenderer.invoke('window:createPad'),
  createSequencerWindow: () => ipcRenderer.invoke('window:createSequencer'),
  setAlwaysOnTop: (flag: boolean) => ipcRenderer.invoke('window:setAlwaysOnTop', { flag }),
  setZoomFactor: (factor: number) => ipcRenderer.invoke('window:setZoomFactor', factor),
  onMaximizeChange: (callback: (isMaximized: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, value: boolean) => callback(value)
    ipcRenderer.on('window:maximizeChange', listener)
    return () => { ipcRenderer.removeListener('window:maximizeChange', listener) }
  },
  removeMaximizeListener: () => ipcRenderer.removeAllListeners('window:maximizeChange'),
})
