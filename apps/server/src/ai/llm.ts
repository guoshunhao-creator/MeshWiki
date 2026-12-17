/**
 * 大模型接口（MeshChat 用）：统一为“流式生成文本”。
 * - openai：OpenAI 兼容的 /chat/completions（DeepSeek、通义千问、豆包、Kimi、OpenAI、本机 Ollama 等都支持）；
 * - mock：模拟实现（开发与测试用；未配置大模型时使用，回复会注明“模拟”）。
 */
export interface LlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  /** 文字，或文字与图片（看图：OpenAI 兼容的 image_url，data URI） */
  content: string | LlmPart[];
  /** assistant 消息里模型发起的工具调用 */
  tool_calls?: LlmToolCall[];
  /** tool 消息对应的调用 ID */
  tool_call_id?: string;
}

export type LlmPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };
/** 消息里的文字部分 */
export const textOf = (c: LlmMessage['content']) => (typeof c === 'string' ? c : c.map((p) => (p.type === 'text' ? p.text : '')).join('\n'));

/** 工具调用（OpenAI 兼容格式） */
export interface LlmToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

/** 提供给模型的工具定义（OpenAI 兼容格式） */
export interface LlmTool {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface LlmOptions {
  temperature?: number;
  maxTokens?: number;
  /** 要求输出 JSON 对象（纪要等结构化输出） */
  json?: boolean;
  signal?: AbortSignal;
  /** 可用的工具与选择方式（auto 由模型决定；none 不再调用，用于工具结果之后的最终回答） */
  tools?: LlmTool[];
  toolChoice?: 'auto' | 'none' | { type: 'function'; function: { name: string } };
}

export interface LlmResult {
  text: string;
  model: string;
  tokens_in?: number;
  tokens_out?: number;
}

export interface LlmProvider {
  readonly name: string;
  readonly model: string;
  /** 能否看图（消息里带 image_url）；不能看图时由识图模型先把图片转成文字描述 */
  readonly vision?: boolean;
  /** 流式生成；onText 收到“到目前为止的全文” */
  generate(messages: LlmMessage[], opts: LlmOptions, onText?: (soFar: string) => void): Promise<LlmResult>;
  /** 非流式生成，可返回工具调用（联网搜索用）；不支持工具的实现可以不提供 */
  complete?(messages: LlmMessage[], opts: LlmOptions): Promise<LlmResult & { calls: LlmToolCall[] }>;
}

export class LlmError extends Error {}

/**
 * 依次尝试的模型（套餐组合里的缺省 + 备用）：前一个出错或被限流时换下一个。
 * 流式生成已经输出了文字的不再换（避免半段回答接上另一个模型的话）；取消时不换。返回结果里的 model 为实际使用的模型。
 */
export function chainLlm(list: LlmProvider[]): LlmProvider {
  const [first] = list;
  if (!first) throw new Error('chainLlm：没有模型');
  if (list.length === 1) return first;
  const warn = (l: LlmProvider, e: unknown) => console.warn(`[llm] ${l.model} 失败，换下一个：${e instanceof Error ? e.message.slice(0, 200) : e}`);
  const withComplete = list.filter((l) => l.complete);
  return {
    name: first.name,
    model: first.model,
    vision: first.vision,
    async generate(messages, opts, onText) {
      let sent = false;
      let last: unknown;
      for (const l of list) {
        try {
          return await l.generate(messages, opts, onText && ((s) => ((sent = true), onText(s))));
        } catch (e) {
          last = e;
          if (sent || opts.signal?.aborted) break;
          warn(l, e);
        }
      }
      throw last;
    },
    ...(withComplete.length
      ? {
          async complete(messages: LlmMessage[], opts: LlmOptions) {
            let last: unknown;
            for (const l of withComplete) {
              try {
                return await l.complete!(messages, opts);
              } catch (e) {
                last = e;
                if (opts.signal?.aborted) break;
                warn(l, e);
              }
            }
            throw last;
          },
        }
      : {}),
  };
}

/** OpenAI 兼容接口 */
/**
 * 按模型名猜测能否看图（配置里的 vision 优先）：Gemini、GPT-4o / 4.1 / 5、Claude、Qwen-VL / Omni / Max / Plus、Llama 4、Kimi / GLM 的视觉版等；
 * 纯文字模型（DeepSeek、gpt-oss 等）为否。
 */
export function guessVision(model: string, baseUrl = ''): boolean {
  const m = model.toLowerCase();
  if (/deepseek-(chat|reasoner|v\d)|gpt-oss|whisper|embed|tts/.test(m) && !/vl|vision/.test(m)) return false;
  return /generativelanguage|googleapis/.test(baseUrl) || /gemini|gemma-3|gpt-4o|gpt-4\.1|gpt-5|o3|o4|claude|vl\b|-vl|vision|omni|qwen\d?(\.\d+)?-(max|plus|flash)|qwen3\.[5-9]-\d+b|qvq|llama-4|pixtral|glm-4\.?\d*v|kimi.*vision|doubao.*vision|deepseek-flash/.test(m);
}

export function openAiLlm(cfg: { baseUrl: string; apiKey: string; model: string; temperature?: number; maxTokens?: number; timeoutMs?: number; extraBody?: Record<string, unknown>; vision?: boolean }): LlmProvider {
  const url = `${cfg.baseUrl.replace(/\/$/, '')}/chat/completions`;
  return {
    name: 'openai',
    model: cfg.model,
    vision: cfg.vision ?? guessVision(cfg.model, cfg.baseUrl),
    async generate(messages, opts, onText) {
      const signal = AbortSignal.any([AbortSignal.timeout(cfg.timeoutMs ?? 90_000), ...(opts.signal ? [opts.signal] : [])]);
      let res: Response;
      try {
        res = await fetch(url, {
          method: 'POST',
          signal,
          headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey}` },
          body: JSON.stringify({
            model: cfg.model,
            messages,
            stream: true,
            stream_options: { include_usage: true },
            temperature: opts.temperature ?? cfg.temperature ?? 0.4,
            max_tokens: opts.maxTokens ?? cfg.maxTokens ?? 800,
            ...(opts.json ? { response_format: { type: 'json_object' } } : {}),
            ...(opts.tools?.length ? { tools: opts.tools, tool_choice: opts.toolChoice ?? 'auto' } : {}),
            // 服务商特有参数，如 Gemini 的 reasoning_effort（控制“思考”的深度与速度）
            ...cfg.extraBody,
          }),
        });
      } catch (e) {
        throw new LlmError(e instanceof Error && e.name === 'TimeoutError' ? '大模型响应超时' : '无法连接大模型服务');
      }
      if (!res.ok || !res.body) {
        const detail = await res.text().catch(() => '');
        throw new LlmError(`大模型服务返回错误（${res.status}）${detail ? `：${detail.slice(0, 200)}` : ''}`);
      }
      let text = '';
      let usage: { prompt_tokens?: number; completion_tokens?: number } | undefined;
      let model = cfg.model;
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') continue;
          try {
            const j = JSON.parse(data) as { model?: string; usage?: typeof usage; choices?: { delta?: { content?: string } }[] };
            if (j.model) model = j.model;
            if (j.usage) usage = j.usage;
            const d = j.choices?.[0]?.delta?.content;
            if (d) {
              text += d;
              onText?.(text);
            }
          } catch {
            /* 忽略无法解析的行 */
          }
        }
      }
      return { text: text.trim(), model, tokens_in: usage?.prompt_tokens, tokens_out: usage?.completion_tokens };
    },
    async complete(messages, opts) {
      const signal = AbortSignal.any([AbortSignal.timeout(cfg.timeoutMs ?? 90_000), ...(opts.signal ? [opts.signal] : [])]);
      let res: Response;
      try {
        res = await fetch(url, {
          method: 'POST',
          signal,
          headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey}` },
          body: JSON.stringify({
            model: cfg.model,
            messages,
            temperature: opts.temperature ?? cfg.temperature ?? 0.4,
            max_tokens: opts.maxTokens ?? cfg.maxTokens ?? 800,
            ...(opts.tools?.length ? { tools: opts.tools, tool_choice: opts.toolChoice ?? 'auto' } : {}),
            ...cfg.extraBody,
          }),
        });
      } catch (e) {
        throw new LlmError(e instanceof Error && e.name === 'TimeoutError' ? '大模型响应超时' : '无法连接大模型服务');
      }
      if (!res.ok) {
        const detail = await res.text().catch(() => '');
        throw new LlmError(`大模型服务返回错误（${res.status}）${detail ? `：${detail.slice(0, 200)}` : ''}`);
      }
      const j = (await res.json().catch(() => ({}))) as {
        model?: string;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
        choices?: { message?: { content?: string | null; tool_calls?: LlmToolCall[] } }[];
      };
      const m = j.choices?.[0]?.message;
      return {
        text: (m?.content ?? '').trim(),
        calls: (m?.tool_calls ?? []).filter((c) => c?.function?.name),
        model: j.model ?? cfg.model,
        tokens_in: j.usage?.prompt_tokens,
        tokens_out: j.usage?.completion_tokens,
      };
    },
  };
}

