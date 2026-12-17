/** 一次回复的流式生命周期（用于健康统计与调参） */
export interface Timeline {
  startedAt: number;
  signalGoneAt: number | null;
  lastTextChangeAt: number;
  completedAt: number | null;
  /** 命中的“正在生成”选择器 */
  signalSelector: string | null;
  textChanges: number;
  bufferWrites: number;
  reentries: number;
  finalTextLen: number;
  actionBarAtComplete: boolean | null;
  /** 判定时是否找到了最后一条助手回复元素 */
  assistantFound: boolean;
  /** 判定完成后 5s 内文本仍变化 => 误判 */
  falseComplete: boolean;
}

export interface DetectorConfig {
  streamingSelectors: string[];
  actionBarSelectors: string[];
  /** 最后一条助手回复的元素 */
  lastAssistant: () => Element | null;
  stableMs?: number;
  bufferIntervalMs?: number;
  onBufferWrite?: (text: string) => void;
  onComplete: (tl: Timeline) => void;
  onFalseComplete?: (tl: Timeline) => void;
}

/**
 * S3 完成信号检测：
 * STREAMING：任一“正在生成”信号存在；期间按 bufferIntervalMs 节流写缓冲
 * SETTLING：信号消失后，文本需连续 stableMs 无变化才判定 COMPLETED
 * 判定后继续观察 5s，若文本仍变化记为误判（falseComplete）
 */
export class CompletionDetector {
  private state: 'idle' | 'streaming' | 'settling' = 'idle';
  private tl: Timeline | null = null;
  private lastText = '';
  private lastBufferAt = 0;
  private observer: MutationObserver | null = null;
  private timer: number | null = null;
  private scheduled = false;

  constructor(private cfg: DetectorConfig) {}

  start() {
    this.observer = new MutationObserver(() => this.schedule());
    this.observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['data-is-streaming', 'aria-label', 'data-testid'] });
    this.timer = window.setInterval(() => this.check(), 200);
    this.check();
  }

  stop() {
    this.observer?.disconnect();
    if (this.timer) clearInterval(this.timer);
  }

  private schedule() {
    if (this.scheduled) return;
    this.scheduled = true;
    setTimeout(() => {
      this.scheduled = false;
      this.check();
    }, 100);
  }

  private streamingSignal(): string | null {
    return this.cfg.streamingSelectors.find((s) => document.querySelector(s)) ?? null;
  }

  private check() {
    const now = Date.now();
    const signal = this.streamingSignal();
    const text = this.cfg.lastAssistant()?.textContent ?? '';
    const stableMs = this.cfg.stableMs ?? 800;

    if (this.state === 'idle') {
      if (!signal) {
        this.lastText = text;
        return;
      }
      this.state = 'streaming';
      this.tl = { startedAt: now, signalGoneAt: null, lastTextChangeAt: now, completedAt: null, signalSelector: signal, textChanges: 0, bufferWrites: 0, reentries: 0, finalTextLen: 0, actionBarAtComplete: null, assistantFound: false, falseComplete: false };
    }
    const tl = this.tl!;
    if (text !== this.lastText) {
      this.lastText = text;
      tl.lastTextChangeAt = now;
      tl.textChanges++;
    }
    if (this.state === 'streaming') {
      if (now - this.lastBufferAt >= (this.cfg.bufferIntervalMs ?? 400)) {
        this.lastBufferAt = now;
        tl.bufferWrites++;
        this.cfg.onBufferWrite?.(text);
      }
      if (!signal) {
        this.state = 'settling';
        tl.signalGoneAt = now;
      }
      return;
    }
    // settling
    if (signal) {
      this.state = 'streaming';
      tl.reentries++;
      tl.signalGoneAt = null;
      return;
    }
    if (now - tl.lastTextChangeAt >= stableMs && now - (tl.signalGoneAt ?? now) >= stableMs) {
      tl.completedAt = now;
      tl.finalTextLen = text.length;
      tl.assistantFound = !!this.cfg.lastAssistant();
      tl.actionBarAtComplete = this.cfg.actionBarSelectors.some((s) => document.querySelector(s));
      this.state = 'idle';
      this.tl = null;
      this.cfg.onComplete(tl);
      this.watchAfterComplete(tl, text);
    }
  }

  private watchAfterComplete(tl: Timeline, finalText: string) {
    setTimeout(() => {
      const now = this.cfg.lastAssistant()?.textContent ?? '';
      // 新一轮已开始则不算误判
      if (this.state === 'idle' && now !== finalText) {
        tl.falseComplete = true;
        this.cfg.onFalseComplete?.(tl);
      }
    }, 5000);
  }
}
