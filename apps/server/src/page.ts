import { MODE_KEY, SHARE_PAGE_DATA_ID, THEME_IDS, THEME_KEY, type Lang, type SharePageData, type ShareSnapshot } from '@meshwiki/schema';

/**
 * 分享页 HTML（M3d）。
 * - 有前端构建产物（apps/web/dist/index.html）时：在模板标记处注入
 *   ① 标题与链接预览信息（Open Graph，粘贴到聊天软件时显示卡片）；
 *   ② 页面数据 JSON（前端直接用，不必再请求）；
 *   ③ 纯文字预渲染（脚本加载前、或浏览器禁用脚本时也能读到内容）。
 *   前端加载后用与扩展预览相同的组件重新渲染（排版、代码高亮、公式、ChatGPT 组件）。
 * - 没有构建产物时（未构建或测试）：只输出纯文字页面。
 * 带密码的分享不注入任何内容（包括标题），输入密码后由前端请求。
 */

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** JSON 放进 <script> 时防止提前闭合（</script>）与行分隔符问题 */
const jsonForScript = (v: unknown) =>
  JSON.stringify(v)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/[\u2028\u2029]/g, (c) => (c === '\u2028' ? '\\u2028' : '\\u2029'));

const SITE = 'MeshWiki';
const TAGLINE = '把日常 AI 问答整理成个人百科';
const TAGLINE_EN = 'Turn your everyday AI Q&A into a personal wiki';
const htmlLang = (lang: Lang) => (lang === 'en' ? 'en' : 'zh-CN');

/** 链接预览的摘要：分享者说明优先，否则取第一个问题；去掉常见 Markdown 符号 */
export function describeSnapshot(s: ShareSnapshot, max = 120): string {
  const first = s.note_md.trim() || s.items.find((i) => i.role === 'user')?.content_md || s.items[0]?.content_md || '';
  const plain = first
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > max ? `${plain.slice(0, max - 1)}…` : plain;
}

function headTags(d: SharePageData): string {
  let title: string;
  let desc: string;
  let url: string | null = null;
  if (d.status === 'active') {
    title = d.snapshot.title;
    desc = describeSnapshot(d.snapshot) || TAGLINE;
    url = d.url;
  } else if (d.status === 'locked') {
    title = '带密码的分享';
    desc = '打开链接并输入访问密码查看';
    url = d.url;
  } else {
    title = '分享不可用';
    desc = TAGLINE;
  }
  const meta = [
    `<title>${esc(title)} · ${SITE}</title>`,
    `<meta name="description" content="${esc(desc)}">`,
    `<meta property="og:site_name" content="${SITE}">`,
    `<meta property="og:type" content="article">`,
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(desc)}">`,
    url ? `<meta property="og:url" content="${esc(url)}">` : '',
    `<meta name="twitter:card" content="summary">`,
    `<script type="application/json" id="${SHARE_PAGE_DATA_ID}">${jsonForScript(d)}</script>`,
  ];
  return meta.filter(Boolean).join('\n    ');
}

function roleLabel(it: ShareSnapshot['items'][number], en: boolean) {
  if (it.role === 'user') return en ? 'Question' : '提问';
  if (it.role === 'web_excerpt') return `${en ? 'Excerpt' : '摘录'}${it.author ? ` · ${esc(it.author)}` : ''}`;
  return `${en ? 'Answer' : '回答'}${it.model_name ? ` · ${esc(it.model_name)}` : ''}`;
}