/**
 * 模拟实现：根据最后一条用户消息生成固定格式的回复，分段流式输出。
 * json 模式下输出合法的纪要 JSON（从对话中摘几句）。
 */
export function mockLlm(opts: { delayMs?: number; fail?: boolean; vision?: boolean } = {}): LlmProvider {
  const delay = opts.delayMs ?? 30;
  const sleep = (ms: number) => (ms ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
  return {
    name: 'mock',
    model: 'mock',
    vision: opts.vision ?? true,
    async generate(messages, o, onText) {
      if (opts.fail) throw new LlmError('模拟的大模型错误');
      const last = textOf(messages.at(-1)?.content ?? '');
      let full: string;
      if (o.json && last.includes('presentation designer')) {
        // PPT 大纲
        const pages = Number(/Plan a (\d+)-slide/.exec(last)?.[1] ?? 4);
        full = JSON.stringify({
          title: '模拟演示',
          theme: { primary: '#1F4E79', accent: '#F2A900', style: 'clean' },
          slides: Array.from({ length: pages }, (_, i) => ({
            layout: i === 0 ? 'cover' : i === pages - 1 ? 'closing' : i === 1 ? 'chart' : 'bullets',
            title: `第 ${i + 1} 页`,
            points: ['要点一', '要点二'],
            ...(i === 1 ? { chart: { type: 'bar', labels: ['一月', '二月'], series: [{ name: '数量', values: [3, 5] }] } } : {}),
            visual: 'a simple illustration',
            notes: '讲解',
          })),
        });
      } else if (last.includes('你是 PPT 内容策划')) {
        // PPT 第 1 步：理解需求、生成提纲
        const who = /根据(\S{1,8}?)的(发言|观点)/.exec(last)?.[1];
        full = `范围：${who ? `只取${who}的发言` : `群聊最近的讨论（${(last.match(/^\[\d\d:\d\d\] /gm) ?? []).length} 条）`}\n标题：模拟演示\n提纲：第 1 页 · 要点\n数据：无\n结论：模拟结论`;
      } else if (o.json && /\bmindmap\b/.test(textOf(messages[0]?.content ?? ''))) {
        // 讨论要点：每行“[时间] 发言者：内容”，取前几句作共识、带发言者
        const said = last
          .split('\n')
          .filter((l) => /^\[\d\d:\d\d\] /.test(l))
          .map((l) => /^\[\d\d:\d\d\] (?:（会议听写）)?([^：:]{1,30})[：:](.*)$/.exec(l))
          .filter((x): x is RegExpExecArray => !!x)
          .map((x) => ({ who: x[1]!.trim(), text: x[2]!.trim().slice(0, 60) }));
        full = JSON.stringify({
          title: '讨论要点（模拟）',
          summary: `共 ${said.length} 条发言${last.includes('上一次整理的要点') ? '（在上一版基础上更新）' : ''}。尚未配置大模型，这是模拟生成的要点。`,
          consensus: said.slice(0, 2).map((x) => ({ point: x.text, who: [x.who] })),
          disagreements: said.length >= 4 ? [{ point: '模拟分歧', positions: said.slice(2, 4).map((x) => ({ who: x.who, view: x.text })) }] : [],
          todos: [{ task: '配置大模型', who: said.slice(0, 1).map((x) => x.who) }],
          mindmap: { label: '讨论要点', children: [{ label: '共识', children: said.slice(0, 2).map((x) => ({ label: x.text.slice(0, 12) })) }, { label: '待办' }] },
        });
      } else if (o.json && /\bbackground\b/.test(textOf(messages[0]?.content ?? ''))) {
        // 新人对齐群信息：前因后果 3 句、焦点、问题
        const me = /新成员：(.*)|Newcomer: (.*)/.exec(last);
        const n = (last.match(/^\[\d\d:\d\d\] /gm) ?? []).length;
        full = JSON.stringify({
          background: [`群里已有 ${n} 条发言。`, '尚未配置大模型。', '这是模拟生成的简报。'],
          focus: '模拟的讨论焦点',
          questions: [`${(me?.[1] ?? me?.[2] ?? '新成员').trim()}怎么看？`],
        });
      } else if (o.json) {
        const lines = last
          .split('\n')
          .filter((l) => /^\[\d\d:\d\d\] /.test(l))
          .map((l) => l.replace(/^\[\d\d:\d\d\] /, ''));
        full = JSON.stringify({
          title: '讨论纪要（模拟）',
          summary: `共 ${lines.length} 条发言。尚未配置大模型，这是模拟生成的纪要。`,
          conclusions: lines.slice(0, 2).map((l) => l.slice(0, 60)),
          disagreements: [],
          todos: [],
          open_questions: ['配置大模型后可生成真实纪要'],
        });
      } else {
        const ask = /请回复[^\n]*\n(?:\[[^\]]*\] )?([^\n]*)/.exec(last)?.[1] ?? last.slice(-80);
        full = `（模拟回复：尚未配置大模型）收到「${ask.slice(0, 40)}」。配置大模型后，我会结合群聊内容给出简短的结论、依据和一个需要大家确认的问题。`;
      }
      let soFar = '';
      for (const chunk of full.match(/[\s\S]{1,12}/g) ?? []) {
        if (o.signal?.aborted) break;
        soFar += chunk;
        onText?.(soFar);
        await sleep(delay);
      }
      return { text: full, model: 'mock', tokens_in: Math.ceil(messages.reduce((n, m) => n + textOf(m.content).length, 0) / 2), tokens_out: Math.ceil(full.length / 2) };
    },
    /** 提供了工具、且问题像是需要实时信息（含“最新”“今天”“新闻”“联网”）时发起一次 web_search 调用 */
    async complete(messages, o) {
      const last = textOf([...messages].reverse().find((m) => m.role === 'user')?.content ?? '');
      const ask = /请回复[^\n]*\n(?:\[[^\]]*\] )?([^\n]*)/.exec(last)?.[1] ?? last.slice(-80);
      const has = (name: string) => o.tools?.some((t) => t.function.name === name);
      const call = (name: string, args: Record<string, unknown>) => ({ text: '', calls: [{ id: 'call_1', type: 'function' as const, function: { name, arguments: JSON.stringify(args) } }], model: 'mock' });
      if (o.tools?.length && o.toolChoice !== 'none' && !messages.some((m) => m.role === 'tool')) {
        // 测试与冒烟用：消息里写“[调用 工具名 {参数 JSON}]”时按原样调用
        const direct = /\[调用 (\w+) (\{.*\})\]/.exec(ask);
        if (direct && has(direct[1]!)) return call(direct[1]!, JSON.parse(direct[2]!) as Record<string, unknown>);
        if (/最新|今天|新闻|联网/.test(ask) && has('web_search')) return call('web_search', { query: ask.slice(0, 60) });
        // 多模态（模拟）：画 / 视频 / 音乐 / PPT；“改图 #ID” 改图
        const ref = /#([A-Za-z0-9_-]{6,40})/.exec(ask)?.[1];
        if (/PPT|幻灯片/i.test(ask) && has('make_ppt')) return call('make_ppt', { topic: ask.slice(0, 30), brief: ask, pages: /一页/.test(ask) ? 1 : Number(/(\d+)\s*页/.exec(ask)?.[1] ?? 4) });
        if (/视频/.test(ask) && has('generate_video')) return call('generate_video', { prompt: ask, seconds: 4 });
        if (/音乐|歌/.test(ask) && has('generate_music')) return call('generate_music', { prompt: ask, kind: /片段/.test(ask) ? 'clip' : 'song' });
        if (/画|图片|海报|改图/.test(ask) && has('generate_image')) return call('generate_image', { prompt: ask, count: /两张/.test(ask) ? 2 : 1, ...(ref ? { image_ids: [ref] } : {}) });
      }
      return { ...(await this.generate(messages, o)), calls: [] };
    },
  };
}
