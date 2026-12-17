import { useRef, useState } from 'react';
import { AVATAR_GROUPS, AVATAR_PRESETS, avatarUrl } from '@meshwiki/schema';
import { useLang } from '@meshwiki/ui';
import { t, tx } from '../i18n';
import { api, ApiError, type Me } from './api';

/**
 * 头像设置（账号管理页“个人资料”）：上传自己的图片，或选一张预设插画（按风景、花草、动物、交通、机械、建筑、美食等分组），也可以恢复成首字头像。
 * 设置后 MeshChat 聊天（消息、成员列表、用户信息卡）和各端头像都用它；匿名发言仍显示匿名头像。
 * 上传前在浏览器里居中裁成正方形、缩到 512（手机照片很大，省流量），服务器再缩到 256 存 WebP。
 */
const UPLOAD_EDGE = 512;

async function squareJpeg(file: File): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  try {
    const side = Math.min(bmp.width, bmp.height);
    const out = Math.min(UPLOAD_EDGE, side);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = out;
    const g = canvas.getContext('2d')!;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, out, out);
    g.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, out, out);
    return await new Promise<Blob>((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error('toBlob'))), 'image/jpeg', 0.9));
  } finally {
    bmp.close();
  }
}

export function AvatarPicker({ me, onChanged }: { me: Me; onChanged: () => void }) {
  const lang = useLang();
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const current = me.account.avatar ?? null;

  const run = async (f: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setMsg(null);
    try {
      await f();
      setMsg({ text: done });
      onChanged();
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message : String(e), error: true });
    } finally {
      setBusy(false);
    }
  };

  const upload = (f: File | undefined) => {
    if (!f) return;
    void run(async () => {
      let blob: Blob;
      try {
        blob = await squareJpeg(f);
      } catch {
        throw new Error(t('无法读取这张图片，换一张试试'));
      }
      let r: Response;
      try {
        r = await fetch('/v1/me/avatar', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': blob.type, 'x-mw-csrf': '1' }, body: blob });
      } catch {
        throw new ApiError(t('网络错误，请稍后重试'), 0);
      }
      const data = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) throw new ApiError(data.error ? tx(data.error) : t`服务器错误（${r.status}）`, r.status);
    }, t('头像已更新'));
  };
  const choose = (key: string | null) => void run(() => api('PUT', '/v1/me/avatar', { avatar: key }), key ? t('头像已更新') : t('已恢复默认头像'));

  const cell = 'relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-full';
  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-zinc-500">{t('头像（MeshChat 聊天里显示）')}</span>
        <span className="flex-1" />
        <input ref={file} type="file" accept="image/*" hidden onChange={(e) => (upload(e.target.files?.[0]), (e.target.value = ''))} />
        <button type="button" disabled={busy} onClick={() => file.current?.click()} className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-900">
          {busy ? t('处理中…') : t('上传图片')}
        </button>
        {current ? (
          <button type="button" disabled={busy} onClick={() => choose(null)} className="rounded-md px-2 py-1.5 text-sm text-zinc-500 hover:bg-zinc-100 disabled:opacity-40 dark:hover:bg-zinc-900">
            {t('恢复默认')}
          </button>
        ) : null}
      </div>
      <div className="mt-2 max-h-80 overflow-y-auto rounded-lg border border-zinc-200 p-3 dark:border-zinc-800" role="radiogroup" aria-label={t('预设头像')}>
        {AVATAR_GROUPS.map((grp) => (
          <div key={grp.key} className="mb-3 last:mb-0">
            <div className="mb-1.5 text-xs text-zinc-500">{lang === 'en' ? grp.en : grp.zh}</div>
            <div className="grid grid-cols-[repeat(auto-fill,3rem)] gap-2.5">
              {AVATAR_PRESETS.filter((p) => p.group === grp.key).map((p) => {
                const name = lang === 'en' ? p.en : p.zh;
                const on = current === p.key;
                return (
                  <button
                    key={p.key}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    aria-label={name}
                    title={name}
                    disabled={busy}
                    onClick={() => !on && choose(p.key)}
                    className={`${cell} ${on ? 'ring-2 ring-sky-600 ring-offset-2 dark:ring-sky-400 dark:ring-offset-zinc-950' : 'hover:opacity-80'}`}
                  >
                    <img src={avatarUrl(p.key)!} alt="" loading="lazy" className="h-full w-full" draggable={false} />
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      {msg ? <p className={`mt-2 text-xs ${msg.error ? 'text-red-600' : 'text-emerald-700 dark:text-emerald-400'}`}>{msg.text}</p> : null}
    </div>
  );
}
