import { useEffect, useState } from 'react';
import { stacksEngine, type StacksEngineSnapshot } from '../services/stacks/stacksEngine';

/** 订阅 Stacks 引擎快照（播放状态、BPM、拍点位置、分层电平、同步试听状态） */
export function useStacksEngineState(): StacksEngineSnapshot {
  const [snap, setSnap] = useState<StacksEngineSnapshot>(() => stacksEngine.getSnapshot());
  useEffect(() => {
    stacksEngine.start();
    const update = () => setSnap(stacksEngine.getSnapshot());
    update();
    return stacksEngine.subscribe(update);
  }, []);
  return snap;
}
