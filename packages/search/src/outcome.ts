import type { AttemptOutcome, QAUnit } from '@meshwiki/schema';

/**
 * 回答结果的自动判断（无 LLM）：看用户紧接着的下一个提问。
 * - 否定反馈或纠正（“还是不行”“报错了”“不对”“不是这种”“我想要的是…”）→ 上一个回答为“已排除的尝试”；
 * - 肯定反馈（“可以了”“解决了”“成功了”…）→ 上一个回答为“有效方案”。
 * 只看追问开头的一小段，避免长提问中顺带提到的词造成误判；判断不了的保持 unknown。
 */
const NEG = [
  // “不行的话…”“不行吗”是假设或提问，不是反馈
  /^(还是|依然|仍然|仍旧)?(不行|不对|没用|无效|不起作用|不work|失败)(?!的话|吗|么|呢)/,
  /(还是|依然|仍然|又)(报错|出错|失败|不行|不对|一样|没变|没反应|无法|不能)/,
  /^(不是|并不是)(这|这样|这种|这个|我要的|我想要)/,
  // 纠正上一个回答：“流程图，不是这种图片”“我想要的是…”“你上面给出的是…，我只需要…”
  /^.{0,12}[，,]\s*(不是|并不是|而不是)(这种|这样|这个|那种)/,
  /^我(想要|要|需要)的(是|不是)/,
  /^你(上面|刚才|之前|前面)(给出|给|说|写)的.{0,20}[，,]?\s*(我只|我要|我需要|不是|不对)/,
  /^(报错|出错|错误)[了：:，,]/,
  /(这个|这样|你的)?(方法|办法|方案|命令|代码)(不行|无效|没用|有问题|报错)/,
  /\b(still (doesn'?t|does not|not) work|still (fails|failing|error)|doesn'?t work|not working|same error)\b/i,
];
const POS = [
  /^(好了|可以了|行了|搞定|解决了|成功了|ok了|好的[，,]?(可以|成功|解决)了)/i,
  /(已经|终于)?(解决|成功|搞定|跑通|好)了[!！。.]?$/,
  /(问题|报错|错误)(已经|终于)?(解决|消失|没了)/,
  /\b(it works|that worked|works now|fixed it|problem solved)\b/i,
];

export function judgeFollowUp(question: string): AttemptOutcome {
  const head = question.trim().slice(0, 60).toLowerCase();
  if (NEG.some((r) => r.test(head))) return 'excluded_attempt';
  if (POS.some((r) => r.test(head))) return 'effective_solution';
  return 'unknown';
}

/**
 * 对一条分支路径（根在前）判断每个回答的结果；返回需要设置的回答及结果（不含 unknown）。
 * 一个回答后跟多个分支提问时，按路径上实际的下一个提问判断。
 */
export function detectOutcomes(path: QAUnit[]): Array<{ unit_id: string; outcome: AttemptOutcome }> {
  const out: Array<{ unit_id: string; outcome: AttemptOutcome }> = [];
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i]!;
    if (a.role !== 'assistant') continue;
    const next = path.slice(i + 1).find((u) => u.role === 'user');
    if (!next) continue;
    const o = judgeFollowUp(next.content_md);
    if (o !== 'unknown') out.push({ unit_id: a.id, outcome: o });
  }
  return out;
}
