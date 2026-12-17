import { strFromU8, unzipSync } from 'fflate';
import type { CapturedConversation, Platform } from '@meshwiki/schema';
import { normalizeChatgpt } from './normalize/chatgpt';
import { normalizeClaude } from './normalize/claude';
import { toCapturedConversation } from './units';

export interface ExportParseResult {
  platform: Platform;
  conversations: CapturedConversation[];
  /** 解析告警（按内容计数） */
  warnings: Record<string, number>;
}

/**
 * 解析平台官方导出（ZIP 或 conversations.json），自动识别平台。
 * 导出包是某一时刻的快照，可能比本地实时采集旧，因此 complete=false：
 * 只补充缺失的单元，不会把本地已有、导出包里没有的单元标记为 replaced。
 */
export function parseExportFile(bytes: Uint8Array): ExportParseResult {
  let jsonText: string;
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const entries = unzipSync(bytes, { filter: (f) => /(^|\/)conversations\.json$/.test(f.name) });
    const file = Object.values(entries)[0];
    if (!file) throw new Error('ZIP 中没有 conversations.json');
    jsonText = strFromU8(file);
  } else {
    jsonText = new TextDecoder().decode(bytes);
  }
  const data = JSON.parse(jsonText);
  if (!Array.isArray(data)) throw new Error('conversations.json 顶层不是数组');
  const sample = data.find(Boolean) ?? {};
  const platform: Platform | null = 'mapping' in sample ? 'chatgpt' : 'chat_messages' in sample ? 'claude' : null;
  if (!platform) throw new Error(`无法识别平台，首项字段：${Object.keys(sample).join(', ')}`);

  const warnings: Record<string, number> = {};
  const conversations = data.map((c: any) => {
    const conv = platform === 'chatgpt' ? normalizeChatgpt(c) : normalizeClaude(c);
    for (const w of conv.warnings) warnings[w] = (warnings[w] ?? 0) + 1;
    const url = platform === 'chatgpt' ? `https://chatgpt.com/c/${conv.conversationId}` : `https://claude.ai/chat/${conv.conversationId}`;
    return toCapturedConversation(conv, { url, method: 'import', complete: false });
  });
  return { platform, conversations, warnings };
}
