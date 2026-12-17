import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { createAsr, createLlm, createMeetingEngines } from '../src/ai';
import { dropHallucination, localAsr, tidyTranscript } from '../src/ai/asr';

describe('AI 服务配置', () => {
  const gemini = {
    llm: { provider: 'openai' as const, baseUrl: 'https://g.example/v1beta/openai', model: 'gemini-2.5-flash', apiKey: 'cfg-key' },
    asr: { provider: 'gemini' as const, model: 'gemini-2.5-flash' },
  };
  it('配置文件中的 apiKey 可用；环境变量优先；AI_MOCK=1 强制模拟', () => {
    expect(createLlm(gemini, {}).llm.name).toBe('openai');
    expect(createLlm(gemini, {}).note).toContain('gemini-2.5-flash');
    expect(createAsr(gemini, {}).asr.name).toBe('gemini'); // 沿用 llm 的密钥
    expect(createLlm(gemini, { AI_MOCK: '1' }).llm.name).toBe('mock');
    expect(createAsr(gemini, { AI_MOCK: '1' }).asr.name).toBe('mock');
    expect(createLlm({ llm: { ...gemini.llm, apiKey: undefined } }, {}).llm.name).toBe('mock');
    expect(createLlm({ llm: { ...gemini.llm, apiKey: undefined } }, { LLM_API_KEY: 'env' }).llm.name).toBe('openai');
    expect(createLlm(undefined, {}).llm.name).toBe('mock');
  });
  it('转写结果去掉中文字间空格', () => {
    expect(tidyTranscript('我 建 议 先 用 单 体 架 构 ， 三 个 月 后 再 评 估 。')).toBe('我建议先用单体架构，三个月后再评估。');
    expect(tidyTranscript('用 Redis 做 缓 存')).toBe('用 Redis 做缓存');
    // 繁体（台湾 / 香港用字）统一转成简体，英文不变
    expect(tidyTranscript('我們開會討論這個問題，臺灣的同事說會議記錄用 Redis 緩存。')).toBe('我们开会讨论这个问题，台湾的同事说会议记录用 Redis 缓存。');
  });
  it('会议听写引擎：缺省沿用 ai.asr；engines 列出多个（Groq 沿用同地址模型的密钥、自建服务）；配置不完整的不启用', () => {
    const one = createMeetingEngines(gemini, {});
    expect(one.engines.map((e) => [e.id, e.provider.name, e.price])).toEqual([['default', 'gemini', { beans: 1, uses: 100 }]]);
    expect(createMeetingEngines({ ...gemini, asr: { ...gemini.asr, meeting: { model: 'gemini-2.5-flash-lite' } } }, {}).engines[0]!.model).toBe('gemini-2.5-flash-lite');
    const cfg = {
      ...gemini,
      models: [{ id: 'groq', name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b', apiKey: 'groq-key' }],
      asr: {
        ...gemini.asr,
        meeting: {
          engines: [
            { id: 'whisper', name: 'Groq Whisper', provider: 'openai' as const, baseUrl: 'https://api.groq.com/openai/v1/', model: 'whisper-large-v3', price: { beans: 1, uses: 200 }, note: '快' },
            { id: 'flash', name: 'Gemini', model: 'gemini-2.5-flash-lite' },
            { id: 'local', name: '自建', provider: 'local' as const, baseUrl: 'http://127.0.0.1:8790' },
            { id: 'nokey', provider: 'openai' as const, baseUrl: 'https://other.example/v1', model: 'x' },
            { id: 'Bad ID', model: 'x' },
          ],
        },
      },
    };
    const r = createMeetingEngines(cfg, {});
    expect(r.engines.map((e) => [e.id, e.name, e.provider.name, e.model])).toEqual([
      ['whisper', 'Groq Whisper', 'openai', 'whisper-large-v3'],
      ['flash', 'Gemini', 'gemini', 'gemini-2.5-flash-lite'],
      ['local', '自建', 'local', '自建服务'],
    ]);
    expect(r.engines[0]!.price).toEqual({ beans: 1, uses: 200 });
    expect(r.note).toContain('nokey');
    expect(r.note).toContain('Bad ID');
    // 环境变量 ASR_KEY_<ID> 给单独的密钥
    expect(createMeetingEngines(cfg, { ASR_KEY_NOKEY: 'k' }).engines.map((e) => e.id)).toContain('nokey');
    expect(createMeetingEngines({ ...gemini, asr: { ...gemini.asr, meeting: { enabled: false } } }, {}).engines).toEqual([]);
    // “按住说话”仍用 ai.asr
    expect(createAsr(cfg, {}).asr.name).toBe('gemini');
  });

  it('Whisper 的字幕套话当作没有说话', () => {
    expect(dropHallucination('请不吝点赞 订阅 转发 打赏支持明镜与点点栏目')).toBe('');
    expect(dropHallucination('字幕由Amara.org社区提供')).toBe('');
    expect(dropHallucination('谢谢观看！')).toBe('');
    expect(dropHallucination('嗯。')).toBe('');
    expect(dropHallucination('谢谢大家，今天先到这里，下周三再对一次进度。')).toBe('谢谢大家，今天先到这里，下周三再对一次进度。');
  });

  it('自建识别服务：原始音频 POST /transcribe，带令牌；返回的文字去掉多余空格', async () => {
    let got: { type?: string; auth?: string; size: number } = { size: 0 };
    const srv = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        got = { type: req.headers['content-type'], auth: req.headers.authorization, size: Buffer.concat(chunks).length };
        res.setHeader('content-type', 'application/json');
        res.end(req.url === '/transcribe' ? JSON.stringify({ text: '大 家 好 ， 开 会 了 。', ms: 120 }) : '{}');
      });
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const port = (srv.address() as AddressInfo).port;
      const asr = localAsr({ baseUrl: `http://127.0.0.1:${port}/`, apiKey: 'tok' });
      const text = await asr.transcribe(new Uint8Array(500), 'audio/webm;codecs=opus', { seconds: 3, context: '忽略' });
      expect(text).toBe('大家好，开会了。');
      expect(got).toEqual({ type: 'audio/webm', auth: 'Bearer tok', size: 500 });
      await expect(localAsr({ baseUrl: 'http://127.0.0.1:1' }).transcribe(new Uint8Array(10), 'audio/webm', { seconds: 1 })).rejects.toThrow('无法连接语音识别服务');
    } finally {
      srv.close();
    }
  });
});
