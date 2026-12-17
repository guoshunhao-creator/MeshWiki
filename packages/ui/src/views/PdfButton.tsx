import { useEffect, useRef, useState } from 'react';
import { placeItems, shiftHeadings, type ExportDoc } from '../export-doc';
import { t } from '../i18n';
import { Markdown } from '../markdown/Markdown';
import { TOOL_BTN } from './Toolbar';
import './print.css';

/**
 * 导出 PDF：把内容排成适合 A4 的版式，打开浏览器的打印窗口，由用户选“另存为 PDF”。
 * 用浏览器自己排版：中文、公式、代码高亮与页面一致，PDF 里的文字可以选中和搜索。
 */
export function PdfButton({ getDoc, className = TOOL_BTN, disabled }: { getDoc: () => ExportDoc | null; className?: string; disabled?: boolean }) {
  const [doc, setDoc] = useState<ExportDoc | null>(null);
  return (
    <>
      <button type="button" className={className} disabled={disabled || !!doc} onClick={() => setDoc(getDoc())} title={t('打开打印窗口，在“目标打印机”中选“另存为 PDF”')}>
        {doc ? t('正在准备…') : t('导出 PDF')}
      </button>
      {doc ? <PrintSheet doc={doc} onDone={() => setDoc(null)} /> : null}
    </>
  );
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** 等代码高亮、图片、公式字体就绪（各有上限，个别图片打不开也能继续） */
async function ready(el: HTMLElement) {
  const images = [...el.querySelectorAll('img')].map((img) => {
    img.loading = 'eager';
    return img.decode().catch(() => {});
  });
  for (let i = 0; i < 30 && el.querySelector('pre.mw-code-body'); i++) await sleep(50);
  await Promise.race([Promise.all(images), sleep(6000)]);
  await Promise.race([document.fonts.ready, sleep(3000)]);
}

function PrintSheet({ doc, onDone }: { doc: ExportDoc; onDone: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    let off = false;
    let restore = () => {};
    const finish = () => done.current();
    void (async () => {
      await ready(ref.current!);
      if (off) return;
      // 打印样式只输出 body 下的这一份（页面其余部分隐藏），所以复制一份放到 body 下
      const sheet = ref.current!.cloneNode(true) as HTMLElement;
      document.body.append(sheet);
      await ready(sheet);
      if (off) return sheet.remove();
      // 打印时用浅色；页面标题即 PDF 的缺省文件名
      const html = document.documentElement;
      const dark = html.classList.contains('dark');
      const title = document.title;
      html.classList.remove('dark');
      document.title = doc.title || t('未命名');
      restore = () => {
        sheet.remove();
        html.classList.toggle('dark', dark);
        document.title = title;
      };
      window.addEventListener('afterprint', finish, { once: true });
      window.print();
      // 个别浏览器不触发 afterprint：下次点击页面时收尾
      window.addEventListener('pointerdown', finish, { once: true, capture: true });
    })();
    return () => {
      off = true;
      window.removeEventListener('afterprint', finish);
      window.removeEventListener('pointerdown', finish, { capture: true });
      restore();
    };
  }, [doc]);

  return (
    <div ref={ref} className="mw-print" aria-hidden="true">
      <header>
        <h1>{doc.title || t('未命名')}</h1>
        <div className="mw-print-meta">
          {doc.meta.map((m, i) => (
            <div key={i}>
              {m.label}
              {t('：')}
              {m.text}
              {m.text && m.link ? ' · ' : null}
              {m.link ? <a href={m.link.url}>{m.link.text}</a> : null}
            </div>
          ))}
        </div>
        {doc.note?.trim() ? (
          <div className="mw-print-note">
            <b>{t('分享者说明')}</b>
            <Markdown source={shiftHeadings(doc.note.trim(), 7)} />
          </div>
        ) : null}
      </header>
      {doc.sections.map((sec, si) => (
        <section key={si}>
          {sec.title ? <h2 className="mw-print-sec">{sec.url ? <a href={sec.url}>{sec.title}</a> : sec.title}</h2> : null}
          {placeItems(sec.items, sec.title ? 3 : 2).map((it, i) => {
            const H = `h${it.level}` as 'h2';
            return (
              <div key={i} className={`mw-print-item ${it.role === 'user' ? 'q' : it.role === 'web_excerpt' ? 'x' : 'a'}`}>
                <H className="mw-print-role">
                  <span>{it.label}</span>
                  {it.detail || it.time ? <small>{[it.detail, it.time].filter(Boolean).join(' · ')}</small> : null}
                </H>
                {it.role === 'user' ? <div className="mw-print-q">{it.content_md.trim()}</div> : <Markdown source={shiftHeadings(it.content_md, it.level + 1)} genui={it.genui} />}
              </div>
            );
          })}
        </section>
      ))}
      <footer>
        {t('由 MeshWiki 整理')}
        {doc.link ? (
          <>
            {' · '}
            <a href={doc.link}>{doc.link}</a>
          </>
        ) : null}
      </footer>
    </div>
  );
}
