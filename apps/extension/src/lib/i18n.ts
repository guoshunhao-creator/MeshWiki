import { isLang, LANG_KEY, langStore, makeT, SERVER_EN, SERVER_VALUES, type Lang } from '@meshwiki/schema';
import { UI_EN } from '@meshwiki/ui/i18n-en';
import { EXT_EN, EXT_VALUES } from './i18n.en';

/** 扩展的界面文字：t 翻译固定文字；tx 翻译服务器返回或已保存的文字（错误提示、采集日志等） */
export const { t, tx } = makeT([EXT_EN, UI_EN, SERVER_EN], [SERVER_VALUES, EXT_VALUES]);

/**
 * 语言选择保存在扩展存储（后台、内容脚本也能读取）；扩展页面另存一份在 localStorage，打开时同步读取不闪烁。
 * initLang：读取扩展存储并监听变化（任一页面切换语言，其他页面、后台、内容脚本随之切换）。
 */
export async function initLang(): Promise<void> {
  browser.storage.onChanged.addListener((changes, area) => {
    const v = changes[LANG_KEY]?.newValue;
    if (area === 'local' && isLang(v)) langStore.set(v, isPage());
  });
  const v = (await browser.storage.local.get(LANG_KEY))[LANG_KEY];
  if (isLang(v)) langStore.set(v, isPage());
}

/** 扩展自己的页面（侧边栏、知识库、分享编辑器）：可以写 localStorage；内容脚本不能写网页的存储 */
const isPage = () => typeof location !== 'undefined' && location.protocol === 'chrome-extension:';

/** 切换界面语言（扩展内所有页面生效） */
export async function setExtLang(lang: Lang): Promise<void> {
  langStore.set(lang, isPage());
  await browser.storage.local.set({ [LANG_KEY]: lang });
}