/** 纯文字预渲染（内容全部转义） */
function plainBody(d: SharePageData, lang: Lang): string {
  const en = lang === 'en';
  if (d.status === 'locked')
    return en
      ? `<h1>Access password required</h1><p>This share is password-protected. Enable JavaScript in your browser and enter the password to view it.</p>`
      : `<h1>需要访问密码</h1><p>此分享设置了访问密码，请在浏览器中启用脚本后输入密码查看。</p>`;
  if (d.status !== 'active') {
    const msg = en
      ? d.status === 'revoked'
        ? 'The sharer has revoked this share.'
        : d.status === 'expired'
          ? 'This share has expired.'
          : 'Share not found. Please check that the link is complete.'
      : d.status === 'revoked'
        ? '分享者已撤销此分享。'
        : d.status === 'expired'
          ? '此分享已过期。'
          : '分享不存在，请检查链接是否完整。';
    return `<h1>${en ? 'Share unavailable' : '分享不可用'}</h1><p>${msg}</p>`;
  }
  const s = d.snapshot;
  const items = s.items
    .map((it) => `<div class="role">${roleLabel(it, en)}</div><div class="${it.role === 'user' ? 'q' : 'a'}">${esc(it.content_md)}</div>`)
    .join('');
  return `<h1>${esc(s.title)}</h1><div class="meta">${en ? `${s.items.length} item${s.items.length === 1 ? '' : 's'}` : `${s.items.length} 条内容`}</div>${s.note_md ? `<div class="note">${esc(s.note_md)}</div>` : ''}${items}`;
}

const FALLBACK_STYLE = `body{margin:0;background:#fff;color:#18181b;font:15px/1.7 system-ui,-apple-system,'PingFang SC','Microsoft YaHei',sans-serif}
.mw-pre{max-width:760px;margin:0 auto;padding:32px 20px}h1{font-size:24px;line-height:1.35;margin:0 0 8px}
.meta,.role,footer{color:#71717a;font-size:13px}.role{margin:22px 0 6px}.note{border-left:4px solid #38bdf8;padding:8px 14px;margin:16px 0 24px}
.q{background:#eef2ff;border-left:4px solid #6366f1;border-radius:0 12px 12px 0;padding:12px 16px;font-weight:600}.q,.a,.note{white-space:pre-wrap;word-break:break-word}footer{margin-top:40px}
@media (prefers-color-scheme:dark){body{background:#09090b;color:#e4e4e7}.q{background:#1e1b4b66;border-color:#818cf8}}`;

/**
 * @param template 前端构建产物 index.html 的内容（含 <!--mw-head--> 与 <!--mw-body--> 标记）；缺省时输出纯文字页面
 */
export function renderSharePage(d: SharePageData, template?: string, lang: Lang = 'zh'): string {
  const body = `<div class="mw-pre">${plainBody(d, lang)}</div>`;
  if (template?.includes('<!--mw-head-->') && template.includes('<!--mw-body-->')) {
    // 用函数替换，避免内容中的 $& 等被当作替换模式
    return template.replace('<!--mw-head-->', () => headTags(d)).replace('<!--mw-body-->', () => body);
  }
  return `<!doctype html><html lang="${htmlLang(lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">${headTags(d)}<style>${FALLBACK_STYLE}</style></head><body>${body.replace(/<\/div>$/, `<footer>${SITE} · ${lang === 'en' ? TAGLINE_EN : TAGLINE}</footer></div>`)}</body></html>`;
}

/**
 * 页面风格的启动脚本（/theme-boot.js，前端 index.html 在 <head> 里同步加载）：
 * 在页面显示前按保存的选择设置 <html data-theme> 与深色，避免先显示浅色再闪成深色。之后由前端 initTheme 接管。
 */
export const THEME_BOOT_JS = `(function(){try{var d=document.documentElement,s=localStorage,t=s.getItem(${JSON.stringify(THEME_KEY)}),m=s.getItem(${JSON.stringify(MODE_KEY)});if(${JSON.stringify(THEME_IDS)}.indexOf(t)<0)t='blue';if(m!=='light'&&m!=='dark')m=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';d.setAttribute('data-theme',t);if(m==='dark')d.classList.add('dark');}catch(e){}})();`;

/** 云端网页（/app、/join/…）：单页应用，服务器只给出外壳，内容由前端登录后加载 */
export function renderAppPage(template: string | undefined, title: string, lang: Lang = 'zh'): string {
  const body = `<div class="mw-pre"><h1>${esc(title)}</h1><p>${lang === 'en' ? 'Loading… (JavaScript required)' : '正在加载…（需要启用浏览器脚本）'}</p></div>`;
  const head = `<title>${esc(title)} · ${SITE}</title>\n    <script type="application/json" id="${SHARE_PAGE_DATA_ID}">{"status":"app"}</script>`;
  if (template?.includes('<!--mw-head-->') && template.includes('<!--mw-body-->')) {
    return template.replace('<!--mw-head-->', () => head).replace('<!--mw-body-->', () => body);
  }
  return `<!doctype html><html lang="${htmlLang(lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${head}<style>${FALLBACK_STYLE}</style></head><body>${body}</body></html>`;
}

