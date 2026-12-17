import { describe, expect, it } from 'vitest';
import { meetingDue, meetingUnitSec } from '@meshwiki/schema';
import { dashscopeAsr, dashscopeFlashAsr, flashMessages, flashUrl, funContext, isFlashModel, parseFlash, qwenVocabulary, type WsLike } from '../src/ai/dashscope';
import { createMeetingEngines } from '../src/ai';

/** 16kHz 单声道 16 位 WAV（静音），秒数 */
function wav(sec: number): Uint8Array<ArrayBuffer> {
  const n = Math.round(sec * 16000);
  const out = new Uint8Array(44 + n * 2);
  const v = new DataView(out.buffer);
  const str = (o: number, s: string) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + n * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, 16000, true);
  v.setUint32(28, 32000, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, n * 2, true);
  return out;
}

/** 模拟百炼的 WebSocket：按协议回 task-started、结果和 task-finished；fail 时回 task-failed */
function fakeServer(opts: { fail?: string } = {}) {
  const log: { url: string; headers: Record<string, string>; sent: (string | number)[] } = { url: '', headers: {}, sent: [] };
  const factory = (url: string, headers: Record<string, string>): WsLike => {
    log.url = url;
    log.headers = headers;
    let bytes = 0;
    const ws: WsLike = {
      binaryType: '',
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      send(data) {
        if (typeof data !== 'string') {
          bytes += (data as Uint8Array).byteLength;
          return;
        }
        const msg = JSON.parse(data) as { header: { action: string; task_id: string } };
        log.sent.push(data);
        const reply = (event: string, payload: unknown = {}, extra: Record<string, string> = {}) =>
          queueMicrotask(() => ws.onmessage?.({ data: JSON.stringify({ header: { task_id: msg.header.task_id, event, attributes: {}, ...extra }, payload }) }));
        if (msg.header.action === 'run-task') {
          if (opts.fail) return reply('task-failed', {}, { error_code: opts.fail, error_message: 'x' });
          reply('task-started');
        } else if (msg.header.action === 'finish-task') {
          log.sent.push(bytes);
          // 中间结果（不完整的句子）应被忽略
          reply('result-generated', { output: { sentence: { begin_time: 100, end_time: null, text: '我们做', sentence_end: false } } });
          reply('result-generated', {
            output: {
              sentence: {
                begin_time: 100,
                end_time: 2900,
                text: '我们做的是SaaS平台。',
                sentence_end: true,
                words: [
                  { begin_time: 100, end_time: 600, text: '我们', punctuation: '' },
                  { begin_time: 600, end_time: 2900, text: '平台', punctuation: '。' },
                ],
              },
              usage: { duration: 3 },
            },
          });
          reply('result-generated', { output: { sentence: { begin_time: 3000, end_time: 4800, text: '下周三上线。', sentence_end: true, words: [] } } });
          reply('task-finished');
        }
      },
      close() {},
    };
    queueMicrotask(() => ws.onopen?.({}));
    return ws;
  };
  return { factory, log };
}

