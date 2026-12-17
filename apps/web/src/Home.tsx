import type { ReactNode } from 'react';
import { t } from './i18n';
import { ProductMark } from '@meshwiki/ui';
import { api } from './cloud/api';
import { useMe } from './cloud/CloudApp';
import { AvatarMenu } from './cloud/Account';
import { LangToggle } from './Lang';

/**
 * 站点首页（/）：Mesh 品牌落地页。
 * 顶栏：品牌、页内导航、语言、管理后台（管理员）、头像菜单或登录 / 注册；
 * 正文：主标语 + 两个产品入口 + 功能亮点 + 三步上手 + 结尾号召。未登录也能看，登录状态只影响按钮。
 */
export function HomePage() {
  const { me, reload } = useMe();
  const signedIn = !!me;
  const logout = async () => {
    await api('POST', '/v1/auth/logout').catch(() => {});
    await reload();
  };
  // 登录 / 注册后回到首页
  const loginHref = '/app?next=%2F';
  const registerHref = '/app?mode=register&next=%2F';
  const navLink = 'rounded-md px-3 py-1.5 text-sm text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-100';
  const btnPrimary = 'inline-flex items-center justify-center gap-2 rounded-full bg-sky-600 px-5 py-2.5 text-sm font-medium text-white shadow-sm shadow-sky-600/25 hover:bg-sky-700';
  const btnGhost = 'inline-flex items-center justify-center gap-2 rounded-full border border-zinc-300 bg-white/70 px-5 py-2.5 text-sm font-medium text-zinc-800 hover:border-sky-400 hover:text-sky-700 dark:border-zinc-700 dark:bg-zinc-900/60 dark:text-zinc-100 dark:hover:border-sky-600 dark:hover:text-sky-300';
  return (
    <div className="mw-canvas min-h-screen text-zinc-900 dark:text-zinc-100">
      {/* 顶栏 */}
      <header className="mw-topbar sticky top-0 z-30">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-2 px-4 sm:px-6">
          <a href="/" className="mr-2 flex shrink-0 items-center gap-2">
            <MeshLogo size={28} />
            <span className="text-[17px] font-semibold tracking-tight">Mesh</span>
          </a>
          <nav className="hidden items-center md:flex">
            <a href="#products" className={navLink}>
              {t('产品')}
            </a>
            <a href="#features" className={navLink}>
              {t('功能')}
            </a>
            <a href="#how" className={navLink}>
              {t('如何开始')}
            </a>
            <a href="/app#/plan" className={navLink}>
              {t('套餐')}
            </a>
            <a href="/install" className={navLink}>
              {t('下载扩展')}
            </a>
          </nav>
          <span className="ml-auto" />
          <LangToggle signedIn={signedIn} />
          {me?.account.is_admin ? (
            <a href="/admin" className="hidden items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm text-zinc-600 hover:bg-zinc-100 sm:inline-flex dark:text-zinc-400 dark:hover:bg-zinc-900">
              <svg viewBox="0 0 24 24" width={15} height={15} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinejoin="round">
                <path d="M12 3l8 4v5c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V7l8-4z" />
              </svg>
              {t('管理后台')}
            </a>
          ) : null}
          {me === undefined ? (
            <span className="h-[30px] w-[30px]" />
          ) : me ? (
            <>
              <a href="/chat" className="hidden rounded-full bg-sky-600 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-sky-700 sm:inline-block">
                {t('进入 MeshChat')}
              </a>
              <AvatarMenu me={me} base="/app" onLogout={() => void logout()} onChanged={() => void reload()} />
            </>
          ) : (
            <>
              <a href={loginHref} className={navLink}>
                {t('登录')}
              </a>
              <a href={registerHref} className="rounded-full bg-sky-600 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-sky-700">
                {t('免费注册')}
              </a>
            </>
          )}
        </div>
      </header>

      {/* 主视觉 */}
      <section className="relative overflow-hidden">
        <div aria-hidden="true" className="pointer-events-none absolute inset-0">
          <div className="absolute -top-40 left-1/2 h-[36rem] w-[60rem] -translate-x-1/2 rounded-full bg-sky-400/20 blur-3xl dark:bg-sky-600/15" />
          <MeshBackdrop />
        </div>
        <div className="relative mx-auto grid max-w-6xl items-center gap-12 px-4 pt-16 pb-20 sm:px-6 lg:grid-cols-[1.1fr_1fr] lg:pt-24 lg:pb-28">
          <div>
            <span className="inline-flex items-center gap-2 rounded-full border border-sky-200 bg-sky-50/80 px-3 py-1 text-xs font-medium text-sky-700 dark:border-sky-900 dark:bg-sky-950/50 dark:text-sky-300">
              <span className="h-1.5 w-1.5 rounded-full bg-sky-500" />
              {t('一个账号 · 两款 AI 产品')}
            </span>
            <h1 className="mt-5 text-4xl leading-[1.15] font-bold tracking-tight sm:text-5xl lg:text-[3.4rem]">
              {t('人与 AI 同群共创，')}
              <br />
              <span className="bg-gradient-to-r from-sky-500 to-sky-800 bg-clip-text text-transparent dark:from-sky-300 dark:to-sky-500">{t('每一次对话都算数')}</span>
            </h1>
            <p className="mt-5 max-w-xl text-base leading-relaxed text-zinc-600 sm:text-lg dark:text-zinc-400">
              {t('MeshChat 让 AI 加入你的群聊与会议；MeshWiki 把散落各处的 AI 问答，织成一张属于你的知识网。')}
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              {me ? (
                <>
                  <a href="/chat" className={btnPrimary}>
                    <ProductMark product="chat" size={18} plain /> {t('进入 MeshChat')}
                  </a>
                  <a href="/app" className={btnGhost}>
                    <ProductMark product="wiki" size={18} plain /> {t('打开我的知识库')}
                  </a>
                </>
              ) : (
                <>
                  <a href={registerHref} className={btnPrimary}>
                    {t('免费开始')} <span aria-hidden="true">→</span>
                  </a>
                  <a href="#products" className={btnGhost}>
                    {t('了解产品')}
                  </a>
                </>
              )}
            </div>
            <p className="mt-4 text-xs text-zinc-500 dark:text-zinc-500">{me ? t`欢迎回来，${me.account.display_name}` : t('注册即送 MESH豆 · 无需信用卡 · 手机电脑都能用')}</p>
          </div>
          <ChatPreview />
        </div>
      </section>

      {/* 两个产品 */}
      <section id="products" className="scroll-mt-16 border-t border-zinc-200/70 bg-white/60 py-20 dark:border-zinc-800/70 dark:bg-zinc-950/40">
        <div className="mx-auto max-w-6xl px-4 sm:px-6">
          <SectionHead eyebrow={t('产品')} title={t('说过的话，问过的事，都不再白费')} sub={t('两款产品共用一个账号，各自好用，合在一起更强。')} />
          <div className="mt-12 grid gap-6 md:grid-cols-2">
            <ProductCard
              product="chat"
              href="/chat"
              name="MeshChat"
              slogan={t('不再一个人对着 AI 提问')}
              desc={t('微信群式的多人 AI 群聊：拉上同事朋友，@AI 一起讨论；开会时实时听写，散会就有纪要。')}
              points={[t('群里 @AI，@角色名 请不同专家回答'), t('会议听写，自动区分发言人'), t('一键生成会议纪要'), t('联网搜索，回答附来源')]}
              cta={me ? t('进入 MeshChat') : t('免费试用 MeshChat')}
            />
            <ProductCard
              product="wiki"
              href="/app"
              name="MeshWiki"
              slogan={t('你问过的，永远不会丢')}
              desc={t('浏览器扩展自动保存你在 ChatGPT、Claude、Gemini 里的问答，整理成可搜索的个人百科，并能一键分享给团队。')}
              points={[t('自动保存，无需复制粘贴'), t('按领域、主题自动归类'), t('全文 + 语义混合搜索'), t('分享链接自动打码敏感信息')]}
              cta={me ? t('打开我的知识库') : t('了解 MeshWiki')}
            />
          </div>
        </div>
      </section>

      {/* 功能亮点 */}
      <section id="features" className="scroll-mt-16 py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6">
          <SectionHead eyebrow={t('功能')} title={t('让 AI 真正成为团队的一员')} sub={t('从一句提问，到一场会议，再到一整个知识库。')} />
          <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Feature icon="M5.5 7.8C5.5 6.8 6.3 6 7.3 6h9.4c1 0 1.8.8 1.8 1.8v6.4c0 1-.8 1.8-1.8 1.8H11l-3.6 2.7V16h-.1c-1 0-1.8-.8-1.8-1.8z" title={t('群里 @AI')} desc={t('AI 像同事一样参与讨论，看得懂上下文，接得住话。')} />
            <Feature icon="M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3" title={t('会议听写与纪要')} desc={t('线下开会实时转文字，自动区分发言人，散会即出纪要。')} />
            <Feature icon="M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M17 11a2.5 2.5 0 1 0 0-5M21 20c0-2.6-1.6-4.8-4-5.6" title={t('多位 AI 角色')} desc={t('产品经理、律师、翻译……为不同问题请出合适的专家。')} />
            <Feature icon="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z" title={t('联网搜索')} desc={t('回答结合最新网页信息，并附上来源，可追溯、可核对。')} />
            <Feature icon="M7 8.5 12 6l5 2.5M7 8.5v7l5 2.5 5-2.5v-7M12 11v7M7 8.5l5 2.5 5-2.5" title={t('AI 问答自动成库')} desc={t('ChatGPT、Claude、Gemini 的对话自动收集，按主题整理成百科。')} />
            <Feature icon="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7M16 6l-4-4-4 4M12 2v13" title={t('安全分享与协作')} desc={t('一键生成分享链接，敏感信息自动打码；团队工作区集中共享。')} />
          </div>
        </div>
      </section>

      {/* 三步上手 */}
      <section id="how" className="scroll-mt-16 border-y border-zinc-200/70 bg-white/60 py-20 dark:border-zinc-800/70 dark:bg-zinc-950/40">
        <div className="mx-auto max-w-6xl px-4 sm:px-6">
          <SectionHead eyebrow={t('如何开始')} title={t('三步，让知识开始流动')} />
          <ol className="mt-12 grid gap-6 md:grid-cols-3">
            <Step n={1} title={t('建群，拉人')} desc={t('注册后在 MeshChat 建一个群，把邀请链接或二维码发给伙伴。')} />
            <Step n={2} title={t('@AI，一起讨论')} desc={t('有问题直接 @AI；开会时打开听写，让 AI 帮你记。')} />
            <Step n={3} title={t('沉淀，复用')} desc={t('纪要与 AI 问答留在你的知识库里，随时搜索、随时分享。')} />
          </ol>
        </div>
      </section>

      {/* 结尾号召 */}
      <section className="py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6">
          <div className="relative overflow-hidden rounded-3xl bg-gradient-to-r from-sky-600 to-sky-800 px-6 py-14 text-center text-white shadow-xl shadow-sky-900/20 sm:px-12">
            <MeshBackdrop light />
            <h2 className="relative text-3xl font-bold tracking-tight sm:text-4xl">{t('把人、AI 与知识，织成一张网')}</h2>
            <p className="relative mx-auto mt-4 max-w-xl text-sky-100">{t('注册即送 MESH豆；邀请好友加入，你和好友都能得豆。')}</p>
            <div className="relative mt-8 flex flex-wrap justify-center gap-3">
              {me ? (
                <>
                  <a href="/chat" className="rounded-full bg-white px-6 py-2.5 text-sm font-semibold text-sky-700 shadow hover:bg-sky-50">
                    {t('进入 MeshChat')}
                  </a>
                  <a href="/app#/beans" className="rounded-full border border-white/40 px-6 py-2.5 text-sm font-medium text-white hover:bg-white/10">
                    {t('邀请好友得豆')}
                  </a>
                </>
              ) : (
                <>
                  <a href={registerHref} className="rounded-full bg-white px-6 py-2.5 text-sm font-semibold text-sky-700 shadow hover:bg-sky-50">
                    {t('免费注册')}
                  </a>
                  <a href={loginHref} className="rounded-full border border-white/40 px-6 py-2.5 text-sm font-medium text-white hover:bg-white/10">
                    {t('已有账号？登录')}
                  </a>
                </>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* 页脚 */}
      <footer className="border-t border-zinc-200 py-10 text-sm dark:border-zinc-800">
        <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 sm:flex-row sm:items-start sm:justify-between sm:px-6">
          <div>
            <div className="flex items-center gap-2">
              <MeshLogo size={22} />
              <span className="font-semibold">Mesh</span>
            </div>
            <p className="mt-2 max-w-xs text-xs text-zinc-500">{t('人与 AI 同群共创，每一次对话都算数。')}</p>
          </div>
          <div className="flex flex-wrap gap-x-10 gap-y-4 text-zinc-600 dark:text-zinc-400">
            <FooterCol title={t('产品')}>
              <a href="/chat" className="hover:text-sky-700 dark:hover:text-sky-300">MeshChat</a>
              <a href="/app" className="hover:text-sky-700 dark:hover:text-sky-300">MeshWiki</a>
              <a href="/install" className="hover:text-sky-700 dark:hover:text-sky-300">{t('浏览器扩展')}</a>
            </FooterCol>
            <FooterCol title={t('账号')}>
              {me ? (
                <>
                  <a href="/app#/account" className="hover:text-sky-700 dark:hover:text-sky-300">{t('账号管理')}</a>
                  <a href="/app#/plan" className="hover:text-sky-700 dark:hover:text-sky-300">{t('套餐与用量')}</a>
                  <a href="/app#/beans" className="hover:text-sky-700 dark:hover:text-sky-300">{t('MESH豆与邀请')}</a>
                  {me.account.is_admin ? (
                    <a href="/admin" className="hover:text-sky-700 dark:hover:text-sky-300">{t('管理后台')}</a>
                  ) : null}
                </>
              ) : (
                <>
                  <a href={loginHref} className="hover:text-sky-700 dark:hover:text-sky-300">{t('登录')}</a>
                  <a href={registerHref} className="hover:text-sky-700 dark:hover:text-sky-300">{t('免费注册')}</a>
                </>
              )}
            </FooterCol>
          </div>
        </div>
        <div className="mx-auto mt-8 max-w-6xl px-4 text-xs text-zinc-400 sm:px-6">© {new Date().getFullYear()} Mesh</div>
      </footer>
    </div>
  );
}

/** Mesh 品牌标识：三个相连的节点 */
function MeshLogo({ size }: { size: number }) {
  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0 items-center justify-center bg-gradient-to-br from-sky-500 to-sky-700 text-white shadow-sm"
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.3) }}
    >
      <svg viewBox="0 0 24 24" width={size * 0.72} height={size * 0.72} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round">
        <path d="M7 16.5 12 7l5 9.5zM7 16.5h10" />
        <circle cx="12" cy="7" r="2" fill="currentColor" stroke="none" />
        <circle cx="7" cy="16.5" r="2" fill="currentColor" stroke="none" />
        <circle cx="17" cy="16.5" r="2" fill="currentColor" stroke="none" />
      </svg>
    </span>
  );
}