/** 内置安装说明页（扩展上架 Chrome 商店前使用；上架后通过 INSTALL_URL 跳转到商店页） */
export function renderInstallPage(backTo: string | null, download: string | null = null, lang: Lang = 'zh'): string {
  const en = lang === 'en';
  const keep = en ? ', and unzip it into a permanent folder (do not delete or move it later);' : '，解压到一个固定的文件夹（之后不要删除或移动）；';
  const back = backTo
    ? en
      ? `<p><a href="${esc(backTo)}">← Back to the share</a> (after installing, return to the share page and it will be saved automatically)</p>`
      : `<p><a href="${esc(backTo)}">← 返回分享页</a>（安装后回到分享页，会自动保存这条分享）</p>`
    : '';
  const first = download
    ? `<li><a href="${esc(download)}">${en ? 'Download the beta package' : '下载测试版安装包'}</a>${keep}</li>`
    : `<li>${en ? 'Ask the sharer for the beta package' : '向分享者索取测试版安装包'}${keep}</li>`;
  const steps = en
    ? '<li>Open <code>chrome://extensions</code> and turn on “Developer mode” in the top-right corner;</li><li>Click “Load unpacked” and choose the unzipped folder;</li><li>Go back to the share page and click “Save to my knowledge base”.</li>'
    : '<li>打开 <code>chrome://extensions</code>，打开右上角“开发者模式”；</li><li>点“加载已解压的扩展程序”，选择解压后的文件夹；</li><li>回到分享页，点“保存到我的知识库”。</li>';
  const intro = en
    ? `<p>${SITE} is a Chrome extension: it saves your conversations in ChatGPT, Claude and Gemini, organizes them into a searchable personal knowledge base, and lets you share the best parts with others.</p>
<p>It is in beta and not yet on the Chrome Web Store, so install it manually (about 1 minute; desktop Chrome / Edge only):</p>`
    : `<p>${SITE} 是一个 Chrome 扩展：在 ChatGPT、Claude、Gemini 中提问后自动保存对话，整理成可搜索的个人知识库，并能把其中的精华分享给别人。</p>
<p>目前处于测试阶段，尚未上架 Chrome 应用商店，需要手动安装（约 1 分钟，仅支持电脑上的 Chrome / Edge）：</p>`;
  const tagline = en ? TAGLINE_EN : TAGLINE;
  return `<!doctype html><html lang="${htmlLang(lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${en ? 'Install' : '安装'} ${SITE}</title><style>${FALLBACK_STYLE}
ol{padding-left:1.3em}li{margin:.4em 0}a{color:#0369a1}</style></head><body><div class="mw-pre">
<h1>${en ? 'Install' : '安装'} ${SITE}</h1><p class="meta">${tagline}</p>
${intro}
<ol>${first}
${steps}</ol>
${back}<footer>${SITE} · ${tagline}</footer></div></body></html>`;
}

/** 首页标语（服务器预渲染、链接预览与前端共用同一句） */
const HOME_SLOGAN = '人与 AI 同群共创，每一次对话都算数';
const HOME_SLOGAN_EN = 'People and AI, thinking together — every conversation counts';
const HOME_DESC = 'MeshChat 让 AI 加入你的群聊与会议；MeshWiki 把散落各处的 AI 问答，织成一张属于你的知识网。';
const HOME_DESC_EN = 'MeshChat brings AI into your group chats and meetings; MeshWiki weaves your scattered AI conversations into a knowledge web of your own.';

/**
 * 站点首页（/）：有前端构建产物时由前端渲染完整落地页（顶栏、头像菜单、标语、产品入口），服务器只注入标题与预渲染文字；
 * 没有构建产物时（未构建或测试）输出下面的简版页面：标语 + 两个产品入口。
 */