describe('阿里云百炼实时识别（Paraformer）', () => {
  it('按协议发送任务和音频，只取完整的句子，带每句和每个词的时间', async () => {
    const { factory, log } = fakeServer();
    const asr = dashscopeAsr({ apiKey: 'k', model: 'paraformer-realtime-v2', ws: factory, vocabularyId: 'vocab-1' });
    const audio = wav(5);
    const r = await asr.transcribeTimed!(audio, 'audio/wav', { seconds: 5 });
    expect(log.headers.authorization).toBe('bearer k');
    const run = JSON.parse(log.sent[0] as string);
    expect(run.payload).toMatchObject({ model: 'paraformer-realtime-v2', task: 'asr', parameters: { format: 'wav', sample_rate: 16000, language_hints: ['zh', 'en'], vocabulary_id: 'vocab-1' } });
    expect(log.sent[2]).toBe(audio.length);
    expect(r.text).toBe('我们做的是SaaS平台。下周三上线。');
    expect(r.parts).toEqual([
      { start: 0.1, end: 2.9, text: '我们做的是SaaS平台。', words: [{ start: 0.1, end: 0.6, text: '我们' }, { start: 0.6, end: 2.9, text: '平台。' }] },
      { start: 3, end: 4.8, text: '下周三上线。' },
    ]);
    expect(await asr.transcribe(audio, 'audio/wav', { seconds: 5 })).toBe('我们做的是SaaS平台。下周三上线。');
  });

  it('Fun-ASR：只给一个语种提示，带上下文（热词在前、上一段在后，最长 400 字）；Paraformer 不带', async () => {
    const { factory, log } = fakeServer();
    const asr = dashscopeAsr({ apiKey: 'k', model: 'fun-asr-realtime', ws: factory });
    await asr.transcribe(wav(1), 'audio/wav', { seconds: 1, hotwords: ['产品周会', '王小明'], prev: '上一段的话。' });
    const run = JSON.parse(log.sent[0] as string);
    expect(run.payload.parameters.language_hints).toEqual(['zh']);
    expect(run.payload.input).toEqual({ context: [{ role: 'user', content: [{ type: 'input_text', text: '相关的人名和术语：产品周会、王小明\n上文：上一段的话。' }] }] });
    const long = funContext('fun-asr-realtime', { hotwords: Array.from({ length: 100 }, (_, i) => `术语${i}`), prev: '字'.repeat(1000) })![0]!.content[0]!.text;
    expect(long.length).toBeLessThanOrEqual(400);
    expect(long.startsWith('相关的人名和术语：术语0、')).toBe(true);
    expect(funContext('fun-asr-realtime', {})).toBeNull();
    expect(funContext('paraformer-realtime-v2', { prev: 'x' })).toBeNull();
    expect(funContext('fun-asr-flash-8k-realtime', { prev: 'x' })).toBeNull();
  });

  it('任务失败、不支持的格式时报错', async () => {
    const bad = dashscopeAsr({ apiKey: 'k', model: 'm', ws: fakeServer({ fail: 'InvalidApiKey' }).factory });
    await expect(bad.transcribe(wav(1), 'audio/wav', { seconds: 1 })).rejects.toThrow('密钥无效');
    const ok = dashscopeAsr({ apiKey: 'k', model: 'm', ws: fakeServer().factory });
    await expect(ok.transcribe(new Uint8Array(200), 'audio/webm', { seconds: 1 })).rejects.toThrow('不支持的音频格式');
  });

  it('配置：provider 为 dashscope，缺少密钥时不启用', () => {
    const cfg = (apiKey?: string) => ({ asr: { meeting: { engines: [{ id: 'fun-asr', name: '阿里 Fun-ASR', provider: 'dashscope' as const, apiKey, price: { beans: 1, uses: 50 } }] } } });
    const on = createMeetingEngines(cfg('k'), {});
    expect(on.engines.map((e) => [e.id, e.model, e.provider.name, !!e.provider.transcribeTimed, e.price])).toEqual([['fun-asr', 'fun-asr-realtime', 'dashscope', true, { beans: 1, uses: 50 }]]);
    expect(createMeetingEngines(cfg(), {}).engines).toHaveLength(0);
    expect(createMeetingEngines(cfg(), { ASR_KEY_FUN_ASR: 'k' }).engines).toHaveLength(1);
  });

  it('计价：按分钟定价的按分钟、按小时定价的按小时，累计时长四舍五入', () => {
    const minute = { beans: 1, uses: 50 }; // 0.02 豆 / 分钟
    expect(meetingUnitSec(minute)).toBe(60);
    expect([29, 30, 89, 90, 3600].map((s) => meetingDue(minute, s))).toEqual([
      { units: 0, cents: 0 },
      { units: 1, cents: 2 },
      { units: 1, cents: 2 },
      { units: 2, cents: 4 },
      { units: 60, cents: 120 },
    ]);
    const hour = { beans: 1, uses: 60 }; // 1 豆 / 小时
    expect(meetingUnitSec(hour)).toBe(3600);
    expect([1799, 1800, 5399, 5400].map((s) => meetingDue(hour, s).cents)).toEqual([0, 100, 100, 200]);
    expect(meetingDue({ beans: 1, uses: 100 }, 90)).toEqual({ units: 2, cents: 2 });
  });

});

