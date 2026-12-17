import { makeT, SERVER_EN } from '@meshwiki/schema';
import { UI_EN } from '@meshwiki/ui/i18n-en';
import { EN } from './i18n.en';

/** 云端网页与分享页的文字：t 翻译固定文字；tx 翻译服务器返回的文字（错误提示、套餐名称等） */
export const { t, tx } = makeT([EN, UI_EN, SERVER_EN]);