export function renderHomePage(template?: string, lang: Lang = 'zh'): string {
  const en = lang === 'en';
  const slogan = en ? HOME_SLOGAN_EN : HOME_SLOGAN;
  const desc = en ? HOME_DESC_EN : HOME_DESC;
  const chatDesc = en ? 'Group chat with AI in the discussion: @AI to ask, one-click meeting notes' : '多人群聊，@AI 参与讨论，一键生成纪要';
  if (template?.includes('<!--mw-head-->') && template.includes('<!--mw-body-->')) {
    const head = `<title>Mesh · ${esc(slogan)}</title>
    <meta name="description" content="${esc(desc)}">
    <meta property="og:title" content="Mesh · ${esc(slogan)}">
    <meta property="og:description" content="${esc(desc)}">
    <script type="application/json" id="${SHARE_PAGE_DATA_ID}">{"status":"app"}</script>`;
    const body = `<div class="mw-pre"><h1>${esc(slogan)}</h1><p>${esc(desc)}</p><p><a href="/chat">MeshChat</a> · <a href="/app">MeshWiki</a></p></div>`;
    return template.replace('<!--mw-head-->', () => head).replace('<!--mw-body-->', () => body);
  }
  const WIKI = '<path d="M7 8.5 12 6l5 2.5M7 8.5v7l5 2.5 5-2.5v-7M12 11v7M7 8.5l5 2.5 5-2.5" fill="none" stroke="#fff" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"/>';
  const CHAT =
    '<path d="M5.5 7.8C5.5 6.8 6.3 6 7.3 6h9.4c1 0 1.8.8 1.8 1.8v6.4c0 1-.8 1.8-1.8 1.8H11l-3.6 2.7V16h-.1c-1 0-1.8-.8-1.8-1.8z" fill="none" stroke="#fff" stroke-width="1.7" stroke-linejoin="round"/><circle cx="9.3" cy="11" r="1" fill="#fff"/><circle cx="12" cy="11" r="1" fill="#fff"/><circle cx="14.7" cy="11" r="1" fill="#fff"/>';
  const card = (href: string, glyph: string, name: string, d: string) =>
    `<a class="card" href="${href}"><span class="mark"><svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true">${glyph}</svg></span><span class="name">${name} <span class="arrow">→</span></span><span class="desc">${esc(d)}</span></a>`;
  const style = `*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:2rem 1.25rem;font:15px/1.6 system-ui,-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;background:#f8fafc;color:#0f172a}
main{width:100%;max-width:44rem;text-align:center}h1{margin:0;font-size:1.6rem;letter-spacing:-.01em}.sub{margin:.5rem 0 2.25rem;color:#64748b}
.grid{display:grid;gap:1rem;grid-template-columns:repeat(auto-fit,minmax(15rem,1fr))}
.card{display:flex;flex-direction:column;align-items:center;gap:.5rem;padding:1.75rem 1.25rem;border:1px solid #e2e8f0;border-radius:1rem;background:#fff;color:inherit;text-decoration:none;box-shadow:0 1px 2px rgb(0 0 0/.04);transition:border-color .15s,box-shadow .15s,transform .15s}
.card:hover{border-color:#93c5fd;box-shadow:0 8px 24px -8px rgb(37 99 235/.25);transform:translateY(-2px)}
.mark{display:inline-flex;align-items:center;justify-content:center;width:52px;height:52px;border-radius:14px;background:linear-gradient(135deg,#3b82f6,#1d4ed8);box-shadow:inset 0 1px 0 rgb(255 255 255/.2)}
.name{font-size:1.15rem;font-weight:600}.arrow{color:#2563eb}.desc{color:#64748b;font-size:.9rem}
@media (prefers-color-scheme:dark){body{background:#020617;color:#e2e8f0}.sub,.desc{color:#94a3b8}.card{background:#0f172a;border-color:#1e293b}.card:hover{border-color:#1e40af}.arrow{color:#60a5fa}}`;
  return `<!doctype html><html lang="${htmlLang(lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Mesh · ${esc(slogan)}</title><meta name="robots" content="noindex,nofollow"><style>${style}</style></head><body><main>
<h1>${esc(slogan)}</h1><p class="sub">${esc(desc)}</p>
<div class="grid">${card('/chat', CHAT, 'MeshChat', chatDesc)}${card('/app', WIKI, 'MeshWiki', en ? TAGLINE_EN : TAGLINE)}</div>
</main></body></html>`;
}