describe('Fun-ASR 极速版（分段，HTTP）', () => {
  it('地址：业务空间地址只取域名，补上识别接口路径；不填用国际站', () => {
    expect(flashUrl('https://ws-abc.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1')).toBe('https://ws-abc.ap-southeast-1.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation');
    expect(flashUrl()).toBe('https://dashscope-intl.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation');
  });

  it('上下文：用户放热词、助手放上一段，录音在最后；没有上下文时只有录音', () => {
    const m = flashMessages('data:x', { hotwords: ['张三', 'SaaS'], prev: '刚才说到预算' });
    expect(m.map((x) => x.role)).toEqual(['user', 'assistant', 'user']);
    expect(JSON.stringify(m[0])).toContain('张三、SaaS');
    expect(JSON.stringify(m[1])).toContain('刚才说到预算');
    expect(m[2]!.content[0]!.type).toBe('input_audio');
    expect(flashMessages('data:x', {})).toHaveLength(1);
  });

  it('解析：一句或多句，带每词时间；只有全文时作为一句', () => {
    const one = parseFlash({ output: { sentence: { begin_time: 100, end_time: 2100, text: '你好。', words: [{ begin_time: 100, end_time: 600, text: '你好', punctuation: '。' }] } } }, 3);
    expect(one.parts).toEqual([{ start: 0.1, end: 2.1, text: '你好。', words: [{ start: 0.1, end: 0.6, text: '你好。' }] }]);
    const many = parseFlash({ output: { sentence: [{ begin_time: 0, end_time: 1000, text: '一' }, { begin_time: 1000, end_time: 2000, text: '二' }] } }, 3);
    expect(many.parts.map((p) => p.text)).toEqual(['一', '二']);
    expect(parseFlash({ output: { text: '全文' } }, 3).parts).toEqual([{ start: 0, end: 3, text: '全文' }]);
  });

  it('发送 base64 的 WAV、采样率、语种和密钥；密钥错误给出提示；没有流式方法（走分段）', async () => {
    let sent: { url: string; init: RequestInit } | null = null;
    const ok = dashscopeFlashAsr({
      apiKey: 'k1',
      model: 'fun-asr-flash-2026-06-15',
      baseUrl: 'https://ws-abc.ap-southeast-1.maas.aliyuncs.com',
      fetch: (async (url: string, init: RequestInit) => {
        sent = { url, init };
        return new Response(JSON.stringify({ output: { sentence: { begin_time: 0, end_time: 1000, text: '好的' } } }), { status: 200 });
      }) as unknown as typeof fetch,
    });
    expect(ok.openStream).toBeUndefined();
    const r = await ok.transcribeTimed!(wav(1), 'audio/wav', { seconds: 1, hotwords: ['张三'] });
    expect(r.text).toBe('好的');
    const body = JSON.parse(String(sent!.init.body));
    expect(sent!.url).toContain('ws-abc.ap-southeast-1.maas.aliyuncs.com/api/v1/');
    expect((sent!.init.headers as Record<string, string>).authorization).toBe('Bearer k1');
    expect(body.model).toBe('fun-asr-flash-2026-06-15');
    // 缺省压成 MP3 发送
    expect(body.parameters).toMatchObject({ format: 'mp3', sample_rate: 16000, language_hints: ['zh'] });
    expect(body.input.messages.at(-1).content[0].input_audio.data).toMatch(/^data:audio\/mpeg;base64,\/\//);
    const bad = dashscopeFlashAsr({ apiKey: 'x', model: 'fun-asr-flash', fetch: (async () => new Response('{"code":"InvalidApiKey"}', { status: 401 })) as unknown as typeof fetch });
    await expect(bad.transcribe(wav(1), 'audio/wav', { seconds: 1 })).rejects.toThrow('密钥无效');
  });

  it('引擎配置：模型为 fun-asr-flash-* 时用分段方式', () => {
    const { engines } = createMeetingEngines({ asr: { meeting: { engines: [{ id: 'flash', provider: 'dashscope', model: 'fun-asr-flash-2026-06-15', apiKey: 'k' }] } } }, {});
    expect(engines[0]!.provider.name).toBe('dashscope-flash');
    expect(engines[0]!.provider.openStream).toBeUndefined();
  });

  it('千问录音识别：同一个接口，带即时热词；异步的 filetrans 不算', async () => {
    expect(isFlashModel('qwen-audio-3.1-asr-flash')).toBe(true);
    expect(isFlashModel('qwen3-asr-flash')).toBe(true);
    expect(isFlashModel('qwen-audio-3.1-asr-flash-filetrans')).toBe(false);
    expect(qwenVocabulary(['王晓蕾', 'SaaS', '王晓蕾', ''])).toEqual({ 王晓蕾: 4, SaaS: 4 });
    expect(qwenVocabulary([])).toBeNull();
    let body: { parameters: Record<string, unknown> } | null = null;
    const q = dashscopeFlashAsr({
      apiKey: 'k',
      model: 'qwen-audio-3.1-asr-flash',
      baseUrl: 'https://dashscope.aliyuncs.com',
      fetch: (async (_u: string, init: RequestInit) => {
        body = JSON.parse(String(init.body));
        return new Response(JSON.stringify({ output: { text: '好' } }), { status: 200 });
      }) as unknown as typeof fetch,
    });
    await q.transcribe(wav(1), 'audio/wav', { seconds: 1, hotwords: ['王晓蕾'] });
    expect(body!.parameters.vocabulary).toEqual({ 王晓蕾: 4 });
    // 关掉压缩时发原始 WAV
    const raw = dashscopeFlashAsr({ apiKey: 'k', model: 'fun-asr-flash', compress: false, fetch: (async (_u: string, init: RequestInit) => ((body = JSON.parse(String(init.body))), new Response('{"output":{"text":"好"}}'))) as unknown as typeof fetch });
    await raw.transcribe(wav(1), 'audio/wav', { seconds: 1 });
    expect(body!.parameters.format).toBe('wav');
  });

  it('没识别出字（ASR_RESPONSE_HAVE_NO_WORDS）按空文字处理，不算失败', async () => {
    const q = dashscopeFlashAsr({ apiKey: 'k', model: 'qwen-audio-3.1-asr-flash', fetch: (async () => new Response('{"code":"CLIENT_ERROR","message":"ASR_RESPONSE_HAVE_NO_WORDS"}', { status: 400 })) as unknown as typeof fetch });
    expect(await q.transcribeTimed!(wav(1), 'audio/wav', { seconds: 1 })).toEqual({ text: '', parts: [] });
  });
});
