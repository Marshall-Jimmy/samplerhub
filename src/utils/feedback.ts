/**
 * 反馈档位约定（纯内部，不新增依赖、不改 sonner 配置）
 *
 * 同类结果在不同分支使用不同档位会导致文案与体感漂移，统一为三档：
 * 1. inline —— 常规成功、选中态变化：只更新界面状态，不弹任何提示（用 feedback.inline.mark() 显式标注）
 * 2. toast  —— 需要感知但不阻断：进度、可重试失败、单步操作结果
 * 3. dialog —— 不可恢复错误、需确认的破坏性操作：复用 Modal.confirm 与 sh-modal-* 动效协议
 *
 * 既有 handleIpcError 仍是「日志 + toast.error」的唯一入口，由 feedback.toast.ipcError 转调。
 */
import { Modal, type ModalFuncProps } from 'antd';
import { toast } from 'sonner';
import { handleIpcError } from './ipcError';

export type FeedbackLevel = 'inline' | 'toast' | 'dialog';

export const feedback = {
  inline: {
    mark(): void { /* 静默路径的显式标记，不产生副作用 */ },
  },
  toast: {
    success: toast.success,
    info: toast.info,
    warning: toast.warning,
    error: toast.error,
    message: (...args: Parameters<typeof toast.message>) => {
      const api = toast as unknown as {
        message?: typeof toast.message;
        info: typeof toast.info;
      };
      if (typeof api.message === 'function') return api.message(...args);
      const callable: unknown = toast;
      if (typeof callable === 'function') {
        return (callable as typeof toast.message)(...args);
      }
      return api.info(...args);
    },
    loading: (...args: Parameters<typeof toast.loading>) => {
      const api = toast as unknown as {
        loading?: typeof toast.loading;
        info: typeof toast.info;
      };
      if (typeof api.loading === 'function') return api.loading(...args);
      return api.info(...args);
    },
    dismiss: (...args: Parameters<typeof toast.dismiss>) => {
      const api = toast as unknown as { dismiss?: typeof toast.dismiss };
      return typeof api.dismiss === 'function' ? api.dismiss(...args) : undefined;
    },
    ipcError: handleIpcError,
  },
  dialog: {
    confirm(props: ModalFuncProps) {
      return Modal.confirm({
        ...props,
        className: `sh-modal-confirm ${props.className || ''}`.trim(),
      });
    },
  },
} as const;

export default feedback;
