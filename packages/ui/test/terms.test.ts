import { describe, expect, it } from 'vitest';
import { countTerm, findTerm, highlightTerms } from '../src/terms';
import { composeTopicPrompt } from '../src/followup';

describe('搜索词', () => {
  it('英文整词匹配，中文字面匹配', () => {
    expect(findTerm('see github and .gitignore', 'git')).toBe(-1);
    expect(findTerm('use git log', 'git')).toBe(4);
    expect(countTerm('git, git; (git)', 'git')).toBe(3);
    expect(findTerm('状态 time_wait 持续', 'time_wait')).toBe(3);
    expect(findTerm('四次挥手过程', '挥手')).toBe(2);
    expect(findTerm('git log --oneline 显示', 'log --oneline')).toBe(4);
  });

  it('语义高亮词去掉虚词', () => {
    expect(highlightTerms('为什么 TCP 断开 的 时候 有 TIME_WAIT', 'semantic')).toEqual(expect.arrayContaining(['time_wait', 'tcp']));
    expect(highlightTerms('为什么 的', 'semantic')).toEqual([]);
  });
});

describe('主题上下文', () => {
  it('包含标记说明；已排除的回答只保留开头；超长时后面的会话只列提问', () => {
    const long = '甲'.repeat(2000);
    const p = composeTopicPrompt({
      topic: 'tmux',
      maxChars: 2000,
      conversations: [
        { title: '会话一', from: 'ChatGPT', items: [{ role: 'user', content_md: '怎么滚动？', genui: false }, { role: 'assistant', content_md: long, genui: false, outcome: 'excluded_attempt' }] },
        { title: '会话二', from: 'Gemini', items: [{ role: 'user', content_md: '开鼠标', genui: false }, { role: 'assistant', content_md: long, genui: false, outcome: 'effective_solution' }] },
        { title: '会话三', from: 'ChatGPT', items: [{ role: 'user', content_md: '第三问', genui: false }, { role: 'assistant', content_md: '第三答', genui: false }] },
      ],
    });
    expect(p).toContain('主题「tmux」下的 3 段');
    expect(p).toContain('1 个回答标为“已排除”');
    expect(p).toContain('（已排除');
    expect(p).toContain('（以下对话较多，只列出提问）');
    expect(p).toContain('【问】第三问');
    expect(p).not.toContain('第三答');
    expect(p.endsWith('我的问题：')).toBe(true);
  });
});
