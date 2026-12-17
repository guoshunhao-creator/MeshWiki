import { useState } from 'react';
import { t } from '../i18n';
import { api, type Me } from './api';
import { ActionHistory } from './ActionHistory';
import { AiModels } from './AiModels';
import { MailConnections } from './MailConnections';

/**
 * “我的账号”里的独立标签页：
 * - 邮件与日历（#operat）：允许同群成员把我加为收件人、我的连接（邮箱 / 日历 / 网盘 / Git / Webhook）、执行记录；
 * - AI 模型（#models）：我的 AI 模型（自备 API Key）。
 */
export function OperatPage({ me, onChanged }: { me: Me; onChanged: () => void }) {
  return (
    <div className="mx-auto max-w-2xl space-y-8 px-6 py-8">
      <p className="text-sm text-zinc-500">{t('在 MeshChat 群里请 AI 约日程、发邮件、保存纪要时，可以用这里连接的邮箱、日历和网盘执行。每一步都要你确认后才会执行。')}</p>
      <ContactSettings me={me} onChanged={onChanged} />
      <section>
        <MailConnections />
      </section>
      <section>
        <ActionHistory defaultOpen />
      </section>
    </div>
  );
}

export function ModelsPage() {
  return (
    <div className="mx-auto max-w-2xl space-y-8 px-6 py-8">
      <AiModels />
    </div>
  );
}

/** 日程与邮件（MeshOperat）：同群成员在 MeshChat 里请 AI 发日程邀请或邮件时，能否把我加为收件人（对方看不到邮箱） */
function ContactSettings({ me, onChanged }: { me: Me; onChanged: () => void }) {
  const [err, setErr] = useState<string | null>(null);
  const on = me.account.op_contactable !== false;
  return (
    <section>
      <h2 className="text-sm font-medium">{t('收件人设置')}</h2>
      <label className="mt-2 flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-1"
          checked={on}
          onChange={async (e) => {
            setErr(null);
            try {
              await api('PUT', '/v1/me', { op_contactable: e.target.checked });
              onChanged();
            } catch (x) {
              setErr(x instanceof Error ? x.message : String(x));
            }
          }}
        />
        <span>
          {t('允许同群成员把我加为日程邀请或邮件的收件人')}
          <span className="block text-xs text-zinc-500">{t('在 MeshChat 群里请 AI 约会议、发邮件时，邀请会发到你的注册邮箱；对方看不到你的邮箱。关闭后不会发给你。')}</span>
        </span>
      </label>
      {err ? <p className="mt-1 text-xs text-red-600">{err}</p> : null}
    </section>
  );
}

