import type { Platform } from '@meshwiki/schema';

export type Role = 'user' | 'assistant' | 'system' | 'tool' | 'web_excerpt';

/** 平台原始节点归一化后的形态（仍保持平台的节点粒度，尚未合并为问—答单元） */
export interface NNode {
  id: string;
  parentId: string | null;
  role: Role;
  contentMd: string;
  model?: string;
  createTime?: number;
  /** 平台原始内容类型与诊断标记，例如 text / thoughts / channel:final */
  contentTypes: string[];
  /** 平台标记为不可见（系统提示、工具中间态、思考过程等） */
  hidden?: boolean;
  /** 续写段：平台在界面上把它拼接到前一条助手回复中显示（ChatGPT message_type=next） */
  continuation?: boolean;
}

export interface NConversation {
  platform: Platform;
  conversationId: string;
  title: string;
  currentLeafId: string | null;
  nodes: NNode[];
  warnings: string[];
}

export interface MdStats {
  chars: number;
  codeBlocks: number;
  codeBlocksWithLang: number;
  langs: string[];
  latexInline: number;
  latexDisplay: number;
  tables: number;
  /** Unicode 私用区字符（ChatGPT 引用标记等） */
  privateUseChars: number;
  /** 非标准 Markdown 的生成式 UI 组件块 */
  uiBlocks: number;
}
