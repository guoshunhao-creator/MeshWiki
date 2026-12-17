import { describe, expect, it } from 'vitest';
import { normalizeMathDelimiters } from '../src/markdown/normalize';
import { resolveLang } from '../src/markdown/highlight';

describe('normalizeMathDelimiters', () => {
  it('把 \\( \\) 与 \\[ \\] 转为 $ 与 $$', () => {
    expect(normalizeMathDelimiters('质能 \\( E=mc^2 \\) 公式')).toBe('质能 $E=mc^2$ 公式');
    expect(normalizeMathDelimiters('如下：\\[\n\\int_0^1 x\\,dx\n\\]')).toBe('如下：\n$$\n\\int_0^1 x\\,dx\n$$\n');
  });

  it('代码块和行内代码里的内容不转换', () => {
    const md = '```latex\n\\[ a \\]\n```\n行内 `\\(x\\)` 和 \\(y\\)';
    expect(normalizeMathDelimiters(md)).toBe('```latex\n\\[ a \\]\n```\n行内 `\\(x\\)` 和 $y$');
  });

  it('已有的 $ 公式保持不变', () => {
    expect(normalizeMathDelimiters('$a+b$ 与 $$c$$')).toBe('$a+b$ 与 $$c$$');
  });
});

describe('resolveLang', () => {
  it('别名映射到已打包的语言，未知语言返回 null', () => {
    expect(resolveLang('bash')).toBe('shellscript');
    expect(resolveLang('TS')).toBe('typescript');
    expect(resolveLang('python')).toBe('python');
    expect(resolveLang('brainfuck')).toBeNull();
    expect(resolveLang('')).toBeNull();
  });
});
