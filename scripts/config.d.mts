export interface MeshWikiConfig {
  /** admins：管理员邮箱（登录后进入管理后台；环境变量 ADMIN_EMAILS 优先，逗号分隔） */
  server?: { listenHost?: string; port?: number; publicUrl?: string; admins?: string[]; databaseUrl?: string };
  /** 检索：向量模型与混合排序权重（见 packages/search/src/config.ts） */
  search?: {
    embedder?:
      | { provider: 'transformers'; model: string; dtype?: 'fp32' | 'fp16' | 'q8' | 'q4'; device?: 'wasm' | 'webgpu' | 'cpu' }
      | { provider: 'ollama'; model: string; baseUrl?: string }
      | { provider: 'openai'; model: string; baseUrl: string; apiKey?: string; dimensions?: number };
    weights?: { fulltext?: number; semantic?: number };
  };
  /** 知识组织：主题与领域的成组阈值与最少数量（见 packages/search/src/organize.ts） */
  organize?: {
    topic?: { threshold?: number; minSize?: number };
    domain?: { threshold?: number; minSize?: number };
  };
  /** 模块开关：MeshChat 群聊（默认开启） */
  modules?: { chat?: boolean };
  /** MeshOperat：平台发信（SMTP 中转；没配置时没有“平台代发”）与每人每天的发信次数上限 */
  operat?: { mail?: { perDay?: number; smtp?: { host: string; port?: number; secure?: boolean; user?: string; pass?: string; from: string; via?: string } } };
  /**
   * MeshChat 的 AI 服务（平台统一提供）。大模型为 OpenAI 兼容接口；语音识别为 OpenAI 兼容接口或 Gemini 原生接口。
   * 密钥：apiKey（本文件不入库）或环境变量 LLM_API_KEY、ASR_API_KEY（环境变量优先）。未配置时使用模拟实现（provider: 'mock'）。
   */
  ai?: {
    /** 平台提供的模型（所有用户可直接使用）；缺少密钥的不启用。密钥也可用环境变量 AI_KEY_<ID 大写>（如 AI_KEY_GROQ） */
    models?: Array<{ id: string; name?: string; baseUrl: string; model: string; apiKey?: string; temperature?: number; maxTokens?: number; price?: { beans: number; uses: number }; notesPrice?: { beans: number; uses: number }; extraBody?: Record<string, unknown>; /** 能否看图（不填按模型名猜测）；不能看图的模型由识图模型先把图片转成文字 */ vision?: boolean }>;
    /** 平台缺省模型的 ID（新群使用）；不填或不可用时为 models 中第一个可用的 */
    defaultModel?: string;
    /** 旧格式：单个平台模型（没有 models 时使用） */
    llm?: { provider?: 'openai' | 'mock'; baseUrl?: string; model?: string; apiKey?: string; temperature?: number; maxTokens?: number; extraBody?: Record<string, unknown> };
    asr?: {
      /** local：自建识别服务（deploy/asr），只需 baseUrl */
      provider?: 'openai' | 'gemini' | 'local' | 'mock';
      baseUrl?: string;
      model?: string;
      apiKey?: string;
      language?: string;
      /** 按住说话（语音输入）依次尝试的会议听写引擎 ID（如 ["groq-whisper"]），都失败时用上面的 ai.asr；不填只用 ai.asr */
      voice?: string[];
      /**
       * 会议听写：engines 为可选的识别引擎（群主为群选择）。每个引擎缺省沿用上面的服务商与密钥，model 可另选；
       * provider / baseUrl / apiKey 可单独指定（如 Groq Whisper 走 OpenAI 兼容接口、自建服务 local）；单独指定地址时密钥缺省沿用 ai.models 里同一地址的模型；
       * price 为 X 豆 / N 分钟（缺省 1 豆 / 100 分钟）；enabled: false 关闭
       */
      meeting?: MeetingEngineCfg & {
        enabled?: boolean;
        /** 多个引擎（群主在群设置里选，第一个为缺省）；不填时用 meeting 本身作为唯一的引擎 */
        engines?: Array<MeetingEngineCfg & { id: string }>;
        /**
         * 区分发言人（自动分人，只对能给出每句起止时间的引擎，如 Whisper）：需要 sherpa-onnx-node 与声纹模型
         * （pnpm --filter @meshwiki/server fetch-speaker-model）。enabled 为 false 时关闭；model 为模型文件路径（缺省在 ~/.cache/meshwiki/models/speaker）；
         * threshold 为固定阈值（0–1，应急用；不填时按用户的纠正自动调整）
         */
        diarization?: { enabled?: boolean; model?: string; threshold?: number };
        /**
         * AI 校对：每段识别后用大模型修正同音错字、中英文专有名词和标点（免费，用户可在收音设置里关掉）。
         * model 为 ai.models 里的模型 id（缺省为 defaultModel；建议选 Groq 上快、中文好的、不思考的模型）；timeoutMs 为等待上限（缺省 4000，超时用原文）；enabled 为 false 时关闭
         */
        polish?: { enabled?: boolean; model?: string; timeoutMs?: number };
      };
    };
    /**
     * 云端朗读（AI 声音）：engines 为若干档（id、name、model、price: { beans, uses }），不填则只提供本机声音；
     * 旧格式的单个 provider / model 视为一档。apiKey / baseUrl 为各档共用，档内也可单独填
     */
    /** 联网搜索：群开启“联网”后 AI 按需搜索；price 为 X 豆 / N 次（群主付）；apiKey 也可用环境变量 SEARCH_API_KEY */
    search?: { provider?: 'tavily' | 'mock'; apiKey?: string; maxResults?: number; depth?: 'basic' | 'advanced'; price?: { beans: number; uses: number } };
    tts?: {
      provider?: 'gemini' | 'google' | 'azure' | 'mock';
      baseUrl?: string;
      model?: string;
      apiKey?: string;
      /** provider：gemini（model 为 Gemini TTS 模型）、google（Cloud TTS，model 为音色系列，缺省 Chirp3-HD）、azure（需要 region，如 eastasia） */
      engines?: Array<{ id: string; name?: string; provider?: 'gemini' | 'google' | 'azure' | 'mock'; model?: string; region?: string; baseUrl?: string; apiKey?: string; price?: { beans: number; uses: number } }>;
    };
    tts?: { provider?: 'browser' | 'openai'; baseUrl?: string; model?: string; voice?: string };
    /**
     * 多模态生成（图片 / 视频 / 音乐 / PPT 配图）：engines 按功能分组、按顺序尝试（第一个为缺省，失败时换下一个）；不填用内置列表（Google 在前、阿里备用）。
     * price 为 X 豆 / N 单位（图片按张、视频按秒、音乐按首或段）。dir 为文件目录（缺省数据目录下的 media）；groupQuotaMB 为每个群的文件总容量；maxJobs 为全站同时进行的生成任务上限
     */
    media?: {
      enabled?: boolean;
      /** 识图模型（ai.models 里的 id）：群里的对话模型不能看图时，用它把图片转成文字描述；缺省为 id 为 gemini 的模型，没有时为第一个能看图的模型 */
      visionModel?: string;
      dir?: string;
      groupQuotaMB?: number;
      maxJobs?: number;
      /** PPT 每页的价格（X 豆 / N 页，缺省 1 豆 / 10 页；null 为免费）；配图另按图片引擎按张计 */
      pptPrice?: { beans: number; uses: number } | null;
      google?: { apiKey?: string; baseUrl?: string };
      dashscope?: { apiKey?: string; baseUrl?: string };
      engines?: Array<{
        id: string;
        name?: string;
        tool: 'image' | 'video' | 'music';
        variant?: 'song' | 'clip';
        provider?: 'google' | 'dashscope' | 'mock';
        model: string;
        /** 万相：图生视频的模型（缺省把 -t2v 换成 -i2v） */
        imageModel?: string;
        apiKey?: string;
        baseUrl?: string;
        enabled?: boolean;
        price?: { beans: number; uses: number };
      }>;
    };
  };
}
export function loadConfig(): MeshWikiConfig;
/** meshwiki.models.json：presets 为各档套餐的模型组合（键 personal:free 等，值见 schema 的 ModelPreset） */
export function loadModelPresets(): { presets?: Record<string, unknown> };

/** 会议听写引擎的配置 */
interface MeetingEngineCfg {
  name?: string;
  /** dashscope：阿里云百炼实时识别（model 缺省 fun-asr-realtime，也可 paraformer-realtime-v2；密钥 apiKey / ASR_KEY_<ID> / DASHSCOPE_API_KEY；baseUrl 可改为工作空间专属的 wss 地址；model 为 fun-asr-flash-* 时是极速版：分段 HTTP 识别，baseUrl 为业务空间地址，如 https://ws-xxx.ap-southeast-1.maas.aliyuncs.com） */
  provider?: 'openai' | 'gemini' | 'local' | 'dashscope' | 'mock';
  /** 每天免费分钟（每个引擎各算各的；0 为没有免费额度；不填沿用“获取规则”里的会议听写每天免费分钟）；管理后台可改 */
  freeMinutes?: number;
  /** dashscope：百炼热词表 ID（先在百炼建好，target_model 要和 model 一致），对所有群生效 */
  vocabularyId?: string;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  note?: string;
  price?: { beans: number; uses: number };
}
