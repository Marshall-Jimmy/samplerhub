import { uiClassTokens } from '../../utils/uiClassTokens';
import React, { useEffect, useState } from 'react';
import { LineIcon } from '../common/LineIcon';
import { useStacksEngineState } from '../../hooks/useStacksEngine';
import { useStacksStore } from '../../services/stacks/stacksStore';
import { stacksEngine } from '../../services/stacks/stacksEngine';
import s from '../../styles/components/stacks-floating-bar.module.css';

const u = (...cls: Array<string | false | undefined>) => uiClassTokens([s], cls.filter(Boolean).join(' '));

interface Props {
  visible: boolean;
  onOpen: () => void;
}

/** 当 Stacks 有层且用户离开 Stacks 页面时，提供随时控制/返回的浮动胶囊 */
const StacksFloatingBar: React.FC<Props> = ({ visible, onOpen }) => {
  const engine = useStacksEngineState();
  const layerCount = useStacksStore(st => st.activeProject.layers.length);
  const bpm = useStacksStore(st => st.activeProject.bpm);
  const [dismissed, setDismissed] = useState(false);

  // 用户主动关掉后，本次离开期间不再出现；回到 Stacks 页再离开时重新允许显示
  useEffect(() => {
    if (!visible) setDismissed(false);
  }, [visible]);

  if (!visible || dismissed || layerCount === 0) return null;

  return (
    <div className={s.bar} data-testid="stacks-floating-bar" data-ui={u(s.bar)}>
      <span className={`${s.pulseDot} ${engine.playing ? s.pulseDotOn : ''}`} data-ui={u(s.pulseDot, engine.playing && s.pulseDotOn)} />
      <div className={s.titleGroup} data-ui={u(s.titleGroup)}>
        <span className={s.title} data-ui={u(s.title)}>
          {engine.playing ? 'Stacks 播放中' : 'Stacks 已就绪'} · {layerCount}/8 层
        </span>
        <span className={s.sub} data-ui={u(s.sub)}>
          {engine.syncedPreview ? `同步试听：${engine.syncedPreview.name.slice(0, 22)}` : `${Math.round(bpm)} BPM · 点在线采样的 ▶ 随 Stack 同步试听`}
        </span>
      </div>

      <button
        type="button"
        className={s.btn}
        onClick={() => stacksEngine.toggle()}
        aria-label={engine.playing ? '暂停 Stack' : '播放 Stack'}
        title={engine.playing ? '暂停' : '播放'}
        data-ui={u(s.btn)}
      >
        <LineIcon name={engine.playing ? 'pause' : 'play'} size={13} />
      </button>
      <button type="button" className={s.btn} onClick={() => stacksEngine.stop()} title="停止" aria-label="停止 Stacks" data-ui={u(s.btn)}>
        停
      </button>
      {engine.syncedPreview && (
        <button type="button" className={s.btn} onClick={() => stacksEngine.stopSyncedPreview()} title="停止同步试听" data-ui={u(s.btn)}>
          停试听
        </button>
      )}
      <button type="button" className={`${s.btn} ${s.btnPrimary}`} onClick={onOpen} data-ui={u(s.btn, s.btnPrimary)}>
        打开 Stacks
      </button>
      <button
        type="button"
        className={s.closeBtn}
        onClick={() => setDismissed(true)}
        aria-label="关闭 Stacks 悬浮条"
        title="关闭悬浮条（回到 Stacks 页再离开时会重新出现）"
        data-ui={u(s.closeBtn)}
      >
        <LineIcon name="xmark" size={12} />
      </button>
    </div>
  );
};

export default StacksFloatingBar;
