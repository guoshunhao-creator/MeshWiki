import { useEffect, useState } from 'react';
import { BRIDGE_EXT, BRIDGE_PAGE, type BridgeReply, type BridgeRequest } from '@meshwiki/share';

/** 对联合类型逐个去掉 source 字段 */
type WithoutSource<T> = T extends unknown ? Omit<T, 'source'> : never;

/** 与扩展桥接脚本通信（window.postMessage，同源） */
export function postToExtension(m: WithoutSource<BridgeRequest>) {
  window.postMessage({ ...m, source: BRIDGE_PAGE }, location.origin);
}

export function onExtensionMessage(fn: (m: BridgeReply) => void): () => void {
  const h = (e: MessageEvent) => {
    if (e.source !== window || e.origin !== location.origin) return;
    const m = e.data as BridgeReply | undefined;
    if (m?.source === BRIDGE_EXT) fn(m);
  };
  window.addEventListener('message', h);
  return () => window.removeEventListener('message', h);
}

/** 扩展是否已安装（桥接脚本应答），以及当前分享是否为本人发布；扩展在页面打开后才安装时也能检测到 */
export function useExtension(): { ready: boolean; own: boolean } {
  const [state, setState] = useState({ ready: false, own: false });
  useEffect(() => {
    const off = onExtensionMessage((m) => {
      if (m.type === 'ready') setState({ ready: true, own: m.own });
    });
    postToExtension({ type: 'ping' });
    return off;
  }, []);
  return state;
}

/** 转化事件：每个浏览器会话每种只计一次 */
export function recordEvent(id: string, kind: 'followup' | 'save') {
  const key = `mw-ev-${kind}-${id}`;
  try {
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, '1');
  } catch {
    /* 照常计数 */
  }
  void fetch(`/v1/shares/${id}/event`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind }) }).catch(() => {});
}

/** “安装后自动保存”标记（同一标签页内跨页面保留） */
export const pendingSave = {
  key: (id: string) => `mw-pending-save-${id}`,
  set(id: string) {
    try {
      sessionStorage.setItem(this.key(id), '1');
    } catch {
      /* 忽略 */
    }
  },
  take(id: string): boolean {
    try {
      const v = sessionStorage.getItem(this.key(id));
      sessionStorage.removeItem(this.key(id));
      return !!v;
    } catch {
      return false;
    }
  },
};
