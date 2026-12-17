import { makeT, SERVER_EN } from '@meshwiki/schema';
import { UI_EN } from './i18n.en';

/**
 * 共用界面（知识库、分享页）的文字：t 翻译固定文字；tx 翻译服务器返回的文字。
 * 注意：本文件不能依赖 React——服务器经 @meshwiki/share 使用 genui / text 等纯逻辑部分，生产环境不安装 React。
 * 切换语言时重新渲染的 useLang 在 ./lang-hook。
 */
export const { t, tx } = makeT([UI_EN, SERVER_EN]);
