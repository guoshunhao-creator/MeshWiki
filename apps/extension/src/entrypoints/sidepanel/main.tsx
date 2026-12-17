import { createRoot } from 'react-dom/client';
import { call } from '../../lib/bus';
import { App } from './App';
import { LangRoot } from '../../lib/lang-ui';
import './style.css';

// 打开时同步 MeshChat 存入的纪要（个人收件箱 → 本地知识库）
void call('inbox.sync', undefined).catch(() => {});

createRoot(document.getElementById('root')!).render(
  <LangRoot>
    <App />
  </LangRoot>,
);
