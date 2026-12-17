import { describe, expect, it } from 'vitest';
import { judgeFollowUp } from '../src';

describe('回答结果自动判断', () => {
  it('否定反馈 → 已排除', () => {
    for (const q of ['还是不行，依旧报错', '不行', '不是这种图片', '报错了：xxx', '这个命令不行', '依然一样', 'still doesn\'t work', '又报错了', '流程图，不是这种图片', '我想要的是一个框架图，底层有代码的那种', '你上面给出的是命令大全，我只需要入门者必须掌握的几个命令'])
      expect(judgeFollowUp(q), q).toBe('excluded_attempt');
  });
  it('肯定反馈 → 有效方案', () => {
    for (const q of ['可以了，谢谢', '解决了！', '好了', '问题已经解决', 'it works now', '终于跑通了']) expect(judgeFollowUp(q), q).toBe('effective_solution');
  });
  it('普通追问 → 不判断', () => {
    for (const q of ['那 Docker 里怎么设置？', '为什么会这样', '详细说说第二点', '不行的话还有什么办法吗？我想先了解一下原理']) expect(judgeFollowUp(q), q).toBe('unknown');
  });
});