/** 背景里的网状装饰（节点与连线） */
function MeshBackdrop({ light = false }: { light?: boolean }) {
  const pts: Array<[number, number]> = [
    [60, 80], [220, 40], [380, 120], [540, 60], [700, 140], [860, 70], [1020, 130], [1160, 50],
    [130, 240], [300, 280], [470, 230], [640, 300], [800, 250], [960, 310], [1120, 240],
  ];
  const lines: Array<[number, number]> = [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [0, 8], [8, 9], [9, 10], [10, 11], [11, 12], [12, 13], [13, 14], [2, 10], [4, 12], [6, 14], [1, 9], [3, 11], [5, 13]];
  return (
    <svg aria-hidden="true" viewBox="0 0 1200 340" preserveAspectRatio="xMidYMid slice" className={`pointer-events-none absolute inset-0 h-full w-full ${light ? 'text-white/15' : 'text-sky-500/15 dark:text-sky-400/10'}`}>
      {lines.map(([a, b]) => (
        <line key={`${a}-${b}`} x1={pts[a]![0]} y1={pts[a]![1]} x2={pts[b]![0]} y2={pts[b]![1]} stroke="currentColor" strokeWidth={1} />
      ))}
      {pts.map(([x, y]) => (
        <circle key={`${x}-${y}`} cx={x} cy={y} r={3} fill="currentColor" />
      ))}
    </svg>
  );
}

