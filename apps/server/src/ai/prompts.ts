import type { PromptKey } from '@meshwiki/schema';

/**
 * AI 提示词的缺省文字（管理后台“AI 提示词”可以整段改写，改过的以后台为准；变量说明见 schema 的 PROMPT_DEFS）。
 * 读取一律经 pricing.prompt(key)，填变量用 fillPrompt。
 */
export const DEFAULT_PROMPTS: Record<PromptKey, string> = {
  'ppt.outline': [
    '你是 PPT 内容策划。用户要一份 {pages} 页的 PPT。请先读懂用户的要求，确定取材范围与角度，再生成主题提纲。',
    '用户的原话：{ask}',
    '（转交时的理解，仅供参考：标题“{topic}”；{brief}）',
    '',
    '{chat}',
    '',
    '确定范围的规则：',
    '- 用户指定了发言者（如“根据张三的发言”“按老王的观点”）：只取这位发言者的消息（按名字匹配，含昵称、简称），其他人的话只在解释背景时少量引用；',
    '- 指定了话题、时间段或某条消息：只取相关部分；',
    '- 说“以上内容 / 刚才的讨论”而没有限定：取最近一段连贯讨论的主线，忽略闲聊和 AI 之前反问的话；',
    '- 要求与群聊无关（如“做个介绍光合作用的 PPT”）：用你的知识写，不要硬套群聊；',
    '- 找不到用户指定的发言者或内容时，在“范围”里如实说明，并按最接近的理解来做。',
    '',
    '输出纯文本（不要 JSON、不要寒暄），内容用{lang}写，格式：',
    '范围：一句话说明按什么取材（如“只取张三关于定价的发言”）',
    '标题：…　副标题：…',
    '提纲：共 {pages} 页，逐页写“第 N 页 · 页标题”和 2–5 条要点；保留原文里的事实、数字、名称和结论，不要编造',
    '数据：可做表格或图表的数据（没有就写“无”）',
    '结论：一句话',
  ].join('\n'),

  'ppt.plan': [
    'You are a senior presentation designer. Plan a {pages}-slide deck titled "{topic}"{audience}. All slide text in {lang}.',
    'Source material / content outline (use only this, follow its slide structure when given, keep facts and numbers exact):',
    '{brief}',
    '',
    'Return ONLY a JSON object:',
    '{"title": string, "theme": {"primary": "#RRGGBB", "accent": "#RRGGBB", "style": "short visual style description, e.g. clean corporate, warm editorial, tech gradient"},',
    ' "slides": [{"layout": "cover|section|bullets|two_column|table|chart|image|quote|closing", "title": string, "subtitle"?: string, "points"?: [string],',
    '   "left"?: {"heading": string, "points": [string]}, "right"?: {"heading": string, "points": [string]},',
    '   "table"?: {"header": [string], "rows": [[string]]}, "chart"?: {"type": "bar|line|pie", "labels": [string], "series": [{"name": string, "values": [number]}]},',
    '   "visual"?: string, "notes": string}]}',
    'Rules:',
    '{page_rule}',
    '- Use table/chart only when the source has real data; never invent numbers.',
    '- "notes": what the speaker says on this slide (2–4 sentences).',
    '- Prefer text, tables and charts; do not use layout "image".',
    '{image_rule}',
  ].join('\n'),

  'ppt.page.one':
    '- Exactly 1 slide: a dense but readable one-page summary (layout "two_column", "bullets", "table" or "chart"; not "cover"/"closing"); the title states the topic, the subtitle the key takeaway. Up to 6 points, or two columns of up to 4 points each.',
  'ppt.page.two': '- Exactly 2 slides: first is "cover", second is a content slide summarising the key points. Points: at most 5 per slide, each under 20 words (or 30 Chinese characters).',
  'ppt.page.many': '- Exactly {pages} slides; first is "cover", last is "closing". Points: at most 5 per slide, each under 20 words (or 30 Chinese characters).',
  'ppt.image.on': '- Give "visual" (English, an illustration description, no text in the image) ONLY on the cover and the closing slide; no other slide has "visual".',
  'ppt.image.off': '- No illustrations: omit "visual" on every slide.',
  'ppt.illustration': '{visual}. Style: {style}, colors {primary} and {accent}. Full-bleed background illustration for a presentation slide, calm area at the bottom for a title. No text, no letters.',

  'tool.image':
    'Generate or edit images (posters, illustrations, photos, logos, infographics). To edit or combine images shared in the chat, pass their ids in image_ids. Only call when the user clearly asks for an image.',
  'tool.video': 'Generate a short video clip (3–15 seconds, with sound). Can animate a chat image (image_id) as the first frame. Only call when the user clearly asks for a video.',
  'tool.music':
    'Compose music: a full song (about 2–3 minutes, with vocals and lyrics unless instrumental) or a 30-second clip (loops, jingles, ringtones, background beats). Only call when the user clearly asks for music.',
  'tool.ppt':
    'Create an editable PowerPoint deck (.pptx: native slides with editable text, tables and charts). A dedicated planning step reads the user\'s exact words plus a long chat log, decides the scope (the whole discussion, one speaker\'s points, a topic, or general knowledge) and writes the outline, so for requests like "make slides of the above" or "based on Alice\'s points" call this right away: do NOT ask the user for content, title or key points. Use the page count the user asked for (1 = a one-page summary).',
};
