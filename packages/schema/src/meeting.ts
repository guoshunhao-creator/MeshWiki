import type { BeanPrice } from './beans';

/**
 * 会议听写（MeshChat）：线下开会时，一台手机放在桌上持续听，按停顿切成一段段上传转写，
 * 文字存进群里的“会议记录”（不刷屏：群里只有一张卡片，点开看全文），结束后可一键生成纪要。
 *
 * - 录音只用于转写，不保存；
 * - 区分发言人（自动分人）：识别引擎能给出每句话的起止时间时（Whisper），服务器按句提取声音特征、在这场听写内聚类，
 *   标为“发言者1、发言者2…”；开启听写的人和群主可以改名、合并、改单句的归属。声音特征只在听写进行中临时使用，结束后删除；
 * - 识别引擎：服务器配置 ai.asr.meeting.engines 列出若干个（云端 API 或自建服务），群主在群设置里为本群选一个，缺省第一个；
 * - 计费：开启听写的人付，每天先用所用引擎的免费分钟（每个引擎各算各的，配置 freeMinutes / 后台 free:meeting:<引擎>，缺省为规则 meetingFreeMinutes，按北京时间计日），超出后按所用引擎的每分钟单价扣豆
 *   （价格 price:meeting:<引擎>，“X 豆 / N 分钟”，缺省 1 豆 / 100 分钟，即每分钟 0.01 豆）；只按上传的有声片段计时，静音不上传、不计费。
 */

/** 单段最长（毫秒）：前端在停顿处切段，最长不超过它 */
export const MEETING_SEGMENT_MAX_MS = 60_000;
/** 一次听写最长 4 小时 */
export const MEETING_MAX_MS = 4 * 3_600_000;
/** 超过 30 分钟没有新的片段（手机断网、关掉页面），自动结束 */
export const MEETING_IDLE_MS = 30 * 60_000;
/** 缺省价格：1 豆 / 100 分钟（每分钟 0.01 豆） */
export const DEFAULT_MEETING_PRICE: BeanPrice = { beans: 1, uses: 100 };

export type ChatMeetingStatus = 'live' | 'ended';

export interface ChatMeetingSegment {
  idx: number;
  /** 距听写开始的毫秒数（片段开始时刻） */
  offset_ms: number;
  duration_ms: number;
  text: string;
  created_at: number;
  /** 区分发言人时：按句的文字与发言者（没有时整段为一句、发言者未知） */
  lines?: ChatMeetingLine[];
}

/** 一句话（区分发言人时） */
export interface ChatMeetingLine {
  /** 距听写开始的毫秒数 */
  start_ms: number;
  end_ms: number;
  text: string;
  /** 发言者序号（ChatMeetingSpeaker.idx，已合并的换成合并后的）；null 为未知 */
  speaker: number | null;
}

/** 一位发言者（这场听写内自动区分出来的） */
export interface ChatMeetingSpeaker {
  idx: number;
  /** 改过的名字；为空时显示“发言者{idx + 1}” */
  name: string | null;
}

/** 发言者的显示名：改过名的用名字，否则“发言者N”（label 用来翻译缺省名） */
export function speakerName(s: ChatMeetingSpeaker | undefined, label: (n: number) => string = (n) => `发言者${n}`): string {
  return s ? s.name || label(s.idx + 1) : '';
}

export interface ChatMeeting {
  id: string;
  group_id: string;
  /** 开启听写的成员 */
  member_id: string;
  started_by: string;
  status: ChatMeetingStatus;
  started_at: number;
  ended_at: number | null;
  /** 已转写的有声时长（秒） */
  seconds: number;
  /** 本次听写已扣的豆 */
  beans: number;
  /** 群里的卡片消息 */
  message_id: string | null;
  /** 由这次听写生成的纪要 */
  notes_id: string | null;
  /** 结束原因：stop（手动）、idle（长时间没有新片段）、limit（超过最长时长）、beans（豆不够） */
  end_reason: string | null;
  /** 使用的识别引擎（ID 与名称） */
  engine: string | null;
  engine_name: string | null;
  /** 实时方式（引擎支持流式识别，如 Fun-ASR）：边录边推音频、服务端断句，说完一两秒出字；否则在停顿处切段上传 */
  stream?: boolean;
  /** 分段方式时用短分段（一两句一段）、同时传 2 段：一段一次请求、能带上下文的引擎（如 Fun-ASR 极速版），出字快、网络慢时不积压 */
  short_segments?: boolean;
}

