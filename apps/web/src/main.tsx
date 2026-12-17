import { createRoot } from 'react-dom/client';
import { initTheme, startActivityPing, useLang } from '@meshwiki/ui';
import { SHARE_PAGE_DATA_ID, type SharePageData } from '@meshwiki/schema';
import { SharePage } from './SharePage';
import { CloudApp, JoinPage } from './cloud/CloudApp';
import { AccountCenterApp } from './cloud/AccountCenter';
import { AdminApp } from './cloud/Admin';
import { HomePage } from './Home';
import './style.css';

/** 读取服务器注入的数据；本地调试（vite dev）时没有注入，则按地址栏的 /s/<id> 加载 */
function initialData(): SharePageData {
  const el = document.getElementById(SHARE_PAGE_DATA_ID);
  if (el?.textContent) {
    try {
      return JSON.parse(el.textContent) as SharePageData;
    } catch {
      /* 落到下面 */
    }
  }
  const id = /^\/s\/([0-9A-Za-z]{6,20})$/.exec(location.pathname)?.[1];
  return id ? { status: 'locked', id, url: location.href } : { status: 'missing' };
}

initTheme();
const root = document.getElementById('root')!;
root.replaceChildren();
// 同一个前端：/ 为站点首页；/s/<id> 为分享页；/app 为云端网页；/account 为“我的账号”（MeshChat 嵌入弹窗）；/admin 为管理后台；/join/<邀请码> 为加入团队
const join = /^\/join\/([0-9A-Za-z]{16})$/.exec(location.pathname)?.[1];
const data = initialData();
// 有效停留心跳（统计用）：只在云端网页 /app
if (location.pathname === '/app' || (data.status === 'app' && location.pathname !== '/')) startActivityPing('web');
/** 切换界面语言时整页重新渲染 */
function Root() {
  const lang = useLang();
  document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
  const path = location.pathname;
  return (
    <div key={lang}>
      {join ? <JoinPage code={join} /> : path === '/' ? <HomePage /> : path === '/account' ? <AccountCenterApp /> : path === '/admin' ? <AdminApp /> : data.status === 'app' || path === '/app' ? <CloudApp /> : <SharePage initial={data} />}
    </div>
  );
}
createRoot(root).render(<Root />);
