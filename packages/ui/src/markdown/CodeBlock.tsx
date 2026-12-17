import { useEffect, useState } from 'react';
import { t } from '../i18n';
import { highlight } from './highlight';

/** 代码块：先显示纯文本，高亮完成后替换；带语言标签与复制按钮 */
export function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const [html, setHtml] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    setHtml(null);
    void highlight(code, lang).then((h) => {
      if (alive) setHtml(h);
    });
    return () => {
      alive = false;
    };
  }, [code, lang]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* 剪贴板不可用时忽略 */
    }
  }

  return (
    <div className="mw-code">
      <div className="mw-code-bar">
        <span>{lang || 'text'}</span>
        <button type="button" onClick={() => void copy()}>
          {copied ? t('已复制') : t('复制')}
        </button>
      </div>
      {html ? (
        // Shiki 输出的是已转义的代码，安全
        <div className="mw-code-body" dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <pre className="mw-code-body">
          <code>{code}</code>
        </pre>
      )}
    </div>
  );
}