/** 主视觉右侧：一段示意的群聊 */
function ChatPreview() {
  const bubble = 'rounded-2xl px-3.5 py-2 text-sm leading-relaxed';
  return (
    <div className="relative mx-auto w-full max-w-md">
      <div className="mw-card overflow-hidden rounded-2xl shadow-2xl shadow-sky-900/10">
        <div className="flex items-center gap-2 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
          <ProductMark product="chat" size={22} />
          <span className="text-sm font-semibold">{t('新品发布筹备群')}</span>
          <span className="ml-auto text-xs text-zinc-400">{t('5 人 · AI')}</span>
        </div>
        <div className="space-y-3 px-4 py-4">
          <Msg who={t('小林')} color="bg-amber-400">
            <div className={`${bubble} bg-zinc-100 dark:bg-zinc-800`}>{t('下周发布会的流程谁来排一下？')}</div>
          </Msg>
          <Msg who={t('阿杰')} color="bg-emerald-500">
            <div className={`${bubble} bg-zinc-100 dark:bg-zinc-800`}>
              <span className="font-medium text-sky-700 dark:text-sky-300">@AI</span> {t('根据刚才的讨论列个时间表')}
            </div>
          </Msg>
          <Msg who="AI" ai>
            <div className={`${bubble} border border-sky-200 bg-sky-50 dark:border-sky-900 dark:bg-sky-950/50`}>
              <div>{t('好的，按大家的讨论整理如下：')}</div>
              <ul className="mt-1 space-y-0.5 text-[13px] text-zinc-600 dark:text-zinc-300">
                <li>09:30 {t('签到与暖场')}</li>
                <li>10:00 {t('产品亮相与演示')}</li>
                <li>10:40 {t('媒体问答')}</li>
              </ul>
            </div>
          </Msg>
        </div>
      </div>
      <div className="mw-card absolute -bottom-5 -left-4 flex items-center gap-2 rounded-xl px-3 py-2 text-xs shadow-lg sm:-left-8">
        <span className="relative flex h-2.5 w-2.5">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-400 opacity-60" />
          <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-red-500" />
        </span>
        {t('会议听写中 · 已转写 1,284 字')}
      </div>
      <div className="mw-card absolute -top-4 -right-3 flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs shadow-lg sm:-right-6">
        <span className="text-emerald-600 dark:text-emerald-400">✓</span>
        {t('会议纪要已生成')}
      </div>
    </div>
  );
}