/** GET /v1/chat/meetings/:id */
export interface ChatMeetingDetail extends ChatMeeting {
  segments: ChatMeetingSegment[];
  /** 这场听写是否区分发言人 */
  diarize: boolean;
  /** 发言者（不含已合并掉的） */
  speakers: ChatMeetingSpeaker[];
  /** 我能否改名、合并、改单句（开启听写的人和群主） */
  can_edit: boolean;
}

/** 一个会议听写引擎（服务器配置；群主为群选择） */
export interface MeetingEngineInfo {
  id: string;
  name: string;
  /** 底层模型（如 whisper-large-v3），展示用 */
  model: string;
  /** 每分钟价格（超出免费分钟后）；null 为免费 */
  price: BeanPrice | null;
  /** 说明（配置里填写，如“速度快，中英混说好”） */
  note: string;
  /** 每天免费分钟（每个引擎各算各的；0 为没有免费额度） */
  free_minutes: number;
  /** 能否区分发言人 */
  diarize?: boolean;
}

/** 群详情里的会议听写信息 */
export interface ChatMeetingInfo {
  /** 服务器是否提供（至少配置了一个引擎） */
  available: boolean;
  /** 可选的引擎（能区分发言人的排前面） */
  engines: MeetingEngineInfo[];
  /** 缺省引擎（群主没选时用它） */
  default_engine?: string | null;
  /** 本群使用的引擎 ID */
  engine: string | null;
  /** 本群引擎的每分钟价格；null 为免费 */
  price: BeanPrice | null;
  /** 本群引擎的每天免费分钟（每个引擎各算各的） */
  free_minutes: number;
  /** 本群引擎是否支持区分发言人 */
  diarization: boolean;
  /** 服务器是否开启了 AI 校对（修正同音错字、专有名词、标点；用户可在收音设置里关掉） */
  polish?: boolean;
}

/** 片段上传 / 开始听写的返回：今天还剩多少免费秒数 */
export interface ChatMeetingQuota {
  free_left_seconds: number;
}

/**
 * 听写全文 → 纯文本（复制、纪要用）：[mm:ss] 文字；区分了发言人时同一人连续的几句合成一行：[mm:ss] 发言者1：文字
 */
export function meetingTranscript(
  segments: Pick<ChatMeetingSegment, 'offset_ms' | 'text' | 'lines'>[],
  speakers: ChatMeetingSpeaker[] = [],
  label?: (n: number) => string,
): string {
  return meetingBlocks(segments, speakers, label)
    .map((b) => `[${clock(b.start_ms)}] ${b.speaker ? `${b.speaker}：` : ''}${b.text}`)
    .join('\n');
}

/** 按发言者分块：同一人连续的几句合成一块（没有区分发言人时每段一块） */
export function meetingBlocks(
  segments: Pick<ChatMeetingSegment, 'offset_ms' | 'text' | 'lines'>[],
  speakers: ChatMeetingSpeaker[] = [],
  label?: (n: number) => string,
): { start_ms: number; speaker: string; speaker_idx: number | null; text: string }[] {
  const out: { start_ms: number; speaker: string; speaker_idx: number | null; text: string }[] = [];
  for (const s of segments) {
    const lines = s.lines?.length ? s.lines : [{ start_ms: s.offset_ms, end_ms: s.offset_ms, text: s.text, speaker: null }];
    for (const l of lines) {
      const text = l.text.trim();
      if (!text) continue;
      const prev = out.at(-1);
      if (prev && l.speaker !== null && prev.speaker_idx === l.speaker) prev.text += (/[A-Za-z0-9,.!?]$/.test(prev.text) ? ' ' : '') + text;
      else out.push({ start_ms: l.start_ms, speaker_idx: l.speaker, speaker: l.speaker === null ? '' : speakerName(speakers.find((x) => x.idx === l.speaker) ?? { idx: l.speaker, name: null }, label), text });
    }
  }
  return out;
}

/** 毫秒 → mm:ss（超过 1 小时为 h:mm:ss） */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}
