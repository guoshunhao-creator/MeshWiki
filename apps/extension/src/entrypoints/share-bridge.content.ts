import { BRIDGE_EXT, BRIDGE_PAGE, type BridgeReply, type BridgeRequest } from '@meshwiki/share';
import { call } from '../lib/bus';
import { getSettings } from '../lib/settings';

/**
 * 分享页桥接脚本：让分享页知道扩展已安装，并转发“保存到我的知识库”请求给后台。
 * - 只在设置中的分享服务器页面上生效（match pattern 不能写死端口，所以再按设置核对来源）；
 * - 页面只能传分享 ID（和访问密码），内容由后台从服务器重新读取，页面无法写入任意内容。
 * 上架后正式域名需要加入 matches。
 */
const STOP_EVENT = 'meshwiki-bridge-stop';

export default defineContentScript({
  matches: ['http://localhost/s/*', 'http://127.0.0.1/s/*'],
  runAt: 'document_idle',
  async main(ctx) {
    // 扩展更新后补注入时，先停掉页面中的旧实例
    window.dispatchEvent(new Event(STOP_EVENT));
    const server = (await getSettings()).shareServer;
    let origin: string;
    try {
      origin = new URL(server).origin;
    } catch {
      return;
    }
    if (origin !== location.origin || ctx.isInvalid) return;

    const reply = (m: BridgeReply) => window.postMessage(m, location.origin);
    // 当前页面的分享 ID；本人的分享页上“保存”按钮置灰
    const pageId = /^\/s\/([0-9A-Za-z]{6,20})$/.exec(location.pathname)?.[1];
    const owner = pageId ? call('share.owner', { id: pageId }).catch(() => ({ own: false, sourceId: null })) : Promise.resolve({ own: false, sourceId: null });
    const ready = () =>
      void owner.then((o) => {
        if (!ctx.isInvalid) reply({ source: BRIDGE_EXT, type: 'ready', version: browser.runtime.getManifest().version, own: o.own });
      });

    const onMessage = (e: MessageEvent) => {
      if (e.source !== window || e.origin !== location.origin) return;
      const m = e.data as BridgeRequest | undefined;
      if (!m || m.source !== BRIDGE_PAGE) return;
      if (m.type === 'ping') ready();
      else if (m.type === 'save') {
        call('share.import', { id: m.id, password: m.password }).then(
          (r) => reply({ source: BRIDGE_EXT, type: 'saved', id: m.id, sourceId: r.source_id, created: r.created }),
          (err: unknown) => reply({ source: BRIDGE_EXT, type: 'error', id: m.id, error: err instanceof Error ? err.message : String(err) }),
        );
      } else if (m.type === 'open') void call('knowledge.open', { sourceId: m.sourceId }).catch(() => {});
    };
    const stop = () => {
      window.removeEventListener('message', onMessage);
      window.removeEventListener(STOP_EVENT, stop);
    };
    window.addEventListener('message', onMessage);
    window.addEventListener(STOP_EVENT, stop);
    ctx.onInvalidated(stop);
    ready();
  },
});
