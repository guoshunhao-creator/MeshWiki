/**
 * 有效停留心跳（统计“日均有效停留时长”）：页面可见、且 5 分钟内有操作（键盘、点击、滚动、触摸）时，
 * 每 60 秒向服务器报一次（同源 Cookie 登录；未登录时服务器忽略）。只报“在用”，不报任何内容。
 */
const IDLE_MS = 5 * 60_000;
const PING_MS = 60_000;

export function startActivityPing(client: 'chat' | 'web'): () => void {
  if (typeof window === 'undefined') return () => {};
  let last = Date.now();
  const mark = () => (last = Date.now());
  const events = ['keydown', 'pointerdown', 'wheel', 'touchstart', 'scroll'] as const;
  for (const e of events) window.addEventListener(e, mark, { passive: true, capture: true });
  const id = window.setInterval(() => {
    if (document.visibilityState !== 'visible' || Date.now() - last > IDLE_MS) return;
    void fetch('/v1/activity/ping', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-mw-csrf': '1' },
      body: JSON.stringify({ client }),
    }).catch(() => {});
  }, PING_MS);
  return () => {
    window.clearInterval(id);
    for (const e of events) window.removeEventListener(e, mark, { capture: true });
  };
}