function Msg({ who, color, ai = false, children }: { who: string; color?: string; ai?: boolean; children: ReactNode }) {
  return (
    <div className="flex items-start gap-2.5">
      {ai ? (
        <ProductMark product="chat" size={28} />
      ) : (
        <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white ${color}`}>{Array.from(who)[0]}</span>
      )}
      <div className="min-w-0">
        <div className="mb-0.5 text-[11px] text-zinc-400">{who}</div>
        {children}
      </div>
    </div>
  );
}

function SectionHead({ eyebrow, title, sub }: { eyebrow: string; title: string; sub?: string }) {
  return (
    <div className="mx-auto max-w-2xl text-center">
      <div className="text-xs font-semibold tracking-widest text-sky-600 uppercase dark:text-sky-400">{eyebrow}</div>
      <h2 className="mt-3 text-3xl font-bold tracking-tight sm:text-4xl">{title}</h2>
      {sub ? <p className="mt-3 text-zinc-600 dark:text-zinc-400">{sub}</p> : null}
    </div>
  );
}

function ProductCard({ product, href, name, slogan, desc, points, cta }: { product: 'chat' | 'wiki'; href: string; name: string; slogan: string; desc: string; points: string[]; cta: string }) {
  return (
    <a href={href} className="group mw-card flex flex-col rounded-2xl p-7 transition hover:-translate-y-0.5 hover:border-sky-300 hover:shadow-xl hover:shadow-sky-900/10 dark:hover:border-sky-800">
      <div className="flex items-center gap-3">
        <ProductMark product={product} size={44} />
        <div>
          <div className="text-lg font-semibold">{name}</div>
          <div className="text-sm text-sky-700 dark:text-sky-300">{slogan}</div>
        </div>
      </div>
      <p className="mt-5 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">{desc}</p>
      <ul className="mt-5 grid gap-2 text-sm sm:grid-cols-2">
        {points.map((p) => (
          <li key={p} className="flex items-start gap-2">
            <span className="mt-0.5 text-sky-600 dark:text-sky-400">✓</span>
            <span>{p}</span>
          </li>
        ))}
      </ul>
      <span className="mt-7 inline-flex items-center gap-1 text-sm font-medium text-sky-700 dark:text-sky-300">
        {cta} <span className="transition group-hover:translate-x-0.5">→</span>
      </span>
    </a>
  );
}

function Feature({ icon, title, desc }: { icon: string; title: string; desc: string }) {
  return (
    <div className="mw-card rounded-2xl p-6">
      <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300">
        <svg viewBox="0 0 24 24" width={20} height={20} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
          <path d={icon} />
        </svg>
      </span>
      <div className="mt-4 font-semibold">{title}</div>
      <p className="mt-1.5 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">{desc}</p>
    </div>
  );
}

function Step({ n, title, desc }: { n: number; title: string; desc: string }) {
  return (
    <li className="relative">
      <span className="flex h-10 w-10 items-center justify-center rounded-full bg-sky-600 text-sm font-bold text-white shadow-md shadow-sky-600/30">{n}</span>
      <div className="mt-4 text-lg font-semibold">{title}</div>
      <p className="mt-1.5 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">{desc}</p>
    </li>
  );
}

function FooterCol({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="text-xs font-semibold tracking-wider text-zinc-900 uppercase dark:text-zinc-100">{title}</div>
      {children}
    </div>
  );
}
