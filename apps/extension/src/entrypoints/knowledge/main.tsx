import { useState } from 'react';
import { t } from '../../lib/i18n';
import { createRoot } from 'react-dom/client';
import { call } from '../../lib/bus';
import { DexieRepository } from '@meshwiki/storage';
import { KnowledgeApp, StoreProvider } from '@meshwiki/ui';
import { createLocalStore } from '../../lib/local-store';
import { openShare, openShareTopic } from '../../lib/open-knowledge';
import { describeSearchStatus } from '../../lib/search-status';
import { useSearchStatus } from '../../lib/use-search-status';
import { AccountAvatar } from '../../account/AccountUI';
import { openCloud } from '../../lib/account';
import { LangRoot, LangToggle } from '../../lib/lang-ui';
import './style.css';

const BTN = 'rounded-md border border-zinc-200 bg-white px-2.5 py-1 text-xs whitespace-nowrap hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:bg-zinc-800';

/** 导出知识库为 JSON（备份；也用于检索评测） */
function ExportButton() {
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    try {
      const data = await new DexieRepository().exportAll();
      const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `meshwiki-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    } finally {
      setBusy(false);
    }
  }
  return (
    <button className={BTN} disabled={busy} onClick={() => void run()} title={t('导出全部来源与问答为 JSON 文件（不含已删除内容）')}>
      {busy ? t('导出中…') : t('导出')}
    </button>
  );
}

function App() {
  const status = useSearchStatus();
  return (
    <KnowledgeApp
      searchHint={describeSearchStatus(status)}
      onShare={(id) => void openShare(id)}
      onShareTopic={(id) => void openShareTopic(id)}
      brandOther={{ onClick: (e) => (e.preventDefault(), void openCloud('/chat')) }}
      headerActions={
        <>
          <ExportButton />
          <a href={`${browser.runtime.getURL('/share.html')}#/mine`} className={BTN}>
            {t('我的分享')}
          </a>
          <LangToggle />
          <AccountAvatar />
        </>
      }
    />
  );
}

// 打开时同步 MeshChat 存入的纪要（个人收件箱 → 本地知识库）
void call('inbox.sync', undefined).catch(() => {});

createRoot(document.getElementById('root')!).render(
  <LangRoot>
    <StoreProvider store={createLocalStore()}>
      <App />
    </StoreProvider>
  </LangRoot>,
);
