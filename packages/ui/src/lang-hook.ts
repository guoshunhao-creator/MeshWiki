import { useSyncExternalStore } from 'react';
import { langStore } from '@meshwiki/schema';

/** 当前界面语言（切换时重新渲染） */
export const useLang = () => useSyncExternalStore(langStore.subscribe, langStore.get);
