import { useEffect, useState } from 'react';
import { t } from '../../lib/i18n';
import { createRoot } from 'react-dom/client';
import { StoreProvider } from '@meshwiki/ui';
import { createLocalStore } from '../../lib/local-store';
import { MyShares } from '../../share/MyShares';
import { ShareEditor, TopicShareEditor } from '../../share/ShareEditor';
import { LangRoot } from '../../lib/lang-ui';
import './style.css';

/** 路由：#/source/<id> 分享编辑器；#/topic/<id> 从主题分享；#/mine 我的分享 */
function readId() {
  if (location.hash.startsWith('#/mine')) return 'mine';
  const tp = /^#\/topic\/([^/?#]+)/.exec(location.hash);
  if (tp?.[1]) return `topic:${decodeURIComponent(tp[1])}`;
  const m = /^#\/source\/([^/?#]+)/.exec(location.hash);
  return m?.[1] ? decodeURIComponent(m[1]) : null;
}

function Page() {
  const [id, setId] = useState(readId);
  useEffect(() => {
    const on = () => setId(readId());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  useEffect(() => {
    if (id === 'mine') document.title = t('我的分享 · MeshWiki');
  }, [id]);
  if (id === 'mine') return <MyShares />;
  if (id?.startsWith('topic:')) return <TopicShareEditor key={id} topicId={id.slice(6)} />;
  return <ShareEditor key={id ?? ''} sourceId={id} />;
}

createRoot(document.getElementById('root')!).render(
  <LangRoot keepState>
    <StoreProvider store={createLocalStore()}>
      <Page />
    </StoreProvider>
  </LangRoot>,
);
