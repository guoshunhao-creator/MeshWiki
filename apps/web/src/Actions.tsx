import { useEffect, useState } from 'react';
import { t } from './i18n';
import type { ShareSnapshot } from '@meshwiki/schema';
import { followUpPrompt, snapshotToMarkdown } from '@meshwiki/share';
import { CopyButton, FollowUpMenu, PdfButton, snapshotDoc, TOOL_BTN, useToast } from '@meshwiki/ui';
import { onExtensionMessage, pendingSave, postToExtension, recordEvent, useExtension } from './bridge';

type Say = (text: string, error?: boolean, ms?: number) => void;

/** 分享页工具栏（固定在内容上方）：继续追问、保存到我的知识库、复制 */
export function useShareActions({ id, url, snapshot, password }: { id: string; url: string; snapshot: ShareSnapshot; password?: string }) {
  const { say, node } = useToast();
  const [guide, setGuide] = useState(false);
  const actions = (
    <>
      <FollowUpMenu getPrompt={() => followUpPrompt(snapshot)} say={say} onDone={() => recordEvent(id, 'followup')} />
      <SaveButton id={id} password={password} say={say} onNeedInstall={() => setGuide(true)} />
      <CopyButton label={t('复制为 Markdown')} okText={t('已复制为 Markdown')} say={say} getText={() => snapshotToMarkdown(snapshot, { link: url })} />
      <PdfButton getDoc={() => snapshotDoc(snapshot, { link: url })} />
      <CopyButton label={t('复制链接')} okText={t('已复制链接')} say={say} getText={() => url} />
    </>
  );
  const note = (
    <>
      {node}
      {guide ? <InstallGuide id={id} onClose={() => setGuide(false)} /> : null}
    </>
  );
  return { actions, note };
}

type SaveState = { kind: 'idle' } | { kind: 'saving' } | { kind: 'saved'; sourceId: string; created: boolean };

/** 保存到我的知识库：已安装扩展时一键保存；未安装时显示安装引导，安装后自动保存 */
function SaveButton({ id, password, say, onNeedInstall }: { id: string; password?: string; say: Say; onNeedInstall: () => void }) {
  const { ready, own } = useExtension();
  const [state, setState] = useState<SaveState>({ kind: 'idle' });

  useEffect(
    () =>
      onExtensionMessage((m) => {
        if (m.type === 'saved' && m.id === id) {
          setState({ kind: 'saved', sourceId: m.sourceId, created: m.created });
          say(m.created ? t('已保存到你的知识库') : t('已更新知识库中的这条分享（分享者的最新版本）'));
          recordEvent(id, 'save');
        } else if (m.type === 'error' && m.id === id) {
          setState({ kind: 'idle' });
          say(t`保存失败：${m.error}`, true, 6000);
        }
      }),
    [id, say],
  );

  const save = () => {
    setState({ kind: 'saving' });
    postToExtension({ type: 'save', id, password });
  };

  // 安装引导后扩展就绪（或从安装说明页返回）：自动保存
  useEffect(() => {
    if (ready && pendingSave.take(id) && !own) save();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, own, id]);

  if (state.kind === 'saved') {
    return (
      <button className={TOOL_BTN} onClick={() => postToExtension({ type: 'open', sourceId: state.sourceId })} title={t('在 MeshWiki 知识库中打开')}>
        {t('已保存 ✓ 打开')}
      </button>
    );
  }
  // 本人的分享：内容本来就在自己的知识库中，按钮保留但置灰
  if (own) {
    return (
      <button className={TOOL_BTN} disabled title={t('这是你分享的内容，已在你的知识库中')}>
        {t('保存到我的知识库')}
      </button>
    );
  }
  return (
    <button
      className={TOOL_BTN}
      disabled={state.kind === 'saving'}
      onClick={() => {
        if (ready) save();
        else {
          pendingSave.set(id);
          onNeedInstall();
        }
      }}
    >
      {state.kind === 'saving' ? t('保存中…') : t('保存到我的知识库')}
    </button>
  );
}

function InstallGuide({ id, onClose }: { id: string; onClose: () => void }) {
  return (
    <div className="mt-2 rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm dark:border-sky-900 dark:bg-sky-950/30">
      <div className="flex items-start gap-2">
        <div className="flex-1 font-medium">{t('保存需要安装 MeshWiki 浏览器扩展')}</div>
        <button onClick={onClose} className="text-zinc-400 hover:text-zinc-700" aria-label={t('关闭')}>
          ✕
        </button>
      </div>
      <p className="mt-1 text-zinc-600 dark:text-zinc-400">
        {t('MeshWiki 会自动保存你在 ChatGPT、Claude、Gemini 中的对话，整理成可搜索的个人知识库，也能像这样分享给别人。安装后回到本页，这条分享会自动保存。')}
      </p>
      <a href={`/install?ref=${encodeURIComponent(id)}`} className="mt-2 inline-block font-medium text-sky-700 underline dark:text-sky-400">
        {t('查看安装方法 →')}
      </a>
    </div>
  );
}
