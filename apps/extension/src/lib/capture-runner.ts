import { CompletionDetector, extractVisibleTurns, findTurns, toCapturedConversation, visibleTurnsToCaptured, type SiteAdapter } from '@meshwiki/capture';
import type { UpsertResult } from '@meshwiki/schema';
import { call, serve, type TabCommandSpec } from './bus';
import { captureBlockedReason, getSettings, onSettingsChanged, type CaptureTrigger } from './settings';

interface ScriptContext {
  onInvalidated(cb: () => void): unknown;
}

type Trigger = CaptureTrigger | 'open';
interface CaptureOutcome {
  ok: boolean;
  message: string;
  result?: UpsertResult;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 扩展重载后，旧内容脚本的 runtime 失效（访问会抛错） */
function extensionAlive(): boolean {
  try {
    return !!browser.runtime?.id;
  } catch {
    return false;
  }
}
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const isInvalidated = (e: unknown) => /Extension context invalidated|context invalidated/i.test(errMsg(e));

/** 同一对话因“打开页面”触发的补同步，最短间隔 */
const OPEN_SYNC_INTERVAL = 60_000;

/**
 * 内容脚本主流程（M0 定稿架构）：
 * - 层 B 完成信号 → 层 A 接口拉取整棵会话树 → 归一化为问答单元 → 后台入库
 * - 接口失败 → 层 C 读取页面可见内容兜底（只补缺不覆盖），并上报健康状况
 * - 打开对话页 / 页面内切换对话时补同步一次：恢复扩展失效期间、或在其他设备上产生的新内容
 */
export function runCapture(ad: SiteAdapter, ctx?: ScriptContext) {
  // 扩展重载后同一隔离环境里可能残留旧实例：先停掉旧实例
  const w = window as unknown as { __meshwikiStop?: () => void };
  try {
    w.__meshwikiStop?.();
  } catch {
    /* 旧实例上下文已失效 */
  }

  const log = (level: 'info' | 'warn' | 'error', message: string) =>
    call('capture.log', { at: Date.now(), platform: ad.platform, level, message, url: location.href }).catch(() => {});
  const reportHealth = (ok: boolean, error?: string) => call('capture.health', { platform: ad.platform, ok, error }).catch(() => {});

  let running = false;
  let stopped = false;
  /** 采集入口：扩展失效（刷新 / 更新后残留的旧脚本）时静默停止，不抛出异常 */
  async function capture(trigger: Trigger): Promise<CaptureOutcome> {
    if (!extensionAlive()) {
      stop();
      return { ok: false, message: '扩展已更新，旧脚本已停止' };
    }
    try {
      return await captureInner(trigger);
    } catch (e) {
      if (isInvalidated(e) || !extensionAlive()) {
        stop();
        return { ok: false, message: '扩展已更新，旧脚本已停止' };
      }
      return { ok: false, message: `采集失败：${errMsg(e)}` };
    }
  }

  async function captureInner(trigger: Trigger): Promise<CaptureOutcome> {
    const url = new URL(location.href);
    if (ad.isTemporary(url)) return { ok: false, message: '临时对话，按隐私规则不采集' };
    const id = ad.conversationId(url);
    if (!id) return { ok: false, message: '当前页面没有会话 ID（新对话尚未生成？）' };
    const policyTrigger: CaptureTrigger = trigger === 'manual' ? 'manual' : 'auto';
    const settings = await getSettings();
    const blocked = captureBlockedReason(settings, ad.platform, id, policyTrigger, location.href);
    if (blocked) return { ok: false, message: blocked };
    if (running) return { ok: false, message: '正在采集中' };
    running = true;
    const label = trigger === 'manual' ? '手动' : trigger === 'open' ? '打开页面补同步' : '自动';
    try {
      // 层 A：接口
      let apiError: string;
      try {
        if (settings.simulateApiFailure) throw new Error('模拟接口故障（开发者选项）');
        const { conversation, raw, complete = true } = await ad.fetchConversation(id);
        if ((raw as { is_temporary_chat?: boolean } | null)?.is_temporary_chat) return { ok: false, message: '临时对话，按隐私规则不采集' };
        const captured = toCapturedConversation(conversation, { url: location.href, method: 'api', complete });
        const r = await call('capture.submit', { conversation: captured, raw, trigger: policyTrigger });
        void reportHealth(true);
        if (conversation.warnings.length) void log('warn', `解析告警：${conversation.warnings.slice(0, 5).join('；')}`);
        return { ok: true, result: r, message: `${label}采集「${captured.title || id}」：新增 ${r.inserted}，更新 ${r.updated}，未变 ${r.unchanged}，平台已替换 ${r.replaced}${complete ? '' : '（前面更早的内容未取全）'}` };
      } catch (e) {
        apiError = errMsg(e);
        // 隐私设置拦截不算接口故障
        if (/不采集|已关闭|黑名单/.test(apiError)) return { ok: false, message: apiError };
        void reportHealth(false, apiError);
      }

      // 层 C：页面可见内容兜底
      const { conversation, skipped } = visibleTurnsToCaptured(extractVisibleTurns(ad, document), {
        platform: ad.platform,
        externalId: id,
        title: document.title,
        url: location.href,
      });
      if (!conversation.units.length) {
        const message = `接口采集失败，页面兜底也未取到内容：${apiError}`;
        void log('error', message);
        return { ok: false, message };
      }
      const r = await call('capture.submit', { conversation, trigger: policyTrigger });
      const message = `接口采集失败，已用页面内容兜底（新增 ${r.inserted}${skipped ? `，跳过 ${skipped} 条无 ID 轮次` : ''}）：${apiError}`;
      void log('warn', message);
      return { ok: true, result: r, message };
    } catch (e) {
      const message = `采集失败：${errMsg(e)}`;
      void log('error', message);
      return { ok: false, message };
    } finally {
      running = false;
    }
  }

  // ---- 层 B：回复完成后自动采集 ----
  const detector = new CompletionDetector({
    ...ad.completion,
    lastAssistant: () =>
      findTurns(document, ad.dom.turnSelectors)
        .els.filter((el) => ad.dom.role(el) === 'assistant')
        .at(-1) ?? null,
    onComplete: async () => {
      if (!extensionAlive()) return stop();
      await sleep(1000); // 给平台留时间把消息写入后端
      const r = await capture('auto');
      if (r.ok && extensionAlive()) void log('info', r.message);
    },
    onFalseComplete: () => void log('warn', '完成信号误判：判定完成后回复仍在变化'),
  });
  detector.start();

  // ---- 打开对话页 / 页面内切换对话时补同步 ----
  const lastOpenSync = new Map<string, number>();
  async function syncOnOpen(force = false) {
    const id = ad.conversationId(new URL(location.href));
    if (!id) return;
    if (!force && Date.now() - (lastOpenSync.get(id) ?? 0) < OPEN_SYNC_INTERVAL) return;
    lastOpenSync.set(id, Date.now());
    await sleep(force ? 300 : 2000); // 打开页面时等初始加载完成
    if (ad.conversationId(new URL(location.href)) !== id) return; // 期间又切走了
    let r = await capture('open');
    // 页面加载时完成信号检测可能恰好也在采集：稍后重试一次
    if (!r.ok && r.message === '正在采集中') {
      await sleep(3000);
      r = await capture('open');
    }
    if (!extensionAlive()) return;
    const changed = r.result ? r.result.inserted + r.result.updated + r.result.replaced : 0;
    void log(r.ok ? 'info' : 'warn', r.ok && !changed ? `打开页面补同步：无新内容` : r.ok ? r.message : `打开页面补同步未执行：${r.message}`);
  }
  let lastUrl = location.href;
  const urlTimer = window.setInterval(() => {
    // 扩展重载/更新后，残留的旧脚本在下一次检查时自行停止，避免访问已失效的扩展接口而报错
    if (!extensionAlive()) return stop();
    if (location.href === lastUrl) return;
    lastUrl = location.href;
    void syncOnOpen();
  }, 1000);
  void syncOnOpen();

  // 重新开启“自动采集”或“采集此对话”时，立即同步当前页（无需刷新）
  let wasAllowed = true;
  const unwatchSettings = onSettingsChanged((s) => {
    const id = ad.conversationId(new URL(location.href));
    if (!id) return;
    const nowAllowed = !captureBlockedReason(s, ad.platform, id, 'auto', location.href);
    if (nowAllowed && !wasAllowed) void syncOnOpen(true);
    wasAllowed = nowAllowed;
  });
  void getSettings()
    .then((s) => {
      const id = ad.conversationId(new URL(location.href));
      wasAllowed = !id || !captureBlockedReason(s, ad.platform, id, 'auto', location.href);
    })
    .catch(() => {});

  // ---- 侧边栏命令 ----
  const unserve = serve<TabCommandSpec>({ 'capture.now': () => capture('manual') });

  function stop() {
    if (stopped) return;
    stopped = true;
    detector.stop();
    clearInterval(urlTimer);
    for (const off of [unwatchSettings, unserve]) {
      try {
        off();
      } catch {
        /* 上下文已失效 */
      }
    }
  }
  w.__meshwikiStop = stop;
  ctx?.onInvalidated(stop);

  // 兜底：若仍有“扩展已失效”的异步错误漏网，静默停止，不在扩展错误页留下报错
  // （内容脚本运行在独立环境，这里只会收到本扩展脚本自己的异步错误）
  window.addEventListener('unhandledrejection', (e) => {
    if (isInvalidated(e.reason)) {
      e.preventDefault();
      stop();
    }
  });
}
